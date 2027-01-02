"""Tests for the empirical-Bayes DefCon hit-probability model."""

import math
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from fpl_analytics_engine import defcon


def _game(
    element: int,
    round_: int,
    *,
    hit: bool,
    position: str = "DEF",
    minutes: int = 90,
) -> dict:
    """Build one eligible per-gameweek history row for tests."""
    return {
        "element": element,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": minutes,
        "defcon_hit": hit,
        "position": position,
        "web_name": f"P{element}",
        "team_name": "T",
    }


def _frame(rows: list[dict]) -> pl.DataFrame:
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def test_probability_shrinks_more_for_smaller_samples() -> None:
    rows: list[dict] = []
    # Anchor a sub-1.0 position base rate.
    rows += [_game(1, r, hit=r <= 4) for r in range(1, 11)]
    rows += [_game(2, r, hit=r <= 4) for r in range(1, 11)]
    # Two perfect records of different sample sizes.
    rows += [_game(3, r, hit=True) for r in (1, 2)]
    rows += [_game(4, r, hit=True) for r in range(1, 21)]

    table = defcon.defcon_probabilities(_frame(rows), as_of_gw=20)
    by_element = {row["element"]: row for row in table.to_dicts()}

    assert by_element[3]["raw_rate"] == 1.0
    assert by_element[4]["raw_rate"] == 1.0
    # Both shrink below 1.0, but the larger sample shrinks less.
    assert by_element[3]["prob"] < 1.0
    assert by_element[4]["prob"] > by_element[3]["prob"]


def test_probabilities_are_point_in_time() -> None:
    # Misses early (GW1-3), hits later (GW4-6).
    history = _frame([_game(1, r, hit=r >= 4) for r in range(1, 7)])

    at_gw3 = defcon.defcon_probabilities(history, as_of_gw=3).to_dicts()[0]
    at_gw6 = defcon.defcon_probabilities(history, as_of_gw=6).to_dicts()[0]

    assert at_gw3["raw_rate"] == 0.0
    assert at_gw6["raw_rate"] == 0.5
    # The later hits are invisible at GW3.
    assert at_gw3["prob"] < at_gw6["prob"]


def test_brier_score_and_calibration() -> None:
    scored = pl.DataFrame({"prob": [0.0, 1.0, 0.5, 0.5], "hit": [0.0, 1.0, 1.0, 0.0]})
    # (0 + 0 + 0.25 + 0.25) / 4 = 0.125
    assert defcon.brier_score(scored) == pytest.approx(0.125)

    table = defcon.calibration_table(scored, bins=10)
    assert table["n"].sum() == 4
    assert {"mean_predicted", "observed_rate"} <= set(table.columns)
    assert defcon.expected_calibration_error(table) == pytest.approx(0.0)


def test_backtest_scores_against_next_gameweek() -> None:
    history = _frame(
        [_game(e, r, hit=(e + r) % 2 == 0) for e in (1, 2) for r in range(1, 5)]
    )

    scored = defcon.backtest_defcon_probabilities(history)

    assert {"prob", "raw_rate", "hit", "as_of_gw"} <= set(scored.columns)
    # Last round (4) has no following gameweek to score against.
    assert all(gw <= 3 for gw in scored["as_of_gw"].to_list())
    assert set(scored["hit"].unique()).issubset({0.0, 1.0})


def test_flag_defcon_probabilities_filters_and_ranks() -> None:
    probs = pl.DataFrame(
        {
            "element": [1, 2, 3],
            "position": ["DEF", "MID", "DEF"],
            "games": [10, 2, 8],
            "prob": [0.3, 0.6, 0.5],
        }
    )
    # min_games drops the 2-game player; the rest rank by prob descending.
    ranked = defcon.flag_defcon_probabilities(probs, min_games=5)
    assert ranked["element"].to_list() == [3, 1]

    defenders = defcon.flag_defcon_probabilities(probs, position="DEF")
    assert set(defenders["position"].to_list()) == {"DEF"}

    top = defcon.flag_defcon_probabilities(probs, top_k=1)
    assert top.height == 1
    assert top["element"][0] == 2


def test_flag_defcon_probabilities_breaks_ties_by_games_then_element() -> None:
    probs = pl.DataFrame(
        {
            "element": [3, 1, 2],
            "position": ["DEF"] * 3,
            "games": [2, 4, 4],
            "prob": [0.4, 0.4, 0.4],
        }
    )

    ranked = defcon.flag_defcon_probabilities(probs)

    assert ranked["element"].to_list() == [1, 2, 3]


def _count_game(
    element: int,
    round_: int,
    *,
    count: int,
    threshold: int = 10,
    position: str = "DEF",
) -> dict:
    """Build one row carrying the DefCon contribution count for tests."""
    return {
        "element": element,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": 90,
        "defensive_contribution": count,
        "defcon_threshold": threshold,
        "defcon_hit": count >= threshold,
        "position": position,
        "web_name": f"P{element}",
        "team_name": "T",
    }


def test_count_model_handles_an_all_zero_position() -> None:
    history = _frame([_count_game(e, r, count=0) for e in (1, 2) for r in range(1, 5)])
    live = defcon.calibrated_defcon_count_probabilities(history, as_of_gw=4)
    scored = defcon.backtest_defcon_count_probabilities(history)

    assert live["prob"].to_list() == [0.0, 0.0]
    assert scored["prob"].to_list() == [0.0] * 6


def test_negative_binomial_tail_handles_degenerate_counts() -> None:
    assert defcon._negbin_at_least(0, 0.0, 1.0) == 1.0
    assert defcon._negbin_at_least(-1, 2.0, 0.5) == 1.0
    assert defcon._negbin_at_least(1, 0.0, 0.5) == 0.0
    assert defcon._negbin_at_least(1, 2.0, 1.0) == 0.0
    assert defcon._negbin_at_least(10, 5.0, 0.0) == 1.0
    assert defcon._negbin_at_least(10, 5.0, -0.1) == 1.0

    # Verify recurrence matches log-gamma across typical and extreme parameters,
    # including an underflowing pmf[0] case (shape=1000, prob=0.4).
    for threshold in (1, 10, 12):
        for shape, prob in ((2.5, 0.6), (80.0, 0.9), (600.0, 0.985), (1000.0, 0.4)):
            log_prob = math.log(prob)
            log_comp = math.log1p(-prob)
            lgamma_shape = math.lgamma(shape)
            cdf = sum(
                math.exp(
                    math.lgamma(k + shape)
                    - lgamma_shape
                    - math.lgamma(k + 1)
                    + shape * log_prob
                    + k * log_comp
                )
                for k in range(threshold)
            )
            expected = max(0.0, 1.0 - cdf)
            assert defcon._negbin_at_least(threshold, shape, prob) == pytest.approx(
                expected, rel=1e-12, abs=1e-12
            )


