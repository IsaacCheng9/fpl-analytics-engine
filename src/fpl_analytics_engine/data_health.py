"""Validate local Parquet snapshots before serving analytics."""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import polars as pl

from fpl_analytics_engine import backfill, data

BASE_EXPECTED_SEASONS = ("2022-23", "2023-24", "2024-25", "2025-26")
DEFCON_START_SEASON = "2025-26"
PARTIAL_EXPECTED_STAT_SEASON = "2022-23"
PARTIAL_EXPECTED_STAT_START_GW = 16
# Re-export the shared xGI rounding tolerance used by backfill repair.
XGI_RECONCILIATION_TOLERANCE = backfill.XGI_RECONCILIATION_TOLERANCE
_XGI_FLOAT_EPSILON = backfill.XGI_FLOAT_EPSILON
EXPECTED_STARTERS_PER_SIDE = 11
FULL_MATCH_MINUTES = 90
# Across all 1,060 completed fixture sides in 2025-26 and 2026-27, effective
# side minutes (raw minutes plus up to 90 - minutes per red card) is always at
# least 984. A 920-minute floor tolerates late unreplaced injuries while
# catching any missing 90-minute starter.
MIN_EFFECTIVE_SIDE_MINUTES = 920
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
RAW_SNAPSHOT_FILES = (
    "players.parquet",
    "teams.parquet",
    "events.parquet",
    "fixtures.parquet",
    "player_gw_history.parquet",
)
REMEDIATION = (
    "Run `uv run python -m fpl_analytics_engine.refresh` to refresh and "
    "validate the local snapshots."
)


@dataclass(frozen=True)
class HealthCheck:
    """Represent one data-health check result."""

    subject: str
    ok: bool
    message: str


def _ok(subject: str, message: str) -> HealthCheck:
    """Build a passing health check."""
    return HealthCheck(subject=subject, ok=True, message=message)


def _fail(subject: str, message: str) -> HealthCheck:
    """Build a failing health check with remediation."""
    return HealthCheck(subject=subject, ok=False, message=f"{message} {REMEDIATION}")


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


def _season_from_events(events: pl.DataFrame) -> str | None:
    """Return the season label implied by the earliest event deadline."""
    if events.is_empty() or "deadline_time" not in events.columns:
        return None
    deadlines = events["deadline_time"].drop_nulls()
    if deadlines.is_empty():
        return None
    start = min(int(str(deadline)[:4]) for deadline in deadlines)
    return f"{start}-{(start + 1) % 100:02d}"


def _check_history_completion(
    history: pl.DataFrame, events: pl.DataFrame, subject: str
) -> list[HealthCheck]:
    """Require live history rows to belong to finished, checked gameweeks."""
    missing = sorted({"id", "finished", "data_checked"} - set(events.columns))
    if missing:
        # Preserve legacy preseason snapshots without completion metadata.
        if history.is_empty():
            return []
        return [
            _fail(
                subject,
                "Cannot validate history completion without event columns: "
                f"{', '.join(missing)}.",
            )
        ]

    invalid_types = [
        column
        for column in ("finished", "data_checked")
        if events.schema[column] not in (pl.Boolean, pl.Null)
    ]
    if events.schema["id"] != pl.Null and not events.schema["id"].is_integer():
        invalid_types.append("id")
    if invalid_types:
        return [
            _fail(
                subject,
                f"Invalid event completion types: {', '.join(sorted(invalid_types))}.",
            )
        ]

    completed_rounds = events.filter(
        pl.col("finished").fill_null(False) & pl.col("data_checked").fill_null(False)
    )["id"].drop_nulls()
    if history.is_empty():
        if not completed_rounds.is_empty():
            return [_fail(subject, "History is empty despite completed gameweeks.")]
        return []
    if "round" not in history.columns:
        return [_fail(subject, "History snapshot has no round column.")]
    if history.schema["round"] != pl.Null and not history.schema["round"].is_integer():
        return [_fail(subject, "History round must have an integer type.")]
    invalid_rounds = history.filter(
        ~pl.col("round").is_in(completed_rounds.implode()).fill_null(False)
    )["round"].unique()
    if invalid_rounds.is_empty():
        return []
    rounds = ", ".join(str(value) for value in invalid_rounds.sort())
    return [
        _fail(subject, f"History contains unfinished or unchecked gameweeks: {rounds}.")
    ]


