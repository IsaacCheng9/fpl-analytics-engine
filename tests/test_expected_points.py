"""Tests for the point-in-time expected points model."""

import json
import math
import os
import random
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from fpl_analytics_engine import data, defcon, expected_points, form

FIXTURES = pl.DataFrame(
    {
        "event": [5, 6, 6],
        "team_h": [1, 1, 2],
        "team_a": [2, 2, 1],
    }
)


def _history(rounds: int = 5, *, xg: float = 0.5) -> pl.DataFrame:
    """Build two evenly matched clubs with one player per position each."""
    rows = []
    for round_ in range(1, rounds + 1):
        for team in (1, 2):
            for index, position in enumerate(("GK", "DEF", "MID", "FWD")):
                attacks = position in ("MID", "FWD")
                rows.append(
                    {
                        "element": team * 10 + index,
                        "code": team * 10 + index,
                        "round": round_,
                        "fixture": round_,
                        "team": team,
                        "team_h": 1,
                        "team_a": 2,
                        "was_home": team == 1,
                        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
                        "minutes": 90,
                        "total_points": index,
                        "value": 50,
                        "expected_goals": xg if attacks else 0.0,
                        "expected_assists": 0.0,
                        "expected_goal_involvements": xg if attacks else 0.0,
                        "expected_goals_conceded": 1.0,
                        "web_name": f"P{team}{index}",
                        "position": position,
                        "team_name": f"T{team}",
                        "defcon_hit": None if position == "GK" else False,
                        "defcon_threshold": 10,
                        "defensive_contribution": 5,
                        "bonus": 0,
                        "saves": 3 if position == "GK" else 0,
                    }
                )
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def _schedule(gw: int) -> pl.DataFrame:
    return expected_points.gameweek_schedule(FIXTURES, gw)


def _points(table: pl.DataFrame) -> dict[int, float]:
    return dict(table.select("element", "expected_points").iter_rows())


def test_expected_points_add_up_position_scoring_rules() -> None:
    history = _history()

    points = _points(expected_points.compute_expected_points(history, 5, _schedule(5)))

    # Both clubs post 1.0 xG in every match, so every factor is neutral.
    clean_sheet = math.exp(-1.0)
    conceded = 0.5 - (1 - math.exp(-2.0)) / 4
    assert points[10] == pytest.approx(2 + 4 * clean_sheet - conceded + 1)
    assert points[11] == pytest.approx(2 + 4 * clean_sheet - conceded)
    assert points[12] == pytest.approx(2 + 5 * 0.5 + clean_sheet)
    assert points[13] == pytest.approx(2 + 4 * 0.5)


def test_expected_points_sum_doubles_and_zero_blanks() -> None:
    history = _history()
    single = _points(expected_points.compute_expected_points(history, 5, _schedule(5)))
    double = expected_points.compute_expected_points(history, 5, _schedule(6))
    blank = expected_points.compute_expected_points(
        history, 5, _schedule(5).filter(pl.col("team") == 2)
    )

    assert _points(double)[12] == pytest.approx(2 * single[12])
    assert double["fixtures"].unique().to_list() == [2]
    assert _points(blank)[12] == 0.0
    assert _points(blank)[22] > 0.0


def test_expected_points_ignore_later_gameweeks() -> None:
    history = _history()
    changed = history.with_columns(
        pl.when(pl.col("round") > 3).then(5.0).otherwise(pl.col(column)).alias(column)
        for column in ("expected_goals", "expected_assists", "bonus", "saves")
    ).with_columns(
        pl.when(pl.col("round") > 3).then(0).otherwise("minutes").alias("minutes")
    )

    before = expected_points.compute_expected_points(history, 3, _schedule(5))
    after = expected_points.compute_expected_points(changed, 3, _schedule(5))

    assert _points(after) == pytest.approx(_points(before))


def test_expected_points_use_defcon_at_each_fixture_venue() -> None:
    history = _history()
    probabilities = pl.DataFrame(
        {
            "element": [11, 11, 11],
            "was_home": [True, False, None],
            "prob": [0.2, 0.6, 1],
        }
    )
    without = _points(expected_points.compute_expected_points(history, 5, _schedule(6)))

    points = _points(
        expected_points.compute_expected_points(
            history, 5, _schedule(6), defcon_probabilities=probabilities
        )
    )

    assert points[11] - without[11] == pytest.approx(2 * (0.2 + 0.6))
    assert points[12] == pytest.approx(without[12])


def test_expected_points_scale_with_playing_time() -> None:
    history = _history().with_columns(
        pl.when(pl.col("element") == 12).then(30).otherwise("minutes").alias("minutes")
    )

    points = _points(expected_points.compute_expected_points(history, 5, _schedule(5)))

    # A regular substitute never reaches 60 minutes, so earns one appearance
    # point and no clean sheet.
    assert points[12] == pytest.approx(1 + 5 * 0.5)


def test_expected_points_playing_time_uses_recency_blend() -> None:
    # Midfielder 12 ramps up [0, 30, 90, 90] over GW1-4.
    ramp = {1: 0, 2: 30, 3: 90, 4: 90}
    history = _history(rounds=4).with_columns(
        pl.when(pl.col("element") == 12)
        .then(pl.col("round").replace_strict(ramp))
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    )
    breakdown = (
        expected_points.compute_expected_points(
            history, 4, _schedule(5), include_breakdown=True
        )
        .filter(pl.col("element") == 12)
        .row(0, named=True)
    )
    expected_p_appear = 0.20 * 1.0 + 0.55 * 0.657 + 0.25 * 0.75
    expected_p_60 = 0.20 * 1.0 + 0.55 * 0.51 + 0.25 * 0.50
    expected_mins = 0.20 * 90.0 + 0.55 * 50.31 + 0.25 * 52.5

    assert breakdown["appearance"] == pytest.approx(expected_p_appear + expected_p_60)
    assert breakdown["clean_sheet"] == pytest.approx(math.exp(-1.0) * expected_p_60)
    # 0.5 xG per 90 * 5 goal points * expected_mins / 90 (with neutral fixture).
    # Note: element 12's xG is 0.5 across 210 minutes (3*0.5 + 0.5 = 2.0 / 210 * 90).
    est_xg90 = 2.0 / 210 * 90
    assert breakdown["goals"] == pytest.approx(5 * est_xg90 * expected_mins / 90)