@pytest.mark.parametrize("counts", [[6, 10], [8, 8]])
def test_gamma_prior_caps_rate_when_sampling_explains_all_variance(
    counts: list[int],
) -> None:
    # Match or fall below the sampling variance of 2 / 4.
    players = pl.DataFrame(
        {"position": ["DEF", "DEF"], "games": [4, 4], "total_count": counts}
    )
    priors = defcon._gamma_position_priors(players, 3, 5.0, empirical_bayes=True)
    fixed = defcon._gamma_position_priors(players, 3, 5.0, empirical_bayes=False)

    assert priors["DEF"] == (2 * defcon.MAX_CONCENTRATION, defcon.MAX_CONCENTRATION)
    assert fixed["DEF"] == (10.0, 5.0)


def test_binary_prior_keeps_fallback_when_sampling_explains_all_variance() -> None:
    players = pl.DataFrame(
        {"position": ["FWD", "FWD"], "games": [4, 4], "hits": [1, 2]}
    )
    priors = defcon._estimate_position_priors(players, 3, 5.0, empirical_bayes=True)

    assert priors["alpha_prior"].item() == 5 * 3 / 8
    assert priors["beta_prior"].item() == 5 * 5 / 8


def test_count_model_rewards_higher_contribution_counts() -> None:
    rows: list[dict] = []
    # P1 clears the threshold comfortably; P2 scrapes it - same 5/6 hit rate.
    rows += [_count_game(1, r, count=20) for r in range(1, 6)] + [
        _count_game(1, 6, count=5)
    ]
    rows += [_count_game(2, r, count=10) for r in range(1, 6)] + [
        _count_game(2, 6, count=5)
    ]
    frame = pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})

    table = defcon.defcon_count_probabilities(frame, as_of_gw=6)
    by_element = {row["element"]: row for row in table.to_dicts()}

    # Identical binary hit rate...
    assert by_element[1]["raw_rate"] == by_element[2]["raw_rate"]
    # ...but the higher-margin player is judged more likely to hit.
    assert by_element[1]["prob"] > by_element[2]["prob"]


def test_count_calibration_shrinks_overconfident_bucket() -> None:
    state = defcon._DefconReplayState(
        _frame([]),
        max_state_gw=0,
        min_minutes=1,
        prior_strength=defcon.DEFAULT_PRIOR_STRENGTH,
        empirical_bayes=True,
        min_games_for_prior=3,
        prior=None,
    )
    bucket = defcon._prob_bin_index(0.8, bins=10)
    state.bin_counts[bucket] = 4
    state.bin_hits[bucket] = 0.0

    calibrated_prob = state.calibrate(0.8, bins=10, calibration_prior_strength=1.0)
    assert calibrated_prob == pytest.approx((0.0 + 1.0 * 0.8) / (4 + 1.0))
    assert calibrated_prob < 0.8

    # End-to-end check: player with high early counts who then misses shrinks
    # their calibrated probability below the raw count probability.
    rows = [
        _count_game(1, 1, count=20),
        _count_game(1, 2, count=20),
        _count_game(1, 3, count=0),
        _count_game(1, 4, count=0),
        _count_game(1, 5, count=20),
    ]
    frame = pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})
    table = defcon.calibrated_defcon_count_probabilities(
        frame,
        as_of_gw=5,
        calibration_bins=1,
        calibration_prior_strength=1.0,
    )
    row = table.filter(pl.col("element") == 1).to_dicts()[0]
    assert row["prob"] < row["count_prob"]


def test_negbin_at_least_subnormal_pmf0_matches_exact_log_gamma() -> None:
    shape = 1042.0
    prob = 0.49
    threshold = 1085
    pmf0 = math.exp(shape * math.log(prob))
    assert 0.0 < pmf0 < sys.float_info.min

    log_prob = math.log(prob)
    log_comp = math.log1p(-prob)
    lg_shape = math.lgamma(shape)
    exact_cdf = sum(
        math.exp(
            math.lgamma(k + shape)
            - lg_shape
            - math.lgamma(k + 1)
            + shape * log_prob
            + k * log_comp
        )
        for k in range(threshold)
    )
    expected = max(0.0, 1.0 - exact_cdf)

    actual = defcon._negbin_at_least(threshold, shape, prob)
    assert actual == pytest.approx(expected, rel=0.0, abs=1e-15)


def test_backtest_count_probabilities_returns_calibrated_model() -> None:
    rows: list[dict] = []
    rows += [_count_game(1, r, count=20) for r in range(1, 5)]
    rows += [_count_game(2, r, count=8) for r in range(1, 5)]
    frame = pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})

    scored = defcon.backtest_defcon_count_probabilities(frame)

    assert {"prob", "count_prob", "binary_prob", "hit"} <= set(scored.columns)
    assert all(0 <= prob <= 1 for prob in scored["prob"].to_list())
    # Last round has no following gameweek to score against.
    assert all(gw <= 3 for gw in scored["as_of_gw"].to_list())


def test_calibrated_count_probabilities_keep_diagnostic_probabilities() -> None:
    rows: list[dict] = []
    rows += [_count_game(1, r, count=20) for r in range(1, 6)]
    rows += [_count_game(2, r, count=8) for r in range(1, 6)]
    frame = pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})

    table = defcon.calibrated_defcon_count_probabilities(frame, as_of_gw=5)

    assert {"prob", "count_prob", "binary_prob", "raw_rate"} <= set(table.columns)
    assert all(0 <= prob <= 1 for prob in table["prob"].to_list())


@pytest.mark.parametrize(
    "gw_range",
    [range(1, 7), range(4, 5), range(3, 6, 2), range(5, 2, -2), range(0), range(9, 12)],
)
def test_count_backtest_range_only_selects_scored_appearances(gw_range: range) -> None:
    history = _frame(
        [_count_game(1, gw, count=8 + gw % 3 * 4) for gw in range(1, 8)]
        + [_count_game(1, 3, count=8), _count_game(1, 6, count=12)]
    )
    full = defcon.backtest_defcon_count_probabilities(
        history, calibration_bins=1, calibration_prior_strength=2
    )
    selected = defcon.backtest_defcon_count_probabilities(
        history, gw_range, calibration_bins=1, calibration_prior_strength=2
    )
    expected = full.filter(pl.col("as_of_gw").is_in(gw_range))

    if expected.is_empty():
        assert selected.is_empty()
    else:
        assert_frame_equal(
            selected.sort("as_of_gw", "element", "was_home", "hit"),
            expected.sort("as_of_gw", "element", "was_home", "hit"),
        )


def test_count_backtest_bounded_range_ignores_future_counts_and_hits() -> None:
    history = _frame([_count_game(1, gw, count=8 + gw % 3 * 4) for gw in range(1, 9)])
    changed = history.with_columns(
        pl.when(pl.col("round") > 4)
        .then(0)
        .otherwise(pl.col("defensive_contribution"))
        .alias("defensive_contribution"),
        pl.when(pl.col("round") > 4)
        .then(~pl.col("defcon_hit"))
        .otherwise(pl.col("defcon_hit"))
        .alias("defcon_hit"),
    )
    original = defcon.backtest_defcon_count_probabilities(history, range(3, 5))
    poisoned = defcon.backtest_defcon_count_probabilities(changed, range(3, 5))
    truncated = defcon.backtest_defcon_count_probabilities(
        history.filter(pl.col("round") <= 5), range(3, 5)
    )

    assert_frame_equal(original, truncated)
    assert_frame_equal(original.drop("hit"), poisoned.drop("hit"))
    assert original["hit"].to_list() != poisoned["hit"].to_list()


