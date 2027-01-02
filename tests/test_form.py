"""Tests for point-in-time form computation and back-testing."""

import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import polars as pl
import pytest
from polars.testing import assert_frame_equal

from fpl_analytics_engine import data, form


def _game(
    element: int,
    round_: int,
    *,
    minutes: int = 90,
    xg: float = 0.0,
    xa: float = 0.0,
    xgi: float = 0.0,
    goals: int = 0,
    assists: int = 0,
    points: int = 0,
    defcon_hit: bool | None = False,
    position: str = "MID",
    value: int = 50,
    starts: int = 1,
    code: int | None = None,
) -> dict:
    """Build one enriched per-gameweek history row for tests."""
    return {
        "element": element,
        "code": element * 100 if code is None else code,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": minutes,
        "total_points": points,
        "value": value,
        "starts": starts,
        "goals_scored": goals,
        "assists": assists,
        "expected_goals": xg,
        "expected_assists": xa,
        "expected_goal_involvements": xgi,
        "expected_goals_conceded": 0.0,
        "web_name": f"P{element}",
        "position": position,
        "team_name": "T",
        "defcon_hit": defcon_hit,
    }


def _frame(rows: list[dict]) -> pl.DataFrame:
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def _player_row(history: pl.DataFrame, as_of_gw: int, window: int, element: int):
    table = form.compute_form_table(history, as_of_gw, window)
    return table.filter(pl.col("element") == element).to_dicts()[0]


def test_form_table_is_point_in_time() -> None:
    # Low early form (GW1-3), hot recent form (GW4-6).
    rows = [_game(1, r, xgi=0.1) for r in (1, 2, 3)]
    rows += [_game(1, r, xgi=0.9) for r in (4, 5, 6)]
    history = _frame(rows)

    at_gw4 = _player_row(history, as_of_gw=4, window=3, element=1)
    # Window = GW2-4; season-to-date = GW1-4. GW5-6 must be invisible.
    assert at_gw4["window_xgi90"] == pytest.approx(1.1 / 270 * 90)
    assert at_gw4["season_xgi90"] == pytest.approx(0.30)
    assert at_gw4["delta_xgi90"] == pytest.approx(1.1 / 270 * 90 - 0.30)

    at_gw6 = _player_row(history, as_of_gw=6, window=3, element=1)
    # With the later data visible the baseline and delta both change.
    assert at_gw6["season_xgi90"] == pytest.approx(0.50)
    assert at_gw6["delta_xgi90"] == pytest.approx(0.40)


def test_actual_goals_and_assists_compare_with_expected_point_in_time() -> None:
    rows = [
        _game(1, 1, goals=2, assists=0, xg=1.0, xa=0.1),
        _game(1, 2, goals=0, assists=1, xg=0.5, xa=0.2),
        _game(1, 3, goals=1, assists=0, xg=0.3, xa=0.3),
        # GW4 must stay invisible when evaluating as of GW3.
        _game(1, 4, goals=3, assists=2, xg=1.5, xa=0.4),
    ]
    row = _player_row(_frame(rows), as_of_gw=3, window=2, element=1)
    # Window = GW2-3: 1 goal from 0.8 xG, 1 assist from 0.5 xA across 180 mins.
    assert row["window_goals"] == 1
    assert row["window_assists"] == 1
    assert row["window_goals_minus_xg"] == pytest.approx(0.2)
    assert row["window_assists_minus_xa"] == pytest.approx(0.5)
    assert row["window_goals90"] == pytest.approx(0.5)
    assert row["window_assists90"] == pytest.approx(0.5)
    assert row["window_goals_minus_xg90"] == pytest.approx(0.1)
    assert row["window_assists_minus_xa90"] == pytest.approx(0.25)
    # Season to date = GW1-3: 3 goals from 1.8 xG, 1 assist from 0.6 xA across 270 mins.
    assert row["season_goals"] == 3
    assert row["season_assists"] == 1
    assert row["season_goals_minus_xg"] == pytest.approx(1.2)
    assert row["season_assists_minus_xa"] == pytest.approx(0.4)
    assert row["season_goals90"] == pytest.approx(1.0)
    assert row["season_assists90"] == pytest.approx(1 / 3)
    assert row["season_goals_minus_xg90"] == pytest.approx(0.4)
    assert row["season_assists_minus_xa90"] == pytest.approx(0.4 / 3)


def test_actual_overperformance_deltas_null_without_expected_stats() -> None:
    # The partial expected-stat season hides xG/xA before the coverage GW, so
    # the over/underperformance deltas must be null while the true counts show.
    rows = [_game(1, r, goals=1, assists=1, xg=0.5, xa=0.2, xgi=0.7) for r in (14, 15)]
    history = _frame(rows).with_columns(pl.lit("2022-23").alias("season"))
    row = _player_row(history, as_of_gw=15, window=2, element=1)
    assert row["window_goals"] == 2
    assert row["season_goals"] == 2
    assert row["window_goals90"] == pytest.approx(1.0)
    assert row["season_goals90"] == pytest.approx(1.0)
    assert row["window_xg90"] is None
    assert row["window_goals_minus_xg"] is None
    assert row["season_goals_minus_xg"] is None
    assert row["window_assists_minus_xa"] is None
    assert row["season_assists_minus_xa"] is None
    assert row["window_goals_minus_xg90"] is None
    assert row["season_goals_minus_xg90"] is None
    assert row["window_assists_minus_xa90"] is None
    assert row["season_assists_minus_xa90"] is None


def test_actual_stats_null_when_goal_columns_missing() -> None:
    rows = [_game(1, r, goals=1, assists=1) for r in (1, 2)]
    history = _frame(rows).drop("goals_scored", "assists")
    row = _player_row(history, as_of_gw=2, window=2, element=1)
    for field in (
        "window_goals",
        "window_assists",
        "season_goals",
        "season_assists",
        "window_goals_minus_xg",
        "season_goals_minus_xg",
        "window_assists_minus_xa",
        "season_assists_minus_xa",
        "window_goals90",
        "window_assists90",
        "season_goals90",
        "season_assists90",
        "window_goals_minus_xg90",
        "season_goals_minus_xg90",
        "window_assists_minus_xa90",
        "season_assists_minus_xa90",
    ):
        assert row[field] is None


def test_actual_stats_null_when_goal_columns_all_null() -> None:
    rows = [_game(1, r, xg=0.5, xa=0.2) for r in (1, 2)]
    history = _frame(rows).with_columns(
        pl.lit(None, dtype=pl.Int64).alias("goals_scored"),
        pl.lit(None, dtype=pl.Int64).alias("assists"),
    )
    row = _player_row(history, as_of_gw=2, window=2, element=1)
    for field in (
        "window_goals",
        "window_assists",
        "season_goals",
        "season_assists",
        "window_goals_minus_xg",
        "season_goals_minus_xg",
        "window_assists_minus_xa",
        "season_assists_minus_xa",
        "window_goals90",
        "window_assists90",
        "season_goals90",
        "season_assists90",
        "window_goals_minus_xg90",
        "season_goals_minus_xg90",
        "window_assists_minus_xa90",
        "season_assists_minus_xa90",
    ):
        assert row[field] is None


def test_actual_stats_gate_is_point_in_time_and_per_column() -> None:
    rows = [
        _game(1, 1, goals=0, assists=1, xg=0.4, xa=0.2),
        _game(1, 2, goals=0, assists=0, xg=0.3, xa=0.3),
        # Goals only become non-null after as_of_gw=2; future rows must not
        # flip the GW2 all-null goals prefix to 0s.
        _game(1, 3, goals=2, assists=1, xg=0.8, xa=0.4),
    ]
    history = _frame(rows).with_columns(
        pl.when(pl.col("round") <= 2)
        .then(None)
        .otherwise(pl.col("goals_scored"))
        .cast(pl.Int64)
        .alias("goals_scored")
    )
    at_gw2 = _player_row(history, as_of_gw=2, window=2, element=1)
    assert at_gw2["window_goals"] is None
    assert at_gw2["season_goals"] is None
    assert at_gw2["window_goals90"] is None
    assert at_gw2["season_goals90"] is None
    assert at_gw2["window_goals_minus_xg"] is None
    assert at_gw2["season_goals_minus_xg"] is None
    assert at_gw2["window_goals_minus_xg90"] is None
    assert at_gw2["season_goals_minus_xg90"] is None
    assert at_gw2["window_assists"] == 1
    assert at_gw2["season_assists"] == 1
    assert at_gw2["window_assists90"] == pytest.approx(0.5)
    assert at_gw2["season_assists90"] == pytest.approx(0.5)
    assert at_gw2["window_assists_minus_xa"] == pytest.approx(0.5)
    assert at_gw2["season_assists_minus_xa"] == pytest.approx(0.5)
    assert at_gw2["window_assists_minus_xa90"] == pytest.approx(0.25)
    assert at_gw2["season_assists_minus_xa90"] == pytest.approx(0.25)

    at_gw3 = _player_row(history, as_of_gw=3, window=2, element=1)
    assert at_gw3["window_goals"] == 2
    assert at_gw3["season_goals"] == 2
    assert at_gw3["window_goals90"] == pytest.approx(1.0)
    assert at_gw3["season_goals90"] == pytest.approx(2 / 3)
    assert at_gw3["window_goals_minus_xg"] == pytest.approx(0.9)
    assert at_gw3["season_goals_minus_xg"] == pytest.approx(0.5)
    assert at_gw3["window_goals_minus_xg90"] == pytest.approx(0.45)
    assert at_gw3["season_goals_minus_xg90"] == pytest.approx(0.5 / 3)