def test_expected_points_follow_a_club_override() -> None:
    history = _history()
    schedule = _schedule(5).filter(pl.col("team") == 2)
    teams = pl.DataFrame({"element": [12, 13], "team": [2, None]})

    points = _points(
        expected_points.compute_expected_points(history, 5, schedule, teams=teams)
    )

    assert points[12] > 0.0
    # An unknown live club keeps the archived one, which blanks here.
    assert points[13] == 0.0


def test_expected_points_deduplicate_club_overrides() -> None:
    history = _history()
    schedule = _schedule(5).filter(pl.col("team") == 2)
    single = _points(
        expected_points.compute_expected_points(
            history, 5, schedule, teams=pl.DataFrame({"element": [12], "team": [2]})
        )
    )
    duplicated = expected_points.compute_expected_points(
        history,
        5,
        schedule,
        teams=pl.DataFrame({"element": [12, 12], "team": [1, 2]}),
    )

    assert duplicated.height == history["element"].n_unique()
    assert _points(duplicated)[12] == pytest.approx(single[12])


def test_expected_points_are_empty_without_fixtures_or_clubs() -> None:
    history = _history()

    assert expected_points.compute_expected_points(history, 5, _schedule(9)).is_empty()
    assert expected_points.compute_expected_points(
        history.drop("team"), 5, _schedule(5)
    ).is_empty()
    assert expected_points.gameweek_schedule(pl.DataFrame(), 5).is_empty()


def test_backtest_expected_points_returns_empty_for_empty_history() -> None:
    assert expected_points.backtest_expected_points(pl.DataFrame()).is_empty()
    assert expected_points.backtest_expected_points(_history().clear()).is_empty()


def test_backtest_accepts_only_pre_deadline_player_snapshots() -> None:
    history = _history(rounds=8)
    snapshot = {
        "element": [12, 13],
        "ep_next": [4.0, 3.0],
        "status": ["a", "i"],
        "chance_of_playing_next_round": [None, None],
    }
    snapshots = pl.concat(
        pl.DataFrame(
            {**snapshot, "as_of_gw": [gw] * 2, "ep_next_gw": [target] * 2},
            schema_overrides={"chance_of_playing_next_round": pl.Int64},
        )
        for gw, target in ((6, 7), (7, 9))
    )

    scored = expected_points.backtest_expected_points(
        history, player_snapshots=snapshots
    )

    assert scored["as_of_gw"].unique().sort().to_list() == [6, 7]
    valid = {
        row["element"]: row for row in scored.filter(pl.col("as_of_gw") == 6).to_dicts()
    }
    assert valid[12]["ep_next"] == 4.0
    assert valid[12]["available_expected_points"] == valid[12]["expected_points"]
    # The injured forward scores zero only in the availability-aware column.
    assert valid[13]["available_expected_points"] == 0.0
    assert valid[13]["expected_points"] > 0.0
    late = scored.filter(pl.col("as_of_gw") == 7)
    assert late["ep_next"].null_count() == late.height
    assert late["available_expected_points"].null_count() == late.height


def test_summary_scores_ranking_and_defender_attacker_pairs() -> None:
    scored = pl.DataFrame(
        {
            "as_of_gw": [6, 6, 6],
            "element": [1, 2, 3],
            "position": ["DEF", "MID", "FWD"],
            "points": [6, 2, 8],
            "good": [2.0, 1.0, 3.0],
            "tied": [1.0, 1.0, 1.0],
        }
    )

    summary = expected_points.summarise_backtest(scored, ["good", "tied"])

    assert summary["rank_correlation"][0] == pytest.approx(1.0)
    assert summary["pair_accuracy"].to_list() == [1.0, 0.5]


def test_real_snapshots_rank_points_better_than_xgi_and_ep_next() -> None:
    """Freeze the 2026-27 comparison at GW16 so refreshes cannot break it."""
    data_dir = Path("data/2026-27")
    previous = data.load_enriched(Path("data/2025-26"))
    scored = expected_points.backtest_expected_points(
        data.load_enriched(data_dir).filter(pl.col("round") <= 16),
        prior=form.prior_season_rates(previous),
        defcon_prior=defcon.prior_season_defcon(previous, min_minutes=60),
        fixture_snapshots=data.load_fixture_snapshots(data_dir),
        player_snapshots=data.load_player_snapshots(data_dir),
    ).drop_nulls("ep_next")

    summary = {
        row["signal"]: row
        for row in expected_points.summarise_backtest(
            scored, ["projected_xgi", "ep_next", "available_expected_points"]
        ).to_dicts()
    }

    assert scored["as_of_gw"].n_unique() == 10
    model = summary["available_expected_points"]
    for metric in ("rank_correlation", "top_points", "pair_accuracy"):
        assert model[metric] > summary["projected_xgi"][metric]
        assert model[metric] > summary["ep_next"][metric]