@pytest.mark.parametrize("gw_range", [range(3, 6, 2), range(0), range(12, 15)])
def test_count_backtest_only_builds_history_through_selected_weeks(
    monkeypatch: pytest.MonkeyPatch, gw_range: range
) -> None:
    history = _frame([_count_game(1, gw, count=8) for gw in range(1, 9)])
    original_advance = defcon._DefconReplayState.advance
    calls: list[int] = []

    def record_advance(self: defcon._DefconReplayState, gw: int) -> None:
        calls.append(gw)
        original_advance(self, gw)

    monkeypatch.setattr(defcon._DefconReplayState, "advance", record_advance)

    defcon.backtest_defcon_count_probabilities(history, gw_range)

    expected = list(range(1, 6)) if gw_range == range(3, 6, 2) else []
    assert calls == expected


@pytest.mark.parametrize("count_model", [False, True], ids=["binary", "count"])
@pytest.mark.parametrize("counts", [(12, 8), (12, 12), (8, 8)])
def test_backtest_scores_each_eligible_double_gameweek_appearance(
    count_model: bool, counts: tuple[int, int]
) -> None:
    history = _frame(
        [
            _count_game(1, 1, count=12),
            _count_game(2, 1, count=8),
            _count_game(4, 1, count=8),
            _count_game(1, 2, count=counts[0]),
            _count_game(1, 2, count=counts[1]),
            {**_count_game(1, 2, count=12), "minutes": 59},
            {**_count_game(1, 2, count=12), "defcon_hit": None},
            {**_count_game(2, 2, count=8), "minutes": 60},
            _count_game(3, 2, count=12),
        ]
    )
    backtest = (
        defcon.backtest_defcon_count_probabilities
        if count_model
        else defcon.backtest_defcon_probabilities
    )

    scored = backtest(history, min_minutes=60)
    double = scored.filter(pl.col("element") == 1)

    assert scored.height == 3
    assert sorted(scored["element"].to_list()) == [1, 1, 2]
    assert sorted(double["hit"].to_list()) == sorted(
        float(count >= 10) for count in counts
    )
    assert double["prob"].n_unique() == 1
    assert double["games"].to_list() == [1, 1]
    assert double["as_of_gw"].to_list() == [1, 1]
    assert double["next_round"].to_list() == [2, 2]
    probability = double["prob"][0]
    expected_brier = sum((probability - (count >= 10)) ** 2 for count in counts) / 2
    assert defcon.brier_score(double) == pytest.approx(expected_brier)
    calibration = defcon.calibration_table(double)
    assert calibration["n"].to_list() == [2]
    assert calibration["observed_rate"][0] == sum(count >= 10 for count in counts) / 2


@pytest.mark.parametrize("count_model", [False, True], ids=["binary", "count"])
def test_backtest_single_gameweeks_match_point_in_time_predictions(
    count_model: bool,
) -> None:
    history = _frame(
        [
            _count_game(e, r, count=8 + 4 * ((e + r) % 2))
            for e in (1, 2)
            for r in (1, 2, 3)
        ]
    )
    backtest = (
        defcon.backtest_defcon_count_probabilities
        if count_model
        else defcon.backtest_defcon_probabilities
    )
    model = (
        defcon.defcon_count_probabilities
        if count_model
        else defcon.defcon_probabilities
    )
    scored = backtest(history)

    assert scored.height == 4
    for as_of_gw in (1, 2):
        expected = model(history.filter(pl.col("round") <= as_of_gw), as_of_gw)
        actual = scored.filter(pl.col("as_of_gw") == as_of_gw).sort("element")
        probability_column = "count_prob" if count_model else "prob"
        assert actual[probability_column].to_list() == pytest.approx(
            expected.sort("element")["prob"].to_list()
        )
        assert actual["hit"].to_list() == [
            float((e + as_of_gw + 1) % 2) for e in (1, 2)
        ]
        if count_model:
            prior = scored.filter(pl.col("as_of_gw") < as_of_gw)
            for row in actual.iter_rows(named=True):
                bucket = min(int(row["count_prob"] * 10), 9)
                observations = [
                    prior_row["hit"]
                    for prior_row in prior.iter_rows(named=True)
                    if min(int(prior_row["count_prob"] * 10), 9) == bucket
                ]
                assert row["prob"] == pytest.approx(
                    (sum(observations) + 50 * row["count_prob"])
                    / (len(observations) + 50)
                )


def test_double_gameweek_calibration_is_per_appearance_and_point_in_time() -> None:
    history = _frame(
        [
            _count_game(1, 1, count=8),
            _count_game(1, 2, count=12),
            _count_game(1, 2, count=8),
            _count_game(1, 3, count=12),
            _count_game(1, 4, count=8),
        ]
    )
    scored = defcon.backtest_defcon_count_probabilities(
        history, calibration_bins=1, calibration_prior_strength=2
    )
    first = scored.filter(pl.col("as_of_gw") == 1)
    assert first["prob"].to_list() == first["count_prob"].to_list()
    second = scored.filter(pl.col("as_of_gw") == 2)
    assert second.height == 1
    # Use both GW2 appearances: one hit and one miss, plus two pseudo-counts.
    expected = (1 + 2 * second["count_prob"][0]) / 4
    assert second["prob"][0] == pytest.approx(expected)

    current = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=2, calibration_bins=1, calibration_prior_strength=2
    )
    assert current["prob"][0] == pytest.approx(expected)

    changed_future = history.with_columns(
        pl.when(pl.col("round") > 2)
        .then(~pl.col("defcon_hit"))
        .otherwise(pl.col("defcon_hit"))
        .alias("defcon_hit"),
        pl.when(pl.col("round") > 2)
        .then(20 - pl.col("defensive_contribution"))
        .otherwise(pl.col("defensive_contribution"))
        .alias("defensive_contribution"),
    )
    changed_scored = defcon.backtest_defcon_count_probabilities(
        changed_future, calibration_bins=1, calibration_prior_strength=2
    )
    assert_frame_equal(
        scored.filter(pl.col("as_of_gw") <= 2).drop("hit").sort("as_of_gw"),
        changed_scored.filter(pl.col("as_of_gw") <= 2).drop("hit").sort("as_of_gw"),
    )
    changed_current = defcon.calibrated_defcon_count_probabilities(
        changed_future, as_of_gw=2, calibration_bins=1, calibration_prior_strength=2
    )
    assert_frame_equal(current, changed_current)


def test_defcon_probabilities_use_latest_club_for_mid_season_transfers() -> None:
    # Unsorted rows where the transferred player has not yet played 60+ mins
    # for the new club, plus a future transfer after as_of_gw that must not leak.
    rows = [
        {**_count_game(1, 3, count=0), "minutes": 15, "team_name": "Brighton"},
        {**_count_game(1, 1, count=12), "team_name": "West Ham"},
        {**_count_game(1, 2, count=11), "team_name": "West Ham"},
        {**_count_game(1, 4, count=10), "team_name": "Fulham"},
    ]
    history = _frame(rows)

    binary = defcon.defcon_probabilities(history, as_of_gw=3, min_minutes=60)
    count = defcon.defcon_count_probabilities(history, as_of_gw=3, min_minutes=60)
    calibrated = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=3, min_minutes=60
    )

    assert binary["team_name"].to_list() == ["Brighton"]
    assert count["team_name"].to_list() == ["Brighton"]
    assert calibrated["team_name"].to_list() == ["Brighton"]