def test_actual_deltas_isolate_expected_stat_observed_rows() -> None:
    # Mix pre-coverage 2022-23 rounds and null expected-stat rows with
    # observed rows across both window (GW17-18) and season (GW15-18).
    rows = [
        _game(1, 15, goals=2, assists=1, xg=0.9, xa=0.7),
        _game(1, 16, goals=1, assists=2, xg=0.4, xa=0.5),
        {
            **_game(1, 17, goals=3, assists=1, xg=0.0, xa=0.25),
            "expected_goals": None,
        },
        {
            **_game(1, 18, goals=1, assists=2, xg=0.6, xa=0.0),
            "expected_assists": None,
        },
    ]
    history = _frame(rows).with_columns(pl.lit("2022-23").alias("season"))
    row = _player_row(history, as_of_gw=18, window=2, element=1)

    # Raw counts and per-90 rates sum across every match in the period.
    assert row["window_goals"] == 4
    assert row["season_goals"] == 7
    assert row["window_assists"] == 3
    assert row["season_assists"] == 6
    assert row["window_goals90"] == pytest.approx(2.0)
    assert row["season_goals90"] == pytest.approx(7 / 4)
    assert row["window_assists90"] == pytest.approx(1.5)
    assert row["season_assists90"] == pytest.approx(1.5)

    # Deltas (totals and per-90) use only matches with observed expected stats.
    assert row["window_goals_minus_xg"] == pytest.approx(1 - 0.6)
    assert row["season_goals_minus_xg"] == pytest.approx((1 + 1) - (0.4 + 0.6))
    assert row["window_assists_minus_xa"] == pytest.approx(1 - 0.25)
    assert row["season_assists_minus_xa"] == pytest.approx((2 + 1) - (0.5 + 0.25))
    assert row["window_goals_minus_xg90"] == pytest.approx(1 - 0.6)
    assert row["season_goals_minus_xg90"] == pytest.approx(((1 + 1) - (0.4 + 0.6)) / 2)
    assert row["window_assists_minus_xa90"] == pytest.approx(1 - 0.25)
    assert row["season_assists_minus_xa90"] == pytest.approx(
        ((2 + 1) - (0.5 + 0.25)) / 2
    )

    # Zero-minute player yields null per-90 rates while keeping zero totals.
    zero_min_rows = [
        _game(2, r, minutes=0, goals=0, assists=0, xg=0.0, xa=0.0) for r in (1, 2)
    ]
    zero_row = _player_row(_frame(zero_min_rows), as_of_gw=2, window=2, element=2)
    assert zero_row["window_goals"] == 0
    assert zero_row["window_goals_minus_xg"] == pytest.approx(0.0)
    for field in (
        "window_goals90",
        "season_goals90",
        "window_assists90",
        "season_assists90",
        "window_goals_minus_xg90",
        "season_goals_minus_xg90",
        "window_assists_minus_xa90",
        "season_assists_minus_xa90",
    ):
        assert zero_row[field] is None


@pytest.mark.parametrize("season", ["2022-23", "2023-24", "2026-27"])
def test_expected_rates_use_covered_minutes_without_changing_actual_totals(
    season: str,
) -> None:
    history = _frame(
        [
            _game(1, 15, xg=0.0, xa=0.0, xgi=0.0, points=2),
            _game(1, 16, xg=0.4, xa=0.2, xgi=0.6, points=5),
            _game(1, 17, xg=0.6, xa=0.4, xgi=1.0, points=7),
            _game(1, 18, xg=100.0, xa=100.0, xgi=200.0),
        ]
    ).with_columns(
        pl.lit(season).alias("season"),
        pl.col("expected_goals").alias("expected_goals_conceded"),
    )
    row = _player_row(history, 17, 3, 1)
    denominator = 2 if season == "2022-23" else 3
    for period in ("window", "season"):
        for metric, total in (("xg", 1.0), ("xa", 0.6), ("xgi", 1.6), ("xgc", 1.0)):
            assert row[f"{period}_{metric}90"] == pytest.approx(total / denominator)
        assert row[f"{period}_minutes"] == 270
        assert row[f"{period}_points"] == 14
    assert row["window_games"] == 3
    assert row["window_start_rate"] == 1.0
    assert row["season_points_per_million"] == pytest.approx(14 / 5)
    assert row["window_xgi90_per_million"] == pytest.approx(1.6 / denominator / 5)


def test_precoverage_form_has_unknown_rates_and_no_delta_to_filter() -> None:
    history = _frame(
        [_game(1, gw, xg=5, xa=5, xgi=10) for gw in (14, 15)]
    ).with_columns(pl.lit("2022-23").alias("season"))
    table = form.compute_form_table(history, 15, 2)
    row = table.row(0, named=True)
    for period in ("window", "season"):
        for metric in ("xg", "xa", "xgi", "xgc"):
            assert row[f"{period}_{metric}90"] is None
    for metric in ("xg", "xa", "xgi"):
        assert row[f"delta_{metric}90"] is None
        assert row[f"window_{metric}90_per_million"] is None
    assert row["projected_xgi"] is None
    assert form.flag_players(table, min_delta_xgi90=0.0).is_empty()


def test_covered_window_delta_uses_only_covered_season_baseline() -> None:
    history = _frame(
        [_game(1, 15, xgi=100), _game(1, 16, xgi=0.2), _game(1, 17, xgi=0.8)]
    ).with_columns(pl.lit("2022-23").alias("season"))
    row = _player_row(history, 17, 1, 1)
    assert row["window_xgi90"] == pytest.approx(0.8)
    assert row["season_xgi90"] == pytest.approx(0.5)
    assert row["delta_xgi90"] == pytest.approx(0.3)


def test_missing_stats_use_separate_observed_minutes() -> None:
    history = _frame(
        [_game(1, 1, xg=0.4, xa=0.2, xgi=0.6), _game(1, 2, xg=0.8, xa=0.3, xgi=1.1)]
    ).with_columns(
        pl.when(pl.col("round") == 1)
        .then(None)
        .otherwise(pl.col("expected_goals"))
        .alias("expected_goals"),
        pl.lit(None, dtype=pl.Float64).alias("expected_goals_conceded"),
    )
    row = _player_row(history, 2, 2, 1)
    for period in ("window", "season"):
        assert row[f"{period}_xg90"] == pytest.approx(0.8)
        assert row[f"{period}_xa90"] == pytest.approx(0.25)
        assert row[f"{period}_xgi90"] == pytest.approx(0.85)
        assert row[f"{period}_xgc90"] is None
    assert row["window_minutes"] == 180


@pytest.mark.parametrize("rounds", [(26, 27, 28, 29, 30, 30), (26, 28, 29)])
def test_form_window_uses_gameweeks_including_doubles_and_blanks(rounds) -> None:
    rows = [_game(1, 25, xgi=10.0)]
    rows += [
        _game(1, gw, xg=0.4, xa=0.2, xgi=0.6, points=5, defcon_hit=True)
        for gw in rounds
    ]
    rows += [_game(1, 31, xgi=100.0)]
    row = _player_row(_frame(rows), as_of_gw=30, window=5, element=1)

    assert row["window_games"] == len(rounds)
    assert row["window_minutes"] == 90 * len(rounds)
    assert row["window_points"] == 5 * len(rounds)
    assert row["window_xg90"] == pytest.approx(0.4)
    assert row["window_xa90"] == pytest.approx(0.2)
    assert row["window_xgi90"] == pytest.approx(0.6)
    assert row["window_defcon_hit_rate"] == 1.0
    assert row["window_start_rate"] == 1.0
    assert row["season_xgi90"] == pytest.approx(
        (10.0 + 0.6 * len(rounds)) / (len(rounds) + 1)
    )
    assert row["delta_xgi90"] == pytest.approx(0.6 - row["season_xgi90"])


def test_form_window_does_not_backfill_an_entirely_blank_window() -> None:
    row = _player_row(_frame([_game(1, 25, xgi=1.0)]), 30, 5, 1)

    assert row["window_games"] == 0
    assert row["window_minutes"] == 0
    assert row["window_xgi90"] is None
    assert row["delta_xgi90"] is None
    assert row["window_defcon_hit_rate"] is None
    assert row["window_start_rate"] is None
    assert row["season_xgi90"] == 1.0