def test_expected_points_breakdown_sums_to_total_and_zeroes_blanks() -> None:
    history = _history()
    default = expected_points.compute_expected_points(history, 5, _schedule(5))
    assert default.columns == ["element", "fixtures", "expected_points"]

    with_breakdown = expected_points.compute_expected_points(
        history, 5, _schedule(5), include_breakdown=True
    )
    assert with_breakdown.columns == [
        "element",
        "fixtures",
        "expected_points",
        *expected_points.BREAKDOWN_COMPONENTS,
    ]
    rows = {row["element"]: row for row in with_breakdown.to_dicts()}
    clean_sheet = math.exp(-1.0)
    conceded = -(0.5 - (1 - math.exp(-2.0)) / 4)
    assert rows[10]["appearance"] == pytest.approx(2.0)
    assert rows[10]["clean_sheet"] == pytest.approx(4 * clean_sheet)
    assert rows[10]["conceded"] == pytest.approx(conceded)
    assert rows[10]["saves"] == pytest.approx(1.0)
    assert rows[12]["goals"] == pytest.approx(2.5)
    assert rows[12]["clean_sheet"] == pytest.approx(clean_sheet)
    assert rows[12]["conceded"] == pytest.approx(0.0)
    for row in rows.values():
        component_sum = sum(row[name] for name in expected_points.BREAKDOWN_COMPONENTS)
        assert component_sum == pytest.approx(row["expected_points"])

    blank = expected_points.compute_expected_points(
        history,
        5,
        _schedule(5).filter(pl.col("team") == 2),
        include_breakdown=True,
    )
    blank_row = blank.filter(pl.col("element") == 12).row(0, named=True)
    assert blank_row["expected_points"] == 0.0
    for name in expected_points.BREAKDOWN_COMPONENTS:
        assert blank_row[name] == 0.0

    empty = expected_points.compute_expected_points(
        history, 5, _schedule(9), include_breakdown=True
    )
    assert empty.is_empty()
    assert empty.columns == [
        "element",
        "fixtures",
        "expected_points",
        *expected_points.BREAKDOWN_COMPONENTS,
    ]


def test_horizon_schedule_spans_window_and_matches_single_gameweek() -> None:
    fixtures_data = pl.DataFrame(
        {
            "event": [4, 5, 6, 7, 8],
            "team_h": [1, 1, 2, 1, 2],
            "team_a": [2, 2, 1, 2, 1],
        }
    )

    assert_frame_equal(
        expected_points.horizon_schedule(fixtures_data, 5, 1),
        expected_points.gameweek_schedule(fixtures_data, 5),
    )
    three_gw = expected_points.horizon_schedule(fixtures_data, 5, 3)
    assert three_gw.height == 6
    assert three_gw.columns == ["team", "opponent", "was_home"]
    with pytest.raises(ValueError, match="horizon must be at least 1"):
        expected_points.horizon_schedule(fixtures_data, 5, 0)


def test_compute_expected_points_horizons_matches_individual_calls() -> None:
    history = _history()
    fixtures_data = pl.DataFrame(
        {
            "event": [6, 7, 8, 9, 10],
            "team_h": [1, 2, 1, 2, 1],
            "team_a": [2, 1, 2, 1, 2],
        }
    )

    combined = expected_points.compute_expected_points_horizons(
        history, 5, fixtures_data, start_gw=6, horizons=(1, 3, 5)
    )
    for horizon in (1, 3, 5):
        expected = expected_points.compute_expected_points(
            history,
            5,
            expected_points.horizon_schedule(fixtures_data, 6, horizon),
            include_breakdown=(horizon == 1),
        ).sort("element")
        actual = combined[horizon]
        assert actual is not None
        assert_frame_equal(actual.sort("element"), expected, check_exact=False)

    # When GW5 has no fixtures but GW6-9 do, 1-GW is None while 3/5-GW project.
    partial = expected_points.compute_expected_points_horizons(
        history, 5, fixtures_data, start_gw=5, horizons=(1, 3, 5)
    )
    assert partial[1] is None
    assert partial[3] is not None
    assert partial[5] is not None
    assert _points(partial[5])[12] > _points(partial[3])[12] > 0.0


def test_backtest_expected_points_multi_gw_horizon_and_point_in_time() -> None:
    history = _history(rounds=11)
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [6, 6],
            "ep_next_gw": [7, 7],
            "element": [12, 13],
            "ep_next": [4.0, 3.0],
            "status": ["a", "i"],
            "chance_of_playing_next_round": [None, None],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    scored_3gw = expected_points.backtest_expected_points(
        history, horizon=3, player_snapshots=snapshots
    )
    # max_gw=11, horizon=3 -> as_of_gw in range(6, 9) -> [6, 7, 8].
    assert scored_3gw["as_of_gw"].unique().sort().to_list() == [6, 7, 8]
    assert scored_3gw["ep_next"].null_count() == scored_3gw.height
    assert scored_3gw["available_expected_points"].null_count() == scored_3gw.height
    # Each player earns `index` points per round -> 3 * index over 3 GWs.
    gw6_rows = {
        row["element"]: row
        for row in scored_3gw.filter(pl.col("as_of_gw") == 6).to_dicts()
    }
    assert gw6_rows[12]["points"] == 6
    assert gw6_rows[13]["points"] == 9

    # Changing rounds after as_of_gw=6 must not alter GW6 expected_points.
    mutated = history.with_columns(
        pl.when(pl.col("round") > 6)
        .then(5.0)
        .otherwise("expected_goals")
        .alias("expected_goals")
    )
    mutated_gw6 = {
        row["element"]: row["expected_points"]
        for row in expected_points.backtest_expected_points(mutated, horizon=3)
        .filter(pl.col("as_of_gw") == 6)
        .to_dicts()
    }
    for element, row in gw6_rows.items():
        assert mutated_gw6[element] == pytest.approx(row["expected_points"])

    # Short history where max_gw - horizon < BACKTEST_FIRST_GW returns empty.
    assert expected_points.backtest_expected_points(
        _history(rounds=8), horizon=3
    ).is_empty()
    with pytest.raises(ValueError, match="horizon must be at least 1"):
        expected_points.backtest_expected_points(history, horizon=0)