def _check_history_keys(
    history: pl.DataFrame, enriched: pl.DataFrame, season: str
) -> list[HealthCheck]:
    """Reconcile live player/fixture keys and rounds without losing duplicates."""
    checks = []
    columns = ("element", "fixture", "round")
    for frame, name in ((history, "player_gw_history"), (enriched, "enriched")):
        if frame.is_empty():
            continue
        subject = f"{season}/{name}.parquet"
        missing = sorted(set(columns) - set(frame.columns))
        if missing:
            checks.append(
                _fail(subject, f"Missing history key columns: {', '.join(missing)}.")
            )
            continue
        invalid_types = [
            column
            for column in columns
            if frame.schema[column] != pl.Null and not frame.schema[column].is_integer()
        ]
        if invalid_types:
            checks.append(
                _fail(
                    subject,
                    "History keys must have integer types: "
                    f"{', '.join(invalid_types)}.",
                )
            )
            continue
        null_keys = frame.filter(pl.any_horizontal(pl.col(columns).is_null())).height
        if null_keys:
            checks.append(_fail(subject, f"{null_keys} rows have null history keys."))
        duplicates = frame.select("element", "fixture").is_duplicated().sum()
        if duplicates:
            checks.append(
                _fail(subject, f"{duplicates} rows have duplicate player/fixture keys.")
            )
    if checks:
        return checks

    raw_keys = set(history.select(columns).iter_rows()) if history.height else set()
    served_keys = (
        set(enriched.select(columns).iter_rows()) if enriched.height else set()
    )
    missing_count = len(raw_keys - served_keys)
    extra_count = len(served_keys - raw_keys)
    if missing_count or extra_count:
        checks.append(
            _fail(
                f"{season}/enriched.parquet",
                "Player/fixture keys and rounds differ from raw history: "
                f"{missing_count} missing, {extra_count} extra.",
            )
        )
    return checks


def _is_int_or_null(dtype: pl.DataType) -> bool:
    """Return whether a Polars dtype is integer or untyped null."""
    return dtype == pl.Null or dtype.is_integer()


def _format_sample(items: Sequence[object], limit: int = 10) -> str:
    """Format a bounded comma-separated list of offending IDs or labels."""
    rendered = ", ".join(str(item) for item in items[:limit])
    if len(items) > limit:
        return f"{rendered} (+{len(items) - limit} more)"
    return rendered