def test_form_table_reports_value_and_start_rate() -> None:
    # Started three of four window games; price closes at 6.0m.
    rows = [_game(1, r, xg=0.4, xa=0.2, xgi=0.6, points=6, value=60) for r in (1, 2, 3)]
    rows += [
        _game(
            1,
            4,
            xg=0.4,
            xa=0.2,
            xgi=0.6,
            points=6,
            value=60,
            minutes=20,
            starts=0,
        )
    ]
    row = _player_row(_frame(rows), as_of_gw=4, window=4, element=1)

    assert row["window_xg90_per_million"] == pytest.approx(row["window_xg90"] / 6.0)
    assert row["window_xa90_per_million"] == pytest.approx(row["window_xa90"] / 6.0)
    assert row["window_xgi90_per_million"] == pytest.approx(row["window_xgi90"] / 6.0)
    assert row["season_points_per_million"] == pytest.approx(24 / 6.0)
    assert row["window_start_rate"] == pytest.approx(0.75)
    # Four appearances (90, 90, 90, 20) average 72.5 minutes each.
    assert row["window_mins_per_appearance"] == pytest.approx(72.5)


def test_window_mins_per_appearance_excludes_blank_games() -> None:
    rows = [
        _game(1, 1, minutes=90),
        _game(1, 2, minutes=0, starts=0),
        _game(1, 3, minutes=30, starts=0),
    ]
    row = _player_row(_frame(rows), as_of_gw=3, window=3, element=1)
    # The 0-minute game is not an appearance, so the mean is (90 + 30) / 2.
    assert row["window_mins_per_appearance"] == pytest.approx(60.0)


def test_form_table_null_start_rate_without_starts_column() -> None:
    # Older canonical snapshots lack per-gameweek starts; rate must be null.
    history = _frame([_game(1, 1, xgi=0.5)]).drop("starts")
    row = _player_row(history, as_of_gw=1, window=3, element=1)
    assert row["window_start_rate"] is None


def test_flag_players_ranks_and_filters() -> None:
    # P1 improves (positive delta); P2 declines (negative delta).
    rows = [_game(1, r, xgi=0.1) for r in (1, 2)]
    rows += [_game(1, r, xgi=0.9) for r in (3, 4)]
    rows += [_game(2, r, xgi=0.9) for r in (1, 2)]
    rows += [_game(2, r, xgi=0.1) for r in (3, 4)]
    table = form.compute_form_table(_frame(rows), as_of_gw=4, window=2)

    flagged = form.flag_players(table, min_delta_xgi90=0.0)

    elements = flagged["element"].to_list()
    assert 1 in elements  # improving player is flagged
    assert 2 not in elements  # declining player has a negative delta


def test_flag_players_ranks_by_projection_then_estimate_then_element() -> None:
    table = pl.DataFrame(
        {
            "element": [3, 1, 2, 4],
            "position": ["MID"] * 4,
            "window_minutes": [270] * 4,
            "delta_xgi90": [0.5, 0.0, 0.0, -0.1],
            "projected_xgi": [0.2, 0.2, 0.2, 0.4],
            "est_xgi90": [0.2, 0.5, 0.5, None],
        }
    )

    flagged = form.flag_players(table, min_window_minutes=0, min_delta_xgi90=-1.0)

    # The largest delta does not lead: the delta is descriptive only.
    assert flagged["element"].to_list() == [4, 1, 2, 3]


def test_prior_season_rates_use_covered_minutes_per_metric() -> None:
    history = _frame(
        [
            _game(1, 1, xgi=0.6, xg=0.3),
            _game(1, 2, xgi=0.0, minutes=0),
            # A missing xA leaves the other metrics' minutes intact.
            {**_game(1, 3, xgi=0.3, xg=0.3), "expected_assists": None},
        ]
    ).with_columns(pl.lit("2025-26").alias("season"))

    rates = form.prior_season_rates(history).to_dicts()

    assert rates == [
        {
            "code": 100,
            "prior_xg90": pytest.approx(0.3),
            "prior_xa90": pytest.approx(0.0),
            "prior_xgi90": pytest.approx(0.45),
            "prior_xg_minutes": 180,
            "prior_xa_minutes": 90,
            "prior_xgi_minutes": 180,
        }
    ]


def test_prior_season_rates_skip_minutes_before_2022_23_coverage() -> None:
    history = _frame([_game(1, 10, xgi=0.9), _game(1, 20, xgi=0.3)]).with_columns(
        pl.lit("2022-23").alias("season")
    )

    row = form.prior_season_rates(history).to_dicts()[0]

    # Only GW16 onwards counts, so the gate sees 90 minutes, not 180.
    assert row["prior_xgi90"] == pytest.approx(0.3)
    assert row["prior_xgi_minutes"] == 90


def test_estimated_rate_shrinks_towards_last_season_with_enough_minutes() -> None:
    history = _frame(
        [_game(1, r, xgi=0.9) for r in (1, 2)]
        + [_game(2, r, xgi=0.9) for r in (1, 2)]
        + [_game(3, r, xgi=0.9) for r in (1, 2)]
    )
    prior = pl.DataFrame(
        {
            "code": [100, 200],
            "prior_xg90": [0.0, 0.0],
            "prior_xa90": [0.0, 0.0],
            "prior_xgi90": [0.3, 0.3],
            "prior_xg_minutes": [900, 899],
            "prior_xa_minutes": [900, 899],
            "prior_xgi_minutes": [900, 899],
        }
    )

    table = form.compute_form_table(history, as_of_gw=2, window=1, prior=prior)
    rows = {row["element"]: row for row in table.to_dicts()}

    # 1.8 season xGI plus 900 minutes at 0.3 per 90, over 180 + 900 minutes.
    assert rows[1]["est_xgi90"] == pytest.approx((1.8 + 3.0) / 1080 * 90)
    # One minute short of the gate, or no prior at all, keeps the season rate.
    assert rows[2]["est_xgi90"] == pytest.approx(0.9)
    assert rows[3]["est_xgi90"] == pytest.approx(0.9)
    assert "code" not in table.columns


def test_estimated_rate_weighs_only_minutes_with_the_stat() -> None:
    history = _frame(
        [_game(1, 1, xgi=0.9), {**_game(1, 2), "expected_goal_involvements": None}]
    )
    prior = pl.DataFrame(
        {
            "code": [100],
            **{f"prior_{m}90": [0.3] for m in ("xg", "xa", "xgi")},
            **{f"prior_{m}_minutes": [900] for m in ("xg", "xa", "xgi")},
        }
    )

    row = form.compute_form_table(history, 2, 2, prior).to_dicts()[0]

    # The season rate and its shrinkage weight both use the 90 covered minutes,
    # while projected minutes still count both games.
    assert row["est_xgi90"] == pytest.approx((0.9 + 3.0) / 990 * 90)
    assert row["projected_minutes"] == pytest.approx(90.0)


def test_estimated_rate_equals_season_rate_without_prior() -> None:
    table = form.compute_form_table(_frame([_game(1, 1, xgi=0.45)]), 1, 1)

    assert table["est_xgi90"].to_list() == table["season_xgi90"].to_list()


def test_projection_uses_season_anchored_recency_blend() -> None:
    rows = [_game(1, r, minutes=0) for r in (1, 2)]
    rows += [_game(1, r, minutes=90, xgi=0.6) for r in (3, 4)]
    table = form.compute_form_table(_frame(rows), as_of_gw=4, window=2)
    row = table.to_dicts()[0]

    # Minutes [0, 0, 90, 90]: last=90, EWMA(0.3)=45.9, season=45.0.
    expected_minutes = 0.20 * 90.0 + 0.55 * 45.9 + 0.25 * 45.0
    assert row["window_mpg"] == pytest.approx(90.0)
    assert row["season_mpg"] == pytest.approx(45.0)
    assert row["projected_minutes"] == pytest.approx(expected_minutes)
    assert row["projected_xgi"] == pytest.approx(0.6 * expected_minutes / 90)


def test_projection_window_never_exceeds_matches_played() -> None:
    table = form.compute_form_table(_frame([_game(1, 1, minutes=60)]), 1, 5)

    assert table["projected_minutes"].to_list() == [pytest.approx(60.0)]


def test_projection_averages_a_mid_season_signing_over_their_own_matches() -> None:
    # P1 joins in GW3 and starts both games; P2 was benched in GW1-2.
    rows = [_game(1, r) for r in (3, 4)]
    rows += [_game(2, r, minutes=0) for r in (1, 2)] + [_game(2, r) for r in (3, 4)]
    table = form.compute_form_table(_frame(rows), as_of_gw=4, window=3)
    rows_by_element = {row["element"]: row for row in table.to_dicts()}

    assert rows_by_element[1]["projected_minutes"] == pytest.approx(90.0)
    # Minutes [0, 0, 90, 90]: last=90, EWMA(0.3)=45.9, season=45.0.
    assert rows_by_element[2]["projected_minutes"] == pytest.approx(
        0.20 * 90.0 + 0.55 * 45.9 + 0.25 * 45.0
    )