def test_backtest_defcon_incremental_calibration_matches_reference_and_pit() -> None:
    rows = []
    for round_ in range(1, 11):
        team_h = 1 if round_ % 2 == 1 else 2
        team_a = 2 if team_h == 1 else 1
        for team in (1, 2):
            was_home = team == team_h
            for index, position in enumerate(("GK", "DEF", "MID", "FWD")):
                attacks = position in ("MID", "FWD")
                threshold = 10 if position == "DEF" else 12
                if position == "GK":
                    contribution = 0
                    defcon_hit: bool | None = None
                else:
                    # Vary counts across rounds, players, and venues so both
                    # hits and misses populate the calibration buckets.
                    offset = (round_ + team + index) % 5 - 2
                    venue_boost = 2 if (position == "DEF" and not was_home) else 0
                    contribution = threshold + offset + venue_boost
                    defcon_hit = contribution >= threshold
                rows.append(
                    {
                        "element": team * 10 + index,
                        "code": team * 10 + index,
                        "round": round_,
                        "fixture": round_,
                        "team": team,
                        "team_h": team_h,
                        "team_a": team_a,
                        "was_home": was_home,
                        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
                        "minutes": 90,
                        "total_points": index + (2 if defcon_hit else 0),
                        "value": 50,
                        "expected_goals": 0.4 if attacks else 0.0,
                        "expected_assists": 0.1 if attacks else 0.0,
                        "expected_goal_involvements": 0.5 if attacks else 0.0,
                        "expected_goals_conceded": 1.0,
                        "web_name": f"P{team}{index}",
                        "position": position,
                        "team_name": f"T{team}",
                        "defcon_hit": defcon_hit,
                        "defcon_threshold": None if position == "GK" else threshold,
                        "defensive_contribution": contribution,
                        "bonus": 0,
                        "saves": 3 if position == "GK" else 0,
                    }
                )
    history = pl.DataFrame(
        rows,
        schema_overrides={
            "defcon_hit": pl.Boolean,
            "defcon_threshold": pl.Int64,
        },
    )

    scored = expected_points.backtest_expected_points(history, horizon=1)
    assert scored["as_of_gw"].unique().sort().to_list() == [6, 7, 8, 9]

    played = history.select(
        pl.col("round").alias("event"), "team_h", "team_a", "fixture"
    ).unique("fixture")
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
    )

    for as_of_gw in (6, 7, 8, 9):
        schedule = expected_points.horizon_schedule(played, as_of_gw + 1, 1)
        ref_defcon = defcon.calibrated_defcon_count_probabilities(
            history.filter(pl.col("round") <= as_of_gw),
            as_of_gw,
            min_minutes=expected_points.FULL_APPEARANCE_MINUTES,
            include_binary=False,
            venues=venues,
        )
        reference = _points(
            expected_points.compute_expected_points(
                history, as_of_gw, schedule, defcon_probabilities=ref_defcon
            )
        )
        without_defcon = _points(
            expected_points.compute_expected_points(history, as_of_gw, schedule)
        )
        actual = {
            row["element"]: row["expected_points"]
            for row in scored.filter(pl.col("as_of_gw") == as_of_gw).to_dicts()
        }
        assert actual == pytest.approx(reference)
        # Outfielders should gain positive expected points from DefCon.
        assert any(
            actual[element] > without_defcon[element] + 1e-3 for element in (11, 21)
        )

    # Mutating DefCon inputs and venue flags after as_of_gw=7 must not alter
    # GW6 or GW7 projections.
    mutated = history.with_columns(
        pl.when((pl.col("round") > 7) & pl.col("defcon_hit").is_not_null())
        .then(~pl.col("defcon_hit"))
        .otherwise("defcon_hit")
        .alias("defcon_hit"),
        pl.when(pl.col("round") > 7)
        .then(25)
        .otherwise("defensive_contribution")
        .alias("defensive_contribution"),
        pl.when(pl.col("round") > 7)
        .then(~pl.col("was_home"))
        .otherwise("was_home")
        .alias("was_home"),
    )
    mutated_scored = expected_points.backtest_expected_points(mutated, horizon=1)
    for as_of_gw in (6, 7):
        before = {
            row["element"]: row["expected_points"]
            for row in scored.filter(pl.col("as_of_gw") == as_of_gw).to_dicts()
        }
        after = {
            row["element"]: row["expected_points"]
            for row in mutated_scored.filter(pl.col("as_of_gw") == as_of_gw).to_dicts()
        }
        assert after == pytest.approx(before)


def test_availability_factor_scales_doubtful_and_zeroes_unavailable() -> None:
    cases = pl.DataFrame(
        {
            "status": [
                "a",
                "a",
                "a",
                None,
                None,
                "i",
                "i",
                "s",
                "u",
                "n",
                "d",
                "d",
                "d",
                "d",
                "d",
                "d",
                "d",
                "d",
            ],
            "chance_of_playing_next_round": [
                None,
                75,
                0,
                None,
                0,
                None,
                75,
                None,
                None,
                None,
                0,
                25,
                50,
                75,
                100,
                None,
                150,
                -10,
            ],
        },
        schema={
            "status": pl.String,
            "chance_of_playing_next_round": pl.Int64,
        },
    )

    factors = cases.select(expected_points.availability_factor().alias("factor"))[
        "factor"
    ].to_list()
    assert factors == pytest.approx(
        [
            1.0,
            1.0,
            0.0,
            1.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.0,
            0.25,
            0.5,
            0.75,
            1.0,
            0.5,
            1.0,
            0.0,
        ]
    )

    # All-null chance column still defaults doubtful players to 0.5.
    all_null_chance = pl.DataFrame(
        {"status": ["d", "a"], "chance_of_playing_next_round": [None, None]}
    )
    assert all_null_chance.select(
        expected_points.availability_factor().alias("factor")
    )["factor"].to_list() == pytest.approx([0.5, 1.0])