def test_defcon_models_return_empty_frames_when_no_appearances_qualify() -> None:
    history = _frame([_count_game(1, 1, count=12), _count_game(1, 2, count=8)])

    binary = defcon.defcon_probabilities(history, as_of_gw=2, min_minutes=200)
    count = defcon.defcon_count_probabilities(history, as_of_gw=2, min_minutes=200)
    calibrated = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=2, min_minutes=200
    )
    backtest = defcon.backtest_defcon_count_probabilities(history, min_minutes=200)

    assert binary.is_empty()
    assert "prob" in binary.columns
    assert count.is_empty()
    assert "prob" in count.columns
    assert calibrated.is_empty()
    assert {"element", "games", "prob", "team_name"} <= set(calibrated.columns)
    assert backtest.is_empty()


def test_calibrated_count_probabilities_skip_unused_binary_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    history = _frame(
        [
            _count_game(e, r, count=8 + 4 * ((e + r) % 2))
            for e in (1, 2)
            for r in (1, 2, 3, 4)
        ]
    )
    binary_calls: list[int] = []
    original_binary = defcon._DefconReplayState.binary_priors

    def record_binary(
        self: defcon._DefconReplayState,
    ) -> dict[str, tuple[float, float]]:
        binary_calls.append(self.current_gw)
        return original_binary(self)

    monkeypatch.setattr(defcon._DefconReplayState, "binary_priors", record_binary)

    result = defcon.calibrated_defcon_count_probabilities(history, as_of_gw=4)

    assert not result.is_empty()
    # Only the target gameweek needs binary_prob; historical calibration rows do not.
    assert binary_calls == [4]


@pytest.mark.parametrize("min_minutes", [1, 200], ids=["eligible", "empty"])
def test_calibrated_count_probabilities_can_omit_the_binary_model(
    monkeypatch: pytest.MonkeyPatch, min_minutes: int
) -> None:
    history = _frame(
        [
            _count_game(e, r, count=8 + 4 * ((e + r) % 2))
            for e in (1, 2, 3)
            for r in (1, 2, 3, 4)
        ]
    )
    full = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=4, min_minutes=min_minutes
    )

    def reject_binary(*args, **kwargs):
        raise AssertionError("The binary model must not be fitted")

    monkeypatch.setattr(defcon, "defcon_probabilities", reject_binary)
    monkeypatch.setattr(defcon._DefconReplayState, "binary_priors", reject_binary)
    count_only = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=4, min_minutes=min_minutes, include_binary=False
    )

    assert full.is_empty() is (min_minutes == 200)
    assert_frame_equal(count_only, full.drop("binary_prob"), check_row_order=False)


def test_backtest_count_probabilities_can_omit_binary_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    history = _frame(
        [
            _count_game(e, r, count=8 + 4 * ((e + r) % 2))
            for e in (1, 2, 3)
            for r in (1, 2, 3, 4)
        ]
    )
    full = defcon.backtest_defcon_count_probabilities(history)

    def reject_binary(*args, **kwargs):
        raise AssertionError("The binary model must not be fitted")

    monkeypatch.setattr(defcon._DefconReplayState, "binary_priors", reject_binary)
    count_only = defcon.backtest_defcon_count_probabilities(
        history, include_binary=False
    )

    assert "binary_prob" not in count_only.columns
    assert_frame_equal(count_only, full.drop("binary_prob"))


def _coded_count_game(
    element: int,
    code: int | None,
    round_: int,
    *,
    count: int | None,
    threshold: int = 10,
    position: str = "DEF",
    minutes: int = 90,
    hit: bool | None = None,
) -> dict:
    """Build one DefCon count row carrying a cross-season player code."""
    resolved_hit = (
        hit if hit is not None else (None if count is None else count >= threshold)
    )
    return {
        "element": element,
        "code": code,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": minutes,
        "defensive_contribution": count,
        "defcon_threshold": threshold,
        "defcon_hit": resolved_hit,
        "position": position,
        "web_name": f"P{element}",
        "team_name": "T",
    }


def test_prior_season_defcon_filters_minutes_and_nulls() -> None:
    rows = [
        _coded_count_game(1, 100, 1, count=14, minutes=90),
        _coded_count_game(1, 100, 2, count=10, minutes=60),
        # Below min_minutes=60.
        _coded_count_game(1, 100, 3, count=20, minutes=59),
        # Null count, null hit, and null code rows are dropped.
        _coded_count_game(1, 100, 4, count=None, minutes=90, hit=None),
        {**_coded_count_game(1, 100, 5, count=12, minutes=90), "defcon_hit": None},
        _coded_count_game(2, None, 1, count=15, minutes=90),
        _coded_count_game(3, 200, 1, count=8, minutes=75),
    ]
    history = pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})

    prior = defcon.prior_season_defcon(history, min_minutes=60).sort("code")

    assert prior.columns == [
        "code",
        "prior_count",
        "prior_hits",
        "prior_games",
        "prior_threshold",
    ]
    assert prior.to_dicts() == [
        {
            "code": 100,
            "prior_count": 24.0,
            "prior_hits": 2,
            "prior_games": 2,
            "prior_threshold": 10,
        },
        {
            "code": 200,
            "prior_count": 8.0,
            "prior_hits": 0,
            "prior_games": 1,
            "prior_threshold": 10,
        },
    ]


@pytest.mark.parametrize(
    "missing_col",
    [None, "code", "minutes", "defcon_hit", "defensive_contribution"],
)
def test_prior_season_defcon_handles_empty_or_missing_columns(
    missing_col: str | None,
) -> None:
    expected_cols = [
        "code",
        "prior_count",
        "prior_hits",
        "prior_games",
        "prior_threshold",
    ]
    if missing_col is None:
        frame = pl.DataFrame()
    else:
        frame = pl.DataFrame([_coded_count_game(1, 100, 1, count=12)]).drop(missing_col)

    prior = defcon.prior_season_defcon(frame)

    assert prior.is_empty()
    assert prior.columns == expected_cols


def test_prior_season_defcon_returns_empty_for_all_null_defcon() -> None:
    frame = pl.DataFrame(
        [
            {
                "code": 100,
                "minutes": 90,
                "defcon_hit": None,
                "defensive_contribution": None,
            }
        ]
    )

    prior = defcon.prior_season_defcon(frame)

    assert prior.is_empty()
    assert prior.columns == [
        "code",
        "prior_count",
        "prior_hits",
        "prior_games",
        "prior_threshold",
    ]