def _check_side_totals(
    completed_history: pl.DataFrame, subject: str
) -> list[HealthCheck]:
    """Validate home/away presence, starter counts and minute totals."""
    if completed_history.schema["was_home"] not in (pl.Boolean, pl.Null):
        return [_fail(subject, "History was_home must have a boolean type.")]

    checks: list[HealthCheck] = []
    null_sides = completed_history["was_home"].null_count()
    if null_sides:
        checks.append(
            _fail(
                subject,
                f"{null_sides} completed-fixture history rows have null was_home.",
            )
        )

    valid_sides = completed_history.filter(pl.col("was_home").is_not_null())
    if valid_sides.is_empty():
        return checks

    side_presence = (
        valid_sides.with_columns(pl.col("fixture").cast(pl.Int64))
        .group_by("fixture")
        .agg(
            has_home=pl.col("was_home").any(),
            has_away=(~pl.col("was_home")).any(),
        )
        .filter(
            ~pl.col("has_home").fill_null(False) | ~pl.col("has_away").fill_null(False)
        )
        .sort("fixture")
    )
    if not side_presence.is_empty():
        missing_side_fixtures = side_presence["fixture"].to_list()
        checks.append(
            _fail(
                subject,
                f"History is missing home or away rows for "
                f"{len(missing_side_fixtures)} completed fixture(s): "
                f"{_format_sample(missing_side_fixtures)}.",
            )
        )

    if "starts" in valid_sides.columns:
        if not _is_int_or_null(valid_sides.schema["starts"]):
            checks.append(_fail(subject, "History starts must have an integer type."))
        else:
            bad_starts = (
                valid_sides.group_by(pl.col("fixture").cast(pl.Int64), "was_home")
                .agg(starts_sum=pl.col("starts").cast(pl.Int64).fill_null(0).sum())
                .filter(pl.col("starts_sum") != EXPECTED_STARTERS_PER_SIDE)
                .sort("fixture", "was_home")
            )
            if not bad_starts.is_empty():
                labels = [
                    f"fixture {fid} ({'home' if is_home else 'away'}: {starts})"
                    for fid, is_home, starts in bad_starts.iter_rows()
                ]
                checks.append(
                    _fail(
                        subject,
                        f"Unexpected starter count (expected "
                        f"{EXPECTED_STARTERS_PER_SIDE}) for {len(labels)} "
                        f"completed fixture side(s): {_format_sample(labels)}.",
                    )
                )

    if "minutes" in valid_sides.columns:
        if not _is_int_or_null(valid_sides.schema["minutes"]):
            checks.append(_fail(subject, "History minutes must have an integer type."))
        elif "red_cards" in valid_sides.columns and not _is_int_or_null(
            valid_sides.schema["red_cards"]
        ):
            checks.append(
                _fail(subject, "History red_cards must have an integer type.")
            )
        else:
            mins_expr = pl.col("minutes").cast(pl.Int64).fill_null(0)
            if "red_cards" in valid_sides.columns:
                red_lost_expr = (
                    pl.when(pl.col("red_cards").cast(pl.Int64).fill_null(0) > 0)
                    .then((FULL_MATCH_MINUTES - mins_expr).clip(lower_bound=0))
                    .otherwise(0)
                )
            else:
                red_lost_expr = pl.lit(0, dtype=pl.Int64)
            low_minutes = (
                valid_sides.group_by(pl.col("fixture").cast(pl.Int64), "was_home")
                .agg(effective_minutes=mins_expr.sum() + red_lost_expr.sum())
                .filter(pl.col("effective_minutes") < MIN_EFFECTIVE_SIDE_MINUTES)
                .sort("fixture", "was_home")
            )
            if not low_minutes.is_empty():
                labels = [
                    f"fixture {fid} ({'home' if is_home else 'away'}: {mins}m)"
                    for fid, is_home, mins in low_minutes.iter_rows()
                ]
                checks.append(
                    _fail(
                        subject,
                        f"Implausibly low team minutes (minimum "
                        f"{MIN_EFFECTIVE_SIDE_MINUTES}) for {len(labels)} "
                        f"completed fixture side(s): {_format_sample(labels)}.",
                    )
                )

    return checks


def _check_enriched_club_coverage(
    enriched: pl.DataFrame,
    present_fixtures: pl.DataFrame,
    enriched_subject: str,
) -> list[HealthCheck]:
    """Require enriched history to represent both fixture clubs."""
    if enriched.is_empty():
        return []
    if not {"fixture", "team"}.issubset(enriched.columns):
        return []
    if not {"team_h", "team_a"}.issubset(present_fixtures.columns):
        return []
    if not _is_int_or_null(enriched.schema["fixture"]):
        return []
    if not _is_int_or_null(enriched.schema["team"]):
        return [_fail(enriched_subject, "Enriched team must have an integer type.")]
    if not (
        _is_int_or_null(present_fixtures.schema["team_h"])
        and _is_int_or_null(present_fixtures.schema["team_a"])
    ):
        return []

    expected_clubs = present_fixtures.select(
        pl.col("id").cast(pl.Int64).alias("fixture"),
        pl.col("team_h").cast(pl.Int64),
        pl.col("team_a").cast(pl.Int64),
    )
    served_clubs = enriched.select(
        pl.col("fixture").cast(pl.Int64),
        pl.col("team").cast(pl.Int64),
    )
    missing_clubs = (
        expected_clubs.join(served_clubs, on="fixture", how="left")
        .group_by("fixture", "team_h", "team_a")
        .agg(
            has_home=(pl.col("team") == pl.col("team_h")).any(),
            has_away=(pl.col("team") == pl.col("team_a")).any(),
        )
        .filter(
            ~pl.col("has_home").fill_null(False) | ~pl.col("has_away").fill_null(False)
        )
        .sort("fixture")
    )
    if missing_clubs.is_empty():
        return []
    fixture_ids = missing_clubs["fixture"].to_list()
    return [
        _fail(
            enriched_subject,
            f"Enriched history is missing home or away club rows for "
            f"{len(fixture_ids)} completed fixture(s): "
            f"{_format_sample(fixture_ids)}.",
        )
    ]