def test_backtest_available_expected_points_scales_doubtful_snapshots() -> None:
    history = _history(rounds=8)
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [6, 6, 6, 6, 6],
            "ep_next_gw": [7, 7, 7, 7, 7],
            "element": [10, 11, 12, 13, 22],
            "ep_next": [4.0, 3.0, 5.0, 4.5, 4.0],
            "status": ["a", "i", "d", "d", "d"],
            "chance_of_playing_next_round": [100, None, 75, 25, None],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    scored = expected_points.backtest_expected_points(
        history, player_snapshots=snapshots
    )
    gw6 = {
        row["element"]: row for row in scored.filter(pl.col("as_of_gw") == 6).to_dicts()
    }
    assert gw6[10]["available_expected_points"] == pytest.approx(
        gw6[10]["expected_points"]
    )
    assert gw6[11]["available_expected_points"] == 0.0
    assert gw6[12]["available_expected_points"] == pytest.approx(
        0.75 * gw6[12]["expected_points"]
    )
    assert gw6[13]["available_expected_points"] == pytest.approx(
        0.25 * gw6[13]["expected_points"]
    )
    assert gw6[22]["available_expected_points"] == pytest.approx(
        0.5 * gw6[22]["expected_points"]
    )
    # Missing snapshot row stays null in available_expected_points.
    assert gw6[23]["available_expected_points"] is None


def test_compute_expected_points_horizons_is_bit_deterministic() -> None:
    # Use varying non-dyadic fractional per-round xG/xA so floating-point
    # summation order would diverge without deterministic row sorting.
    history = (
        _history(rounds=8)
        .with_columns(
            (
                pl.when(pl.col("position").is_in(["MID", "FWD"]))
                .then(
                    0.1
                    + 0.07 * pl.col("round")
                    + 0.03 * pl.col("team")
                    + 0.01 * (pl.col("element") % 10)
                )
                .otherwise(0.03 * pl.col("round") / 10)
            ).alias("expected_goals"),
            (
                pl.when(pl.col("position") != "GK")
                .then(
                    0.05
                    + 0.03 * pl.col("round")
                    + 0.02 * (pl.col("element") % 10)
                    + 0.01 * pl.col("team")
                )
                .otherwise(0.0)
            ).alias("expected_assists"),
            (0.7 + 0.13 * pl.col("round") + 0.07 * pl.col("team")).alias(
                "expected_goals_conceded"
            ),
        )
        .with_columns(
            (pl.col("expected_goals") + pl.col("expected_assists")).alias(
                "expected_goal_involvements"
            )
        )
    )
    fixtures_data = pl.DataFrame(
        {
            "event": [9, 9, 10, 11, 12, 13],
            "team_h": [1, 2, 1, 2, 1, 2],
            "team_a": [2, 1, 2, 1, 2, 1],
        }
    )
    baseline = expected_points.compute_expected_points_horizons(
        history, 8, fixtures_data, 9, (1, 3, 5), breakdown_horizons=(1,)
    )
    for seed in range(5):
        shuffled_history = history.sample(fraction=1.0, shuffle=True, seed=seed)
        shuffled_fixtures = fixtures_data.sample(
            fraction=1.0, shuffle=True, seed=seed + 100
        )
        recomputed = expected_points.compute_expected_points_horizons(
            shuffled_history,
            8,
            shuffled_fixtures,
            9,
            (1, 3, 5),
            breakdown_horizons=(1,),
        )
        for horizon in (1, 3, 5):
            base_frame = baseline[horizon]
            cur_frame = recomputed[horizon]
            assert base_frame is not None
            assert cur_frame is not None
            assert_frame_equal(
                base_frame.sort("element"),
                cur_frame.sort("element"),
                check_exact=True,
            )


def test_committed_2026_27_expected_points_horizons_is_bit_deterministic() -> None:
    """Verify cold recomputations and shuffled real 2026-27 inputs match bit-for-bit."""
    data_dir = Path("data/2026-27")
    history = data.load_enriched(data_dir).filter(pl.col("round") <= 12)
    previous = data.load_enriched(Path("data/2025-26"))
    fixtures_data = data.load_fixtures(data_dir)
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
    )

    def run_cold(
        hist: pl.DataFrame, prev: pl.DataFrame, fix: pl.DataFrame
    ) -> dict[int, pl.DataFrame | None]:
        prior = form.prior_season_rates(prev)
        defcon_prior = defcon.prior_season_defcon(
            prev, min_minutes=expected_points.FULL_APPEARANCE_MINUTES
        )
        defcon_probs = defcon.calibrated_defcon_count_probabilities(
            hist,
            12,
            min_minutes=expected_points.FULL_APPEARANCE_MINUTES,
            prior=defcon_prior,
            include_binary=False,
            venues=venues,
        )
        return expected_points.compute_expected_points_horizons(
            hist,
            12,
            fix,
            13,
            (1, 3, 5),
            breakdown_horizons=(1,),
            prior=prior,
            defcon_probabilities=defcon_probs,
        )

    baseline = run_cold(history, previous, fixtures_data)
    for seed in range(3):
        shuffled_hist = history.sample(fraction=1.0, shuffle=True, seed=seed)
        shuffled_prev = previous.sample(fraction=1.0, shuffle=True, seed=seed + 50)
        shuffled_fix = fixtures_data.sample(fraction=1.0, shuffle=True, seed=seed + 100)
        recomputed = run_cold(shuffled_hist, shuffled_prev, shuffled_fix)
        for horizon in (1, 3, 5):
            base_frame = baseline[horizon]
            cur_frame = recomputed[horizon]
            assert base_frame is not None
            assert cur_frame is not None
            assert_frame_equal(
                base_frame.sort("element"),
                cur_frame.sort("element"),
                check_exact=True,
            )