def test_count_probabilities_with_prior_lift_high_prior_and_fade_over_time() -> None:
    # Two identical current-season defenders across GW1-20, plus an anchor.
    current_rows: list[dict] = []
    for gw in range(1, 21):
        current_rows.append(_coded_count_game(1, 101, gw, count=10))
        current_rows.append(_coded_count_game(2, 102, gw, count=10))
        current_rows.append(_coded_count_game(3, 103, gw, count=10))
    history = pl.DataFrame(current_rows, schema_overrides={"defcon_hit": pl.Boolean})

    prior_rows = [_coded_count_game(10, 101, r, count=18) for r in range(1, 11)] + [
        _coded_count_game(20, 102, r, count=4) for r in range(1, 11)
    ]
    prior = defcon.prior_season_defcon(
        pl.DataFrame(prior_rows, schema_overrides={"defcon_hit": pl.Boolean})
    )

    early = defcon.defcon_count_probabilities(history, as_of_gw=2, prior=prior)
    late = defcon.defcon_count_probabilities(history, as_of_gw=20, prior=prior)
    early_by_el = {row["element"]: row["prob"] for row in early.to_dicts()}
    late_by_el = {row["element"]: row["prob"] for row in late.to_dicts()}

    # High prior > no prior > low prior at GW2.
    assert early_by_el[1] > early_by_el[3] > early_by_el[2]
    # Gap shrinks as current-season games accumulate.
    assert (late_by_el[1] - late_by_el[2]) < (early_by_el[1] - early_by_el[2])

    # Calibrated probabilities reflect the same ordering and preserve schema.
    base_cal = defcon.calibrated_defcon_count_probabilities(history, as_of_gw=4)
    prior_cal = defcon.calibrated_defcon_count_probabilities(
        history, as_of_gw=4, prior=prior
    )
    assert prior_cal.schema == base_cal.schema
    cal_by_el = {row["element"]: row["prob"] for row in prior_cal.to_dicts()}
    assert cal_by_el[1] > cal_by_el[3] > cal_by_el[2]