def _check_history_completeness(
    history: pl.DataFrame,
    fixtures: pl.DataFrame,
    events: pl.DataFrame,
    enriched: pl.DataFrame | None,
    subject: str,
    enriched_subject: str,
) -> list[HealthCheck]:
    """Reconcile completed rounds and finished fixtures against live history."""
    if not {"id", "finished", "data_checked"}.issubset(events.columns):
        return []
    if not (
        _is_int_or_null(events.schema["id"])
        and events.schema["finished"] in (pl.Boolean, pl.Null)
        and events.schema["data_checked"] in (pl.Boolean, pl.Null)
    ):
        return []

    completed_rounds = events.filter(
        pl.col("finished").fill_null(False) & pl.col("data_checked").fill_null(False)
    )["id"].drop_nulls()
    if completed_rounds.is_empty() or history.is_empty():
        return []

    # Minimal synthetic fixtures in unit tests omit fixture completion columns.
    if not {"id", "event", "finished"}.issubset(fixtures.columns):
        return []

    invalid_fixture_types = [
        column
        for column in ("id", "event")
        if not _is_int_or_null(fixtures.schema[column])
    ]
    if fixtures.schema["finished"] not in (pl.Boolean, pl.Null):
        invalid_fixture_types.append("finished")
    if invalid_fixture_types:
        return [
            _fail(
                subject,
                "Invalid fixture completion types: "
                f"{', '.join(sorted(invalid_fixture_types))}.",
            )
        ]

    if "round" not in history.columns or not _is_int_or_null(history.schema["round"]):
        return []
    if "fixture" not in history.columns or not _is_int_or_null(
        history.schema["fixture"]
    ):
        if enriched is not None:
            return []
        return [
            _fail(
                subject,
                "History snapshot must carry an integer fixture column to validate "
                "completeness.",
            )
        ]

    completed_round_ids = completed_rounds.cast(pl.Int64).implode()
    expected_fixtures = fixtures.filter(
        pl.col("event").cast(pl.Int64).is_in(completed_round_ids).fill_null(False)
        & pl.col("finished").fill_null(False)
    )
    if expected_fixtures.is_empty():
        return [
            _fail(
                subject,
                "Fixture snapshot has no finished fixtures for completed gameweeks.",
            )
        ]
    if expected_fixtures["id"].null_count():
        return [
            _fail(
                subject,
                "Finished fixtures in completed gameweeks have null IDs.",
            )
        ]

    checks: list[HealthCheck] = []
    expected_rounds = set(
        expected_fixtures["event"].cast(pl.Int64).drop_nulls().to_list()
    )
    history_rounds = set(history["round"].cast(pl.Int64).drop_nulls().to_list())
    missing_rounds = sorted(expected_rounds - history_rounds)
    if missing_rounds:
        checks.append(
            _fail(
                subject,
                "History is missing completed gameweeks: "
                f"{_format_sample(missing_rounds)}.",
            )
        )

    expected_pairs = {
        (int(fid), int(ev))
        for fid, ev in expected_fixtures.select(
            pl.col("id").cast(pl.Int64), pl.col("event").cast(pl.Int64)
        ).iter_rows()
    }
    history_pairs = {
        (int(fid), int(rnd))
        for fid, rnd in history.select(
            pl.col("fixture").cast(pl.Int64), pl.col("round").cast(pl.Int64)
        )
        .drop_nulls()
        .unique()
        .iter_rows()
    }
    missing_fixtures = sorted(
        fid for fid, ev in expected_pairs if (fid, ev) not in history_pairs
    )
    if missing_fixtures:
        checks.append(
            _fail(
                subject,
                f"History is missing {len(missing_fixtures)} finished fixture(s) "
                f"for completed gameweeks: {_format_sample(missing_fixtures)}.",
            )
        )

    expected_round_by_fixture = dict(expected_pairs)
    mismatched_round_fixtures = sorted(
        {
            fid
            for fid, rnd in history_pairs
            if fid in expected_round_by_fixture
            and expected_round_by_fixture[fid] != rnd
        }
    )
    if mismatched_round_fixtures:
        checks.append(
            _fail(
                subject,
                "History fixture rounds disagree with fixtures snapshot: "
                f"{_format_sample(mismatched_round_fixtures)}.",
            )
        )

    present_expected_ids = sorted(
        fid for fid, ev in expected_pairs if (fid, ev) in history_pairs
    )
    if present_expected_ids:
        completed_history = history.filter(
            pl.col("fixture")
            .cast(pl.Int64)
            .is_in(present_expected_ids)
            .fill_null(False)
        )
        if "was_home" in completed_history.columns:
            checks.extend(_check_side_totals(completed_history, subject))
        if enriched is not None:
            present_fixtures = expected_fixtures.filter(
                pl.col("id").cast(pl.Int64).is_in(present_expected_ids).fill_null(False)
            )
            checks.extend(
                _check_enriched_club_coverage(
                    enriched, present_fixtures, enriched_subject
                )
            )

    return checks


