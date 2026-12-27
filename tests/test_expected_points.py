"""Tests for the point-in-time expected points model."""

import math
from pathlib import Path

import polars as pl
import pytest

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
