"""Validate local Parquet snapshots before serving analytics."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path

import polars as pl

from fpl_analytics_engine import backfill, data
from fpl_analytics_engine.data_health_live import (
    EXPECTED_STARTERS_PER_SIDE as EXPECTED_STARTERS_PER_SIDE,
)
from fpl_analytics_engine.data_health_live import (
    FULL_MATCH_MINUTES as FULL_MATCH_MINUTES,
)
from fpl_analytics_engine.data_health_live import (
    MIN_EFFECTIVE_SIDE_MINUTES as MIN_EFFECTIVE_SIDE_MINUTES,
)
from fpl_analytics_engine.data_health_live import (
    RAW_SNAPSHOT_FILES as RAW_SNAPSHOT_FILES,
)
from fpl_analytics_engine.data_health_live import (
    _check_enriched_club_coverage as _check_enriched_club_coverage,
)
from fpl_analytics_engine.data_health_live import (
    _check_enriched_parity as _check_enriched_parity,
)
from fpl_analytics_engine.data_health_live import (
    _check_fixture_stat_participants as _check_fixture_stat_participants,
)
from fpl_analytics_engine.data_health_live import (
    _check_history_completeness as _check_history_completeness,
)
from fpl_analytics_engine.data_health_live import (
    _check_history_completion as _check_history_completion,
)
from fpl_analytics_engine.data_health_live import (
    _check_history_keys as _check_history_keys,
)
from fpl_analytics_engine.data_health_live import (
    _check_live_archive as _check_live_archive,
)
from fpl_analytics_engine.data_health_live import (
    _check_side_totals as _check_side_totals,
)
from fpl_analytics_engine.data_health_live import (
    _season_from_events as _season_from_events,
)
from fpl_analytics_engine.data_health_snapshots import (
    FIXTURE_SNAPSHOT_START_SEASON as FIXTURE_SNAPSHOT_START_SEASON,
)
from fpl_analytics_engine.data_health_snapshots import (
    PLAYER_SNAPSHOT_START_SEASON as PLAYER_SNAPSHOT_START_SEASON,
)
from fpl_analytics_engine.data_health_snapshots import (
    REMEDIATION as REMEDIATION,
)
from fpl_analytics_engine.data_health_snapshots import (
    HealthCheck as HealthCheck,
)
from fpl_analytics_engine.data_health_snapshots import (
    _check_fixture_snapshots as _check_fixture_snapshots,
)
from fpl_analytics_engine.data_health_snapshots import (
    _check_player_snapshots as _check_player_snapshots,
)
from fpl_analytics_engine.data_health_snapshots import (
    _fail as _fail,
)
from fpl_analytics_engine.data_health_snapshots import (
    _format_sample as _format_sample,
)
from fpl_analytics_engine.data_health_snapshots import (
    _is_int_or_null as _is_int_or_null,
)
from fpl_analytics_engine.data_health_snapshots import (
    _is_single_utc_timestamp as _is_single_utc_timestamp,
)
from fpl_analytics_engine.data_health_snapshots import (
    _matches_expected_dtype as _matches_expected_dtype,
)
from fpl_analytics_engine.data_health_snapshots import (
    _ok as _ok,
)
from fpl_analytics_engine.domain import DEFCON_THRESHOLDS

BASE_EXPECTED_SEASONS = ("2022-23", "2023-24", "2024-25", "2025-26")
DEFCON_START_SEASON = "2025-26"
PARTIAL_EXPECTED_STAT_SEASON = "2022-23"
PARTIAL_EXPECTED_STAT_START_GW = 16
# Re-export the shared xGI rounding tolerance used by backfill repair.
XGI_RECONCILIATION_TOLERANCE = backfill.XGI_RECONCILIATION_TOLERANCE
_XGI_FLOAT_EPSILON = backfill.XGI_FLOAT_EPSILON
REQUIRED_COLUMNS = (
    "element",
    "code",
    "round",
    "minutes",
    "total_points",
    "value",
    "web_name",
    "position",
    "team_name",
    "season",
    "defcon_hit",
    "defcon_threshold",
    "defensive_contribution",
    *data.EXPECTED_STAT_COLUMNS,
)


def _expected_stat_rows(frame: pl.DataFrame, season: str) -> pl.DataFrame:
    """Return rows where expected stats should exist for the given season."""
    if season != PARTIAL_EXPECTED_STAT_SEASON:
        return frame
    return frame.filter(pl.col("round") >= PARTIAL_EXPECTED_STAT_START_GW)


def _has_defcon(season: str) -> bool:
    """Return whether a season should carry DefCon data."""
    return data.season_sort_key(season) >= data.season_sort_key(DEFCON_START_SEASON)


def expected_seasons(data_root: Path) -> tuple[str, ...]:
    """Return baseline seasons plus any newer archived enriched seasons.

    Args:
        data_root: Root directory containing one folder per season.

    Returns:
        Season labels expected to have ``enriched.parquet`` snapshots.
    """
    seasons = set(BASE_EXPECTED_SEASONS)
    if data_root.exists():
        seasons.update(
            path.parent.name for path in data_root.glob("*/enriched.parquet")
        )
    return tuple(sorted(seasons, key=data.season_sort_key))


def _check_defcon(frame: pl.DataFrame, subject: str) -> list[HealthCheck]:
    """Recompute eligible thresholds and hits, including nulls for keepers."""
    checks = []
    counts = frame["defensive_contribution"]
    if counts.null_count():
        checks.append(_fail(subject, "DefCon counts contain nulls."))
    if not _is_int_or_null(counts.dtype):
        return [_fail(subject, "DefCon counts must be integers.")]
    threshold = (
        pl.col("position")
        .cast(pl.String)
        .replace_strict(DEFCON_THRESHOLDS, default=None, return_dtype=pl.Int64)
    )
    hit = pl.col("defensive_contribution") >= threshold
    if not _is_int_or_null(frame.schema["defcon_threshold"]):
        return [_fail(subject, "Invalid defcon_threshold type.")]
    if frame.schema["defcon_hit"] not in (pl.Boolean, pl.Null):
        return [_fail(subject, "Invalid defcon_hit type.")]
    for column, expected in (("defcon_threshold", threshold), ("defcon_hit", hit)):
        mismatches = frame.filter(pl.col(column).ne_missing(expected)).height
        if mismatches:
            checks.append(
                _fail(subject, f"{mismatches} rows have inconsistent {column}.")
            )
    return checks


def _check_match_context(frame: pl.DataFrame, subject: str) -> list[HealthCheck]:
    """Validate per-fixture match-context columns when present on a snapshot."""
    context_columns = tuple(backfill.MATCH_CONTEXT_SCHEMA)
    present_context = [col for col in context_columns if col in frame.columns]
    if not present_context:
        return []

    checks: list[HealthCheck] = []
    core_columns = ("fixture", "team", "opponent_team", "was_home", "team_h", "team_a")
    missing_core = [col for col in core_columns if col not in frame.columns]
    if missing_core:
        checks.append(
            _fail(
                subject,
                "Incomplete match-context schema; missing core columns: "
                f"{', '.join(missing_core)}.",
            )
        )

    valid_columns: set[str] = set()
    for column in present_context:
        if column == "was_home":
            if frame.schema[column] != pl.Boolean or frame[column].null_count():
                checks.append(_fail(subject, "Expected non-null boolean was_home."))
            else:
                valid_columns.add(column)
            continue
        if not frame.schema[column].is_integer() or frame[column].null_count():
            checks.append(_fail(subject, f"Expected non-null integer {column}."))
        else:
            valid_columns.add(column)

    if {"team", "was_home", "team_h", "team_a"}.issubset(valid_columns):
        expected_team = (
            pl.when(pl.col("was_home"))
            .then(pl.col("team_h"))
            .otherwise(pl.col("team_a"))
        )
        team_mismatches = frame.filter(pl.col("team") != expected_team).height
        if team_mismatches:
            checks.append(
                _fail(
                    subject,
                    f"{team_mismatches} rows have team inconsistent with team_h/team_a "
                    "and was_home.",
                )
            )

    if {"opponent_team", "was_home", "team_h", "team_a"}.issubset(valid_columns):
        expected_opponent = (
            pl.when(pl.col("was_home"))
            .then(pl.col("team_a"))
            .otherwise(pl.col("team_h"))
        )
        opp_mismatches = frame.filter(
            pl.col("opponent_team") != expected_opponent
        ).height
        if opp_mismatches:
            checks.append(
                _fail(
                    subject,
                    f"{opp_mismatches} rows have opponent_team inconsistent with "
                    "team_h/team_a and was_home.",
                )
            )

    if {"fixture", "team", "team_h", "team_a"}.issubset(valid_columns):
        fixture_summary = frame.group_by("fixture").agg(
            clubs=pl.col("team").n_unique(),
            home_clubs=pl.col("team_h").n_unique(),
            away_clubs=pl.col("team_a").n_unique(),
            team_h_val=pl.col("team_h").first(),
            team_a_val=pl.col("team_a").first(),
            has_home_team=(pl.col("team") == pl.col("team_h").first()).any(),
            has_away_team=(pl.col("team") == pl.col("team_a").first()).any(),
            all_teams_in_pair=(
                (pl.col("team") == pl.col("team_h").first())
                | (pl.col("team") == pl.col("team_a").first())
            ).all(),
        )
        bad_club_counts = fixture_summary.filter(pl.col("clubs") != 2).sort("fixture")
        if not bad_club_counts.is_empty():
            fixture_ids = bad_club_counts["fixture"].to_list()
            checks.append(
                _fail(
                    subject,
                    f"Expected exactly two clubs per fixture for {len(fixture_ids)} "
                    f"fixture(s): {_format_sample(fixture_ids)}.",
                )
            )
        bad_fixture_pairs = fixture_summary.filter(
            (pl.col("home_clubs") != 1)
            | (pl.col("away_clubs") != 1)
            | (pl.col("team_h_val") == pl.col("team_a_val"))
            | ~pl.col("has_home_team")
            | ~pl.col("has_away_team")
            | ~pl.col("all_teams_in_pair")
        ).sort("fixture")
        if not bad_fixture_pairs.is_empty():
            fixture_ids = bad_fixture_pairs["fixture"].to_list()
            checks.append(
                _fail(
                    subject,
                    f"Inconsistent team_h/team_a club pair for {len(fixture_ids)} "
                    f"fixture(s): {_format_sample(fixture_ids)}.",
                )
            )
    elif {"fixture", "team"}.issubset(valid_columns):
        bad_club_counts = (
            frame.group_by("fixture")
            .agg(clubs=pl.col("team").n_unique())
            .filter(pl.col("clubs") != 2)
            .sort("fixture")
        )
        if not bad_club_counts.is_empty():
            fixture_ids = bad_club_counts["fixture"].to_list()
            checks.append(
                _fail(
                    subject,
                    f"Expected exactly two clubs per fixture for {len(fixture_ids)} "
                    f"fixture(s): {_format_sample(fixture_ids)}.",
                )
            )
    return checks


def _check_frame(frame: pl.DataFrame, season: str) -> list[HealthCheck]:
    """Validate one season's enriched frame."""
    checks: list[HealthCheck] = []
    subject = f"{season}/enriched.parquet"

    if frame.is_empty():
        return [_fail(subject, "Snapshot is empty.")]

    missing = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing:
        return [_fail(subject, f"Missing required columns: {', '.join(missing)}.")]

    rounds = frame["round"]
    if not rounds.dtype.is_integer():
        return [_fail(subject, "Gameweek round must have an integer type.")]
    if rounds.null_count() or not rounds.is_between(1, 38).all():
        checks.append(_fail(subject, "Gameweek round must be present and in GW1-38."))
    if season in BASE_EXPECTED_SEASONS:
        missing_rounds = set(range(1, 39)) - set(rounds)
        # Exempt the fully postponed GW7 (premierleague.com/en/news/2786896).
        if season == "2022-23":
            missing_rounds.discard(7)
        if missing_rounds:
            checks.append(
                _fail(
                    subject,
                    "Missing historical gameweeks: "
                    f"{_format_sample(sorted(missing_rounds))}.",
                )
            )

    points = frame["total_points"]
    if not points.dtype.is_integer() or points.null_count():
        checks.append(_fail(subject, "Expected non-null integer total_points."))
    elif season in backfill.SEASONS:
        # CSV backfills have no raw history for per-player parity checks.
        scored = rounds.filter(points != 0).unique()
        zero_rounds = sorted(set(rounds.drop_nulls().unique()) - set(scored))
        if zero_rounds:
            checks.append(
                _fail(
                    subject,
                    "All-zero total_points in gameweeks: "
                    f"{_format_sample(zero_rounds)}.",
                )
            )
    prices = frame["value"]
    if (
        not prices.dtype.is_numeric()
        or prices.null_count()
        or not prices.is_finite().all()
        or not (prices > 0).all()
    ):
        checks.append(_fail(subject, "Prices must have a finite positive value."))

    wrong_season_rows = frame.filter(
        pl.col("season").is_null() | (pl.col("season") != season)
    ).height
    if wrong_season_rows:
        checks.append(
            _fail(subject, f"{wrong_season_rows} rows have a missing or wrong season.")
        )

    null_codes = frame["code"].null_count()
    if null_codes:
        checks.append(_fail(subject, f"{null_codes} rows have missing stable code."))

    null_positions = frame["position"].null_count()
    if null_positions:
        checks.append(_fail(subject, f"{null_positions} rows have null position."))

    expected_rows = _expected_stat_rows(frame, season)
    if expected_rows.is_empty():
        checks.append(
            _fail(subject, "No rows exist where expected stats should exist.")
        )
    else:
        for column in data.EXPECTED_STAT_COLUMNS:
            values = expected_rows[column]
            if values.dtype != pl.Null and not values.dtype.is_numeric():
                return [*checks, _fail(subject, f"Expected numeric {column}.")]
            if not values.is_finite().all():
                checks.append(
                    _fail(subject, f"Expected rows have non-finite {column}.")
                )
            null_expected_stats = expected_rows[column].null_count()
            if null_expected_stats:
                checks.append(
                    _fail(
                        subject,
                        f"{null_expected_stats} expected rows have null {column}.",
                    )
                )
        xgi_mismatches = expected_rows.filter(
            (
                pl.col("expected_goal_involvements").cast(pl.Float64)
                - (
                    pl.col("expected_goals").cast(pl.Float64)
                    + pl.col("expected_assists").cast(pl.Float64)
                )
            ).abs()
            > XGI_RECONCILIATION_TOLERANCE + _XGI_FLOAT_EPSILON
        ).height
        if xgi_mismatches:
            checks.append(
                _fail(
                    subject,
                    f"{xgi_mismatches} expected rows have "
                    "expected_goal_involvements outside "
                    f"+/-{XGI_RECONCILIATION_TOLERANCE:.2f} tolerance of "
                    "expected_goals + expected_assists.",
                )
            )

    if not _has_defcon(season):
        for column in ("defcon_hit", "defcon_threshold", "defensive_contribution"):
            non_null_defcon = frame.height - frame[column].null_count()
            if non_null_defcon:
                checks.append(
                    _fail(
                        subject,
                        f"{non_null_defcon} rows have non-null historical {column}.",
                    )
                )
    else:
        checks.extend(_check_defcon(frame, subject))

    checks.extend(_check_match_context(frame, subject))

    if checks:
        return checks
    return [_ok(subject, f"{frame.height} rows validated.")]