def test_committed_2026_27_expected_points_horizons_matches_across_polars_threads() -> (
    None
):
    """Verify xPts horizons match bit-for-bit across Polars thread counts."""
    probe = """
import json
from pathlib import Path
import polars as pl
from fpl_analytics_engine import data, defcon, expected_points, form

data_dir = Path("data/2026-27")
history = data.load_enriched(data_dir).filter(pl.col("round") <= 12)
previous = data.load_enriched(Path("data/2025-26"))
fixtures_data = data.load_fixtures(data_dir)
venues = (
    history.select("element")
    .unique()
    .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
)
prior = form.prior_season_rates(previous)
defcon_prior = defcon.prior_season_defcon(
    previous, min_minutes=expected_points.FULL_APPEARANCE_MINUTES
)
defcon_probs = defcon.calibrated_defcon_count_probabilities(
    history,
    12,
    min_minutes=expected_points.FULL_APPEARANCE_MINUTES,
    prior=defcon_prior,
    include_binary=False,
    venues=venues,
)
horizons = expected_points.compute_expected_points_horizons(
    history,
    12,
    fixtures_data,
    13,
    (1, 3, 5),
    breakdown_horizons=(1,),
    prior=prior,
    defcon_probabilities=defcon_probs,
)
payload = {
    str(h): horizons[h].sort("element").to_dicts()
    for h in (1, 3, 5)
    if horizons[h] is not None
}
print(json.dumps(payload, sort_keys=True))
"""

    def run_probe(threads: str) -> dict[str, list[dict[str, object]]]:
        env = {**os.environ, "POLARS_MAX_THREADS": threads}
        completed = subprocess.run(
            [sys.executable, "-c", probe],
            check=True,
            capture_output=True,
            text=True,
            env=env,
        )
        return json.loads(completed.stdout)

    threads_values = ("1", "2", "4", "8")
    with ThreadPoolExecutor(max_workers=len(threads_values)) as pool:
        results = dict(
            zip(threads_values, pool.map(run_probe, threads_values), strict=True)
        )

    for threads in threads_values[1:]:
        assert results["1"] == results[threads]