def test_projection_averages_double_gameweek_minutes_per_match() -> None:
    # P1 starts every match; P2 is unused in the second GW3 fixture.
    second_leg = {"kickoff_time": "2025-08-04T15:00:00Z"}
    rows = [_game(element, r, xgi=0.6) for element in (1, 2) for r in (1, 2, 3)]
    rows += [
        {**_game(1, 3, xgi=0.6), **second_leg},
        {**_game(2, 3, minutes=0), **second_leg},
    ]
    table = form.compute_form_table(_frame(rows), as_of_gw=3, window=2)
    rows_by_element = {row["element"]: row for row in table.to_dicts()}

    assert rows_by_element[1]["projected_minutes"] == pytest.approx(90.0)
    assert rows_by_element[1]["projected_xgi"] == pytest.approx(0.6)
    # Minutes [90, 90, 90, 0]: last=0, EWMA(0.3)=63.0, season=67.5.
    assert rows_by_element[2]["projected_minutes"] == pytest.approx(
        0.20 * 0.0 + 0.55 * 63.0 + 0.25 * 67.5
    )


def test_playing_time_blend_math_bounds_and_dgw_ordering() -> None:
    # P1: single match (N == 1 -> blend equals the single observation).
    # P2: mixed minutes [0, 30, 90, 90] including a blank recent window.
    # P3: DGW in GW2 ordered by kickoff_time and fixture tie-breaker.
    rows = [
        {**_game(1, 1, minutes=45), "fixture": 1},
        {**_game(2, 1, minutes=0), "fixture": 10},
        {**_game(2, 2, minutes=30), "fixture": 20},
        {**_game(2, 3, minutes=90), "fixture": 30},
        {**_game(2, 4, minutes=90), "fixture": 40},
        # Later GW5 row must be excluded at as_of_gw=4.
        {**_game(2, 5, minutes=0), "fixture": 50},
        {**_game(3, 1, minutes=90), "fixture": 100},
        {
            **_game(3, 2, minutes=0),
            "kickoff_time": "2025-08-02T20:00:00Z",
            "fixture": 202,
        },
        {
            **_game(3, 2, minutes=90),
            "kickoff_time": "2025-08-02T15:00:00Z",
            "fixture": 201,
        },
    ]
    blend = form.compute_playing_time_blend(_frame(rows), as_of_gw=4)
    by_el = {row["element"]: row for row in blend.to_dicts()}

    assert by_el[1]["projected_minutes"] == pytest.approx(45.0)
    assert by_el[1]["p_appear"] == pytest.approx(1.0)
    assert by_el[1]["p_60"] == pytest.approx(0.0)

    # P2 minutes [0, 30, 90, 90]: e1=0, e2=9, e3=33.3, e4=50.31; mean=52.5.
    assert by_el[2]["projected_minutes"] == pytest.approx(
        0.20 * 90.0 + 0.55 * 50.31 + 0.25 * 52.5
    )
    # P2 appear [0, 1, 1, 1]: e1=0, e2=0.3, e3=0.51, e4=0.657; mean=0.75.
    assert by_el[2]["p_appear"] == pytest.approx(
        0.20 * 1.0 + 0.55 * 0.657 + 0.25 * 0.75
    )
    # P2 60+ [0, 0, 1, 1]: e1=0, e2=0, e3=0.3, e4=0.51; mean=0.50.
    assert by_el[2]["p_60"] == pytest.approx(0.20 * 1.0 + 0.55 * 0.51 + 0.25 * 0.50)

    # P3 chronological order is [90, 90, 0]: e3=63.0, mean=60.0, last=0.
    assert by_el[3]["projected_minutes"] == pytest.approx(
        0.20 * 0.0 + 0.55 * 63.0 + 0.25 * 60.0
    )
    for row in by_el.values():
        assert 0.0 <= row["projected_minutes"] <= 90.0
        assert 0.0 <= row["p_60"] <= row["p_appear"] <= 1.0

    # Blank recent window at as_of_gw=10 still matches as_of_gw=4 for P1 and P3.
    at_gw10 = form.compute_playing_time_blend(
        _frame(rows).filter(pl.col("round") <= 4), as_of_gw=10
    )
    assert_frame_equal(blend.sort("element"), at_gw10.sort("element"), check_exact=True)


def test_playing_time_blend_is_bit_deterministic_across_shuffles_and_threads() -> None:
    rows = []
    for element in range(1, 25):
        for round_ in range(1, 9):
            minutes = (element * 17 + round_ * 23) % 91
            rows.append(
                {
                    **_game(element, round_, minutes=minutes),
                    "fixture": round_ * 100 + element,
                }
            )
            if round_ == 5:
                rows.append(
                    {
                        **_game(element, round_, minutes=(minutes + 35) % 91),
                        "kickoff_time": "2025-08-05T20:00:00Z",
                        "fixture": round_ * 100 + 50 + element,
                    }
                )
    history = _frame(rows)
    baseline = form.compute_playing_time_blend(history, as_of_gw=8)
    for seed in range(5):
        shuffled = history.sample(fraction=1.0, shuffle=True, seed=seed)
        recomputed = form.compute_playing_time_blend(shuffled, as_of_gw=8)
        assert_frame_equal(
            baseline.sort("element"), recomputed.sort("element"), check_exact=True
        )

    probe = """
import json
from pathlib import Path
import polars as pl
from fpl_analytics_engine import data, form

history = data.load_enriched(Path("data/2026-27")).filter(pl.col("round") <= 12)
blend = form.compute_playing_time_blend(history, as_of_gw=12).sort("element")
print(json.dumps(blend.to_dicts(), sort_keys=True))
"""

    def run_probe(threads: str) -> list[dict[str, object]]:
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
        outputs = dict(
            zip(threads_values, pool.map(run_probe, threads_values), strict=True)
        )
    for threads in threads_values[1:]:
        assert outputs["1"] == outputs[threads]


@pytest.mark.parametrize("window", [1, 2])
def test_projection_ignores_blank_gameweeks(window: int) -> None:
    # P1's club blanks in GW3, so a one-gameweek window holds no matches.
    rows = [_game(1, r) for r in (1, 2)] + [_game(2, r) for r in (1, 2, 3)]
    row = _player_row(_frame(rows), as_of_gw=3, window=window, element=1)

    assert row["window_games"] == window - 1
    assert row["projected_minutes"] == pytest.approx(90.0)


def _validation_season() -> pl.DataFrame:
    rows = []
    for round_ in range(1, 11):
        # P1 steady; P2 is dropped after GW8; P3 is a keeper and excluded.
        rows.append(_game(1, round_, xgi=0.5, points=5))
        rows.append(_game(2, round_, xgi=0.2, points=2, minutes=90 * (round_ <= 8)))
        rows.append(_game(3, round_, position="GK"))
    # P4 stops appearing after GW8, so later completed GWs count as zero.
    rows += [_game(4, round_, xgi=0.3, points=3) for round_ in range(1, 9)]
    return _frame(rows)


def test_backtest_form_signals_scores_complete_horizons_only() -> None:
    scored = form.backtest_form_signals(_validation_season(), window=5, horizon=2)

    # GW5 is skipped because its window covers the whole season so far.
    assert sorted(scored["as_of_gw"].unique().to_list()) == [6, 7, 8]
    assert set(scored["element"].to_list()) == {1, 2, 4}
    p4_after_gw8 = scored.filter(pl.col("element") == 4, pl.col("as_of_gw") == 8)
    assert p4_after_gw8["future_mpg"].to_list() == [0.0]
    assert p4_after_gw8["future_points"].to_list() == [0]
    # The comparison projection swaps projected minutes for season minutes.
    assert scored["projected_xgi_season_minutes"].to_list() == pytest.approx(
        (scored["est_xgi90"] * scored["season_mpg"] / 90).to_list()
    )