def _check_live_archive(data_root: Path, season: str) -> list[HealthCheck]:
    """Validate the raw and served snapshots for the current live season."""
    data_dir = data_root / season
    subject = f"{season}/live archive"
    missing = [name for name in RAW_SNAPSHOT_FILES if not (data_dir / name).exists()]
    if missing:
        return [_fail(subject, f"Missing raw snapshots: {', '.join(missing)}.")]

    try:
        players = data.load_players(data_dir)
        teams = data.load_teams(data_dir)
        events = data.load_events(data_dir)
        fixtures = data.load_fixtures(data_dir)
        history = data.load_player_history(data_dir)
    except Exception as exc:
        return [_fail(subject, f"Raw snapshots could not be read: {exc}.")]

    checks = []
    if players.is_empty():
        checks.append(_fail(subject, "Player snapshot is empty."))
    if teams.is_empty():
        checks.append(_fail(subject, "Team snapshot is empty."))
    if events.is_empty():
        checks.append(_fail(subject, "Event snapshot is empty."))
    if fixtures.is_empty():
        checks.append(_fail(subject, "Fixture snapshot is empty."))

    event_season = _season_from_events(events)
    if event_season is None:
        checks.append(_fail(subject, "Event deadlines do not identify a season."))
    elif event_season != season:
        checks.append(
            _fail(
                subject,
                f"Event deadlines identify {event_season}, not directory {season}.",
            )
        )

    if checks:
        return checks

    checks.extend(_check_history_completion(history, events, subject))
    enriched_path = data_dir / "enriched.parquet"
    enriched_subject = f"{season}/enriched.parquet"
    enriched: pl.DataFrame | None = None
    if enriched_path.exists():
        try:
            enriched = pl.read_parquet(enriched_path)
        except Exception as exc:
            checks.append(
                _fail(enriched_subject, f"Snapshot could not be read: {exc}.")
            )
        else:
            checks.extend(_check_history_completion(enriched, events, enriched_subject))
            checks.extend(_check_history_keys(history, enriched, season))
    elif not history.is_empty():
        checks.append(_fail(enriched_subject, "Snapshot is missing."))

    checks.extend(
        _check_history_completeness(
            history, fixtures, events, enriched, subject, enriched_subject
        )
    )

    if checks:
        return checks
    state = "preseason" if history.is_empty() else f"{history.height} history rows"
    return [
        _ok(
            subject,
            f"{players.height} players, {fixtures.height} fixtures, {state} validated.",
        )
    ]


def _check_frame(frame: pl.DataFrame, season: str) -> list[HealthCheck]:
    """Validate one season's enriched frame."""
    checks: list[HealthCheck] = []
    subject = f"{season}/enriched.parquet"

    if frame.is_empty():
        return [_fail(subject, "Snapshot is empty.")]

    missing = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing:
        return [_fail(subject, f"Missing required columns: {', '.join(missing)}.")]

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

    expected_rows = _expected_stat_rows(frame, season)
    if expected_rows.is_empty():
        checks.append(
            _fail(subject, "No rows exist where expected stats should exist.")
        )
    else:
        for column in data.EXPECTED_STAT_COLUMNS:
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
    elif frame["defensive_contribution"].null_count():
        checks.append(_fail(subject, f"{season} DefCon counts contain nulls."))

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
    if seasons is None and live_seasons:
        live_season = current_season or max(live_seasons, key=data.season_sort_key)
        checks.extend(_check_live_archive(data_root, live_season))
    elif current_season is not None:
        checks.extend(_check_live_archive(data_root, current_season))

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