def test_filter_injured_absences_rules_and_point_in_time() -> None:
    # Element 12 has 0-minute games across GW2-6 testing each rule:
    # GW2: pre-deadline 'i' -> dropped.
    # GW3: tactical benching (pre-deadline 'a') -> preserved.
    # GW4: multiple pre-deadline snapshots ('i' at GW2 then 'a' at GW3) -> preserved.
    # GW5: multiple pre-deadline snapshots ('a' at GW3 then 's' at GW4) -> dropped.
    # GW6: post-deadline snapshot (as_of_gw=6, ep_next_gw=6, status='i') -> preserved.
    # Element 13 plays 90 mins in GW2 despite pre-deadline 'i' -> preserved.
    history = _history(rounds=7).with_columns(
        pl.when((pl.col("element") == 12) & pl.col("round").is_in([2, 3, 4, 5, 6]))
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [1, 2, 2, 3, 3, 4, 6, 1, 6],
            "ep_next_gw": [2, 3, 4, 4, 5, 5, 6, 2, 7],
            "element": [12, 12, 12, 12, 12, 12, 12, 13, 12],
            "status": ["i", "a", "i", "a", "a", "s", "i", "i", "i"],
            "chance_of_playing_next_round": [0, 100, 0, 100, 100, 0, 0, 0, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    filtered = expected_points.filter_injured_absences(history, snapshots, as_of_gw=6)

    p12_rounds = filtered.filter(pl.col("element") == 12)["round"].sort().to_list()
    assert p12_rounds == [1, 3, 4, 6]
    p13_rounds = filtered.filter(pl.col("element") == 13)["round"].sort().to_list()
    assert p13_rounds == [1, 2, 3, 4, 5, 6]

    # At as_of_gw=4, GW5+ snapshots and matches are completely invisible.
    at_gw4 = expected_points.filter_injured_absences(history, snapshots, as_of_gw=4)
    assert at_gw4.filter(pl.col("element") == 12)["round"].sort().to_list() == [
        1,
        3,
        4,
    ]


def test_filter_injured_absences_preserves_null_minutes_rows() -> None:
    history = _history(rounds=4).with_columns(
        pl.when((pl.col("element") == 12) & (pl.col("round") == 3))
        .then(None)
        .when((pl.col("element") == 12) & (pl.col("round") == 4))
        .then(0)
        .otherwise(pl.col("minutes"))
        .cast(pl.Int64)
        .alias("minutes")
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [2, 3],
            "ep_next_gw": [3, 4],
            "element": [12, 12],
            "status": ["i", "i"],
            "chance_of_playing_next_round": [0, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    filtered = expected_points.filter_injured_absences(history, snapshots, as_of_gw=4)

    # GW3 has null minutes (unknown) and stays; GW4 has 0 minutes and drops.
    assert filtered.filter(pl.col("element") == 12)["round"].sort().to_list() == [
        1,
        2,
        3,
    ]


def test_playing_time_injury_filter_falls_back_when_all_rows_filtered() -> None:
    # Element 12: starts GW1-3, injured 0-min GW4.
    # Element 13: injured 0-min in ALL matches GW1-4.
    history = _history(rounds=4).with_columns(
        pl.when((pl.col("element") == 12) & (pl.col("round") == 4))
        .then(0)
        .when(pl.col("element") == 13)
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [3, 0, 1, 2, 3],
            "ep_next_gw": [4, 1, 2, 3, 4],
            "element": [12, 13, 13, 13, 13],
            "status": ["i", "i", "i", "i", "i"],
            "chance_of_playing_next_round": [0, 0, 0, 0, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    unfiltered = expected_points._playing_time(history, as_of_gw=4)
    filtered = expected_points._playing_time(
        history, as_of_gw=4, player_snapshots=snapshots
    )
    unfiltered_by_el = {row["element"]: row for row in unfiltered.to_dicts()}
    filtered_by_el = {row["element"]: row for row in filtered.to_dicts()}

    # Returning starter 12 recovers full 90-min starter projection.
    assert filtered_by_el[12]["projected_minutes"] == pytest.approx(90.0)
    assert filtered_by_el[12]["p_appear"] == pytest.approx(1.0)
    assert filtered_by_el[12]["p_60"] == pytest.approx(1.0)
    assert (
        filtered_by_el[12]["projected_minutes"]
        > unfiltered_by_el[12]["projected_minutes"]
    )
    # All-filtered element 13 falls back cleanly to unfiltered zeros.
    assert filtered_by_el[13]["projected_minutes"] == pytest.approx(0.0)
    assert filtered_by_el[13]["p_appear"] == pytest.approx(0.0)
    assert filtered_by_el[13]["p_60"] == pytest.approx(0.0)


def test_backtest_applies_injury_filter_only_to_available_expected_points() -> None:
    # Elements 12 and 13 start GW1-5 (450 mins) then miss GW6 injured (0 mins).
    # Before GW7 (as_of_gw=6), element 12 recovers ('a') while 13 stays out ('i').
    history = _history(rounds=7).with_columns(
        pl.when(pl.col("element").is_in([12, 13]) & (pl.col("round") == 6))
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [5, 5, 6, 6],
            "ep_next_gw": [6, 6, 7, 7],
            "element": [12, 13, 12, 13],
            "ep_next": [0.0, 0.0, 5.0, 0.0],
            "status": ["i", "i", "a", "i"],
            "chance_of_playing_next_round": [0, 0, 100, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    without_snaps = expected_points.backtest_expected_points(history)
    with_snaps = expected_points.backtest_expected_points(
        history, player_snapshots=snapshots
    )
    raw_without = {
        row["element"]: row["expected_points"]
        for row in without_snaps.filter(pl.col("as_of_gw") == 6).to_dicts()
    }
    gw6 = {
        row["element"]: row
        for row in with_snaps.filter(pl.col("as_of_gw") == 6).to_dicts()
    }

    # Raw expected_points is never altered by injury filtering.
    for element in (12, 13):
        assert gw6[element]["expected_points"] == pytest.approx(raw_without[element])
    # Returning starter 12 jumps above raw expected_points in availability mode.
    assert gw6[12]["available_expected_points"] > gw6[12]["expected_points"]
    # Still-injured 13 is zeroed in availability mode.
    assert gw6[13]["available_expected_points"] == 0.0


def _brute_force_pair_accuracy(scored: pl.DataFrame, signal: str) -> float | None:
    """Reference Cartesian pair_accuracy for verifying the Fenwick sweep."""
    ranked = scored.select(
        "as_of_gw", "position", "points", pl.col(signal).alias("signal")
    )
    defenders = ranked.filter(pl.col("position") == "DEF")
    attackers = ranked.filter(pl.col("position").is_in(["MID", "FWD"]))
    order = (pl.col("signal") - pl.col("signal_other")).sign() * (
        pl.col("points") - pl.col("points_other")
    ).sign()
    return (
        defenders.join(attackers, on="as_of_gw", suffix="_other")
        .filter(pl.col("points") != pl.col("points_other"))
        .select(((order + 1) / 2).mean())
        .item()
    )


def test_fenwick_pair_accuracy_handles_ties_empty_and_single_position_gws() -> None:
    # Empty frame -> empty summary.
    assert expected_points.summarise_backtest(pl.DataFrame(), ["s"]).is_empty()

    # Single-position GW (only DEF) and equal-points GW -> pair_accuracy is None.
    degenerate = pl.DataFrame(
        {
            "as_of_gw": [1, 1, 2, 2],
            "element": [1, 2, 3, 4],
            "position": ["DEF", "DEF", "DEF", "FWD"],
            "points": [5, 2, 4, 4],
            "s": [1.0, 2.0, 3.0, 1.0],
        }
    )
    summary_deg = expected_points.summarise_backtest(degenerate, ["s"])
    assert summary_deg["pair_accuracy"][0] is None

    # Randomized multi-GW stress test with negative points, heavy point ties,
    # heavy signal ties, GK noise rows, and single-position GWs.
    rng = random.Random(42)
    rows = []
    positions = ["GK", "DEF", "MID", "FWD"]
    for gw in range(1, 11):
        gw_positions = (
            ["DEF"] if gw == 5 else (["MID", "FWD"] if gw == 6 else positions)
        )
        for el in range(1, 45):
            rows.append(
                {
                    "as_of_gw": gw,
                    "element": el,
                    "position": rng.choice(gw_positions),
                    "points": rng.randint(-2, 12),
                    "s": rng.choice([0.0, 1.0, 1.5, 2.0, 2.0, 3.5, 5.0]),
                }
            )
    frame = pl.DataFrame(rows)
    actual = expected_points.summarise_backtest(frame, ["s"])["pair_accuracy"][0]
    expected = _brute_force_pair_accuracy(frame, "s")
    assert actual is not None and expected is not None
    assert actual == pytest.approx(expected, rel=0.0, abs=1e-15)


def test_backtest_expected_points_matches_single_gw_reference_across_seasons() -> None:
    """Spot-check vectorised backtest against single-GW calls on real seasons."""
    data_root = Path("data")
    prev_map = {
        "2023-24": "2022-23",
        "2024-25": "2023-24",
        "2025-26": "2024-25",
        "2026-27": "2025-26",
    }
    for season, prev_season in prev_map.items():
        history = data.load_enriched(data_root / season)
        previous = data.load_enriched(data_root / prev_season)
        prior = form.prior_season_rates(previous)
        defcon_prior = defcon.prior_season_defcon(
            previous, min_minutes=expected_points.FULL_APPEARANCE_MINUTES
        )
        fs = data.load_fixture_snapshots(data_root / season)
        ps = data.load_player_snapshots(data_root / season)

        scored = expected_points.backtest_expected_points(
            history,
            horizon=1,
            prior=prior,
            defcon_prior=defcon_prior,
            fixture_snapshots=None if fs.is_empty() else fs,
            player_snapshots=None if ps.is_empty() else ps,
        )
        assert not scored.is_empty()

        # Verify summary metrics and spot-check GW10 against per-GW reference.
        full = scored.drop_nulls(["expected_points", "projected_xgi", "est_xgi90"])
        summary = expected_points.summarise_backtest(
            full, ["expected_points", "projected_xgi"]
        )
        for sig in ("expected_points", "projected_xgi"):
            actual_pa = summary.filter(pl.col("signal") == sig)["pair_accuracy"][0]
            ref_pa = _brute_force_pair_accuracy(full, sig)
            assert actual_pa == pytest.approx(ref_pa, rel=0.0, abs=1e-15)

        sample_gw = 10
        played = history.select(
            pl.col("round").alias("event"), "team_h", "team_a", "fixture"
        ).unique("fixture")
        effective = (
            played
            if fs.is_empty()
            else expected_points.fixtures.fixtures_as_of(played, fs, sample_gw)
        )
        schedule = expected_points.horizon_schedule(effective, sample_gw + 1, 1)
        defcon_probs = None
        if history["defcon_hit"].count() > 0:
            venues = (
                history.select("element")
                .unique()
                .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
            )
            defcon_probs = defcon.calibrated_defcon_count_probabilities(
                history.filter(pl.col("round") <= sample_gw),
                sample_gw,
                min_minutes=expected_points.FULL_APPEARANCE_MINUTES,
                prior=defcon_prior,
                include_binary=False,
                venues=venues,
            )
        ref = _points(
            expected_points.compute_expected_points(
                history.filter(pl.col("round") <= sample_gw),
                sample_gw,
                schedule,
                prior=prior,
                defcon_probabilities=defcon_probs,
            )
        )
        actual_gw = {
            row["element"]: row["expected_points"]
            for row in scored.filter(pl.col("as_of_gw") == sample_gw).to_dicts()
        }
        assert actual_gw
        for element, val in actual_gw.items():
            assert val == pytest.approx(ref[element], rel=1e-12, abs=1e-12)


def test_backtest_expected_points_is_bit_deterministic_across_polars_threads() -> None:
    """Verify full backtest and summary match bit-for-bit across thread counts."""
    probe = """
import json
from pathlib import Path
from fpl_analytics_engine import data, defcon, expected_points, form

data_root = Path("data")
h25 = data.load_enriched(data_root / "2025-26")
h26 = data.load_enriched(data_root / "2026-27")
prior = form.prior_season_rates(h25)
defcon_prior = defcon.prior_season_defcon(h25, min_minutes=60)
fs = data.load_fixture_snapshots(data_root / "2026-27")
ps = data.load_player_snapshots(data_root / "2026-27")
scored = expected_points.backtest_expected_points(
    h26,
    horizon=1,
    prior=prior,
    defcon_prior=defcon_prior,
    fixture_snapshots=None if fs.is_empty() else fs,
    player_snapshots=None if ps.is_empty() else ps,
).sort("as_of_gw", "element")
full = scored.drop_nulls(["expected_points", "projected_xgi", "est_xgi90"])
summary = expected_points.summarise_backtest(
    full, ["expected_points", "projected_xgi", "est_xgi90"]
)
payload = {"scored": scored.to_dicts(), "summary": summary.to_dicts()}
print(json.dumps(payload, sort_keys=True))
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

    threads_values = ("1", "2", "4", "8")
    with ThreadPoolExecutor(max_workers=len(threads_values)) as pool:
        outputs = dict(
            zip(threads_values, pool.map(run_probe, threads_values), strict=True)
        )
    for threads in threads_values[1:]:
        assert outputs["1"] == outputs[threads]


def test_backtest_expected_points_retains_player_with_null_minutes_covered_row() -> (
    None
):
    """Verify null minutes on a covered row does not drop players from backtest."""
    history = _history(rounds=8).with_columns(
        pl.when((pl.col("element") == 12) & (pl.col("round") == 6))
        .then(None)
        .otherwise(pl.col("minutes"))
        .cast(pl.Int64)
        .alias("minutes")
    )

    scored = expected_points.backtest_expected_points(history, horizon=1)
    played = history.select(
        pl.col("round").alias("event"), "team_h", "team_a", "fixture"
    ).unique("fixture")
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
    )

    for as_of_gw in (6, 7):
        row = scored.filter(
            (pl.col("as_of_gw") == as_of_gw) & (pl.col("element") == 12)
        ).to_dicts()
        assert len(row) == 1

        pit = history.filter(pl.col("round") <= as_of_gw)
        schedule = expected_points.horizon_schedule(played, as_of_gw + 1, 1)
        defcon_probs = defcon.calibrated_defcon_count_probabilities(
            pit,
            as_of_gw,
            min_minutes=expected_points.FULL_APPEARANCE_MINUTES,
            include_binary=False,
            venues=venues,
        )
        ref_xpts = (
            expected_points.compute_expected_points(
                pit,
                as_of_gw,
                schedule,
                defcon_probabilities=defcon_probs,
            )
            .filter(pl.col("element") == 12)
            .to_dicts()[0]
        )
        ref_form = (
            form.compute_form_table(pit, as_of_gw)
            .filter(pl.col("element") == 12)
            .to_dicts()[0]
        )
        assert row[0]["expected_points"] == pytest.approx(
            ref_xpts["expected_points"], rel=1e-12, abs=1e-12
        )
        assert row[0]["est_xgi90"] == pytest.approx(
            ref_form["est_xgi90"], rel=1e-12, abs=1e-12
        )
        assert row[0]["projected_xgi"] == pytest.approx(
            ref_form["projected_xgi"], rel=1e-12, abs=1e-12
        )


def test_fenwick_pair_accuracy_handles_float_points_and_non_finite_signals() -> None:
    """Verify float points are not truncated and inf/NaN signals are excluded."""
    ranked = pl.DataFrame(
        {
            "as_of_gw": [1, 1, 1, 1],
            "position": ["DEF", "FWD", "DEF", "MID"],
            "points": [1.2, 1.8, 5.0, 2.0],
            "signal": [1.0, 2.0, float("inf"), float("nan")],
        }
    )
    # Only the finite (DEF 1.2, signal 1.0) vs (FWD 1.8, signal 2.0) pair counts;
    # truncating points to int would collapse 1.2 and 1.8 into a tie and yield None.
    assert expected_points._defender_attacker_pair_accuracy(ranked) == pytest.approx(
        1.0
    )