def test_backtest_scores_future_minutes_per_club_match() -> None:
    # The club blanks in GW7 and doubles in GW9, so a two-gameweek horizon
    # holds one match after GW6 and three after GW8. P1 starts every match and
    # P2 is unused in the second GW9 fixture.
    second_leg = {"kickoff_time": "2025-08-09T20:00:00Z"}
    rounds = (1, 2, 3, 4, 5, 6, 8, 9, 10)
    rows = [_game(element, r, xgi=0.5) for element in (1, 2) for r in rounds]
    rows += [
        {**_game(1, 9, xgi=0.5), **second_leg},
        {**_game(2, 9, minutes=0), **second_leg},
    ]
    # Another club plays in GW7, so the gameweek is completed.
    rows += [{**_game(3, r), "team_name": "U"} for r in range(1, 11)]

    scored = form.backtest_form_signals(_frame(rows), window=5, horizon=2)
    future_mpg = {
        (row["as_of_gw"], row["element"]): row["future_mpg"]
        for row in scored.to_dicts()
    }

    assert future_mpg[6, 1] == pytest.approx(90.0)
    assert future_mpg[8, 1] == pytest.approx(90.0)
    assert future_mpg[8, 2] == pytest.approx(60.0)
    # Every forecast is exact for an ever-present player.
    ever_present = form.summarise_form_validation(scored.filter(pl.col("element") == 1))
    assert [row["mean_absolute_error"] for row in ever_present["minutes_forecast"]] == [
        pytest.approx(0.0)
    ] * 3


def test_backtest_separates_blanking_clubs_from_dropped_players() -> None:
    # In GW7, P1's club blanks, P2 has left the game, and P3 plays on.
    rows = [_game(1, r, xgi=0.5) for r in (1, 2, 3, 4, 5, 6, 8)]
    rows += [{**_game(2, r), "team_name": "U"} for r in range(1, 7)]
    rows += [{**_game(3, r), "team_name": "U"} for r in range(1, 9)]

    scored = form.backtest_form_signals(_frame(rows), window=5, horizon=1)
    after_gw6 = scored.filter(pl.col("as_of_gw") == 6).sort("element")

    assert after_gw6["future_mpg"].to_list() == [None, 0.0, 90.0]
    # Only P2 misses, by 90 minutes, and the blanking P1 is not scored.
    forecasts = form.summarise_form_validation(after_gw6)["minutes_forecast"]
    assert [row["mean_absolute_error"] for row in forecasts] == [
        pytest.approx(45.0)
    ] * 3


def test_minutes_persistence_ignores_players_without_an_outcome() -> None:
    scored = _scored_slate([(1, 0.5, 0.5, 1.0, 4), (2, 0.4, 0.4, 0.0, 0)]).with_columns(
        pl.Series("window_mpg", [90.0, 90.0]),
        pl.Series("season_mpg", [60.0, 0.0]),
        pl.Series("future_mpg", [75.0, None]),
    )

    summary = form.summarise_form_validation(scored)

    # P1 keeps 15 of a 30-minute swing; P2's club blanked.
    assert summary["minutes_persistence"] == pytest.approx(0.5)


def test_summarise_form_validation_scores_each_signal() -> None:
    scored = form.backtest_form_signals(_validation_season(), window=5, horizon=2)

    summary = form.summarise_form_validation(scored, top_k=1)

    assert summary["n_predictions"] == scored.height
    assert summary["n_gameweeks"] == 3
    assert [row["signal"] for row in summary["signals"]] == list(
        form.VALIDATION_SIGNALS
    )
    projected = summary["signals"][0]
    # P1 has the highest projection in every slate and scores 10 points each.
    assert projected["top_future_points"] == pytest.approx(10.0)
    assert projected["top_future_xgi"] == pytest.approx(1.0)


def _scored_slate(
    rows: list[tuple[int, float, float | None, float, int]],
) -> pl.DataFrame:
    """Build one backtest slate of (element, signal, window, xGI, points)."""
    return pl.DataFrame(
        [
            {
                "as_of_gw": 6,
                "element": element,
                **{name: value for name in form.VALIDATION_SIGNALS},
                # The window signals are null without window minutes.
                "window_xgi90": window,
                "delta_xgi90": None if window is None else 0.0,
                "window_minutes": 0 if window is None else 450,
                "projected_minutes": 90.0,
                "window_mpg": 90.0,
                "season_mpg": 90.0,
                "future_xgi": future_xgi,
                "future_xgi_minutes": 360.0,
                "future_mpg": 90.0,
                "future_points": points,
            }
            for element, value, window, future_xgi, points in rows
        ]
    )


def test_summarise_form_validation_compares_signals_on_one_population() -> None:
    scored = _scored_slate(
        [
            # Listed out of element order to check that ties break on element.
            (2, 0.5, 0.5, 0.4, 8),
            (1, 0.5, 0.5, 1.0, 4),
            (3, 0.1, 0.1, 0.2, 1),
            # The best projection has no window rate, so no signal scores it.
            (4, 0.9, None, 0.0, 20),
        ]
    )

    summary = form.summarise_form_validation(scored, top_k=1)
    projected = summary["signals"][0]

    # The count describes the players every signal ranked.
    assert summary["n_predictions"] == 3
    assert projected["top_future_points"] == 4
    # Average ranks (2.5, 2.5, 1) against (3, 2, 1) give 1.5 / sqrt(1.5 * 2).
    assert projected["mean_rank_correlation"] == pytest.approx(1.5 / 3**0.5)


def test_summarise_form_validation_scores_each_minutes_forecast() -> None:
    scored = _scored_slate(
        [(1, 0.5, 0.5, 1.0, 4), (2, 0.4, None, 0.0, 0)]
    ).with_columns(
        # P1 has returned to the side; P2 has dropped out of it.
        pl.Series("projected_minutes", [72.0, 18.0]),
        pl.Series("window_mpg", [90.0, 0.0]),
        pl.Series("season_mpg", [30.0, 60.0]),
        pl.Series("future_mpg", [90.0, 0.0]),
    )

    forecasts = form.summarise_form_validation(scored)["minutes_forecast"]

    # Both players miss by 60 on season minutes and 18 on the recency blend,
    # and the player without window minutes still counts.
    assert forecasts == [
        {"forecast": "season_mpg", "mean_absolute_error": pytest.approx(60.0)},
        {"forecast": "projected_minutes", "mean_absolute_error": pytest.approx(18.0)},
        {"forecast": "window_mpg", "mean_absolute_error": pytest.approx(0.0)},
    ]


def test_slate_slope_weights_players_and_resamples_slates() -> None:
    frame = pl.DataFrame(
        {
            "as_of_gw": [1, 1, 2, 3, 3],
            "swing": [1.0, -1.0, 2.0, 0.0, 0.0],
            "change": [0.6, -0.2, 0.4, 1.0, -1.0],
            "weight": [2.0, 1.0, 1.0, 1.0, 1.0],
        }
    )

    slope, low, high = form._slate_slope(
        frame, change=pl.col("change"), swing=pl.col("swing"), weight=pl.col("weight")
    )

    # Slate 1 gives 1.4 / 3 and slate 2 gives 0.8 / 4; slate 3 has no swing.
    assert slope == pytest.approx(2.2 / 7)
    assert (low, high) == (pytest.approx(0.8 / 4), pytest.approx(1.4 / 3))


def test_slate_slope_needs_two_slates_with_a_swing_for_an_interval() -> None:
    frame = pl.DataFrame(
        {"as_of_gw": [1, 2, 2], "swing": [1.0, 0.0, 0.0], "change": [0.5, 1.0, 2.0]}
    )
    args = {"change": pl.col("change"), "weight": pl.lit(1.0)}

    assert form._slate_slope(frame, swing=pl.col("swing"), **args) == (
        pytest.approx(0.5),
        None,
        None,
    )
    assert form._slate_slope(frame, swing=pl.lit(0.0), **args) == (None, None, None)
    assert form._slate_slope(frame.clear(), swing=pl.col("swing"), **args) == (
        None,
        None,
        None,
    )


def test_slate_slope_point_estimate_invariant_and_widens_for_autocorrelation() -> None:
    # Build 32 slates with positive lag 1-3 autocorrelation (8-slate regimes of
    # +0.8 and -0.2 give lag 1-3 correlations 0.75, 0.50, 0.25, mean +0.3).
    changes = ([0.8] * 8 + [-0.2] * 8) * 2
    frame = pl.DataFrame(
        {
            "as_of_gw": list(range(1, len(changes) + 1)),
            "swing": [1.0] * len(changes),
            "change": changes,
            "weight": [1.0] * len(changes),
        }
    )
    args = {
        "change": pl.col("change"),
        "swing": pl.col("swing"),
        "weight": pl.col("weight"),
    }

    results = {
        block_size: form._slate_slope(frame, block_size=block_size, **args)
        for block_size in (1, 2, 4, 6)
    }
    for slope, low, high in results.values():
        assert slope is not None and low is not None and high is not None
        assert slope == pytest.approx(0.3)
        assert low < slope < high

    # Moving-block resampling preserves 4-GW regime runs, widening the CI vs i.i.d.
    _, low_iid, high_iid = results[1]
    _, low_mbb, high_mbb = results[4]
    assert low_iid is not None and high_iid is not None
    assert low_mbb is not None and high_mbb is not None
    assert (high_mbb - low_mbb) > (high_iid - low_iid) * 1.4

    # Row order must not matter because slates are sorted by as_of_gw.
    assert form._slate_slope(frame.reverse(), block_size=4, **args) == results[4]