def test_count_probabilities_prior_min_games_and_max_weight_cap() -> None:
    history = pl.DataFrame(
        [
            _coded_count_game(1, 101, 1, count=10),
            _coded_count_game(2, 102, 1, count=10),
            _coded_count_game(3, 103, 1, count=10),
            _coded_count_game(4, 104, 1, count=10),
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    prior = pl.DataFrame(
        {
            "code": [101, 102, 103],
            # code 101: below PRIOR_MIN_GAMES (2 games) -> ignored.
            # code 102: exactly PRIOR_MAX_WEIGHT_GAMES (10 games, mean 16).
            # code 103: above cap (25 games, same mean 16) -> identical to 102.
            "prior_count": [40.0, 160.0, 400.0],
            "prior_hits": [2, 10, 25],
            "prior_games": [2, 10, 25],
        }
    )

    baseline = defcon.defcon_count_probabilities(history, as_of_gw=1)
    empty_prior = defcon.defcon_count_probabilities(
        history, as_of_gw=1, prior=defcon.prior_season_defcon(pl.DataFrame())
    )
    with_prior = defcon.defcon_count_probabilities(history, as_of_gw=1, prior=prior)

    assert_frame_equal(baseline.sort("element"), empty_prior.sort("element"))
    assert with_prior.schema == baseline.schema

    by_el = {row["element"]: row["prob"] for row in with_prior.to_dicts()}
    base_by_el = {row["element"]: row["prob"] for row in baseline.to_dicts()}

    assert by_el[1] == pytest.approx(base_by_el[1])
    assert by_el[4] == pytest.approx(base_by_el[4])
    assert by_el[2] > base_by_el[2]
    assert by_el[3] == pytest.approx(by_el[2])


def test_backtest_with_prior_is_point_in_time() -> None:
    history = pl.DataFrame(
        [_coded_count_game(1, 101, gw, count=8 + gw % 3 * 4) for gw in range(1, 7)]
        + [_coded_count_game(2, 102, gw, count=9 + gw % 2 * 3) for gw in range(1, 7)],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    prior = pl.DataFrame(
        {
            "code": [101, 102],
            "prior_count": [150.0, 60.0],
            "prior_hits": [10, 1],
            "prior_games": [10, 10],
        }
    )
    mutated = history.with_columns(
        pl.when(pl.col("round") > 3)
        .then(0)
        .otherwise(pl.col("defensive_contribution"))
        .alias("defensive_contribution"),
        pl.when(pl.col("round") > 3)
        .then(~pl.col("defcon_hit"))
        .otherwise(pl.col("defcon_hit"))
        .alias("defcon_hit"),
    )

    original = defcon.backtest_defcon_count_probabilities(
        history, range(1, 4), prior=prior
    )
    poisoned = defcon.backtest_defcon_count_probabilities(
        mutated, range(1, 4), prior=prior
    )

    assert_frame_equal(
        original.drop("hit").sort("as_of_gw", "element"),
        poisoned.drop("hit").sort("as_of_gw", "element"),
    )


def test_count_probabilities_skips_prior_on_def_mid_reclassification() -> None:
    # Current season: two DEFs (1, 2), two MIDs (3, 4), and two FWDs (5, 6).
    history = pl.DataFrame(
        [
            _coded_count_game(1, 101, 1, count=7, position="DEF", threshold=10),
            _coded_count_game(2, 102, 1, count=7, position="DEF", threshold=10),
            _coded_count_game(3, 201, 1, count=12, position="MID", threshold=12),
            _coded_count_game(4, 202, 1, count=12, position="MID", threshold=12),
            _coded_count_game(5, 301, 1, count=12, position="FWD", threshold=12),
            _coded_count_game(6, 302, 1, count=12, position="FWD", threshold=12),
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    # Prior season:
    # - code 101 was MID (CBIRT 14, threshold 12) -> now DEF (10): skip prior.
    # - code 201 was DEF (CBIT 5, threshold 10) -> now MID (12): skip prior.
    # - code 301 was MID (CBIRT 18, threshold 12) -> now FWD (12): keep prior.
    prior_history = pl.DataFrame(
        [
            _coded_count_game(10, 101, r, count=14, position="MID", threshold=12)
            for r in range(1, 11)
        ]
        + [
            _coded_count_game(20, 201, r, count=5, position="DEF", threshold=10)
            for r in range(1, 11)
        ]
        + [
            _coded_count_game(30, 301, r, count=18, position="MID", threshold=12)
            for r in range(1, 11)
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    prior = defcon.prior_season_defcon(prior_history)

    baseline = defcon.defcon_count_probabilities(history, as_of_gw=1)
    with_prior = defcon.defcon_count_probabilities(history, as_of_gw=1, prior=prior)
    base_by_el = {row["element"]: row["prob"] for row in baseline.to_dicts()}
    by_el = {row["element"]: row["prob"] for row in with_prior.to_dicts()}

    # DEF <-> MID changers fall back to current-season positional priors.
    assert by_el[1] == pytest.approx(base_by_el[1])
    assert by_el[3] == pytest.approx(base_by_el[3])
    # MID -> FWD shares the CBIRT (12) rule, so the high prior still lifts prob.
    assert by_el[5] > base_by_el[5]
    assert by_el[6] == pytest.approx(base_by_el[6])


def test_min_minutes_zero_excludes_zero_minute_rows_across_models() -> None:
    prior_history = pl.DataFrame(
        [
            *[
                _coded_count_game(10, 101, gw, count=14, minutes=90)
                for gw in range(1, 5)
            ],
            *[_coded_count_game(10, 101, gw, count=0, minutes=0) for gw in (5, 6)],
            *[
                _coded_count_game(20, 102, gw, count=9, minutes=90)
                for gw in range(1, 4)
            ],
            _coded_count_game(20, 102, 4, count=1, minutes=1),
            *[_coded_count_game(30, 103, gw, count=0, minutes=0) for gw in range(1, 6)],
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    history = pl.DataFrame(
        [
            # Element 1: 90m (GW1), 0m unused sub (GW2), 90m (GW3), 1m cameo (GW4).
            _coded_count_game(1, 101, 1, count=12, minutes=90),
            _coded_count_game(1, 101, 2, count=0, minutes=0),
            _coded_count_game(1, 101, 3, count=11, minutes=90),
            _coded_count_game(1, 101, 4, count=2, minutes=1),
            # Element 2: 90m (GW1, GW2), 0m unused sub (GW3), 90m (GW4).
            _coded_count_game(2, 102, 1, count=8, minutes=90),
            _coded_count_game(2, 102, 2, count=10, minutes=90),
            _coded_count_game(2, 102, 3, count=0, minutes=0),
            _coded_count_game(2, 102, 4, count=9, minutes=90),
            # Element 3: 0m in every gameweek.
            *[_coded_count_game(3, 103, gw, count=0, minutes=0) for gw in range(1, 5)],
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    positive_only_prior = prior_history.filter(pl.col("minutes") > 0)
    positive_only_history = history.filter(pl.col("minutes") > 0)

    prior_0 = defcon.prior_season_defcon(prior_history, min_minutes=0)
    prior_1 = defcon.prior_season_defcon(prior_history, min_minutes=1)
    prior_pos = defcon.prior_season_defcon(positive_only_prior, min_minutes=0)
    assert_frame_equal(prior_0.sort("code"), prior_1.sort("code"))
    assert_frame_equal(prior_0.sort("code"), prior_pos.sort("code"))
    assert prior_0.sort("code")["code"].to_list() == [101, 102]
    assert prior_0.sort("code")["prior_games"].to_list() == [4, 4]

    binary_0 = defcon.defcon_probabilities(history, as_of_gw=4, min_minutes=0)
    binary_1 = defcon.defcon_probabilities(history, as_of_gw=4, min_minutes=1)
    binary_pos = defcon.defcon_probabilities(
        positive_only_history, as_of_gw=4, min_minutes=0
    )
    assert_frame_equal(binary_0.sort("element"), binary_1.sort("element"))
    assert_frame_equal(binary_0.sort("element"), binary_pos.sort("element"))
    assert binary_0.sort("element")["element"].to_list() == [1, 2]
    assert binary_0.sort("element")["games"].to_list() == [3, 3]

    count_0 = defcon.defcon_count_probabilities(
        history, as_of_gw=4, min_minutes=0, prior=prior_0
    )
    count_1 = defcon.defcon_count_probabilities(
        history, as_of_gw=4, min_minutes=1, prior=prior_1
    )
    count_pos = defcon.defcon_count_probabilities(
        positive_only_history, as_of_gw=4, min_minutes=0, prior=prior_pos
    )
    assert_frame_equal(count_0.sort("element"), count_1.sort("element"))
    assert_frame_equal(count_0.sort("element"), count_pos.sort("element"))
    assert count_0.sort("element")["element"].to_list() == [1, 2]
    assert count_0.sort("element")["games"].to_list() == [3, 3]

    calibrated_0 = defcon.calibrated_defcon_count_probabilities(
        history,
        as_of_gw=4,
        min_minutes=0,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_0,
    )
    calibrated_1 = defcon.calibrated_defcon_count_probabilities(
        history,
        as_of_gw=4,
        min_minutes=1,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_1,
    )
    calibrated_pos = defcon.calibrated_defcon_count_probabilities(
        positive_only_history,
        as_of_gw=4,
        min_minutes=0,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_pos,
    )
    assert_frame_equal(calibrated_0.sort("element"), calibrated_1.sort("element"))
    assert_frame_equal(calibrated_0.sort("element"), calibrated_pos.sort("element"))

    bt_binary_0 = defcon.backtest_defcon_probabilities(history, min_minutes=0)
    bt_binary_1 = defcon.backtest_defcon_probabilities(history, min_minutes=1)
    bt_binary_pos = defcon.backtest_defcon_probabilities(
        positive_only_history, min_minutes=0
    )
    assert_frame_equal(
        bt_binary_0.sort("as_of_gw", "element"),
        bt_binary_1.sort("as_of_gw", "element"),
    )
    assert_frame_equal(
        bt_binary_0.sort("as_of_gw", "element"),
        bt_binary_pos.sort("as_of_gw", "element"),
    )
    # Scored (element, next_round) pairs exclude 0m rows and include the 1m cameo.
    scored_pairs = sorted(
        zip(
            bt_binary_0["element"].to_list(),
            bt_binary_0["next_round"].to_list(),
            strict=True,
        )
    )
    assert scored_pairs == [(1, 3), (1, 4), (2, 2), (2, 4)]

    bt_count_0 = defcon.backtest_defcon_count_probabilities(
        history,
        min_minutes=0,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_0,
    )
    bt_count_1 = defcon.backtest_defcon_count_probabilities(
        history,
        min_minutes=1,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_1,
    )
    bt_count_pos = defcon.backtest_defcon_count_probabilities(
        positive_only_history,
        min_minutes=0,
        calibration_bins=1,
        calibration_prior_strength=2,
        prior=prior_pos,
    )
    assert_frame_equal(
        bt_count_0.sort("as_of_gw", "element"),
        bt_count_1.sort("as_of_gw", "element"),
    )
    assert_frame_equal(
        bt_count_0.sort("as_of_gw", "element"),
        bt_count_pos.sort("as_of_gw", "element"),
    )
    assert sorted(
        zip(
            bt_count_0["element"].to_list(),
            bt_count_0["next_round"].to_list(),
            strict=True,
        )
    ) == [(1, 3), (1, 4), (2, 2), (2, 4)]


@pytest.fixture(scope="module")
def _real_defcon_snapshots() -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame]:
    """Load committed 2024-25, 2025-26, and 2026-27 histories once per module."""
    data_root = Path("data")
    return (
        pl.read_parquet(data_root / "2024-25" / "enriched.parquet"),
        pl.read_parquet(data_root / "2025-26" / "enriched.parquet"),
        pl.read_parquet(data_root / "2026-27" / "enriched.parquet"),
    )


@pytest.fixture(scope="module")
def _real_2026_27_backtests(
    _real_defcon_snapshots: tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame],
) -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame]:
    """Compute 2026-27 baseline and prior-backed backtests once per module."""
    _, h25, h26 = _real_defcon_snapshots
    prior_25 = defcon.prior_season_defcon(h25, min_minutes=60)
    base_26 = defcon.backtest_defcon_count_probabilities(h26, min_minutes=60)
    with_prior_26 = defcon.backtest_defcon_count_probabilities(
        h26, min_minutes=60, prior=prior_25
    )
    return h26, base_26, with_prior_26


def test_min_minutes_zero_excludes_zero_minute_players_on_real_snapshots(
    _real_defcon_snapshots: tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame],
) -> None:
    _, h25, h26 = _real_defcon_snapshots
    latest_gw = h26["round"].max()
    assert isinstance(latest_gw, int)

    zero_minute_codes_25 = set(
        h25.filter(pl.col("code").is_not_null())
        .group_by("code")
        .agg(pl.col("minutes").sum().alias("total_minutes"))
        .filter(pl.col("total_minutes") == 0)["code"]
        .to_list()
    )
    assert zero_minute_codes_25

    prior_0 = defcon.prior_season_defcon(h25, min_minutes=0)
    prior_1 = defcon.prior_season_defcon(h25, min_minutes=1)
    assert_frame_equal(prior_0.sort("code"), prior_1.sort("code"))
    assert set(prior_0["code"].to_list()).isdisjoint(zero_minute_codes_25)

    zero_minute_outfield_26 = set(
        h26.filter(pl.col("defcon_hit").is_not_null())
        .group_by("element")
        .agg(pl.col("minutes").sum().alias("total_minutes"))
        .filter(pl.col("total_minutes") == 0)["element"]
        .to_list()
    )
    assert zero_minute_outfield_26

    cal_0 = defcon.calibrated_defcon_count_probabilities(
        h26, latest_gw, min_minutes=0, prior=prior_0
    )
    cal_1 = defcon.calibrated_defcon_count_probabilities(
        h26, latest_gw, min_minutes=1, prior=prior_1
    )
    assert_frame_equal(cal_0.sort("element"), cal_1.sort("element"), check_exact=True)
    assert set(cal_0["element"].to_list()).isdisjoint(zero_minute_outfield_26)

    bt_0 = defcon.backtest_defcon_count_probabilities(h26, min_minutes=0, prior=prior_0)
    bt_1 = defcon.backtest_defcon_count_probabilities(h26, min_minutes=1, prior=prior_1)
    assert_frame_equal(
        bt_0.sort("as_of_gw", "element", "was_home", "hit"),
        bt_1.sort("as_of_gw", "element", "was_home", "hit"),
        check_exact=True,
    )


FROZEN_LIVE_REGRESSION_AS_OF_GW = 15
FROZEN_MAX_ECE = 0.05
LIVE_BRIER_DETERIORATION_TOLERANCE = 0.015
LIVE_MAX_ECE = 0.06


def test_backtest_real_snapshots_improve_2026_27_and_preserve_2025_26(
    _real_defcon_snapshots: tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame],
    _real_2026_27_backtests: tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame],
) -> None:
    h24, h25, h26 = _real_defcon_snapshots
    _, base_26_all, with_prior_26_all = _real_2026_27_backtests

    prior_24 = defcon.prior_season_defcon(h24, min_minutes=60)
    assert prior_24.is_empty()
    base_25 = defcon.backtest_defcon_count_probabilities(h25, min_minutes=60)
    with_prior_25 = defcon.backtest_defcon_count_probabilities(
        h25, min_minutes=60, prior=prior_24
    )
    assert_frame_equal(
        base_25.sort("as_of_gw", "element", "was_home", "hit"),
        with_prior_25.sort("as_of_gw", "element", "was_home", "hit"),
        check_exact=True,
    )

    max_round = h26["round"].max() if not h26.is_empty() else None
    if not isinstance(max_round, int) or max_round < FROZEN_LIVE_REGRESSION_AS_OF_GW:
        pytest.skip(
            f"2026-27 snapshot ends at GW{max_round}; "
            f"requires GW{FROZEN_LIVE_REGRESSION_AS_OF_GW}."
        )

    # Freeze the strict Brier-dominance regression window at GW1-GW15 so later
    # weekly data refreshes (GW16-GW38) cannot break CI on sampling noise.
    # Because the backtest is strictly point-in-time, filtering as_of_gw < 15
    # matches running on history filtered to round <= 15.
    base_26 = base_26_all.filter(pl.col("as_of_gw") < FROZEN_LIVE_REGRESSION_AS_OF_GW)
    with_prior_26 = with_prior_26_all.filter(
        pl.col("as_of_gw") < FROZEN_LIVE_REGRESSION_AS_OF_GW
    )

    prob_brier_prior = defcon.brier_score(with_prior_26, "prob")
    prob_brier_base = defcon.brier_score(base_26, "prob")
    count_brier_prior = defcon.brier_score(with_prior_26, "count_prob")
    count_brier_base = defcon.brier_score(base_26, "count_prob")
    ece_prior = defcon.expected_calibration_error(
        defcon.calibration_table(with_prior_26, "prob", 10)
    )

    assert prob_brier_prior < prob_brier_base, (
        f"Frozen GW1-{FROZEN_LIVE_REGRESSION_AS_OF_GW} prob Brier regressed: "
        f"prior={prob_brier_prior:.6f}, base={prob_brier_base:.6f}."
    )
    assert count_brier_prior < count_brier_base, (
        f"Frozen GW1-{FROZEN_LIVE_REGRESSION_AS_OF_GW} count_prob Brier "
        f"regressed: prior={count_brier_prior:.6f}, base={count_brier_base:.6f}."
    )
    # 10-bin ECE fluctuates across bin edges, so require well-calibrated output
    # rather than strict dominance over the less sharp baseline.
    assert ece_prior is not None
    assert 0.0 <= ece_prior < FROZEN_MAX_ECE, (
        f"Frozen GW1-{FROZEN_LIVE_REGRESSION_AS_OF_GW} 10-bin ECE out of "
        f"bounds: ece={ece_prior:.6f}."
    )


def test_live_2026_27_count_model_has_no_material_deterioration(
    _real_2026_27_backtests: tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame],
) -> None:
    """Guard live 2026-27 DefCon health without brittle strict dominance."""
    h26, base_26, with_prior_26 = _real_2026_27_backtests

    max_round = h26["round"].max() if not h26.is_empty() else None
    if not isinstance(max_round, int) or max_round < 2:
        pytest.skip(f"2026-27 snapshot has max round {max_round}; need at least GW2.")

    assert not base_26.is_empty()
    assert not with_prior_26.is_empty()

    prob_brier_base = defcon.brier_score(base_26, "prob")
    prob_brier_prior = defcon.brier_score(with_prior_26, "prob")
    count_brier_base = defcon.brier_score(base_26, "count_prob")
    count_brier_prior = defcon.brier_score(with_prior_26, "count_prob")
    ece_prior = defcon.expected_calibration_error(
        defcon.calibration_table(with_prior_26, "prob", 10)
    )

    summary = (
        f"2026-27 live GW1-{max_round}: "
        f"prob_brier={prob_brier_prior:.6f} (base={prob_brier_base:.6f}), "
        f"count_brier={count_brier_prior:.6f} (base={count_brier_base:.6f}), "
        f"ece={ece_prior}"
    )
    for label, score in (
        ("prob_brier_base", prob_brier_base),
        ("prob_brier_prior", prob_brier_prior),
        ("count_brier_base", count_brier_base),
        ("count_brier_prior", count_brier_prior),
    ):
        assert math.isfinite(score), f"Non-finite {label} ({summary})."

    assert ece_prior is not None and math.isfinite(ece_prior), (
        f"Missing or non-finite 10-bin ECE ({summary})."
    )
    assert prob_brier_prior <= prob_brier_base + LIVE_BRIER_DETERIORATION_TOLERANCE, (
        f"Live prob Brier deteriorated beyond "
        f"+{LIVE_BRIER_DETERIORATION_TOLERANCE:.3f} ({summary})."
    )
    assert count_brier_prior <= count_brier_base + LIVE_BRIER_DETERIORATION_TOLERANCE, (
        f"Live count_prob Brier deteriorated beyond "
        f"+{LIVE_BRIER_DETERIORATION_TOLERANCE:.3f} ({summary})."
    )
    assert 0.0 <= ece_prior < LIVE_MAX_ECE, (
        f"Live 10-bin ECE exceeded {LIVE_MAX_ECE:.2f} ({summary})."
    )


def _venue_history(rounds: int = 20) -> pl.DataFrame:
    """Build defenders averaging 7 counts at home and 9 away."""
    return pl.DataFrame(
        [
            {
                **_game(element, round_, hit=False),
                "was_home": (element + round_) % 2 == 0,
                "defensive_contribution": 7 if (element + round_) % 2 == 0 else 9,
                "defcon_threshold": 10,
            }
            for element in range(1, 21)
            for round_ in range(1, rounds + 1)
        ]
    )


def _multipliers(history: pl.DataFrame, as_of_gw: int) -> dict[bool, float]:
    table = defcon.venue_multipliers(history, as_of_gw)
    return dict(table.select("was_home", "multiplier").iter_rows())


def test_venue_multipliers_shrink_towards_one_and_grow_with_evidence() -> None:
    history = _venue_history()

    early, late = _multipliers(history, 1), _multipliers(history, 20)

    # Ten of 20 appearances are at home, against a mean count of 8.
    prior = defcon.VENUE_PRIOR_APPEARANCES
    assert early[True] == pytest.approx((10 * 7 / 8 + prior) / (10 + prior))
    assert late[True] < early[True] < 1.0 < early[False] < late[False]


def test_venue_multipliers_ignore_later_gameweeks() -> None:
    history = _venue_history()
    changed = history.with_columns(
        pl.when(pl.col("round") > 10)
        .then(30)
        .otherwise("defensive_contribution")
        .alias("defensive_contribution")
    )

    assert _multipliers(changed, 10) == pytest.approx(_multipliers(history, 10))
    assert _multipliers(changed, 11) != pytest.approx(_multipliers(history, 11))


def test_count_model_adjusts_only_for_known_venues() -> None:
    history = _venue_history()
    venues = pl.DataFrame({"element": [1, 2, 2], "was_home": [True, True, False]})

    neutral = defcon.defcon_count_probabilities(history, 20)
    table = defcon.defcon_count_probabilities(history, 20, venues=venues)

    probs = {(row["element"], row["was_home"]): row["prob"] for row in table.to_dicts()}
    base = dict(neutral.select("element", "prob").iter_rows())
    assert neutral["was_home"].null_count() == neutral.height
    assert probs[1, True] < base[1]
    # A player listed at both venues gets a row for each.
    assert probs[2, True] < base[2] < probs[2, False]
    # Players without a venue stay neutral.
    assert probs[3, None] == pytest.approx(base[3])


def test_count_model_is_neutral_without_archived_venues() -> None:
    history = _venue_history()
    venues = pl.DataFrame({"element": [1], "was_home": [True]})

    without = defcon.defcon_count_probabilities(
        history.drop("was_home"), 20, venues=venues
    )
    neutral = defcon.defcon_count_probabilities(history, 20)

    assert without.filter(pl.col("element") == 1)["prob"].item() == pytest.approx(
        neutral.filter(pl.col("element") == 1)["prob"].item()
    )


def test_count_backtest_scores_each_double_gameweek_venue_once() -> None:
    history = _venue_history()
    # Player 1 plays at home and away in the final gameweek.
    double = history.filter(pl.col("element") == 1, pl.col("round") == 20).with_columns(
        ~pl.col("was_home")
    )
    scored = defcon.backtest_defcon_count_probabilities(
        pl.concat([history, double]), range(19, 20)
    ).filter(pl.col("element") == 1)

    by_venue = dict(scored.select("was_home", "count_prob").iter_rows())
    assert scored.height == 2
    assert by_venue[True] < by_venue[False]


def test_replay_calibrated_defcon_matches_per_gw_live_model() -> None:
    history = _venue_history(rounds=8)
    replayed = defcon.replay_calibrated_defcon_probabilities(
        history,
        score_gameweeks=range(4, 8),
        min_minutes=60,
    )
    for gw in range(4, 8):
        venues = pl.DataFrame(
            {
                "element": [e for e in range(1, 21) for _ in (False, True)],
                "was_home": [h for _ in range(1, 21) for h in (False, True)],
            }
        )
        expected = (
            defcon.calibrated_defcon_count_probabilities(
                history,
                gw,
                min_minutes=60,
                include_binary=False,
                venues=venues,
            )
            .select("as_of_gw", "element", "was_home", "prob")
            .sort("element", "was_home")
        )
        actual = (
            replayed.filter(pl.col("as_of_gw") == gw)
            .select("as_of_gw", "element", "was_home", "prob")
            .sort("element", "was_home")
        )
        assert_frame_equal(actual, expected, check_exact=True)


def test_defcon_models_are_bit_deterministic_across_polars_threads() -> None:
    probe = """
import json
from pathlib import Path
import polars as pl
from fpl_analytics_engine import defcon

h25 = pl.read_parquet(Path("data/2025-26/enriched.parquet"))
h26 = pl.read_parquet(Path("data/2026-27/enriched.parquet"))
prior = defcon.prior_season_defcon(h25, min_minutes=60)
live = defcon.calibrated_defcon_count_probabilities(
    h26, as_of_gw=12, min_minutes=60, prior=prior
).sort("element", "was_home")
bt = defcon.backtest_defcon_count_probabilities(
    h26, range(1, 13), min_minutes=60, prior=prior
).sort("as_of_gw", "element", "was_home", "hit")
print(json.dumps({"live": live.to_dicts(), "bt": bt.to_dicts()}, sort_keys=True))
"""

    def run_probe(threads: str) -> str:
        completed = subprocess.run(
            [sys.executable, "-c", probe],
            check=True,
            capture_output=True,
            text=True,
            env={**os.environ, "POLARS_MAX_THREADS": threads},
        )
        return completed.stdout

    with ThreadPoolExecutor(max_workers=3) as pool:
        outputs = dict(
            zip(("1", "4", "8"), pool.map(run_probe, ("1", "4", "8")), strict=True)
        )
    assert outputs["1"] == outputs["4"]
    assert outputs["1"] == outputs["8"]
