"""Validate point-in-time fixture and player Parquet snapshots."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

import polars as pl

from fpl_analytics_engine import archive, data

FIXTURE_SNAPSHOT_START_SEASON = "2026-27"
PLAYER_SNAPSHOT_START_SEASON = "2026-27"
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