@pytest.mark.parametrize(
    ("as_of_gws", "block_size"),
    [
        ([1, 2], 4),
        ([1, 2, 3], 4),
        ([1, 2, 3, 4], 4),
        ([1, 2, 3], 10),
        ([1, 2, 5, 6, 10, 11, 15, 16], 4),
    ],
)
def test_slate_slope_handles_short_series_and_gameweek_gaps(
    as_of_gws: list[int], block_size: int
) -> None:
    changes = [0.1 * (index + 1) for index in range(len(as_of_gws))]
    frame = pl.DataFrame(
        {
            "as_of_gw": as_of_gws,
            "swing": [1.0] * len(as_of_gws),
            "change": changes,
            "weight": [1.0] * len(as_of_gws),
        }
    )
    args = {
        "change": pl.col("change"),
        "swing": pl.col("swing"),
        "weight": pl.col("weight"),
    }

    first = form._slate_slope(frame, block_size=block_size, **args)
    second = form._slate_slope(frame, block_size=block_size, **args)

    assert first == second
    slope, low, high = first
    assert slope is not None and low is not None and high is not None
    assert slope == pytest.approx(sum(changes) / len(changes))
    assert low < high
    assert low <= slope <= high


@pytest.mark.parametrize("block_size", [0, -1, -5])
def test_slate_slope_and_summary_reject_non_positive_block_size(
    block_size: int,
) -> None:
    frame = pl.DataFrame(
        {"as_of_gw": [1, 2], "swing": [1.0, 1.0], "change": [0.2, 0.4]}
    )
    with pytest.raises(ValueError, match="block_size"):
        form._slate_slope(
            frame,
            change=pl.col("change"),
            swing=pl.col("swing"),
            weight=pl.lit(1.0),
            block_size=block_size,
        )
    with pytest.raises(ValueError, match="block_size"):
        form._slate_slope(
            frame.clear(),
            change=pl.col("change"),
            swing=pl.col("swing"),
            weight=pl.lit(1.0),
            block_size=block_size,
        )
    with pytest.raises(ValueError, match="block_size"):
        form.summarise_form_validation(pl.DataFrame(), block_size=block_size)


def test_summarise_form_validation_forwards_block_size() -> None:
    changes = ([0.8] * 8 + [-0.2] * 8) * 2
    scored = pl.DataFrame(
        [
            {
                "as_of_gw": gw,
                "element": 1,
                **{name: 0.5 for name in form.VALIDATION_SIGNALS},
                "season_xgi90": 0.5,
                "delta_xgi90": 1.0,
                "window_minutes": 450,
                "projected_minutes": 75.0,
                "window_mpg": 90.0,
                "season_mpg": 60.0,
                "future_xgi": (0.5 + change) * 4.0,
                "future_xgi_minutes": 360.0,
                "future_mpg": 75.0,
                "future_points": 20,
            }
            for gw, change in enumerate(changes, start=6)
        ]
    )

    iid = form.summarise_form_validation(scored, top_k=1, block_size=1)
    mbb = form.summarise_form_validation(scored, top_k=1, block_size=4)

    assert iid["swing_persistence"] == pytest.approx(mbb["swing_persistence"])
    assert iid["minutes_persistence"] == pytest.approx(mbb["minutes_persistence"])
    assert (mbb["swing_persistence_high"] - mbb["swing_persistence_low"]) > (
        iid["swing_persistence_high"] - iid["swing_persistence_low"]
    ) * 1.4


def test_summarise_form_validation_handles_no_predictions() -> None:
    summary = form.summarise_form_validation(pl.DataFrame())

    assert summary["n_predictions"] == 0
    assert summary["minutes_forecast"] == []
    assert summary["signals"] == []


def test_flag_defcon_breaks_hit_rate_ties_by_window_defcon_then_element() -> None:
    table = pl.DataFrame(
        {
            "element": [3, 1, 2],
            "position": ["DEF"] * 3,
            "window_minutes": [270] * 3,
            "window_defcon_hit_rate": [0.5, 0.5, 0.5],
            "window_defcon": [9.0, 12.0, 12.0],
        }
    )

    flagged = form.flag_defcon(table)

    assert flagged["element"].to_list() == [1, 2, 3]


def test_defcon_hit_rate_by_position() -> None:
    rows = [
        _game(1, 1, defcon_hit=True, position="DEF"),
        _game(1, 2, defcon_hit=False, position="DEF"),
        _game(1, 3, defcon_hit=True, position="DEF"),
        _game(2, 1, defcon_hit=None, position="GK"),
        _game(2, 2, defcon_hit=None, position="GK"),
        _game(2, 3, defcon_hit=None, position="GK"),
    ]
    table = form.compute_form_table(_frame(rows), as_of_gw=3, window=3)

    defender = table.filter(pl.col("element") == 1).to_dicts()[0]
    keeper = table.filter(pl.col("element") == 2).to_dicts()[0]
    assert defender["window_defcon_hit_rate"] == pytest.approx(2 / 3)
    assert keeper["window_defcon_hit_rate"] is None


def test_window_defcon_metrics_exclude_zero_minute_rows() -> None:
    rows = [
        {
            **_game(1, 1, minutes=90, defcon_hit=True, position="DEF"),
            "defensive_contribution": 12,
        },
        {
            **_game(1, 2, minutes=0, defcon_hit=False, position="DEF"),
            "defensive_contribution": 0,
        },
        {
            **_game(1, 3, minutes=90, defcon_hit=True, position="DEF"),
            "defensive_contribution": 10,
        },
        {
            **_game(1, 4, minutes=0, defcon_hit=False, position="DEF"),
            "defensive_contribution": 0,
        },
        {
            **_game(2, 1, minutes=0, defcon_hit=False, position="DEF"),
            "defensive_contribution": 0,
        },
    ]
    table = form.compute_form_table(_frame(rows), as_of_gw=4, window=4)

    played = table.filter(pl.col("element") == 1).to_dicts()[0]
    unused = table.filter(pl.col("element") == 2).to_dicts()[0]
    assert played["window_games"] == 4
    assert played["window_defcon_games"] == 2
    assert played["window_defcon_hits"] == 2
    assert played["window_defcon_hit_rate"] == pytest.approx(1.0)
    assert played["window_defcon"] == pytest.approx(11.0)
    assert unused["window_defcon_games"] == 0
    assert unused["window_defcon_hit_rate"] is None
    assert unused["window_defcon"] is None


def test_backtest_flags_replays_each_gameweek() -> None:
    # A monotonically improving player is flagged from the window onward.
    history = _frame([_game(1, r, xgi=0.1 * r) for r in (1, 2, 3, 4)])

    flags = form.backtest_flags(history, window=2, min_delta_xgi90=0.0)

    assert set(flags["as_of_gw"].to_list()) == {2, 3, 4}


def test_backtest_flags_ranks_on_the_prior_without_a_delta_filter() -> None:
    # P1 leads on season rate, but P2 had a far higher rate last season, and
    # P2's falling form leaves a negative delta that is no longer filtered.
    history = _frame(
        [_game(1, r, xgi=0.5) for r in (1, 2)]
        + [_game(2, 1, xgi=0.6), _game(2, 2, xgi=0.2)]
    )
    prior = pl.DataFrame(
        {
            "code": [100, 200],
            **{f"prior_{m}90": [0.0, 1.5] for m in ("xg", "xa", "xgi")},
            **{f"prior_{m}_minutes": [900, 900] for m in ("xg", "xa", "xgi")},
        }
    )

    flags = form.backtest_flags(history, window=1, gw_range=range(2, 3), prior=prior)

    assert flags["element"].to_list() == [2, 1]


def test_evaluate_flags_attaches_next_gameweek_points() -> None:
    history = _frame([_game(1, r, xgi=0.1 * r, points=r) for r in (1, 2, 3, 4)])
    flags = form.backtest_flags(history, window=2, min_delta_xgi90=0.0)

    evaluated = form.evaluate_flags(history, flags)

    # The flag after GW2 should see GW3's points (= 3).
    after_gw2 = evaluated.filter(pl.col("as_of_gw") == 2).to_dicts()[0]
    assert after_gw2["next_gw_points"] == 3
    # The flag after the final GW4 has no following gameweek.
    after_gw4 = evaluated.filter(pl.col("as_of_gw") == 4).to_dicts()[0]
    assert after_gw4["next_gw_points"] is None


def test_evaluate_flags_counts_completed_blanks_without_inventing_future_results() -> (
    None
):
    history = _frame(
        [
            _game(1, 1, points=3),
            _game(2, 1, points=2),
            _game(2, 2, points=4),
            _game(2, 2, points=5),
            _game(3, 2, minutes=0, points=0),
            _game(1, 4, points=8),
        ]
    )
    flags = pl.DataFrame({"element": [1, 2, 3, 1, 1], "as_of_gw": [1, 1, 1, 2, 4]})
    evaluated = form.evaluate_flags(history, flags)
    assert evaluated["next_gw_points"].to_list() == [0, 9, 0, None, None]
    assert evaluated["next_gw_points"].mean() == 3.0
    assert evaluated.columns == ["element", "as_of_gw", "next_gw_points"]


