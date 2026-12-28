"""Validate local Parquet snapshots before serving analytics."""

from __future__ import annotations

import argparse
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import polars as pl

from fpl_analytics_engine import archive, backfill, data
from fpl_analytics_engine.domain import DEFCON_THRESHOLDS

BASE_EXPECTED_SEASONS = ("2022-23", "2023-24", "2024-25", "2025-26")
DEFCON_START_SEASON = "2025-26"
FIXTURE_SNAPSHOT_START_SEASON = "2026-27"
PLAYER_SNAPSHOT_START_SEASON = "2026-27"
PARTIAL_EXPECTED_STAT_SEASON = "2022-23"
PARTIAL_EXPECTED_STAT_START_GW = 16
# Re-export the shared xGI rounding tolerance used by backfill repair.
XGI_RECONCILIATION_TOLERANCE = backfill.XGI_RECONCILIATION_TOLERANCE
_XGI_FLOAT_EPSILON = backfill.XGI_FLOAT_EPSILON
EXPECTED_STARTERS_PER_SIDE = 11
FULL_MATCH_MINUTES = 90
# Across all 1,060 completed fixture sides in 2025-26 and 2026-27, sub-capped
# effective side minutes lie in [984, 1018]. A 950-minute floor tolerates up
# to ~34 minutes of unreplaced late injury while catching missing starters
# even on high-substitution red-card sides.
MIN_EFFECTIVE_SIDE_MINUTES = 950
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