def validate_data_root(
    data_root: Path,
    seasons: Sequence[str] | None = None,
    current_season: str | None = None,
) -> list[HealthCheck]:
    """Validate every expected season under ``data_root``.

    Args:
        data_root: Root directory containing one folder per season.
        seasons: Season labels expected to carry ``enriched.parquet`` snapshots.
        current_season: Live season that must carry valid raw snapshots. Inferred
            from the latest raw archive when omitted.

    Returns:
        Health-check results for each season.
    """
    checks: list[HealthCheck] = []
    seasons_to_check = list(seasons or expected_seasons(data_root))
    live_seasons = {
        path.parent.name
        for name in RAW_SNAPSHOT_FILES
        for path in data_root.glob(f"*/{name}")
    }
    live_season = current_season
    if live_season is None and seasons is None and live_seasons:
        live_season = max(live_seasons, key=data.season_sort_key)
    if live_season is not None:
        checks.extend(_check_live_archive(data_root, live_season))

    seasons_to_check.sort(key=data.season_sort_key)
    for season in seasons_to_check:
        path = data_root / season / "enriched.parquet"
        subject = f"{season}/enriched.parquet"
        if not path.exists():
            checks.append(_fail(subject, "Snapshot is missing."))
            continue
        try:
            frame = pl.read_parquet(path)
        except Exception as exc:
            checks.append(_fail(subject, f"Snapshot could not be read: {exc}."))
            continue
        checks.extend(_check_frame(frame, season))
        if season != live_season and not frame.is_empty():
            checks.extend(_check_fixture_snapshots(path.parent))
            checks.extend(_check_player_snapshots(path.parent, enriched=frame))
        # Historical API archives retain raw history, unlike CSV backfills.
        raw_path = path.parent / "player_gw_history.parquet"
        if season != live_season and "fixture" in frame.columns and raw_path.exists():
            try:
                history = data.load_player_history(path.parent)
            except Exception as exc:
                checks.append(_fail(subject, f"Raw history could not be read: {exc}."))
            else:
                checks.extend(_check_enriched_parity(history, frame, subject))
    return checks


def print_report(checks: Sequence[HealthCheck]) -> None:
    """Print a human-readable health report."""
    for check in checks:
        status = "OK" if check.ok else "FAIL"
        print(f"[{status}] {check.subject}: {check.message}")


def main(argv: Sequence[str] | None = None) -> int:
    """Run the data-health command."""
    parser = argparse.ArgumentParser(
        description="Validate local FPL Parquet snapshots before serving analytics.",
    )
    parser.add_argument(
        "--data-root",
        type=Path,
        default=Path("data"),
        help="Root directory containing per-season Parquet snapshots.",
    )
    args = parser.parse_args(argv)

    checks = validate_data_root(args.data_root)
    print_report(checks)
    return 0 if all(check.ok for check in checks) else 1


if __name__ == "__main__":
    raise SystemExit(main())