def test_evaluate_flags_does_not_impute_recorded_missing_points() -> None:
    history = pl.DataFrame(
        {
            "element": [1, 1, 2, 2, 3],
            "round": [2, 2, 2, 2, 1],
            "total_points": [None, 4, 3, 2, 1],
        },
        schema_overrides={"total_points": pl.Int64},
    )
    flags = pl.DataFrame({"element": [1, 2, 3], "as_of_gw": [1, 1, 1]})
    assert form.evaluate_flags(history, flags)["next_gw_points"].to_list() == [
        None,
        5,
        0,
    ]


def test_evaluate_flags_preserves_empty_history_as_unknown() -> None:
    history = _frame([_game(1, 1)]).clear()
    flags = pl.DataFrame({"element": [1], "as_of_gw": [1]})
    assert form.evaluate_flags(history, flags)["next_gw_points"].to_list() == [None]


def _club_history(rounds: int = 4) -> pl.DataFrame:
    """Build four clubs where club 1 attacks well and club 4 defends badly.

    Each round pairs clubs 1 and 2 against clubs 3 and 4, swapping both the
    pairing and the venue every round.
    """
    attack = {1: 2.0, 2: 1.0, 3: 1.0, 4: 1.0}
    rows = []
    for round_ in range(1, rounds + 1):
        pairs = [(1, 3), (2, 4)] if round_ % 2 else [(4, 1), (3, 2)]
        for index, (home, away) in enumerate(pairs):
            for team, opponent, was_home in ((home, away, True), (away, home, False)):
                xg = attack[team] * (1.5 if opponent == 4 else 1.0)
                rows.append(
                    {
                        **_game(team, round_, xg=xg * (1.2 if was_home else 0.8)),
                        "fixture": round_ * 10 + index,
                        "team": team,
                        "was_home": was_home,
                    }
                )
    return _frame(rows)


SCHEDULE = pl.DataFrame(
    {
        "team": [1, 1, 1, 2],
        "opponent": [4, 4, 2, 1],
        "was_home": [True, False, True, False],
    }
)


def test_fixture_factors_favour_home_games_and_weak_defences() -> None:
    rated = form.fixture_factors(_club_history(), 4, SCHEDULE)

    weak_home, weak_away, strong_home, _ = rated["attack_factor"].to_list()
    assert weak_home > weak_away
    assert weak_home > strong_home
    # Facing club 1's attack away from home concedes the most.
    assert rated["expected_xgc"].arg_max() == 3


def test_fixture_factors_shrink_towards_one_and_ignore_later_matches() -> None:
    history = _club_history()
    changed = history.with_columns(
        pl.when(pl.col("round") > 2)
        .then(9.0)
        .otherwise("expected_goals")
        .alias("expected_goals")
    )

    early = form.fixture_factors(history, 2, SCHEDULE)
    late = form.fixture_factors(history, 4, SCHEDULE)

    assert 1.0 < early["attack_factor"][0] < late["attack_factor"][0] < 1.5
    assert form.fixture_factors(changed, 2, SCHEDULE)["attack_factor"].to_list() == (
        pytest.approx(early["attack_factor"].to_list())
    )


def test_fixture_factors_rate_unseen_clubs_as_average() -> None:
    schedule = pl.DataFrame({"team": [8], "opponent": [9], "was_home": [True]})

    rated = form.fixture_factors(_club_history(), 4, schedule).to_dicts()[0]
    average = form.fixture_factors(
        _club_history(), 4, SCHEDULE.with_columns(pl.lit(9).alias("opponent"))
    )

    # Only the venue moves the factor when the opponent is unknown.
    assert rated["attack_factor"] == pytest.approx(average["attack_factor"][0])
    assert rated["attack_factor"] > 1.0


@pytest.mark.parametrize("missing", ["fixture", "team", "was_home"])
def test_fixture_factors_are_neutral_without_club_matches(missing: str) -> None:
    rated = form.fixture_factors(_club_history().drop(missing), 4, SCHEDULE)

    assert rated["attack_factor"].to_list() == [1.0] * 4
    assert rated["expected_xgc"].null_count() == 4


def test_validation_scales_later_minutes_with_the_horizon() -> None:
    rows = []
    for element in range(1, 11):
        for round_ in range(1, 13):
            rows.append(_game(element, round_, xgi=0.1 * ((element + round_) % 4)))
    scored = form.backtest_form_signals(_frame(rows), window=5, horizon=1)

    # One 90-minute match can never reach the four-gameweek minimum.
    four_gw = form.summarise_form_validation(scored, block_size=1, horizon=4)
    one_gw = form.summarise_form_validation(scored, block_size=1, horizon=1)

    assert four_gw["swing_persistence"] is None
    assert one_gw["swing_persistence"] is not None
    assert one_gw["signals"] == four_gw["signals"]


def test_backtest_form_signals_parity_with_dgw_blanks_and_partial_2022_23() -> None:
    """Verify vectorised scan matches per-GW compute_form_table on edge cases."""
    second_leg = {"kickoff_time": "2025-08-18T20:00:00Z", "fixture": 999}
    rows: list[dict] = []
    # Mix pre-coverage 2022-23 rounds (GW11-15) with covered rounds (GW16-22),
    # double gameweeks (GW18), club blanks (club A blanks GW19-20), dropped
    # player (P3 stops after GW18 while club B plays), and a GK excluded.
    for rnd in range(11, 23):
        if rnd not in (19, 20):
            rows.append(
                {
                    **_game(
                        1, rnd, xgi=0.15 * (rnd % 4 + 1), points=rnd % 7, minutes=90
                    ),
                    "team_name": "ClubA",
                    "fixture": rnd * 10 + 1,
                }
            )
        rows.append(
            {
                **_game(2, rnd, xgi=0.25 * (rnd % 3 + 1), points=rnd % 5, minutes=80),
                "team_name": "ClubB",
                "fixture": rnd * 10 + 2,
            }
        )
        if rnd <= 18:
            rows.append(
                {
                    **_game(3, rnd, xgi=0.4, points=4, minutes=90),
                    "team_name": "ClubB",
                    "fixture": rnd * 10 + 2,
                }
            )
        rows.append(
            {
                **_game(4, rnd, position="GK", points=3, minutes=90),
                "team_name": "ClubB",
                "fixture": rnd * 10 + 2,
            }
        )
    # Add a GW18 double gameweek for P1 (played) and P2 (unused sub).
    rows.append(
        {
            **_game(1, 18, xgi=0.6, points=7, minutes=90),
            "team_name": "ClubA",
            **second_leg,
        }
    )
    rows.append(
        {
            **_game(2, 18, xgi=0.0, points=0, minutes=0),
            "team_name": "ClubB",
            **second_leg,
        }
    )
    history = _frame(rows).with_columns(pl.lit("2022-23").alias("season"))
    prior = pl.DataFrame(
        {
            "code": [100, 200],
            "prior_xg90": [0.2, 0.3],
            "prior_xa90": [0.1, 0.2],
            "prior_xgi90": [0.3, 0.5],
            "prior_xg_minutes": [1200, 500],
            "prior_xa_minutes": [1200, 500],
            "prior_xgi_minutes": [1200, 500],
        }
    )

    window, horizon = 3, 2
    actual = form.backtest_form_signals(
        history, prior=prior, window=window, horizon=horizon
    ).sort("as_of_gw", "element")

    # Pre-coverage GW15 has null season_xgi90 and must be excluded; GW16-20 stay.
    assert actual["as_of_gw"].unique().sort().to_list() == [16, 17, 18, 19, 20]

    # Build per-GW reference directly from compute_form_table + later slice.
    covered = (
        form._covered(history) & pl.col("expected_goal_involvements").is_not_null()
    )
    ref_frames = []
    for as_of_gw in range(window + 1, 22 - horizon + 1):
        later = history.filter(
            pl.col("round").is_between(as_of_gw + 1, as_of_gw + horizon)
        )
        future = later.group_by("element").agg(
            pl.col("expected_goal_involvements")
            .filter(covered)
            .sum()
            .alias("future_xgi"),
            pl.col("minutes").filter(covered).sum().alias("future_xgi_minutes"),
            pl.col("minutes").mean().alias("future_mpg"),
            pl.col("total_points").sum().alias("future_points"),
        )
        club_played = pl.col("team_name").is_in(later["team_name"].unique().implode())
        table = form.compute_form_table(history, as_of_gw, window, prior).filter(
            pl.col("position") != "GK",
            pl.col("season_minutes") >= form.VALIDATION_MIN_SEASON_MINUTES,
            pl.col("season_xgi90").is_not_null(),
        )
        ref_frames.append(
            table.join(future, on="element", how="left")
            .with_columns(
                pl.col("future_xgi", "future_xgi_minutes")
                .fill_null(0)
                .cast(pl.Float64),
                pl.when(pl.col("future_mpg").is_null() & club_played)
                .then(0.0)
                .otherwise(pl.col("future_mpg"))
                .alias("future_mpg"),
                pl.col("future_points").fill_null(0),
                (pl.col("est_xgi90") * pl.col("season_mpg") / 90).alias(
                    "projected_xgi_season_minutes"
                ),
            )
            .select(
                "as_of_gw",
                "element",
                *form.VALIDATION_SIGNALS,
                "window_minutes",
                "projected_minutes",
                "window_mpg",
                "season_mpg",
                "future_xgi",
                "future_xgi_minutes",
                "future_mpg",
                "future_points",
            )
        )
    expected = pl.concat(ref_frames, how="vertical").sort("as_of_gw", "element")
    assert_frame_equal(actual, expected, rel_tol=1e-12, abs_tol=1e-12)

    # Confirm ClubA blanking GW19-20 gives P1 future_mpg=None at as_of_gw=18,
    # whereas dropped P3 (ClubB played) gets future_mpg=0.0.
    at_18 = {
        row["element"]: row
        for row in actual.filter(pl.col("as_of_gw") == 18).to_dicts()
    }
    assert at_18[1]["future_mpg"] is None
    assert at_18[3]["future_mpg"] == 0.0