def _matches_expected_dtype(actual: pl.DataType, expected: type[pl.DataType]) -> bool:
    """Return whether ``actual`` matches the dtype family of ``expected``."""
    if expected == pl.Int64:
        return actual.is_integer()
    if expected == pl.Float64:
        return actual.is_float()
    return actual == expected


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
    checks: list[HealthCheck] = []
    if "was_home" not in completed_history.columns:
        checks.append(
            _fail(subject, "History snapshot is missing required was_home column.")
        )
    if "minutes" not in completed_history.columns:
        checks.append(
            _fail(subject, "History snapshot is missing required minutes column.")
        )
    if checks:
        return checks

    if completed_history.schema["was_home"] not in (pl.Boolean, pl.Null):
        return [_fail(subject, "History was_home must have a boolean type.")]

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

    has_valid_starts = False
    if "starts" in valid_sides.columns:
        if not _is_int_or_null(valid_sides.schema["starts"]):
            checks.append(_fail(subject, "History starts must have an integer type."))
        else:
            starts_expr = pl.col("starts").cast(pl.Int64)
            bad_start_vals = valid_sides.filter(
                starts_expr.is_null() | ~starts_expr.is_in([0, 1])
            ).height
            if bad_start_vals:
                checks.append(
                    _fail(
                        subject,
                        f"{bad_start_vals} completed-fixture history rows have "
                        "null or out-of-range starts values.",
                    )
                )
            else:
                has_valid_starts = True
                bad_starts = (
                    valid_sides.group_by(pl.col("fixture").cast(pl.Int64), "was_home")
                    .agg(starts_sum=starts_expr.sum())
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

    minutes_ok = True
    if not _is_int_or_null(valid_sides.schema["minutes"]):
        checks.append(_fail(subject, "History minutes must have an integer type."))
        minutes_ok = False
    else:
        mins_raw = pl.col("minutes").cast(pl.Int64)
        bad_minute_vals = valid_sides.filter(
            mins_raw.is_null() | (mins_raw < 0) | (mins_raw > FULL_MATCH_MINUTES)
        ).height
        if bad_minute_vals:
            checks.append(
                _fail(
                    subject,
                    f"{bad_minute_vals} completed-fixture history rows have "
                    f"null or out-of-range minutes values.",
                )
            )
            minutes_ok = False

    has_valid_red_cards = False
    red_cards_ok = True
    if "red_cards" in valid_sides.columns:
        if not _is_int_or_null(valid_sides.schema["red_cards"]):
            checks.append(
                _fail(subject, "History red_cards must have an integer type.")
            )
            red_cards_ok = False
        else:
            red_raw = pl.col("red_cards").cast(pl.Int64)
            bad_red_vals = valid_sides.filter(
                red_raw.is_null() | ~red_raw.is_in([0, 1])
            ).height
            if bad_red_vals:
                checks.append(
                    _fail(
                        subject,
                        f"{bad_red_vals} completed-fixture history rows have "
                        "null or out-of-range red_cards values.",
                    )
                )
                red_cards_ok = False
            else:
                has_valid_red_cards = True

    if minutes_ok and red_cards_ok:
        mins_expr = pl.col("minutes").cast(pl.Int64)
        framed = valid_sides.with_columns(pl.col("fixture").cast(pl.Int64))
        if has_valid_red_cards and has_valid_starts:
            starts_col = pl.col("starts").cast(pl.Int64)
            red_col = pl.col("red_cards").cast(pl.Int64)
            # Cap substitute red-card credit by the shortest non-red starter
            # on that side so a late sub dismissal cannot mask missing players.
            framed = framed.with_columns(
                pl.when((starts_col > 0) & (red_col == 0))
                .then(mins_expr)
                .otherwise(None)
                .min()
                .over("fixture", "was_home")
                .fill_null(FULL_MATCH_MINUTES)
                .alias("_min_non_red_starter_mins")
            )
            red_lost_expr = (
                pl.when((red_col > 0) & (mins_expr > 0) & (starts_col > 0))
                .then((FULL_MATCH_MINUTES - mins_expr).clip(lower_bound=0))
                .when((red_col > 0) & (mins_expr > 0) & (starts_col == 0))
                .then(
                    (
                        FULL_MATCH_MINUTES
                        - pl.col("_min_non_red_starter_mins")
                        - mins_expr
                    ).clip(lower_bound=0)
                )
                .otherwise(0)
            )
        else:
            # Require starts metadata before granting red-card minute credit
            # so a late substitute dismissal cannot mask a missing starter.
            red_lost_expr = pl.lit(0, dtype=pl.Int64)

        low_minutes = (
            framed.group_by("fixture", "was_home")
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


def _check_fixture_stat_participants(
    completed_history: pl.DataFrame,
    present_fixtures: pl.DataFrame,
    subject: str,
) -> list[HealthCheck]:
    """Require players listed in fixture stats to appear in raw history."""
    if "stats" not in present_fixtures.columns:
        return []
    if (
        "element" not in completed_history.columns
        or not _is_int_or_null(completed_history.schema["element"])
        or "was_home" not in completed_history.columns
        or completed_history.schema["was_home"] not in (pl.Boolean, pl.Null)
    ):
        return []

    history_sides: dict[tuple[int, int], bool | None] = {
        (int(fid), int(eid)): (None if was_home is None else bool(was_home))
        for fid, eid, was_home in completed_history.select(
            pl.col("fixture").cast(pl.Int64),
            pl.col("element").cast(pl.Int64),
            pl.col("was_home"),
        )
        .filter(pl.col("fixture").is_not_null() & pl.col("element").is_not_null())
        .iter_rows()
    }

    malformed_fixtures: set[int] = set()
    missing_entries: set[tuple[int, int]] = set()
    side_mismatches: set[tuple[int, int]] = set()
    for fid, raw_stats in present_fixtures.select(
        pl.col("id").cast(pl.Int64), pl.col("stats")
    ).iter_rows():
        fixture_id = int(fid)
        if raw_stats is None:
            continue
        if isinstance(raw_stats, str):
            try:
                parsed = json.loads(raw_stats)
            except json.JSONDecodeError:
                malformed_fixtures.add(fixture_id)
                continue
        elif isinstance(raw_stats, list):
            parsed = raw_stats
        else:
            malformed_fixtures.add(fixture_id)
            continue
        if not isinstance(parsed, list):
            malformed_fixtures.add(fixture_id)
            continue

        for stat_entry in parsed:
            if not isinstance(stat_entry, dict):
                malformed_fixtures.add(fixture_id)
                continue
            for side_key, expected_home in (("h", True), ("a", False)):
                records = stat_entry.get(side_key)
                if not isinstance(records, list):
                    malformed_fixtures.add(fixture_id)
                    continue
                for record in records:
                    if not isinstance(record, dict):
                        malformed_fixtures.add(fixture_id)
                        continue
                    element_id = record.get("element")
                    if not isinstance(element_id, int) or isinstance(element_id, bool):
                        malformed_fixtures.add(fixture_id)
                        continue
                    key = (fixture_id, element_id)
                    if key not in history_sides:
                        missing_entries.add(key)
                    elif (
                        history_sides[key] is not None
                        and history_sides[key] != expected_home
                    ):
                        side_mismatches.add(key)

    checks: list[HealthCheck] = []
    if malformed_fixtures:
        checks.append(
            _fail(
                subject,
                f"Malformed fixture stats records on {len(malformed_fixtures)} "
                f"completed fixture(s): {_format_sample(sorted(malformed_fixtures))}.",
            )
        )
    if missing_entries:
        labels = [
            f"fixture {fid} element {eid}" for fid, eid in sorted(missing_entries)
        ]
        checks.append(
            _fail(
                subject,
                f"History is missing {len(labels)} player(s) recorded in "
                f"fixture stats: {_format_sample(labels)}.",
            )
        )
    if side_mismatches:
        labels = [
            f"fixture {fid} element {eid}" for fid, eid in sorted(side_mismatches)
        ]
        checks.append(
            _fail(
                subject,
                f"History home/away side disagrees with fixture stats for "
                f"{len(labels)} player(s): {_format_sample(labels)}.",
            )
        )
    return checks


def _check_enriched_club_coverage(
    enriched: pl.DataFrame,
    present_fixtures: pl.DataFrame,
    subject: str,
    enriched_subject: str,
) -> list[HealthCheck]:
    """Require enriched history to represent both fixture clubs."""
    if enriched.is_empty():
        return []
    if "team" not in enriched.columns:
        return [
            _fail(
                enriched_subject,
                "Enriched history is missing required team column.",
            )
        ]
    if "fixture" not in enriched.columns or not _is_int_or_null(
        enriched.schema["fixture"]
    ):
        return []
    if not _is_int_or_null(enriched.schema["team"]):
        return [_fail(enriched_subject, "Enriched team must have an integer type.")]
    if not {"team_h", "team_a"}.issubset(present_fixtures.columns):
        return [
            _fail(
                subject,
                "Fixture snapshot is missing required team_h or team_a columns.",
            )
        ]
    if not (
        _is_int_or_null(present_fixtures.schema["team_h"])
        and _is_int_or_null(present_fixtures.schema["team_a"])
    ):
        return [
            _fail(
                subject,
                "Fixture team_h and team_a must have integer types.",
            )
        ]
    if (
        present_fixtures["team_h"].null_count()
        or present_fixtures["team_a"].null_count()
    ):
        return [
            _fail(
                subject,
                "Finished fixtures have null team_h or team_a values.",
            )
        ]

    checks: list[HealthCheck] = []
    present_fixture_ids = present_fixtures["id"].cast(pl.Int64).implode()
    null_enriched_teams = enriched.filter(
        pl.col("fixture").cast(pl.Int64).is_in(present_fixture_ids).fill_null(False)
        & pl.col("team").is_null()
    ).height
    if null_enriched_teams:
        checks.append(
            _fail(
                enriched_subject,
                f"{null_enriched_teams} completed-fixture enriched rows have "
                "null team values.",
            )
        )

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
    if not missing_clubs.is_empty():
        fixture_ids = missing_clubs["fixture"].to_list()
        checks.append(
            _fail(
                enriched_subject,
                f"Enriched history is missing home or away club rows for "
                f"{len(fixture_ids)} completed fixture(s): "
                f"{_format_sample(fixture_ids)}.",
            )
        )
    return checks


def _check_enriched_parity(
    history: pl.DataFrame,
    enriched: pl.DataFrame,
    enriched_subject: str,
) -> list[HealthCheck]:
    """Require enriched minutes, starts and points to match raw history."""
    if history.is_empty() or enriched.is_empty():
        return []
    keys = ("element", "fixture", "round")
    if not all(
        col in history.columns
        and col in enriched.columns
        and _is_int_or_null(history.schema[col])
        and _is_int_or_null(enriched.schema[col])
        for col in keys
    ):
        return []

    checks: list[HealthCheck] = []
    for col in ("minutes", "starts", "total_points"):
        if col == "total_points" and (
            col not in history.columns or not history.schema[col].is_integer()
        ):
            checks.append(
                _fail(enriched_subject, "Raw total_points must be present and integer.")
            )
            continue
        if col not in history.columns:
            continue
        if col not in enriched.columns:
            checks.append(
                _fail(
                    enriched_subject,
                    f"Enriched history is missing required {col} column.",
                )
            )
            continue
        if not _is_int_or_null(enriched.schema[col]):
            checks.append(
                _fail(
                    enriched_subject,
                    f"Enriched {col} must have an integer type.",
                )
            )
            continue
        if not _is_int_or_null(history.schema[col]):
            continue
        raw_df = history.select(
            *(pl.col(k).cast(pl.Int64) for k in keys),
            pl.col(col).cast(pl.Int64).alias("_raw_val"),
        )
        served_df = enriched.select(
            *(pl.col(k).cast(pl.Int64) for k in keys),
            pl.col(col).cast(pl.Int64).alias("_served_val"),
        )
        mismatches = (
            raw_df.join(served_df, on=list(keys), how="inner")
            .filter(pl.col("_raw_val").ne_missing(pl.col("_served_val")))
            .height
        )
        if mismatches:
            checks.append(
                _fail(
                    enriched_subject,
                    f"Enriched {col} differs from raw history on {mismatches} row(s).",
                )
            )
    return checks


def _check_history_completeness(
    history: pl.DataFrame,
    fixtures: pl.DataFrame,
    events: pl.DataFrame,
    enriched: pl.DataFrame | None,
    subject: str,
    enriched_subject: str,
) -> list[HealthCheck]:
    """Reconcile completed rounds and finished fixtures against history."""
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

    missing_fixture_cols = sorted({"id", "event", "finished"} - set(fixtures.columns))
    if missing_fixture_cols:
        return [
            _fail(
                subject,
                "Fixture snapshot missing required completeness columns: "
                f"{', '.join(missing_fixture_cols)}.",
            )
        ]

    invalid_fixture_types = [
        column
        for column in ("id", "event")
        if not _is_int_or_null(fixtures.schema[column])
    ]
    if fixtures.schema["finished"] not in (pl.Boolean, pl.Null):
        invalid_fixture_types.append("finished")
    for flag_col in ("finished_provisional", "started"):
        if flag_col in fixtures.columns and (
            fixtures.schema[flag_col] not in (pl.Boolean, pl.Null)
        ):
            invalid_fixture_types.append(flag_col)
    for int_col in ("minutes", "team_h_score", "team_a_score"):
        if int_col in fixtures.columns and not _is_int_or_null(
            fixtures.schema[int_col]
        ):
            invalid_fixture_types.append(int_col)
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

    checks: list[HealthCheck] = []
    non_null_fixture_ids = fixtures.filter(pl.col("id").is_not_null()).select(
        pl.col("id").cast(pl.Int64)
    )
    duplicate_fixture_ids = (
        non_null_fixture_ids.filter(pl.col("id").is_duplicated())["id"]
        .unique()
        .sort()
        .to_list()
    )
    if duplicate_fixture_ids:
        checks.append(
            _fail(
                subject,
                "Fixture snapshot contains duplicate fixture IDs: "
                f"{_format_sample(duplicate_fixture_ids)}.",
            )
        )

    all_fixture_meta: dict[int, tuple[int | None, bool]] = {}
    for fid, ev, fin in (
        fixtures.filter(pl.col("id").is_not_null())
        .select(
            pl.col("id").cast(pl.Int64),
            pl.col("event").cast(pl.Int64),
            pl.col("finished").fill_null(False),
        )
        .iter_rows()
    ):
        all_fixture_meta[int(fid)] = (None if ev is None else int(ev), bool(fin))

    completed_round_ids = completed_rounds.cast(pl.Int64)
    completed_round_set = set(completed_round_ids.to_list())
    expected_fixtures = fixtures.filter(
        pl.col("event")
        .cast(pl.Int64)
        .is_in(completed_round_ids.implode())
        .fill_null(False)
        & pl.col("finished").fill_null(False)
    )
    if expected_fixtures.is_empty():
        checks.append(
            _fail(
                subject,
                "Fixture snapshot has no finished fixtures for completed gameweeks.",
            )
        )
        return checks
    if expected_fixtures["id"].null_count():
        checks.append(
            _fail(
                subject,
                "Finished fixtures in completed gameweeks have null IDs.",
            )
        )
        return checks

    # Distinguish genuine blank rounds (zero fixtures assigned to the round)
    # from stale fixtures snapshots where scheduled fixtures are not finished.
    rounds_with_assigned_fixtures = set(
        fixtures.filter(
            pl.col("event")
            .cast(pl.Int64)
            .is_in(completed_round_ids.implode())
            .fill_null(False)
        )["event"]
        .cast(pl.Int64)
        .drop_nulls()
        .to_list()
    )
    expected_rounds = set(
        expected_fixtures["event"].cast(pl.Int64).drop_nulls().to_list()
    )
    stale_completed_rounds = sorted(
        (completed_round_set & rounds_with_assigned_fixtures) - expected_rounds
    )
    if stale_completed_rounds:
        checks.append(
            _fail(
                subject,
                "Fixture snapshot has no finished fixtures for completed "
                f"gameweek(s): {_format_sample(stale_completed_rounds)}.",
            )
        )

    # Reject unfinished fixtures inside completed rounds that nonetheless carry
    # match-played evidence (provisional finish, started, minutes, or scores),
    # while leaving genuine postponements (0 minutes, unstarted, null scores)
    # untouched.
    unfinished_in_completed = fixtures.filter(
        pl.col("event")
        .cast(pl.Int64)
        .is_in(completed_round_ids.implode())
        .fill_null(False)
        & ~pl.col("finished").fill_null(False)
    )
    if not unfinished_in_completed.is_empty():
        played_signals: list[pl.Expr] = []
        for flag_col in ("finished_provisional", "started"):
            if flag_col in unfinished_in_completed.columns:
                played_signals.append(pl.col(flag_col).fill_null(False))
        if "minutes" in unfinished_in_completed.columns:
            played_signals.append(pl.col("minutes").cast(pl.Int64).fill_null(0) > 0)
        for score_col in ("team_h_score", "team_a_score"):
            if score_col in unfinished_in_completed.columns:
                played_signals.append(pl.col(score_col).is_not_null())
        if played_signals:
            contradictory = unfinished_in_completed.filter(
                pl.any_horizontal(played_signals)
            )
            if not contradictory.is_empty():
                bad_ids = (
                    contradictory["id"]
                    .cast(pl.Int64)
                    .drop_nulls()
                    .unique()
                    .sort()
                    .to_list()
                )
                detail = (
                    _format_sample(bad_ids)
                    if bad_ids
                    else f"{contradictory.height} fixture(s) with null ID"
                )
                checks.append(
                    _fail(
                        subject,
                        "Completed gameweek fixture(s) have contradictory "
                        f"unfinished status: {detail}.",
                    )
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

    unknown_fixtures = sorted(
        {fid for fid, _ in history_pairs if fid not in all_fixture_meta}
    )
    if unknown_fixtures:
        checks.append(
            _fail(
                subject,
                f"History references {len(unknown_fixtures)} fixture(s) absent "
                f"from fixtures snapshot: {_format_sample(unknown_fixtures)}.",
            )
        )

    unfinished_history_fixtures = sorted(
        {
            fid
            for fid, _ in history_pairs
            if fid in all_fixture_meta and not all_fixture_meta[fid][1]
        }
    )
    if unfinished_history_fixtures:
        checks.append(
            _fail(
                subject,
                "History references unfinished fixture(s): "
                f"{_format_sample(unfinished_history_fixtures)}.",
            )
        )

    mismatched_round_fixtures = sorted(
        {
            fid
            for fid, rnd in history_pairs
            if fid in all_fixture_meta and all_fixture_meta[fid][0] != rnd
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
        checks.extend(_check_side_totals(completed_history, subject))
        present_fixtures = expected_fixtures.filter(
            pl.col("id").cast(pl.Int64).is_in(present_expected_ids).fill_null(False)
        )
        checks.extend(
            _check_fixture_stat_participants(
                completed_history, present_fixtures, subject
            )
        )
        if enriched is not None:
            checks.extend(
                _check_enriched_club_coverage(
                    enriched, present_fixtures, subject, enriched_subject
                )
            )
            checks.extend(_check_enriched_parity(history, enriched, enriched_subject))

    return checks


def _is_single_utc_timestamp(timestamps: pl.Series) -> bool:
    """Return whether unique timestamps hold exactly one UTC ISO value."""
    try:
        return datetime.fromisoformat(timestamps.item()).tzinfo == UTC
    except TypeError, ValueError:
        return False


def _check_fixture_snapshots(
    data_dir: Path,
    fixtures: pl.DataFrame | None = None,
    events: pl.DataFrame | None = None,
) -> list[HealthCheck]:
    """Require the latest cutoff and validate each captured fixture feed.

    A refresh can span multiple gameweeks. Leave earlier gaps empty because
    the current schedule and ratings cannot reconstruct past observations.
    """
    path = data_dir / "fixture_snapshots.parquet"
    subject = f"{data_dir.name}/{path.name}"
    if not path.exists():
        if data.season_sort_key(data_dir.name) < data.season_sort_key(
            FIXTURE_SNAPSHOT_START_SEASON
        ):
            return []
        return [_fail(subject, "Snapshot is missing.")]
    try:
        snapshots = data.load_fixture_snapshots(data_dir)
        if fixtures is None:
            fixtures = data.load_fixtures(data_dir)
        if events is None:
            events = data.load_events(data_dir)
        completed = archive.completed_gameweek_ids(
            events.select("id", "finished", "data_checked").drop_nulls("id").to_dicts()
        )
    except Exception as exc:
        return [_fail(subject, f"Snapshot could not be read: {exc}.")]

    required = ("as_of_gw", *archive.REQUIRED_FIXTURE_SNAPSHOT_COLUMNS)
    missing = sorted({*required, "event"} - set(snapshots.columns))
    if missing:
        return [_fail(subject, f"Missing required columns: {', '.join(missing)}.")]
    invalid = [
        col
        for col in required
        if not snapshots.schema[col].is_integer() or snapshots[col].null_count()
    ]
    if invalid:
        return [_fail(subject, f"Expected non-null integers in {', '.join(invalid)}.")]
    if "id" not in fixtures.columns or not fixtures.schema["id"].is_integer():
        return [_fail(subject, "Cannot reconcile fixture IDs.")]

    checks = []
    expected_ids = set(fixtures["id"])
    if not completed:
        return [_fail(subject, "No completed gameweek for archived history.")]
    latest = max(completed)
    if latest not in snapshots["as_of_gw"]:
        checks.append(
            _fail(
                subject, f"Missing observation for latest completed gameweek: {latest}."
            )
        )

    for (gw,), observed in snapshots.group_by("as_of_gw"):
        if not 1 <= gw <= 38 or gw not in completed:
            checks.append(_fail(subject, f"Invalid as_of_gw: {gw}."))
        if observed.height != len(expected_ids) or set(observed["id"]) != expected_ids:
            checks.append(
                _fail(
                    subject,
                    f"GW{gw} must contain each of the {len(expected_ids)} "
                    "fixture IDs exactly once.",
                )
            )
        if observed["event"].null_count() == observed.height:
            checks.append(_fail(subject, f"GW{gw} has no scheduled fixtures."))
        timestamps = observed["observed_at"].unique()
        if timestamps.len() == 1 and timestamps[0] is None:
            continue
        if not _is_single_utc_timestamp(timestamps):
            checks.append(
                _fail(subject, f"GW{gw} must have a single UTC observed_at timestamp.")
            )
    return checks


def _check_player_snapshots(
    data_dir: Path,
    players: pl.DataFrame | None = None,
    events: pl.DataFrame | None = None,
    enriched: pl.DataFrame | None = None,
) -> list[HealthCheck]:
    """Require the latest cutoff and validate each captured player context.

    Leave earlier gaps empty, as for fixture snapshots, because live player
    records cannot reconstruct past observations. Reconcile each gameweek
    against the players with history up to that cutoff, because
    ``players.parquet`` gains new signings after a snapshot is captured.
    """
    path = data_dir / "player_snapshots.parquet"
    subject = f"{data_dir.name}/{path.name}"
    if not path.exists():
        if data.season_sort_key(data_dir.name) < data.season_sort_key(
            PLAYER_SNAPSHOT_START_SEASON
        ):
            return []
        return [_fail(subject, "Snapshot is missing.")]
    try:
        snapshots = data.load_player_snapshots(data_dir)
        if players is None:
            players = data.load_players(data_dir)
        if events is None:
            events = data.load_events(data_dir)
        if enriched is None:
            enriched = pl.read_parquet(data_dir / "enriched.parquet")
        completed = archive.completed_gameweek_ids(
            events.select("id", "finished", "data_checked").drop_nulls("id").to_dicts()
        )
    except Exception as exc:
        return [_fail(subject, f"Snapshot could not be read: {exc}.")]

    missing = sorted(set(data.PLAYER_SNAPSHOT_SCHEMA) - set(snapshots.columns))
    if missing:
        return [_fail(subject, f"Missing required columns: {', '.join(missing)}.")]
    invalid_types = [
        f"{col} ({snapshots.schema[col]}, expected {dtype})"
        for col, dtype in data.PLAYER_SNAPSHOT_SCHEMA.items()
        if not _matches_expected_dtype(snapshots.schema[col], dtype)
    ]
    if invalid_types:
        return [
            _fail(subject, f"Unexpected column dtypes: {', '.join(invalid_types)}.")
        ]
    null_required = [
        col
        for col in ("as_of_gw", "element", "code", "team", "now_cost")
        if snapshots[col].null_count()
    ]
    if null_required:
        return [
            _fail(subject, f"Expected non-null integers in {', '.join(null_required)}.")
        ]
    if (
        "id" not in players.columns
        or not players.schema["id"].is_integer()
        or players["id"].null_count()
    ):
        return [_fail(subject, "Cannot reconcile player IDs.")]
    if any(
        col not in enriched.columns or not enriched.schema[col].is_integer()
        for col in ("element", "round")
    ):
        return [_fail(subject, "Cannot reconcile player history.")]
    if not completed:
        return [_fail(subject, "No completed gameweek for archived history.")]

    checks = []
    known_ids = set(players["id"].to_list())
    latest = max(completed)
    if latest not in snapshots["as_of_gw"]:
        checks.append(
            _fail(
                subject, f"Missing observation for latest completed gameweek: {latest}."
            )
        )
    for column in ("element", "code", "team", "now_cost"):
        if not (snapshots[column] > 0).all():
            checks.append(_fail(subject, f"Expected positive {column}."))
    # A late refresh can skip gameweeks, so allow any later one in the season.
    tagged = snapshots.drop_nulls("ep_next_gw")
    if not tagged.filter(
        (pl.col("ep_next_gw") <= pl.col("as_of_gw")) | (pl.col("ep_next_gw") > 38)
    ).is_empty():
        checks.append(
            _fail(subject, "Expected as_of_gw < ep_next_gw <= 38 when present.")
        )
    duplicates = snapshots.select("as_of_gw", "element").is_duplicated().sum()
    if duplicates:
        checks.append(
            _fail(subject, f"{duplicates} rows share an as_of_gw and element.")
        )
    ownership = snapshots["selected_by_percent"].drop_nulls()
    if not ownership.is_finite().all() or not ownership.is_between(0, 100).all():
        checks.append(
            _fail(subject, "Expected finite selected_by_percent in [0, 100].")
        )
    for column in ("ep_next", "ep_this"):
        if not snapshots[column].drop_nulls().is_finite().all():
            checks.append(_fail(subject, f"Expected finite {column}."))

    for (gw,), observed in snapshots.group_by("as_of_gw"):
        if not 1 <= gw <= 38 or gw not in completed:
            checks.append(_fail(subject, f"Invalid as_of_gw: {gw}."))
        observed_ids = set(observed["element"].to_list())
        unknown = observed_ids - known_ids
        if unknown:
            checks.append(
                _fail(
                    subject,
                    f"GW{gw} has {len(unknown)} player ID(s) absent from "
                    "players.parquet.",
                )
            )
        played = enriched.filter(pl.col("round") <= gw)["element"].drop_nulls()
        absent = set(played.to_list()) - observed_ids
        if absent:
            checks.append(
                _fail(
                    subject,
                    f"GW{gw} is missing {len(absent)} player(s) with history "
                    "up to that gameweek.",
                )
            )
        if observed["ep_next_gw"].n_unique() != 1:
            checks.append(
                _fail(subject, f"GW{gw} must have a single ep_next_gw value.")
            )
        has_next_gw = observed["ep_next_gw"].null_count() < observed.height
        if (has_next_gw or gw < 38) and observed[
            "ep_next"
        ].null_count() == observed.height:
            checks.append(_fail(subject, f"GW{gw} has all-null ep_next."))
        if not _is_single_utc_timestamp(observed["observed_at"].unique()):
            checks.append(
                _fail(subject, f"GW{gw} must have a single UTC observed_at timestamp.")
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
            if not enriched.is_empty():
                checks.extend(_check_fixture_snapshots(data_dir, fixtures, events))
                checks.extend(
                    _check_player_snapshots(data_dir, players, events, enriched)
                )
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