def test_backtest_form_signals_is_bit_deterministic_across_polars_threads() -> None:
    probe = """
import json
from pathlib import Path
from fpl_analytics_engine import data, form

h24 = data.load_enriched(Path("data/2024-25"))
h25 = data.load_enriched(Path("data/2025-26"))
prior = form.prior_season_rates(h24)
scored = form.backtest_form_signals(h25, prior=prior, window=5, horizon=4)
summary = form.summarise_form_validation(scored, block_size=4, horizon=4)
payload = {"scored": scored.to_dicts(), "summary": summary}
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
    # Compare lengths and hashes before equality so a failure never triggers a
    # multi-megabyte difflib hang in pytest.
    for threads in threads_values[1:]:
        if outputs["1"] != outputs[threads]:
            left = json.loads(outputs["1"])
            right = json.loads(outputs[threads])
            assert left["summary"] == right["summary"]
            first_diff = next(
                (
                    (idx, a, b)
                    for idx, (a, b) in enumerate(
                        zip(left["scored"], right["scored"], strict=True)
                    )
                    if a != b
                ),
                None,
            )
            pytest.fail(f"POLARS_MAX_THREADS={threads} diverged from 1 at {first_diff}")


def test_backtest_form_signals_2022_23_gw19_zero_delta_parity() -> None:
    """Verify covered-from-window 2022-23 slates (incl. GW19 DGW) have 0 delta."""
    h22 = data.load_enriched(Path("data/2022-23"))
    scored = form.backtest_form_signals(h22, window=5, horizon=4)

    # 2022-23 expected-stat coverage starts at GW16, so for GW16-20 every
    # covered match lies inside the 5-GW window and delta_xgi90 must be 0.0.
    for gw in range(16, 21):
        slate = scored.filter(pl.col("as_of_gw") == gw)
        assert not slate.is_empty()
        assert slate.filter(pl.col("delta_xgi90") != 0.0).is_empty()

    # GW19 DGW has zero weighted swing denominator and is excluded by
    # _slate_slope, while GW21+ carry real non-zero swings.
    gw19_rates = scored.filter(
        pl.col("as_of_gw") == 19,
        pl.col("window_minutes") >= form.VALIDATION_MIN_WINDOW_MINUTES,
        pl.col("future_xgi_minutes") >= form.VALIDATION_MIN_FUTURE_MINUTES,
        pl.col("delta_xgi90").is_not_null(),
    )
    assert not gw19_rates.is_empty()
    assert form._slate_slope(
        gw19_rates,
        change=pl.col("future_xgi") / pl.col("future_xgi_minutes") * 90
        - pl.col("season_xgi90"),
        swing=pl.col("delta_xgi90"),
        weight=pl.col("future_xgi_minutes"),
        block_size=4,
    ) == (None, None, None)
    assert not scored.filter(
        pl.col("as_of_gw") == 21, pl.col("delta_xgi90") != 0.0
    ).is_empty()


def test_backtest_form_signals_2025_26_summary_matches_expected() -> None:
    """Guard 2025-26 form validation metrics against exact base parity."""
    h24 = data.load_enriched(Path("data/2024-25"))
    h25 = data.load_enriched(Path("data/2025-26"))
    prior = form.prior_season_rates(h24)
    scored = form.backtest_form_signals(h25, prior=prior, window=5, horizon=4)
    summary = form.summarise_form_validation(scored, block_size=4, horizon=4)
    by_signal = {entry["signal"]: entry for entry in summary["signals"]}

    assert summary["n_predictions"] == 7498
    assert summary["n_gameweeks"] == 29
    assert summary["swing_persistence"] == pytest.approx(0.02815785716724901, abs=1e-12)
    assert summary["swing_persistence_low"] == pytest.approx(
        -0.051298135761643354, abs=1e-12
    )
    assert summary["swing_persistence_high"] == pytest.approx(
        0.09493392521052721, abs=1e-12
    )
    assert summary["minutes_persistence"] == pytest.approx(0.419663844738886, abs=1e-12)
    assert by_signal["projected_xgi"]["mean_rank_correlation"] == pytest.approx(
        0.5924643718207565, abs=1e-12
    )
    assert by_signal["projected_xgi"]["top_future_points"] == pytest.approx(
        15.45, abs=1e-12
    )
    assert by_signal["season_xgi90"]["mean_rank_correlation"] == pytest.approx(
        0.48908384534605887, abs=1e-12
    )
    assert by_signal["season_xgi90"]["top_future_points"] == pytest.approx(
        13.03103448275862, abs=1e-12
    )
    assert by_signal["delta_xgi90"]["mean_rank_correlation"] == pytest.approx(
        0.03239886617909973, abs=1e-12
    )
    assert by_signal["delta_xgi90"]["top_future_points"] == pytest.approx(
        10.620689655172415, abs=1e-12
    )


def test_backtest_form_signals_ignores_null_round_rows() -> None:
    """Verify null round rows are filtered out before backtesting."""
    rows = [_game(1, r, xgi=0.1 * (r % 4 + 1), points=r) for r in range(1, 12)]
    clean = _frame(rows)
    null_row = pl.DataFrame(
        [{**_game(1, 1, xgi=5.0, points=50), "round": None}],
        schema_overrides={"round": pl.Int64, "defcon_hit": pl.Boolean},
    )
    with_null = pl.concat([clean, null_row], how="vertical")

    expected = form.backtest_form_signals(clean, window=5, horizon=2)
    actual = form.backtest_form_signals(with_null, window=5, horizon=2)

    assert not expected.is_empty()
    assert_frame_equal(actual, expected, check_exact=True)


def test_backtest_form_signals_returns_typed_empty_schema() -> None:
    """Verify empty qualifying panel preserves the 16-column backtest schema."""
    # Only goalkeepers play, so no outfield player qualifies.
    rows = [_game(1, r, position="GK", minutes=90, xgi=0.0) for r in range(1, 12)]
    scored = form.backtest_form_signals(_frame(rows), window=5, horizon=2)

    assert scored.is_empty()
    assert len(scored.columns) == 16
    assert dict(scored.schema) == form._BACKTEST_FORM_SCHEMA


def test_backtest_form_signals_excludes_pre_window_zero_minute_xgi_row() -> None:
    """Verify pre-window 0-minute covered rows are not included in window xGI."""
    # GW1 has 0 minutes but positive xGI; at as_of_gw=6 (window=5), GW1 sits
    # before the window while _win_prev_xgi_minutes is still 0.
    rows = [_game(1, 1, minutes=0, xgi=0.5, points=1)] + [
        _game(1, r, minutes=90, xgi=0.2, points=2) for r in range(2, 9)
    ]
    history = _frame(rows)

    scored = form.backtest_form_signals(history, window=5, horizon=2)
    row = scored.filter(pl.col("as_of_gw") == 6).to_dicts()
    assert len(row) == 1

    ref = form.compute_form_table(history, as_of_gw=6, window=5).to_dicts()[0]
    assert row[0]["window_xgi90"] == pytest.approx(ref["window_xgi90"], abs=1e-12)
    assert row[0]["season_xgi90"] == pytest.approx(ref["season_xgi90"], abs=1e-12)
    assert row[0]["delta_xgi90"] == pytest.approx(ref["delta_xgi90"], abs=1e-12)
    assert row[0]["window_xgi90"] == pytest.approx(0.2, abs=1e-12)
    assert row[0]["season_xgi90"] == pytest.approx(0.3, abs=1e-12)
