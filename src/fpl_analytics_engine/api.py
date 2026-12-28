"""FastAPI gateway exposing point-in-time form and DefCon player views."""

import math
import re
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any, NamedTuple, cast

import polars as pl
import requests
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi import Path as ApiPath

from fpl_analytics_engine import app as fpl_client
from fpl_analytics_engine import (
    archive,
    club,
    data,
    defcon,
    expected_points,
    fixtures,
    form,
    player,
    squad,
)
from fpl_analytics_engine.data_health import DEFCON_START_SEASON
from fpl_analytics_engine.domain import ELEMENT_TYPE_TO_POSITION, Position
from fpl_analytics_engine.schemas import (
    ApiMeta,
    ClubForm,
    ClubFormValidation,
    CurrentPlayerContext,
    DefconCalibrationBin,
    DefconPlayer,
    DefconProbabilityPlayer,
    DefconProbabilityValidation,
    ExpectedPointsBreakdown,
    ExpectedPointsSignalValidation,
    ExpectedPointsValidation,
    FormPlayer,
    FormValidation,
    FplChipAvailability,
    FplChipUsage,
    FplTeam,
    FplTeamPick,
    PlayerDetail,
    PlayerGameweek,
    PlayerSeasonSummary,
    UpcomingFixture,
)

DATA_ROOT = Path("data")
DEFAULT_FDR_HORIZON = 5
STARTING_XI_SIZE = 11
SQUAD_SIZE = 15
AS_OF_GW_DESCRIPTION = (
    "Evaluate the point-in-time view as of this gameweek (defaults to the "
    "latest). Omitting as_of_gw overlays live bootstrap prices and value "
    "ratios; passing as_of_gw keeps prices strictly point-in-time. Live "
    "snapshot fields (current ownership, availability, cards, and set-piece "
    "duties) always use the present-day snapshot and do not change with "
    "as_of_gw."
)
VALIDATION_SEASON_DESCRIPTION = (
    "Archived season to backtest, e.g. 2025-26 (defaults to the live season)."
)
SEASON_PATTERN = r"^\d{4}-\d{2}$"

# Live availability, card, and set-piece fields from the bootstrap snapshot.
LIVE_STATUS_COLUMNS = [
    "status",
    "chance_of_playing_next_round",
    "news",
    "yellow_cards",
    "penalties_order",
    "corners_order",
    "direct_freekicks_order",
]
# Fixture difficulty and live-snapshot overlay, attached to every player view.
FIXTURE_CONTEXT_COLUMNS = [
    "upcoming_fixtures",
    "avg_fdr",
    "next_fixture_gw",
    "next_opponent_name",
    "next_was_home",
    "next_fdr",
    "next_fixtures",
    "current_ownership",
    "club_matches_played",
    *LIVE_STATUS_COLUMNS,
]
# Adds point-in-time value efficiency and playing time, for the form-derived
# tables.
CONTEXT_COLUMNS = [
    "window_xgi90_per_million",
    "season_points_per_million",
    "window_start_rate",
    "window_mins_per_appearance",
    *FIXTURE_CONTEXT_COLUMNS,
]
# Form, expected points, and club form backtests start in 2023-24, the first
# season with full expected stats and per-fixture match context. Only DefCon
# starts later, at DEFCON_START_SEASON (2025-26).
VALIDATION_START_SEASON = "2023-24"
# Columns returned by each endpoint, matching the response models in schemas.
FORM_COLUMNS = [
    "element",
    "web_name",
    "position",
    "team_name",
    "price",
    "window_games",
    "window_minutes",
    "window_xg90",
    "window_xa90",
    "window_xgi90",
    "season_xg90",
    "season_xa90",
    "season_xgi90",
    "delta_xg90",
    "delta_xa90",
    "delta_xgi90",
    "est_xg90",
    "est_xa90",
    "est_xgi90",
    "projected_minutes",
    "projected_xgi",
    "expected_points",
    "expected_points_gw",
    "expected_points_breakdown",
    "expected_points_per_million",
    "expected_points_3gw",
    "expected_points_5gw",
    "window_xg90_per_million",
    "window_xa90_per_million",
    *CONTEXT_COLUMNS,
    "as_of_gw",
]
DEFCON_COLUMNS = [
    "element",
    "web_name",
    "position",
    "team_name",
    "price",
    "window_games",
    "window_minutes",
    "window_defcon_hits",
    "window_defcon_games",
    "window_defcon_hit_rate",
    "window_defcon",
    *CONTEXT_COLUMNS,
    "as_of_gw",
]
DEFCON_PROBABILITY_COLUMNS = [
    "element",
    "web_name",
    "position",
    "team_name",
    "price",
    "window_minutes",
    "window_defcon",
    "games",
    "hits",
    "raw_rate",
    "prob",
    *CONTEXT_COLUMNS,
    "as_of_gw",
]
CLUB_FORM_COLUMNS = [
    "team",
    "team_name",
    "window_matches",
    "season_matches",
    "window_xg_per_match",
    "season_xg_per_match",
    "delta_xg_per_match",
    "window_goals_for_per_match",
    "season_goals_for_per_match",
    "delta_goals_for_per_match",
    "window_xgc_per_match",
    "season_xgc_per_match",
    "delta_xgc_per_match",
    "window_xgd_per_match",
    "season_xgd_per_match",
    "window_goals_against_per_match",
    "season_goals_against_per_match",
    "delta_goals_against_per_match",
    "window_finishing_delta",
    "season_finishing_delta",
    "window_concession_delta",
    "season_concession_delta",
    "window_finishing_delta_total",
    "season_finishing_delta_total",
    "window_concession_delta_total",
    "season_concession_delta_total",
    "window_goal_difference_delta",
    "season_goal_difference_delta",
    "window_goal_difference_delta_total",
    "season_goal_difference_delta_total",
    "attack_form",
    "defence_form",
    "upcoming_fixtures",
    "avg_fdr",
    "next_fixtures",
    "as_of_gw",
]
CLUB_FORM_VALIDATION_COLUMNS = [
    "target",
    "n_predictions",
    "baseline_mae",
    "baseline_plus_form_mae",
    "mae_improvement",
    "mae_improvement_pct",
    "baseline_rmse",
    "baseline_plus_form_rmse",
    "rmse_improvement",
    "rmse_improvement_pct",
]
# Price and playing-time / value context joined onto the probability table by
# element, so it matches the DefCon form view.
PROBABILITY_CONTEXT_COLUMNS = [
    "element",
    "price",
    "window_minutes",
    "window_defcon",
    "window_xgi90_per_million",
    "season_points_per_million",
    "window_start_rate",
    "window_mins_per_appearance",
]
EXPECTED_POINTS_VALIDATION_SIGNALS = [
    "expected_points",
    "projected_xgi",
    "est_xgi90",
]
EXPECTED_POINTS_EP_NEXT_SIGNALS = [
    "available_expected_points",
    "expected_points",
    "ep_next",
    "projected_xgi",
]
DEFAULT_CALIBRATION_BINS = 10
DEFAULT_DEFCON_PROBABILITY_MIN_MINUTES = 60
LIVE_BOOTSTRAP_TTL_SECONDS = 900
LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS = 60
BootstrapFetcher = Callable[[], dict]
EntryPicksFetcher = Callable[[int, int], dict]
EntryTransfersFetcher = Callable[[int], list[dict[str, Any]]]
EntryHistoryFetcher = Callable[[int], dict[str, Any]]
SeasonTeamsLoader = Callable[[str], pl.DataFrame]

# Columns extracted from live bootstrap-static elements for player overlays.
_BOOTSTRAP_INT_COLUMNS = (
    "code",
    "element_type",
    "team",
    "now_cost",
    "cost_change_start",
    "chance_of_playing_next_round",
    "yellow_cards",
    "penalties_order",
    "corners_and_indirect_freekicks_order",
    "direct_freekicks_order",
)
_BOOTSTRAP_FLOAT_COLUMNS = ("selected_by_percent",)
_BOOTSTRAP_STR_COLUMNS = ("web_name", "status", "news")
LIVE_BOOTSTRAP_SCHEMA: dict[str, type[pl.DataType]] = {
    "id": pl.Int64,
    **{name: pl.Int64 for name in _BOOTSTRAP_INT_COLUMNS},
    **{name: pl.Float64 for name in _BOOTSTRAP_FLOAT_COLUMNS},
    **{name: pl.String for name in _BOOTSTRAP_STR_COLUMNS},
}
# Columns extracted from live bootstrap-static events for deadline metadata.
LIVE_EVENTS_SCHEMA: dict[str, type[pl.DataType]] = {
    "id": pl.Int64,
    "deadline_time": pl.String,
    "is_current": pl.Boolean,
    "is_next": pl.Boolean,
}
# Price-derived value ratios recomputed when live prices are overlaid.
_VALUE_RATIO_SPECS = (
    ("window_xg90", "window_xg90_per_million"),
    ("window_xa90", "window_xa90_per_million"),
    ("window_xgi90", "window_xgi90_per_million"),
    ("season_points", "season_points_per_million"),
)


# Signed 64-bit integer bounds accepted by Polars Int64 columns.
_INT64_MIN = -(2**63)
_INT64_MAX = 2**63 - 1


class _BootstrapSeasonMismatchError(ValueError):
    """Raised when live bootstrap events belong to a different season."""


@dataclass
class _LiveBootstrapCacheState:
    """Thread-safe cache state for the live bootstrap snapshot."""

    fetcher: BootstrapFetcher | None = None
    season: str | None = None
    snapshot: pl.DataFrame | None = None
    events: pl.DataFrame | None = None
    expires_at: float | None = None
    refreshing: bool = False
    failed: bool = False
    generation: int = 0


class _LiveBootstrap(NamedTuple):
    """Live bootstrap frames, with whether the last fetch attempt failed."""

    players: pl.DataFrame | None
    events: pl.DataFrame | None
    failed: bool


_LIVE_BOOTSTRAP_LOCK = threading.Lock()
_LIVE_BOOTSTRAP_CONDITION = threading.Condition(_LIVE_BOOTSTRAP_LOCK)
_LIVE_BOOTSTRAP_CACHE = _LiveBootstrapCacheState()


@lru_cache
def _current_season() -> str:
    """Return the latest live-archived season available to serve."""
    return data.latest_archived_season(DATA_ROOT)


def _current_data_dir() -> Path:
    """Return the data directory for the latest live-archived season."""
    return DATA_ROOT / _current_season()


@lru_cache
def _load_history() -> pl.DataFrame:
    """Load and cache current-season history when analytics are available."""
    path = _current_data_dir() / "enriched.parquet"
    if not path.exists():
        return pl.DataFrame()
    return pl.read_parquet(path)


@lru_cache
def _load_fixtures() -> pl.DataFrame:
    """Load and cache the archived fixtures (empty if not yet captured)."""
    return data.load_fixtures(_current_data_dir())


@lru_cache
def _load_fixture_snapshots() -> pl.DataFrame:
    """Load and cache historical fixture snapshots (empty if not captured)."""
    return data.load_fixture_snapshots(_current_data_dir())


@lru_cache
def _load_player_snapshots() -> pl.DataFrame:
    """Load and cache historical player snapshots (empty if not captured)."""
    return data.load_player_snapshots(_current_data_dir())


@lru_cache
def _load_season_fixture_snapshots(season: str) -> pl.DataFrame:
    """Load and cache archived fixture snapshots for one season, if present."""
    if not re.fullmatch(SEASON_PATTERN, season):
        return pl.DataFrame(schema=data.FIXTURE_SNAPSHOT_SCHEMA)
    return data.load_fixture_snapshots(DATA_ROOT / season)


@lru_cache
def _load_season_player_snapshots(season: str) -> pl.DataFrame:
    """Load and cache archived player snapshots for one season, if present."""
    if not re.fullmatch(SEASON_PATTERN, season):
        return pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)
    return data.load_player_snapshots(DATA_ROOT / season)


@lru_cache
def _load_teams() -> pl.DataFrame:
    """Load and cache the team metadata for the fixture-id-to-name bridge."""
    return data.load_teams(_current_data_dir())


@lru_cache
def _load_season_teams(season: str) -> pl.DataFrame:
    """Load and cache team metadata for one archived season, if present."""
    empty = pl.DataFrame(
        schema={"id": pl.Int64, "name": pl.String, "short_name": pl.String}
    )
    if not re.fullmatch(SEASON_PATTERN, season):
        return empty
    path = DATA_ROOT / season / "teams.parquet"
    if not path.exists():
        return empty
    return pl.read_parquet(path)


@lru_cache
def _load_events() -> pl.DataFrame:
    """Load and cache the current gameweek metadata."""
    return data.load_events(_current_data_dir())


@lru_cache
def _load_players_snapshot() -> pl.DataFrame:
    """Load and cache the current player metadata for the live overlay."""
    return data.load_players(_current_data_dir())


@lru_cache
def _load_all_seasons() -> pl.DataFrame:
    """Load and cache every archived season's enriched snapshot."""
    return data.load_all_seasons(DATA_ROOT)


def get_history() -> pl.DataFrame:
    """Return the enriched history (dependency; overridden in tests)."""
    return _load_history()


def get_current_season() -> str:
    """Return the live archived season (dependency; overridden in tests)."""
    return _current_season()


def get_fixtures_data() -> pl.DataFrame:
    """Return the archived fixtures (dependency; overridden in tests)."""
    return _load_fixtures()


def get_fixture_snapshots() -> pl.DataFrame:
    """Return archived per-GW fixture snapshots (dependency; overridable)."""
    if (
        get_fixtures_data in app.dependency_overrides
        and get_fixture_snapshots not in app.dependency_overrides
    ):
        return pl.DataFrame(schema=data.FIXTURE_SNAPSHOT_SCHEMA)
    return _load_fixture_snapshots()


def get_player_snapshots() -> pl.DataFrame:
    """Return archived per-GW player snapshots (dependency; overridable)."""
    if (
        get_history in app.dependency_overrides
        or get_fixtures_data in app.dependency_overrides
    ) and get_player_snapshots not in app.dependency_overrides:
        return pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)
    return _load_player_snapshots()


def get_teams() -> pl.DataFrame:
    """Return the team metadata (dependency; overridden in tests)."""
    return _load_teams()


def get_season_teams_loader() -> SeasonTeamsLoader:
    """Return the per-season teams loader (dependency; overridden in tests)."""
    return _load_season_teams


def get_current_time() -> datetime:
    """Return the current UTC time (dependency; overridden in tests)."""
    return datetime.now(UTC)


def _clear_live_bootstrap_cache() -> None:
    """Reset the in-memory live bootstrap snapshot cache."""
    with _LIVE_BOOTSTRAP_CONDITION:
        _LIVE_BOOTSTRAP_CACHE.fetcher = None
        _LIVE_BOOTSTRAP_CACHE.season = None
        _LIVE_BOOTSTRAP_CACHE.snapshot = None
        _LIVE_BOOTSTRAP_CACHE.events = None
        _LIVE_BOOTSTRAP_CACHE.expires_at = None
        _LIVE_BOOTSTRAP_CACHE.refreshing = False
        _LIVE_BOOTSTRAP_CACHE.failed = False
        _LIVE_BOOTSTRAP_CACHE.generation += 1
        _LIVE_BOOTSTRAP_CONDITION.notify_all()


def _in_int64_range(value: int) -> bool:
    """Return whether ``value`` fits in a signed 64-bit integer."""
    return _INT64_MIN <= value <= _INT64_MAX


def _coerce_optional_int(value: object) -> int | None:
    """Coerce an optional bootstrap int field, returning None if invalid."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if _in_int64_range(value) else None
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer():
            coerced = int(value)
            return coerced if _in_int64_range(coerced) else None
        return None
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            coerced = int(stripped)
        except ValueError:
            return None
        return coerced if _in_int64_range(coerced) else None
    return None


def _coerce_optional_float(value: object) -> float | None:
    """Coerce an optional bootstrap float field (e.g. '24.5'), else None."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        result = float(value)
        return result if math.isfinite(result) else None
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return None
        try:
            result = float(stripped)
        except ValueError:
            return None
        return result if math.isfinite(result) else None
    return None


def _coerce_optional_str(value: object) -> str | None:
    """Coerce an optional bootstrap string field, returning None if absent."""
    return value if isinstance(value, str) else None


def _validate_bootstrap_season(payload: dict, expected_season: str | None) -> None:
    """Reject live bootstrap payloads missing or mismatching season events.

    Require ``events`` to be a non-empty list of dicts whose non-empty
    ``deadline_time`` values are strings, infer the season via
    :func:`archive.detect_season`, and verify it matches ``expected_season``
    when provided.
    """
    events = payload.get("events")
    if (
        not isinstance(events, list)
        or not events
        or not all(isinstance(event, dict) for event in events)
    ):
        raise ValueError("Bootstrap payload events must be a non-empty list of dicts")
    for event in events:
        deadline = event.get("deadline_time")
        if deadline is not None and not isinstance(deadline, str):
            raise ValueError("Bootstrap event deadline_time must be a string")
    detected_season = archive.detect_season(events)
    if not re.fullmatch(SEASON_PATTERN, detected_season):
        raise ValueError(f"Bootstrap payload yielded invalid season: {detected_season}")
    if expected_season is not None and detected_season != expected_season:
        raise _BootstrapSeasonMismatchError(
            f"Bootstrap season {detected_season} does not match expected "
            f"archived season {expected_season}"
        )


def _reconcile_live_snapshot_with_disk(
    live: pl.DataFrame, disk: pl.DataFrame
) -> pl.DataFrame:
    """Replace live rows whose positive ``code`` disagrees with disk.

    Keep live-only player IDs (such as mid-season signings) and rows where
    either snapshot lacks a positive ``code``. When both snapshots supply
    positive codes for the same ``id`` and they disagree, keep the on-disk
    ``players.parquet`` row so endpoints without history joins never attach
    another player's identity or price.
    """
    if (
        live.is_empty()
        or disk.is_empty()
        or "id" not in disk.columns
        or "code" not in disk.columns
    ):
        return live
    disk_aligned = disk.select(
        [
            (
                pl.col(name).cast(dtype, strict=False).alias(name)
                if name in disk.columns
                else pl.lit(None, dtype=dtype).alias(name)
            )
            for name, dtype in LIVE_BOOTSTRAP_SCHEMA.items()
        ]
    ).unique(subset=["id"], keep="last", maintain_order=True)
    mismatched = (
        live.select("id", pl.col("code").alias("_live_code"))
        .join(
            disk_aligned.select("id", pl.col("code").alias("_disk_code")),
            on="id",
            how="inner",
        )
        .filter(
            (pl.col("_live_code") > 0)
            & (pl.col("_disk_code") > 0)
            & (pl.col("_live_code") != pl.col("_disk_code"))
        )
    )
    if mismatched.is_empty():
        return live
    mismatched_ids = mismatched["id"].to_list()
    return pl.concat(
        [
            live.filter(~pl.col("id").is_in(mismatched_ids)),
            disk_aligned.filter(pl.col("id").is_in(mismatched_ids)),
        ],
        how="vertical",
    )


def _parse_bootstrap_players(
    payload: object, expected_season: str | None = None
) -> pl.DataFrame:
    """Parse live bootstrap-static elements into a typed Polars DataFrame.

    Args:
        payload: Decoded JSON payload returned by ``bootstrap-static``.
        expected_season: Archived season label that live ``events`` must match.
            Pass ``None`` to skip the comparison while still requiring valid
            season metadata.

    Returns:
        A Polars DataFrame containing the player columns needed by API
        overlays, deduplicated by ``id`` (keeping the last entry) with explicit
        schema types so mixed or all-null optional fields never break
        inference.

    Raises:
        ValueError: If ``payload`` is not a dict, ``events`` is missing or has
            malformed or mismatched season metadata, ``elements`` is missing or
            empty, or any element is not a dict with a positive Int64 ``id``.
    """
    if not isinstance(payload, dict):
        raise ValueError("Bootstrap payload must be a dict")
    _validate_bootstrap_season(payload, expected_season)
    elements = payload.get("elements")
    if not isinstance(elements, list) or not elements:
        raise ValueError("Bootstrap payload must contain a non-empty elements list")

    columns: dict[str, list[object]] = {name: [] for name in LIVE_BOOTSTRAP_SCHEMA}
    for item in elements:
        if not isinstance(item, dict):
            raise ValueError("Bootstrap element must be a dict")
        raw_id = item.get("id")
        if (
            isinstance(raw_id, bool)
            or not isinstance(raw_id, int)
            or raw_id <= 0
            or raw_id > _INT64_MAX
        ):
            raise ValueError("Bootstrap element must contain a positive Int64 id")
        columns["id"].append(raw_id)
        for name in _BOOTSTRAP_INT_COLUMNS:
            coerced = _coerce_optional_int(item.get(name))
            if name in {"code", "now_cost"} and coerced is not None and coerced <= 0:
                coerced = None
            columns[name].append(coerced)
        for name in _BOOTSTRAP_FLOAT_COLUMNS:
            columns[name].append(_coerce_optional_float(item.get(name)))
        for name in _BOOTSTRAP_STR_COLUMNS:
            columns[name].append(_coerce_optional_str(item.get(name)))

    return pl.DataFrame(columns, schema=LIVE_BOOTSTRAP_SCHEMA).unique(
        subset=["id"], keep="last", maintain_order=True
    )


def _parse_bootstrap_events(payload: dict) -> pl.DataFrame | None:
    """Parse live bootstrap-static events into typed gameweek metadata.

    Return ``None`` instead of raising when the events are unusable, so bad
    deadline metadata falls back to disk without discarding live players whose
    season :func:`_validate_bootstrap_season` has already verified.

    Args:
        payload: Decoded JSON payload returned by ``bootstrap-static``.

    Returns:
        A frame matching ``LIVE_EVENTS_SCHEMA``, or ``None`` when ``events`` is
        missing, empty, malformed, or flags neither a current nor a next
        gameweek.
    """
    events = payload.get("events")
    if not isinstance(events, list) or not events:
        return None

    rows = []
    for item in events:
        if not isinstance(item, dict):
            return None
        gw = _coerce_optional_int(item.get("id"))
        if gw is None or gw <= 0:
            return None
        rows.append(
            {
                "id": gw,
                "deadline_time": _coerce_optional_str(item.get("deadline_time")),
                "is_current": item.get("is_current") is True,
                "is_next": item.get("is_next") is True,
            }
        )
    if not any(row["is_current"] or row["is_next"] for row in rows):
        return None
    return pl.DataFrame(rows, schema=LIVE_EVENTS_SCHEMA)


def _cached_live_bootstrap() -> _LiveBootstrap:
    """Return the cached live frames; the caller must hold the cache lock."""
    return _LiveBootstrap(
        _LIVE_BOOTSTRAP_CACHE.snapshot,
        _LIVE_BOOTSTRAP_CACHE.events,
        _LIVE_BOOTSTRAP_CACHE.failed,
    )


def _load_live_bootstrap(
    fetcher: BootstrapFetcher, expected_season: str | None = None
) -> _LiveBootstrap:
    """Return TTL-cached live player and event frames, or ``None`` for each.

    Release the cache lock before performing network I/O. Warm refreshes serve
    the last good same-season frames immediately to concurrent callers while
    one worker refreshes, cold concurrent callers coalesce on a condition
    variable, and transient failures keep serving the last good frames (or
    ``None``, so callers use the on-disk snapshots) for the error-backoff
    window. Season mismatches count as failures that also discard the cached
    players and events, so callers fall back to disk for both.
    """
    resolved_season = (
        expected_season if expected_season is not None else _current_season()
    )
    with _LIVE_BOOTSTRAP_CONDITION:
        while True:
            now = time.monotonic()
            if (
                _LIVE_BOOTSTRAP_CACHE.fetcher != fetcher
                or _LIVE_BOOTSTRAP_CACHE.season != resolved_season
            ):
                _LIVE_BOOTSTRAP_CACHE.fetcher = fetcher
                _LIVE_BOOTSTRAP_CACHE.season = resolved_season
                _LIVE_BOOTSTRAP_CACHE.snapshot = None
                _LIVE_BOOTSTRAP_CACHE.events = None
                _LIVE_BOOTSTRAP_CACHE.expires_at = None
                _LIVE_BOOTSTRAP_CACHE.refreshing = False
                _LIVE_BOOTSTRAP_CACHE.failed = False
                _LIVE_BOOTSTRAP_CACHE.generation += 1
                _LIVE_BOOTSTRAP_CONDITION.notify_all()

            if (
                _LIVE_BOOTSTRAP_CACHE.expires_at is not None
                and now < _LIVE_BOOTSTRAP_CACHE.expires_at
            ):
                return _cached_live_bootstrap()

            if _LIVE_BOOTSTRAP_CACHE.refreshing:
                # Serve the stale live snapshot immediately on warm refreshes,
                # marked degraded so edge caches do not pin expired data;
                # coalesce cold callers until the in-flight fetch completes.
                if _LIVE_BOOTSTRAP_CACHE.snapshot is not None:
                    return _cached_live_bootstrap()._replace(failed=True)
                _LIVE_BOOTSTRAP_CONDITION.wait()
                continue

            _LIVE_BOOTSTRAP_CACHE.refreshing = True
            generation = _LIVE_BOOTSTRAP_CACHE.generation
            stale = _cached_live_bootstrap()
            break

    snapshot: pl.DataFrame | None = None
    events: pl.DataFrame | None = None
    failed = False
    season_mismatch = False
    try:
        payload = fetcher()
        parsed = _parse_bootstrap_players(payload, expected_season=resolved_season)
        events = _parse_bootstrap_events(payload)
        snapshot = _reconcile_live_snapshot_with_disk(parsed, _load_players_snapshot())
    except _BootstrapSeasonMismatchError:
        failed = True
        season_mismatch = True
    except requests.RequestException, ValueError, TypeError, OverflowError:
        failed = True
    finally:
        with _LIVE_BOOTSTRAP_CONDITION:
            if _LIVE_BOOTSTRAP_CACHE.generation == generation:
                _LIVE_BOOTSTRAP_CACHE.refreshing = False
                _LIVE_BOOTSTRAP_CACHE.failed = failed
                if snapshot is not None:
                    _LIVE_BOOTSTRAP_CACHE.snapshot = snapshot
                    _LIVE_BOOTSTRAP_CACHE.events = events
                    _LIVE_BOOTSTRAP_CACHE.expires_at = (
                        time.monotonic() + LIVE_BOOTSTRAP_TTL_SECONDS
                    )
                elif failed:
                    if season_mismatch:
                        _LIVE_BOOTSTRAP_CACHE.snapshot = None
                        _LIVE_BOOTSTRAP_CACHE.events = None
                    _LIVE_BOOTSTRAP_CACHE.expires_at = (
                        time.monotonic() + LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS
                    )
                _LIVE_BOOTSTRAP_CONDITION.notify_all()

    if season_mismatch:
        return _LiveBootstrap(None, None, failed=True)
    if snapshot is None:
        return stale._replace(failed=True)
    return _LiveBootstrap(snapshot, events, failed=False)


def get_bootstrap_fetcher() -> BootstrapFetcher:
    """Return the live bootstrap fetcher (dependency; overridden in tests)."""
    return fpl_client.get_fpl_bootstrap_live


def get_players_snapshot(
    request: Request,
    fetch_bootstrap: Annotated[BootstrapFetcher, Depends(get_bootstrap_fetcher)],
    current_season: Annotated[str, Depends(get_current_season)],
) -> pl.DataFrame:
    """Return the current player metadata (dependency; overridden in tests).

    Serve live bootstrap players, falling back to ``players.parquet``. Set
    ``request.state.live_data_degraded`` when the live fetch failed, so the
    deployment can shorten the response's edge cache lifetime.
    """
    live = _load_live_bootstrap(fetch_bootstrap, expected_season=current_season)
    if live.failed or live.players is None:
        request.state.live_data_degraded = True
    return live.players if live.players is not None else _load_players_snapshot()


def get_events(
    request: Request,
    fetch_bootstrap: Annotated[BootstrapFetcher, Depends(get_bootstrap_fetcher)],
    current_season: Annotated[str, Depends(get_current_season)],
) -> pl.DataFrame:
    """Return the live gameweek metadata (dependency; overridden in tests).

    Serve live bootstrap events, falling back to ``events.parquet``, and flag
    degraded responses as in :func:`get_players_snapshot`. Unusable events
    also count as degraded, even when the live players are healthy.
    """
    live = _load_live_bootstrap(fetch_bootstrap, expected_season=current_season)
    if live.failed or live.events is None:
        request.state.live_data_degraded = True
    return live.events if live.events is not None else _load_events()


def get_all_seasons() -> pl.DataFrame:
    """Return the cross-season enriched history (dependency; overridden in tests)."""
    return _load_all_seasons()


def _previous_season_history(
    all_seasons: pl.DataFrame, season: str
) -> pl.DataFrame | None:
    """Return archived history for the season immediately before ``season``."""
    if all_seasons.is_empty() or "season" not in all_seasons.columns:
        return None
    earlier = [
        label
        for label in all_seasons["season"].unique().to_list()
        if data.season_sort_key(label) < data.season_sort_key(season)
    ]
    if not earlier:
        return None
    previous = max(earlier, key=data.season_sort_key)
    return all_seasons.filter(pl.col("season") == previous)


def _prior_rates(all_seasons: pl.DataFrame, season: str) -> pl.DataFrame | None:
    """Return the season before ``season`` as per-player per-90 rates."""
    previous = _previous_season_history(all_seasons, season)
    if previous is None or not set(form.EXPECTED_STATS.values()).issubset(
        previous.columns
    ):
        return None
    return form.prior_season_rates(previous)


@lru_cache
def _cached_prior_rates(season: str) -> pl.DataFrame | None:
    """Cache prior-season rates computed from the default archived snapshots."""
    return _prior_rates(_load_all_seasons(), season)


def _resolve_prior_rates(all_seasons: pl.DataFrame, season: str) -> pl.DataFrame | None:
    """Return cached prior rates for default snapshots, or compute for overrides."""
    if not app.dependency_overrides and all_seasons is _load_all_seasons():
        return _cached_prior_rates(season)
    return _prior_rates(all_seasons, season)


def get_prior_rates(
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    season: Annotated[str, Depends(get_current_season)],
) -> pl.DataFrame | None:
    """Return last season's rates for the live season's estimated rates."""
    return _resolve_prior_rates(all_seasons, season)


def _prior_defcon(
    all_seasons: pl.DataFrame, season: str, min_minutes: int
) -> pl.DataFrame | None:
    """Return the season before ``season`` as per-player DefCon counts."""
    previous = _previous_season_history(all_seasons, season)
    if previous is None:
        return None
    return defcon.prior_season_defcon(previous, min_minutes=min_minutes)


@lru_cache(maxsize=32)
def _cached_prior_defcon(season: str, min_minutes: int) -> pl.DataFrame | None:
    """Cache prior-season DefCon counts from the default archived snapshots."""
    return _prior_defcon(_load_all_seasons(), season, min_minutes)


def _resolve_prior_defcon(
    all_seasons: pl.DataFrame,
    season: str,
    min_minutes: int,
    *,
    using_live_history: bool = True,
) -> pl.DataFrame | None:
    """Return cached prior DefCon counts for default snapshots, or compute."""
    if not app.dependency_overrides and all_seasons is _load_all_seasons():
        return _cached_prior_defcon(season, min_minutes)
    if (
        using_live_history
        and get_history in app.dependency_overrides
        and get_all_seasons not in app.dependency_overrides
    ):
        return None
    return _prior_defcon(all_seasons, season, min_minutes)


def _using_default_snapshots(
    history: pl.DataFrame, all_seasons: pl.DataFrame, current_season: str
) -> bool:
    """Return whether model inputs match the cached on-disk snapshots."""
    return (
        not app.dependency_overrides
        and history is _load_history()
        and all_seasons is _load_all_seasons()
        and current_season == _current_season()
    )


def get_entry_picks_fetcher() -> EntryPicksFetcher:
    """Return the FPL entry-picks fetcher (dependency; overridden in tests)."""
    return fpl_client.get_entry_event_picks


def get_entry_transfers_fetcher() -> EntryTransfersFetcher:
    """Return the FPL transfers fetcher (dependency; overridden in tests)."""
    return fpl_client.get_entry_transfers


def get_entry_history_fetcher() -> EntryHistoryFetcher:
    """Return the FPL history fetcher (dependency; overridden in tests)."""
    return fpl_client.get_entry_history


def _latest_gw(history: pl.DataFrame) -> int:
    """Return the most recent gameweek present in the data."""
    if history.is_empty() or "round" not in history.columns:
        return 0
    return cast(int, history["round"].max())


def _resolve_planning_start_gw(events: pl.DataFrame, now: datetime) -> int | None:
    """Return the first unlocked GW, avoiding real events under overrides.

    When a caller overrides ``get_fixtures_data`` without also overriding
    ``get_events`` or ``get_bootstrap_fetcher``, ignore the real events so
    synthetic fixture tests are not filtered against a different live gameweek.
    """
    if get_fixtures_data in app.dependency_overrides and not (
        {get_events, get_bootstrap_fetcher} & app.dependency_overrides.keys()
    ):
        return None
    return fixtures.planning_start_gw(events, now)


def _require_current_history(history: pl.DataFrame) -> None:
    """Reject analytical requests until current-season gameweek data exists."""
    if history.is_empty():
        raise HTTPException(
            status_code=409,
            detail="Current-season analytics are unavailable until GW1 completes.",
        )


def _resolve_as_of_gw(history: pl.DataFrame, as_of_gw: int | None) -> int:
    """Resolve and validate a point-in-time gameweek."""
    latest = _latest_gw(history)
    if as_of_gw is not None and as_of_gw > latest:
        raise HTTPException(
            status_code=422,
            detail=(
                f"as_of_gw {as_of_gw} is beyond the latest available "
                f"gameweek ({latest})."
            ),
        )
    return as_of_gw if as_of_gw is not None else latest


def _validation_history(
    season: str | None,
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    start_season: str = VALIDATION_START_SEASON,
) -> pl.DataFrame:
    """Return the history to backtest: the live season or an archived one.

    The live season keeps the preseason guard; an archived season is read from
    the cross-season snapshot so completed seasons can be validated in full.
    Seasons before ``start_season`` are rejected. By default that is
    ``VALIDATION_START_SEASON`` (2023-24), when full expected stats and
    per-fixture match context begin; DefCon validation passes
    ``DEFCON_START_SEASON`` (2025-26).
    """
    if season is None or season == current_season:
        _require_current_history(history)
        return history
    if data.season_sort_key(season) < data.season_sort_key(start_season):
        raise HTTPException(
            status_code=422,
            detail=f"This backtest needs {start_season} or later archives.",
        )
    selected = (
        all_seasons.filter(pl.col("season") == season)
        if "season" in all_seasons.columns
        else pl.DataFrame()
    )
    if selected.is_empty():
        raise HTTPException(status_code=404, detail=f"Season {season} not found")
    return selected


def _optional_col(
    frame: pl.DataFrame,
    name: str,
    dtype: pl.DataType | type[pl.DataType],
    alias: str | None = None,
) -> pl.Expr:
    """Select and cast an optional column, falling back to typed nulls."""
    expr = (
        pl.col(name).cast(dtype) if name in frame.columns else pl.lit(None, dtype=dtype)
    )
    return expr.alias(alias or name)


def _normalised_text_col(frame: pl.DataFrame, name: str) -> pl.Expr:
    """Select an optional text column and normalise blank strings to nulls."""
    if name not in frame.columns:
        return pl.lit(None, dtype=pl.String).alias(name)
    stripped = pl.col(name).cast(pl.String).str.strip_chars()
    return (
        pl.when(stripped.is_not_null() & (stripped != ""))
        .then(stripped)
        .otherwise(None)
        .alias(name)
    )


def _live_status_exprs(players: pl.DataFrame) -> list[pl.Expr]:
    """Build live availability, card, and set-piece snapshot expressions."""
    return [
        _normalised_text_col(players, "status"),
        _optional_col(players, "chance_of_playing_next_round", pl.Int64),
        _normalised_text_col(players, "news"),
        _optional_col(players, "yellow_cards", pl.Int64),
        _optional_col(players, "penalties_order", pl.Int64),
        _optional_col(
            players,
            "corners_and_indirect_freekicks_order",
            pl.Int64,
            alias="corners_order",
        ),
        _optional_col(players, "direct_freekicks_order", pl.Int64),
    ]


def _optional_code_col(
    frame: pl.DataFrame, name: str = "code", *, alias: str = "code"
) -> pl.Expr:
    """Select a positive Int64 player ``code`` column, else typed nulls."""
    if name not in frame.columns:
        return pl.lit(None, dtype=pl.Int64).alias(alias)
    casted = pl.col(name).cast(pl.Int64, strict=False)
    return (
        pl.when(casted.is_not_null() & (casted > 0))
        .then(casted)
        .otherwise(None)
        .alias(alias)
    )


def _element_codes_from_history(history: pl.DataFrame, gw: int) -> pl.DataFrame:
    """Extract each element's latest positive stable ``code`` up to ``gw``."""
    empty = pl.DataFrame(schema={"element": pl.Int64, "code": pl.Int64})
    if (
        history.is_empty()
        or "element" not in history.columns
        or "code" not in history.columns
    ):
        return empty
    filtered = (
        history.filter(pl.col("round") <= gw) if "round" in history.columns else history
    )
    if filtered.is_empty():
        return empty
    sort_cols = [col for col in ("round", "kickoff_time") if col in filtered.columns]
    ordered = filtered.sort(sort_cols) if sort_cols else filtered
    return (
        ordered.select(
            pl.col("element").cast(pl.Int64, strict=False).alias("element"),
            _optional_code_col(ordered, "code"),
        )
        .filter(pl.col("element").is_not_null())
        .group_by("element")
        .agg(pl.col("code").drop_nulls().last().alias("code"))
    )


def _with_base_code(
    table: pl.DataFrame, element_codes: pl.DataFrame | None
) -> pl.DataFrame:
    """Attach a temporary ``_base_code`` column from ``table`` or history."""
    if "code" in table.columns:
        return table.with_columns(_optional_code_col(table, "code", alias="_base_code"))
    if (
        element_codes is None
        or element_codes.is_empty()
        or not {"element", "code"}.issubset(element_codes.columns)
    ):
        return table.with_columns(pl.lit(None, dtype=pl.Int64).alias("_base_code"))
    codes = (
        element_codes.select(
            pl.col("element").cast(pl.Int64, strict=False).alias("element"),
            _optional_code_col(element_codes, "code", alias="_base_code"),
        )
        .filter(pl.col("element").is_not_null())
        .unique(subset=["element"], keep="last")
    )
    return table.join(codes, on="element", how="left")


def _live_code_matches() -> pl.Expr:
    """Return whether a joined live row matches the base player's ``code``.

    Require equality only when both sides carry a non-null ``code`` so minimal
    synthetic snapshots that omit ``code`` continue matching by element id.
    """
    return (
        pl.col("_base_code").is_null()
        | pl.col("_live_code").is_null()
        | (pl.col("_base_code") == pl.col("_live_code"))
    )


def _empty_live_status() -> dict[str, str | int | None]:
    """Return an all-null live-status payload when a snapshot row is absent."""
    return {column: None for column in LIVE_STATUS_COLUMNS}


def _snapshot_code_matches(row_frame: pl.DataFrame, expected_code: int | None) -> bool:
    """Return whether a one-row snapshot frame matches ``expected_code``.

    Mirror ``_live_code_matches`` by treating a missing or non-positive code on
    either side as a match.
    """
    if expected_code is None or expected_code <= 0 or "code" not in row_frame.columns:
        return True
    live_code = row_frame.select(_optional_code_col(row_frame, "code"))["code"][0]
    return live_code is None or live_code == expected_code


def _live_player_status(
    players: pl.DataFrame,
    element: int,
    *,
    expected_code: int | None = None,
) -> dict[str, str | int | None]:
    """Extract live availability, card, and set-piece fields for one player.

    When both ``expected_code`` and the matched snapshot row carry a positive
    ``code`` and they disagree, return an empty live-status payload rather than
    attaching another player's state.
    """
    if players.is_empty() or "id" not in players.columns:
        return _empty_live_status()
    matched = players.filter(pl.col("id").cast(pl.Int64) == element)
    if matched.is_empty():
        return _empty_live_status()
    row_frame = matched.tail(1)
    if not _snapshot_code_matches(row_frame, expected_code):
        return _empty_live_status()
    return row_frame.select(_live_status_exprs(row_frame)).row(0, named=True)


def _overlay_live_prices(
    table: pl.DataFrame,
    players: pl.DataFrame,
    element_codes: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Overlay live bootstrap prices onto a form table and refresh ratios.

    Keep the historical price whenever the live snapshot is empty, a player is
    absent from it, ``now_cost`` is null or non-positive, or both sides carry
    non-null ``code`` values that disagree. Recompute every price-derived value
    ratio present on ``table`` so ratios stay consistent with the displayed
    ``price``.
    """
    if (
        table.is_empty()
        or players.is_empty()
        or "id" not in players.columns
        or "now_cost" not in players.columns
    ):
        return table

    live_prices = (
        players.select(
            pl.col("id").cast(pl.Int64).alias("element"),
            _optional_code_col(players, "code", alias="_live_code"),
            (pl.col("now_cost").cast(pl.Float64) / 10).alias("_live_price"),
        )
        .filter(pl.col("_live_price").is_finite() & (pl.col("_live_price") > 0))
        .unique(subset=["element"], keep="last")
    )
    if live_prices.is_empty():
        return table

    updated = (
        _with_base_code(table, element_codes)
        .join(live_prices, on="element", how="left")
        .with_columns(
            pl.when(_live_code_matches())
            .then(pl.coalesce(pl.col("_live_price"), pl.col("price")))
            .otherwise(pl.col("price"))
            .alias("price")
        )
        .drop("_base_code", "_live_code", "_live_price")
    )
    ratio_exprs = [
        pl.when(pl.col("price") > 0)
        .then(pl.col(numerator) / pl.col("price"))
        .otherwise(None)
        .alias(ratio_col)
        for numerator, ratio_col in _VALUE_RATIO_SPECS
        if numerator in updated.columns
    ]
    if not ratio_exprs:
        return updated
    return updated.with_columns(ratio_exprs)


def _attach_overlay(
    table: pl.DataFrame,
    players: pl.DataFrame,
    element_codes: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Attach present-day ownership, availability, card, and set-piece fields.

    These bootstrap fields have no per-gameweek history, so they are
    deliberately not point-in-time: the same current snapshot is attached
    regardless of ``as_of_gw``. When both the base table (or ``element_codes``)
    and ``players`` carry non-null ``code`` values that disagree for the same
    ``element``, leave the overlay fields null rather than attaching another
    player's live state.
    """
    overlay_columns = ("current_ownership", *LIVE_STATUS_COLUMNS)
    if players.is_empty() or "id" not in players.columns:
        return table.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("current_ownership"),
            pl.lit(None, dtype=pl.String).alias("status"),
            pl.lit(None, dtype=pl.Int64).alias("chance_of_playing_next_round"),
            pl.lit(None, dtype=pl.String).alias("news"),
            pl.lit(None, dtype=pl.Int64).alias("yellow_cards"),
            pl.lit(None, dtype=pl.Int64).alias("penalties_order"),
            pl.lit(None, dtype=pl.Int64).alias("corners_order"),
            pl.lit(None, dtype=pl.Int64).alias("direct_freekicks_order"),
        )
    overlay = players.select(
        pl.col("id").cast(pl.Int64).alias("element"),
        _optional_code_col(players, "code", alias="_live_code"),
        _optional_col(
            players,
            "selected_by_percent",
            pl.Float64,
            alias="current_ownership",
        ),
        *_live_status_exprs(players),
    ).unique(subset=["element"], keep="last")
    matches = _live_code_matches()
    return (
        _with_base_code(table, element_codes)
        .join(overlay, on="element", how="left")
        .with_columns(
            pl.when(matches).then(pl.col(col)).otherwise(None).alias(col)
            for col in overlay_columns
        )
        .drop("_base_code", "_live_code")
    )


def _resolve_fixtures_as_of(
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    gw: int,
) -> pl.DataFrame:
    """Return point-in-time fixtures for ``gw``."""
    return fixtures.fixtures_as_of(fixtures_data, fixture_snapshots, gw)


def _attach_club_matches(
    table: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    teams: pl.DataFrame,
    players: pl.DataFrame,
    element_codes: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Attach each player's current club completed league matches.

    Always compute from the present-day ``fixtures_data`` snapshot
    (independent of ``as_of_gw``) to match live ``yellow_cards`` disciplinary
    context. Prefer the player's live club id from ``players`` (for mid-season
    transfers) and fall back to resolving ``team_name`` via ``teams`` when it
    is absent or both sides carry non-null ``code`` values that disagree.
    """
    club_matches = fixtures.club_completed_matches(fixtures_data)
    if table.is_empty() or club_matches.is_empty():
        return table.with_columns(
            pl.lit(None, dtype=pl.Int64).alias("club_matches_played")
        )

    live_teams = (
        players.select(
            pl.col("id").cast(pl.Int64).alias("element"),
            _optional_code_col(players, "code", alias="_live_code"),
            pl.col("team").cast(pl.Int64).alias("_live_team"),
        )
        .filter(pl.col("element").is_not_null())
        .unique(subset=["element"], keep="last")
        if not players.is_empty() and {"id", "team"}.issubset(players.columns)
        else pl.DataFrame(
            schema={
                "element": pl.Int64,
                "_live_code": pl.Int64,
                "_live_team": pl.Int64,
            }
        )
    )
    labels = fixtures.team_labels(teams)
    name_teams = (
        labels.select(
            pl.col("name").alias("team_name"),
            pl.col("id").alias("_name_team"),
        ).unique(subset=["team_name"], keep="first")
        if not labels.is_empty()
        else pl.DataFrame(schema={"team_name": pl.String, "_name_team": pl.Int64})
    )

    with_team = (
        _with_base_code(table, element_codes)
        .join(live_teams, on="element", how="left")
        .with_columns(
            pl.when(_live_code_matches())
            .then(pl.col("_live_team"))
            .otherwise(None)
            .alias("_live_team")
        )
        .drop("_base_code", "_live_code")
    )
    if "team_name" in with_team.columns:
        with_team = with_team.join(name_teams, on="team_name", how="left")
        team_expr = pl.coalesce(pl.col("_live_team"), pl.col("_name_team"))
        drop_cols = ["_live_team", "_name_team", "_club_team"]
    else:
        team_expr = pl.col("_live_team")
        drop_cols = ["_live_team", "_club_team"]

    return (
        with_team.with_columns(team_expr.alias("_club_team"))
        .join(
            club_matches.rename({"team": "_club_team"}),
            on="_club_team",
            how="left",
        )
        .drop(drop_cols)
    )


def _live_club_matches_played(
    fixtures_data: pl.DataFrame,
    players: pl.DataFrame,
    element: int,
    fallback_team_id: int | None,
    *,
    expected_code: int | None = None,
) -> int | None:
    """Return a player's current club's completed league match count.

    Use ``fallback_team_id`` when the snapshot has no club for ``element``, or
    when ``expected_code`` and the snapshot row carry positive ``code`` values
    that disagree.
    """
    club_matches = fixtures.club_completed_matches(fixtures_data)
    if club_matches.is_empty():
        return None
    team_id: int | None = None
    if not players.is_empty() and {"id", "team"}.issubset(players.columns):
        matched = players.filter(pl.col("id").cast(pl.Int64) == element)
        if not matched.is_empty() and _snapshot_code_matches(
            matched.tail(1), expected_code
        ):
            raw_team = matched["team"].cast(pl.Int64)[-1]
            if isinstance(raw_team, int) and not isinstance(raw_team, bool):
                team_id = raw_team
    if team_id is None:
        team_id = fallback_team_id
    if team_id is None:
        return None
    matched_club = club_matches.filter(pl.col("team") == team_id)
    if matched_club.is_empty():
        return None
    return cast(int, matched_club["club_matches_played"][0])


def _attach_context(
    table: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    teams: pl.DataFrame,
    players: pl.DataFrame,
    gw: int,
    horizon: int,
    element_codes: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Attach fixture difficulty and the live-snapshot overlay to a table."""
    point_in_time_fixtures = _resolve_fixtures_as_of(
        fixtures_data, fixture_snapshots, gw
    )
    with_fdr = fixtures.attach_team_fdr(
        table, point_in_time_fixtures, teams, gw, horizon
    )
    with_overlay = _attach_overlay(with_fdr, players, element_codes=element_codes)
    return _attach_club_matches(
        with_overlay, fixtures_data, teams, players, element_codes=element_codes
    )


def _attach_club_fdr(
    table: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    teams: pl.DataFrame,
    gw: int,
    horizon: int,
) -> pl.DataFrame:
    """Attach upcoming fixture difficulty and fixture strip to a club table."""
    point_in_time_fixtures = _resolve_fixtures_as_of(
        fixtures_data, fixture_snapshots, gw
    )
    fdr = fixtures.team_fixture_difficulty(point_in_time_fixtures, gw, horizon)
    upcoming = fixtures.team_upcoming_fixtures(
        point_in_time_fixtures, teams, gw, horizon
    )
    context = fdr.select(
        "team",
        pl.col("n_fixtures").alias("upcoming_fixtures"),
        pl.col("avg_difficulty").alias("avg_fdr"),
    )
    return (
        table.join(context, on="team", how="left")
        .join(upcoming, on="team", how="left")
        .with_columns(
            pl.col("next_fixtures").fill_null(
                pl.lit([], dtype=fixtures.UPCOMING_FIXTURE_DTYPE)
            )
        )
    )


def _brier_or_none(scored: pl.DataFrame, prob_col: str) -> float | None:
    """Return a Brier score when there are predictions to score."""
    if scored.is_empty():
        return None
    return defcon.brier_score(scored, prob_col)


def _relative_improvement(
    model_score: float | None, baseline_score: float | None
) -> float | None:
    """Return the relative error reduction of a model versus a baseline."""
    if model_score is None or baseline_score is None or baseline_score == 0:
        return None
    return (baseline_score - model_score) / baseline_score


def _calibration_bins(
    scored: pl.DataFrame, prob_col: str, bins: int
) -> tuple[list[DefconCalibrationBin], float | None]:
    """Build calibration buckets and their weighted absolute error."""
    if scored.is_empty():
        return [], None
    table = defcon.calibration_table(scored, prob_col=prob_col, bins=bins)
    ece = defcon.expected_calibration_error(table)
    table = table.with_columns(
        (pl.col("mean_predicted") - pl.col("observed_rate")).abs().alias("abs_error")
    )
    return [DefconCalibrationBin(**row) for row in table.to_dicts()], ece


def _player_snapshot_metadata(
    players: pl.DataFrame, teams: pl.DataFrame
) -> pl.DataFrame:
    """Return player labels from the current bootstrap snapshot."""
    schema = {
        "element": pl.Int64,
        "web_name": pl.String,
        "position": pl.String,
        "team_name": pl.String,
    }
    required_player_cols = {"id", "web_name", "element_type", "team"}
    required_team_cols = {"id", "name"}
    if (
        players.is_empty()
        or not required_player_cols <= set(players.columns)
        or not required_team_cols <= set(teams.columns)
    ):
        return pl.DataFrame(schema=schema)

    team_meta = teams.select(
        pl.col("id").alias("team"), pl.col("name").alias("team_name")
    )
    return (
        players.select("id", "web_name", "element_type", "team")
        .rename({"id": "element"})
        .join(team_meta, on="team", how="left")
        .with_columns(
            pl.col("element_type")
            .replace_strict(ELEMENT_TYPE_TO_POSITION, default=None)
            .cast(pl.String)
            .alias("position")
        )
        .select("element", "web_name", "position", "team_name")
    )


def _revert_automatic_subs(records: list[dict], payload: dict) -> int:
    """Undo FPL's automatic substitutions in place and return how many.

    FPL swaps the squad positions of both players once a gameweek is finalised,
    so swap them back in reverse order along with their multipliers. Skip
    entries that do not describe a bench player who now occupies a starting
    slot, as those were never applied.
    """
    subs = payload.get("automatic_subs")
    if not isinstance(subs, list):
        return 0
    by_element = {record["element"]: record for record in records}
    reverted = 0
    for sub in reversed(subs):
        if not isinstance(sub, dict):
            continue
        came_in = by_element.get(_coerce_optional_int(sub.get("element_in")))
        went_out = by_element.get(_coerce_optional_int(sub.get("element_out")))
        if came_in is None or went_out is None:
            continue
        if not (
            1 <= came_in["squad_position"] <= STARTING_XI_SIZE
            and went_out["squad_position"] > STARTING_XI_SIZE
        ):
            continue
        for key in ("squad_position", "multiplier"):
            came_in[key], went_out[key] = went_out[key], came_in[key]
        reverted += 1
    return reverted


def _restore_captaincy(records: list[dict], payload: dict, reverted: int) -> None:
    """Return an inherited armband to the captain in place.

    FPL moves the captain's multiplier to the vice-captain when the captain
    does not play, even if no bench player could replace them. Leave every
    other multiplier alone so Bench Boost picks keep counting. A substituted
    captain also needs restoring when the vice-captain did not play either.
    """
    captain = next((record for record in records if record["is_captain"]), None)
    vice = next((record for record in records if record["is_vice_captain"]), None)
    if captain is None or captain["multiplier"] > 1:
        return
    inherited = vice is not None and vice["multiplier"] > 1
    if not inherited and not reverted:
        return
    captain["multiplier"] = 3 if _extract_active_chip(payload) == "3xc" else 2
    if vice is not None and inherited:
        vice["multiplier"] = 1


def _parse_pick(pick: object) -> dict:
    """Return one validated squad row from an FPL pick entry.

    Reject booleans explicitly, since Python treats them as integers.

    Raises:
        ValueError: If the entry is not a dict, or any field is missing, has
            the wrong type, or is out of range.
    """
    if not isinstance(pick, dict):
        raise ValueError("Pick must be a dict")
    record: dict[str, int | bool] = {}
    for name, field, minimum in (
        ("element", "element", 1),
        ("squad_position", "position", 1),
        ("multiplier", "multiplier", 0),
    ):
        value = pick.get(field)
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not minimum <= value <= _INT64_MAX
        ):
            raise ValueError(f"Pick {field} must be an integer of at least {minimum}")
        record[name] = value
    for field in ("is_captain", "is_vice_captain"):
        value = pick.get(field)
        if not isinstance(value, bool):
            raise ValueError(f"Pick {field} must be a boolean")
        record[field] = value
    return record


def _team_pick_frame(payload: dict) -> tuple[pl.DataFrame, int]:
    """Normalise an FPL entry-picks payload into deadline-selected squad rows.

    Args:
        payload: Decoded JSON payload returned by the entry-picks endpoint.

    Returns:
        The owned player rows and the number of automatic substitutions undone.

    Raises:
        HTTPException: If the payload has no picks list, or any pick is
            malformed or repeats a player.
    """
    picks = payload.get("picks")
    if not isinstance(picks, list):
        raise HTTPException(status_code=502, detail="FPL picks payload is invalid")
    try:
        records = [_parse_pick(pick) for pick in picks]
        if len({record["element"] for record in records}) != len(records):
            raise ValueError("Picks must not repeat a player")
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="FPL picks payload is invalid"
        ) from exc
    autosubs_reverted = _revert_automatic_subs(records, payload)
    _restore_captaincy(records, payload, autosubs_reverted)
    frame = pl.DataFrame(
        records,
        schema={
            "element": pl.Int64,
            "squad_position": pl.Int64,
            "multiplier": pl.Int64,
            "is_captain": pl.Boolean,
            "is_vice_captain": pl.Boolean,
        },
    ).with_columns(
        pl.col("squad_position").is_between(1, STARTING_XI_SIZE).alias("is_starting")
    )
    return frame, autosubs_reverted


def _extract_entry_bank(payload: dict) -> float | None:
    """Return money in the bank in millions from an FPL entry-picks payload."""
    entry_history = payload.get("entry_history")
    if not isinstance(entry_history, dict):
        return None
    raw = entry_history.get("bank")
    if (
        isinstance(raw, bool)
        or not isinstance(raw, (int, float))
        or not math.isfinite(raw)
        or raw < 0
    ):
        return None
    return round(float(raw) / 10, 1)


def _extract_active_chip(payload: dict) -> str | None:
    """Return the normalised active chip code from an FPL picks payload."""
    raw = payload.get("active_chip")
    if not isinstance(raw, str):
        return None
    normalised = raw.strip().lower()
    return normalised or None


app = FastAPI(title="FPL Analytics Engine")


@app.get("/")
def root(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    season: Annotated[str, Depends(get_current_season)],
    now: Annotated[datetime, Depends(get_current_time)],
) -> ApiMeta:
    """Report service metadata.

    Keep ``latest_gw`` tied to the archived history that backs the analytics,
    while ``next_gw`` and ``next_deadline`` follow the live deadline.
    """
    latest_gw = _latest_gw(history)
    next_gw, next_deadline = fixtures.next_actionable_event(events, now)
    return ApiMeta(
        name="fpl-analytics-engine",
        season=season,
        latest_gw=latest_gw,
        data_status="ready" if latest_gw else "preseason",
        next_deadline=next_deadline,
        next_gw=next_gw,
    )


def _fetch_team_picks(
    fetch_entry_picks: EntryPicksFetcher, entry_id: int, gw: int
) -> dict | None:
    """Fetch an entry's picks, or return ``None`` when FPL has none for ``gw``.

    Reserve ``None`` for HTTP 404, so an invalid payload cannot trigger the
    archived-gameweek fallback.
    """
    try:
        payload = fetch_entry_picks(entry_id, gw)
    except requests.RequestException as exc:
        response = exc.response if isinstance(exc, requests.HTTPError) else None
        if response is not None and response.status_code == 404:
            return None
        raise HTTPException(status_code=502, detail="FPL API request failed") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="FPL picks payload is invalid")
    return payload


def _fetch_entry_extra[T](fetch: Callable[[int], T], entry_id: int) -> T | None:
    """Fetch supplementary entry data, or return ``None`` when FPL fails."""
    try:
        return fetch(entry_id)
    except requests.RequestException, ValueError:
        return None


def _fetch_permanent_squad(
    fetch_entry_picks: EntryPicksFetcher, entry_id: int, free_hit_gw: int
) -> tuple[pl.DataFrame, float | None] | None:
    """Fetch the squad and bank that return after a Free Hit gameweek.

    Return ``None`` when the previous gameweek's picks are unavailable,
    invalid, incomplete, or themselves from a Free Hit, so the import still
    succeeds.
    """
    try:
        payload = _fetch_team_picks(fetch_entry_picks, entry_id, free_hit_gw - 1)
        if payload is None or _extract_active_chip(payload) == squad.FREE_HIT:
            return None
        picks, _ = _team_pick_frame(payload)
    except HTTPException, ValueError:
        return None
    if picks.height != SQUAD_SIZE or set(picks["squad_position"].to_list()) != set(
        range(1, SQUAD_SIZE + 1)
    ):
        return None
    return picks, _extract_entry_bank(payload)


def _snapshot_costs(players: pl.DataFrame) -> tuple[dict[int, int], dict[int, int]]:
    """Return each player's current and GW1 prices in tenths of a million."""
    if "id" not in players.columns:
        return {}, {}
    current: dict[int, int] = {}
    start: dict[int, int] = {}
    rows = players.select(
        "id",
        _optional_col(players, "now_cost", pl.Int64),
        _optional_col(players, "cost_change_start", pl.Int64),
    )
    for element, now_cost, change in rows.iter_rows():
        if now_cost is None or now_cost <= 0:
            continue
        current[element] = now_cost
        if change is not None and now_cost > change:
            start[element] = now_cost - change
    return current, start


def _squad_picks(
    frame: pl.DataFrame,
    metadata: pl.DataFrame,
    prices: dict[int, dict[str, float]] | None = None,
) -> list[FplTeamPick]:
    """Label squad rows and attach any known purchase and selling prices."""
    rows = frame.join(metadata, on="element", how="left").sort("squad_position")
    known = prices or {}
    return [
        FplTeamPick.model_validate(row | known.get(row["element"], {}))
        for row in rows.to_dicts()
    ]


@app.get("/fpl-team/{entry_id}")
def fpl_team(
    entry_id: Annotated[int, ApiPath(ge=1)],
    history: Annotated[pl.DataFrame, Depends(get_history)],
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    fetch_entry_picks: Annotated[EntryPicksFetcher, Depends(get_entry_picks_fetcher)],
    fetch_entry_transfers: Annotated[
        EntryTransfersFetcher, Depends(get_entry_transfers_fetcher)
    ],
    fetch_entry_history: Annotated[
        EntryHistoryFetcher, Depends(get_entry_history_fetcher)
    ],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    now: Annotated[datetime, Depends(get_current_time)],
    event: int | None = Query(None, ge=1),
) -> FplTeam:
    """Import the squad an FPL entry selected for a visible gameweek.

    Default to the live current gameweek, which can be ahead of the archived
    history, and fall back to the latest archived gameweek while FPL has not
    yet published the live picks. Undo automatic substitutions so the starting
    XI matches the manager's selection at the deadline.

    After a Free Hit, keep ``picks`` as the temporary squad and return the
    previous gameweek's squad, which the manager gets back, separately as
    ``permanent_picks``. Purchase and selling prices describe that permanent
    squad. The transfer log, history, and permanent squad are optional extras:
    if FPL fails to serve one, leave the fields that need it null.
    """
    _require_current_history(history)
    latest = _latest_gw(history)
    if event is not None:
        gw = event
    else:
        gw = max(latest, fixtures.current_gw(events, now) or 0)
    payload = _fetch_team_picks(fetch_entry_picks, entry_id, gw)
    if payload is None and event is None and gw != latest:
        gw = latest
        payload = _fetch_team_picks(fetch_entry_picks, entry_id, gw)
    if payload is None:
        raise HTTPException(status_code=404, detail="FPL team not found")

    frame, autosubs_reverted = _team_pick_frame(payload)
    active_chip = _extract_active_chip(payload)
    is_free_hit = active_chip == squad.FREE_HIT
    # Fetch the extras concurrently, since a user is waiting on the response.
    with ThreadPoolExecutor(max_workers=3) as executor:
        transfers_future = executor.submit(
            _fetch_entry_extra, fetch_entry_transfers, entry_id
        )
        history_future = executor.submit(
            _fetch_entry_extra, fetch_entry_history, entry_id
        )
        permanent_future = (
            executor.submit(_fetch_permanent_squad, fetch_entry_picks, entry_id, gw)
            if is_free_hit and gw > 1
            else None
        )
    entry_history = history_future.result()
    raw_transfers = transfers_future.result()
    chips = squad.parse_chips(entry_history, gw)
    event_transfers = squad.parse_event_transfers(entry_history, gw)
    permanent = permanent_future.result() if permanent_future is not None else None
    history_consistent = chips is not None and squad.chips_match_active_chip(
        chips, gw, active_chip
    )

    # A Free Hit squad is never sold, so only price the permanent squad from
    # gw - 1, excluding GW gw Free Hit transfers even when /history/ lags.
    priced = permanent[0] if permanent is not None else None if is_free_hit else frame
    priced_gw = gw - 1 if permanent is not None else gw
    priced_transfers = squad.parse_transfers(raw_transfers, priced_gw)
    priced_chips = (
        squad.parse_chips(entry_history, priced_gw) if priced_gw != gw else chips
    )
    priced_events = (
        squad.parse_event_transfers(entry_history, priced_gw)
        if priced_gw != gw
        else event_transfers
    )
    contradictory_free_hit = (
        priced_gw == gw
        and not is_free_hit
        and priced_chips is not None
        and any(
            chip.event == gw and chip.name == squad.FREE_HIT for chip in priced_chips
        )
    )
    prices: dict[int, dict[str, float]] = {}
    if (
        priced is not None
        and priced_transfers is not None
        and priced_chips is not None
        and not contradictory_free_hit
    ):
        current_costs, start_costs = _snapshot_costs(players)
        purchases = squad.purchase_costs(
            priced["element"].to_list(),
            transfers=priced_transfers,
            chips=priced_chips,
            first_gw=min(priced_events) if priced_events else None,
            start_costs=start_costs,
        )
        prices = {
            element: {
                "purchase_price": round(purchase / 10, 1),
                "selling_price": round(
                    squad.selling_cost(purchase, current_costs[element]) / 10, 1
                ),
            }
            for element, purchase in purchases.items()
            if element in current_costs
        }

    # Plan for the gameweek after the picks, or a later one when FPL has not
    # yet published picks for a gameweek whose deadline has passed.
    planning_gw = gw + 1
    if event is None:
        planning_gw = max(planning_gw, fixtures.planning_start_gw(events, now) or 0)
    locked_gw = planning_gw - 1
    # Transfers made in a gameweek without published picks are still unknown.
    can_count_transfers = planning_gw == gw + 1 and planning_gw <= squad.FINAL_GW

    # When live picks fall back behind a newly locked gameweek, include chips
    # played through locked_gw if history covers it, or leave remaining null.
    planning_chips: list[squad.ChipPlay] | None = None
    if chips is not None and history_consistent:
        if planning_gw > squad.FINAL_GW:
            planning_chips = []
        elif locked_gw > gw:
            if squad.parse_event_transfers(entry_history, locked_gw) is not None:
                planning_chips = squad.parse_chips(entry_history, locked_gw)
        else:
            planning_chips = chips

    metadata = _player_snapshot_metadata(players, teams)
    picks = _squad_picks(frame, metadata, None if is_free_hit else prices)
    return FplTeam(
        entry_id=entry_id,
        as_of_gw=gw,
        bank=_extract_entry_bank(payload),
        active_chip=active_chip,
        autosubs_reverted=autosubs_reverted,
        owned_elements=[pick.element for pick in picks],
        picks=picks,
        permanent_picks=(
            _squad_picks(permanent[0], metadata, prices)
            if permanent is not None
            else None
        ),
        permanent_picks_gw=gw - 1 if permanent is not None else None,
        permanent_bank=permanent[1] if permanent is not None else None,
        chips_used=(
            [FplChipUsage(name=chip.name, event=chip.event) for chip in chips]
            if chips is not None and history_consistent
            else None
        ),
        chips_remaining=(
            [
                FplChipAvailability(
                    name=chip.name,
                    label=squad.CHIP_LABELS[chip.name],
                    expires_gw=chip.expires_gw,
                    available_from_gw=chip.available_from_gw,
                )
                for chip in squad.remaining_chips(planning_chips, planning_gw)
            ]
            if planning_chips is not None
            else None
        ),
        free_transfers=(
            squad.estimate_free_transfers(event_transfers, chips)
            if can_count_transfers
            and history_consistent
            and event_transfers is not None
            and chips is not None
            else None
        ),
    )


@app.get("/players/current-context")
def players_current_context(
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    now: Annotated[datetime, Depends(get_current_time)],
) -> list[CurrentPlayerContext]:
    """Return current squad context without history or entry-picks requests.

    Join fixtures by the player's current snapshot club, including players
    without historical appearances. The next fixture fields reflect each club's
    earliest future kickoff that managers can still plan for, independently of
    any analytical as-of gameweek, so gameweeks past their deadline never
    appear. Aggregate difficulty and ``next_fixtures`` cover five gameweeks
    anchored at the next actionable deadline gameweek. Once every deadline has
    passed there are no upcoming fixtures, while unusable event metadata falls
    back to the gameweek of the earliest future kickoff.
    """
    if players.is_empty() or "id" not in players.columns:
        return []

    # Preserve known players when optional metadata is absent or all-null.
    raw_players = players
    player_schema = {
        "id": pl.Int64,
        "web_name": pl.String,
        "element_type": pl.Int64,
        "team": pl.Int64,
    }
    players = raw_players.select(
        (pl.col(name) if name in raw_players.columns else pl.lit(None))
        .cast(dtype)
        .alias(name)
        for name, dtype in player_schema.items()
    )
    teams = teams.select(
        (pl.col(name) if name in teams.columns else pl.lit(None))
        .cast(dtype)
        .alias(name)
        for name, dtype in {
            "id": pl.Int64,
            "name": pl.String,
            "short_name": pl.String,
        }.items()
    )
    metadata = _player_snapshot_metadata(players, teams)
    now_cost = _optional_col(raw_players, "now_cost", pl.Float64)
    snapshot = raw_players.select(
        pl.col("id").cast(pl.Int64).alias("element"),
        _optional_col(raw_players, "team", pl.Int64),
        pl.when(now_cost.is_finite() & (now_cost > 0))
        .then(now_cost / 10)
        .otherwise(None)
        .alias("price"),
        _optional_col(
            raw_players,
            "selected_by_percent",
            pl.Float64,
            alias="current_ownership",
        ),
        *_live_status_exprs(raw_players),
    )
    start_gw = _resolve_planning_start_gw(events, now)
    fdr = fixtures.current_team_fixture_difficulty(
        fixtures_data, window_start_gw=start_gw, now=now
    )
    upcoming = fixtures.current_team_upcoming_fixtures(
        fixtures_data, teams, window_start_gw=start_gw, now=now
    )
    club_matches = fixtures.club_completed_matches(fixtures_data)
    opponents = teams.select(
        pl.col("id").alias("next_opponent"),
        pl.col("name").alias("next_opponent_name"),
    )
    scheduled_gws_col = (
        pl.when(pl.col("team").is_not_null())
        .then(
            pl.col("scheduled_fixture_gws").fill_null(
                pl.lit([], dtype=pl.List(pl.Int64))
            )
        )
        .otherwise(None)
        .alias("scheduled_fixture_gws")
        if not fdr.is_empty()
        else pl.col("scheduled_fixture_gws")
    )
    context = (
        metadata.join(snapshot, on="element", how="left")
        .join(fdr, on="team", how="left")
        .join(upcoming, on="team", how="left")
        .join(club_matches, on="team", how="left")
        .join(opponents, on="next_opponent", how="left")
        .with_columns(
            pl.col("next_fixtures").fill_null(
                pl.lit([], dtype=fixtures.UPCOMING_FIXTURE_DTYPE)
            ),
            scheduled_gws_col,
        )
        .rename({"n_fixtures": "upcoming_fixtures", "avg_difficulty": "avg_fdr"})
        .select(list(CurrentPlayerContext.model_fields))
        .sort("element")
    )
    return [CurrentPlayerContext(**row) for row in context.to_dicts()]


def _attach_expected_points(
    table: pl.DataFrame,
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    season: str,
    prior: pl.DataFrame | None,
    fixtures_data: pl.DataFrame,
    gw: int,
    target_gw: int,
    window: int,
    live_players: pl.DataFrame | None = None,
    element_codes: pl.DataFrame | None = None,
    form_table: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Attach 1-GW breakdown and 1/3/5-GW expected points from ``target_gw``.

    Pass ``live_players`` only for the live view. It moves transferred players
    to their current club unless both sides carry positive ``code`` values that
    disagree, rules out unavailable players to zero across every horizon and
    breakdown component, and scales doubtful players ('d') by their chance of
    playing (defaulting to 50% when null) for 1-GW projections while
    discounting only the GW1 contribution on 3-GW and 5-GW horizons. Any
    horizon with no scheduled fixtures stays null.
    """
    breakdown_dtype = pl.Struct(
        {name: pl.Float64 for name in expected_points.BREAKDOWN_COMPONENTS}
    )
    if (
        "team" not in history.columns
        or expected_points.horizon_schedule(fixtures_data, target_gw, 5).is_empty()
    ):
        return table.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("expected_points"),
            pl.lit(None, dtype=pl.Int64).alias("expected_points_gw"),
            pl.lit(None, dtype=breakdown_dtype).alias("expected_points_breakdown"),
            pl.lit(None, dtype=pl.Float64).alias("expected_points_per_million"),
            pl.lit(None, dtype=pl.Float64).alias("expected_points_3gw"),
            pl.lit(None, dtype=pl.Float64).alias("expected_points_5gw"),
        )
    live_teams = None
    if live_players is not None and {"id", "team"}.issubset(live_players.columns):
        raw_live_teams = (
            live_players.select(
                pl.col("id").cast(pl.Int64).alias("element"),
                _optional_code_col(live_players, "code", alias="_live_code"),
                pl.col("team").cast(pl.Int64),
            )
            .filter(pl.col("element").is_not_null())
            .unique(subset=["element"], keep="last")
        )
        live_teams = (
            _with_base_code(raw_live_teams, element_codes)
            .filter(_live_code_matches())
            .select("element", "team")
        )
    defcon_probs = _defcon_probabilities(
        history,
        all_seasons,
        season,
        gw,
        expected_points.FULL_APPEARANCE_MINUTES,
    )
    horizons = expected_points.compute_expected_points_horizons(
        history,
        gw,
        fixtures_data,
        target_gw,
        (1, 3, 5),
        breakdown_horizons=(1,),
        prior=prior,
        defcon_probabilities=defcon_probs,
        teams=live_teams,
        window=window,
        form_table=form_table,
    )
    ruled_out = (
        pl.lit(False) if live_players is None else expected_points.is_unavailable()
    )
    avail_factor = (
        pl.lit(1.0) if live_players is None else expected_points.availability_factor()
    )

    result = table
    one_gw = horizons[1]
    if one_gw is None:
        result = result.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("_raw_gw1"),
            pl.lit(None, dtype=pl.Float64).alias("expected_points"),
            pl.lit(None, dtype=pl.Int64).alias("expected_points_gw"),
            pl.lit(None, dtype=breakdown_dtype).alias("expected_points_breakdown"),
            pl.lit(None, dtype=pl.Float64).alias("expected_points_per_million"),
        )
    else:
        breakdown_renames = {
            name: f"_ep_{name}" for name in expected_points.BREAKDOWN_COMPONENTS
        }
        one_gw_cols = one_gw.select(
            "element",
            pl.col("expected_points").alias("_raw_gw1"),
            *(pl.col(name).alias(alias) for name, alias in breakdown_renames.items()),
        )
        per_million = (
            pl.when(pl.col("expected_points").is_not_null() & (pl.col("price") > 0))
            .then(pl.col("expected_points") / pl.col("price"))
            .otherwise(None)
            .alias("expected_points_per_million")
            if "price" in result.columns
            else pl.lit(None, dtype=pl.Float64).alias("expected_points_per_million")
        )
        result = (
            result.join(one_gw_cols, on="element", how="left")
            .with_columns(
                pl.when(ruled_out & pl.col("_raw_gw1").is_not_null())
                .then(0.0)
                .when(pl.col("_raw_gw1").is_not_null())
                .then(pl.col("_raw_gw1") * avail_factor)
                .otherwise(None)
                .alias("expected_points"),
                pl.when(pl.col("_raw_gw1").is_not_null())
                .then(pl.lit(target_gw, dtype=pl.Int64))
                .otherwise(None)
                .alias("expected_points_gw"),
                pl.when(pl.col("_raw_gw1").is_not_null())
                .then(
                    pl.struct(
                        pl.when(ruled_out)
                        .then(0.0)
                        .otherwise(pl.col(alias) * avail_factor)
                        .alias(name)
                        for name, alias in breakdown_renames.items()
                    )
                )
                .otherwise(None)
                .alias("expected_points_breakdown"),
            )
            .with_columns(per_million)
            .drop(list(breakdown_renames.values()))
        )

    for horizon_gw, col_name in (
        (3, "expected_points_3gw"),
        (5, "expected_points_5gw"),
    ):
        projected = horizons[horizon_gw]
        if projected is None:
            result = result.with_columns(pl.lit(None, dtype=pl.Float64).alias(col_name))
        else:
            discounted = pl.max_horizontal(
                pl.lit(0.0),
                pl.col(col_name)
                - pl.col("_raw_gw1")
                + pl.col("_raw_gw1") * avail_factor,
            )
            result = result.join(
                projected.select("element", pl.col("expected_points").alias(col_name)),
                on="element",
                how="left",
            ).with_columns(
                pl.when(pl.col(col_name).is_null())
                .then(None)
                .when(ruled_out)
                .then(0.0)
                .when(
                    (avail_factor < 1.0)
                    & pl.col("_raw_gw1").is_not_null()
                    & (pl.col("_raw_gw1") != 0.0)
                )
                .then(discounted)
                .otherwise(col_name)
                .alias(col_name)
            )
    return result.drop("_raw_gw1")


@app.get("/players/form")
def players_form(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    prior: Annotated[pl.DataFrame | None, Depends(get_prior_rates)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    now: Annotated[datetime, Depends(get_current_time)],
    window: int = Query(form.DEFAULT_WINDOW, ge=1, le=20),
    position: Position | None = None,
    min_minutes: int = Query(0, ge=0),
    min_delta: float | None = None,
    top_k: int | None = Query(None, ge=1),
    as_of_gw: int | None = Query(None, ge=1, description=AS_OF_GW_DESCRIPTION),
    fdr_horizon: int = Query(DEFAULT_FDR_HORIZON, ge=1, le=10),
) -> list[FormPlayer]:
    """Rank players by projected xGI per match, with recent-form context.

    The projection is the estimated underlying xGI90 (season to date, shrunk
    towards last season) times projected minutes. The recent-versus-season
    swing is still reported but is descriptive: backtests found it does not
    persist, so ``min_delta`` filters on it only when set. Defaults to the
    latest gameweek in the data; pass ``as_of_gw`` to evaluate the
    point-in-time view after an earlier gameweek.

    ``expected_points`` covers the gameweek in ``expected_points_gw``. That is
    the next one managers can still plan for by default, so it skips a
    gameweek already in progress, or the one straight after an explicit
    ``as_of_gw``. Live availability rules out unavailable players and scales
    doubtful ones only when ``as_of_gw`` is omitted.
    """
    _require_current_history(history)
    gw = _resolve_as_of_gw(history, as_of_gw)
    table = form.compute_form_table(history, gw, window, prior)
    flagged = form.flag_players(
        table,
        min_window_minutes=min_minutes,
        min_delta_xgi90=min_delta,
        position=position.value if position is not None else None,
        top_k=top_k,
    )
    element_codes = _element_codes_from_history(history, gw)
    if as_of_gw is None:
        flagged = _overlay_live_prices(flagged, players, element_codes=element_codes)
    flagged = _attach_context(
        flagged,
        fixtures_data,
        fixture_snapshots,
        teams,
        players,
        gw,
        fdr_horizon,
        element_codes=element_codes,
    )
    is_live = as_of_gw is None
    planning_gw = _resolve_planning_start_gw(events, now) if is_live else None
    flagged = _attach_expected_points(
        flagged,
        history,
        all_seasons,
        current_season,
        prior,
        fixtures_data
        if is_live
        else _resolve_fixtures_as_of(fixtures_data, fixture_snapshots, gw),
        gw,
        max(gw + 1, planning_gw or 0),
        window,
        live_players=players if is_live else None,
        element_codes=element_codes,
        form_table=table,
    )
    return [FormPlayer(**row) for row in flagged.select(FORM_COLUMNS).to_dicts()]


def _compute_form_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    window: int,
    horizon: int,
    season: str | None,
) -> FormValidation:
    """Run the player form-signal backtest for one season."""
    selected = _validation_history(season, history, all_seasons, current_season)
    prior = _resolve_prior_rates(all_seasons, season or current_season)
    scored = form.backtest_form_signals(selected, prior, window, horizon)
    return FormValidation(
        window=window,
        horizon=horizon,
        top_k=form.VALIDATION_TOP_K,
        **form.summarise_form_validation(scored, block_size=horizon, horizon=horizon),
    )


@lru_cache(maxsize=32)
def _cached_form_validation(
    window: int, horizon: int, season: str | None
) -> FormValidation:
    """Cache deterministic form-validation results for default snapshots."""
    return _compute_form_validation(
        _load_history(), _load_all_seasons(), _current_season(), window, horizon, season
    )


@app.get("/players/form-validation")
def players_form_validation(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    window: int = Query(form.DEFAULT_WINDOW, ge=1, le=20),
    horizon: int = Query(form.DEFAULT_VALIDATION_HORIZON, ge=1, le=10),
    season: str | None = Query(
        None, pattern=SEASON_PATTERN, description=VALIDATION_SEASON_DESCRIPTION
    ),
) -> FormValidation:
    """Backtest the form-table ranking signals against later gameweeks.

    Each as-of gameweek is replayed point-in-time, then every signal is scored
    on how well it ranks outfield players' xGI over the next ``horizon``
    gameweeks. The summary also reports how much of a recent xGI90 or minutes
    swing persisted.
    """
    if _using_default_snapshots(history, all_seasons, current_season):
        return _cached_form_validation(window, horizon, season)
    return _compute_form_validation(
        history, all_seasons, current_season, window, horizon, season
    )


@app.get("/players/defcon")
def players_defcon(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    window: int = Query(form.DEFAULT_WINDOW, ge=1, le=20),
    position: Position | None = None,
    min_minutes: int = Query(0, ge=0),
    min_hit_rate: float = Query(0.0, ge=0.0, le=1.0),
    top_k: int | None = Query(None, ge=1),
    as_of_gw: int | None = Query(None, ge=1, description=AS_OF_GW_DESCRIPTION),
    fdr_horizon: int = Query(DEFAULT_FDR_HORIZON, ge=1, le=10),
) -> list[DefconPlayer]:
    """Rank players by their recent DefCon threshold hit-rate.

    Defaults to the latest gameweek in the data; pass ``as_of_gw`` to evaluate
    the point-in-time view as it would have looked after an earlier gameweek.
    """
    _require_current_history(history)
    gw = _resolve_as_of_gw(history, as_of_gw)
    table = form.compute_form_table(history, gw, window)
    flagged = form.flag_defcon(
        table,
        min_window_minutes=min_minutes,
        min_hit_rate=min_hit_rate,
        position=position.value if position is not None else None,
        top_k=top_k,
    )
    element_codes = _element_codes_from_history(history, gw)
    if as_of_gw is None:
        flagged = _overlay_live_prices(flagged, players, element_codes=element_codes)
    flagged = _attach_context(
        flagged,
        fixtures_data,
        fixture_snapshots,
        teams,
        players,
        gw,
        fdr_horizon,
        element_codes=element_codes,
    )
    return [DefconPlayer(**row) for row in flagged.select(DEFCON_COLUMNS).to_dicts()]


def _compute_defcon_probabilities(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    season: str,
    as_of_gw: int,
    min_minutes: int,
) -> pl.DataFrame:
    """Fit the calibrated count model without its unused binary diagnostic.

    Return a home, an away, and a venue-neutral row (null ``was_home``) per
    player, so callers can pick the venue of the fixture they care about.
    """
    prior = _resolve_prior_defcon(all_seasons, season, min_minutes)
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False, None]}), how="cross")
    )
    return defcon.calibrated_defcon_count_probabilities(
        history,
        as_of_gw,
        min_minutes=min_minutes,
        prior=prior,
        include_binary=False,
        venues=venues,
    )


def _defcon_probabilities(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    season: str,
    as_of_gw: int,
    min_minutes: int,
) -> pl.DataFrame:
    """Return per-venue DefCon probabilities, cached for default snapshots."""
    if _using_default_snapshots(history, all_seasons, season):
        return _cached_defcon_probabilities(season, as_of_gw, min_minutes)
    return _compute_defcon_probabilities(
        history, all_seasons, season, as_of_gw, min_minutes
    )


def _at_next_venue(
    probabilities: pl.DataFrame,
    point_in_time_fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    gw: int,
    horizon: int,
) -> pl.DataFrame:
    """Keep each player's probability for the venue of their next fixture.

    Players whose club has no fixture in the horizon keep the neutral row.
    """
    next_venues = (
        fixtures.team_fixture_difficulty(point_in_time_fixtures, gw, horizon)
        .join(teams.select(pl.col("id").alias("team"), "name"), on="team")
        .select(pl.col("name").alias("team_name"), "next_was_home")
    )
    return (
        probabilities.join(next_venues, on="team_name", how="left")
        .filter(pl.col("was_home").eq_missing(pl.col("next_was_home")))
        .drop("was_home", "next_was_home")
    )


@lru_cache(maxsize=32)
def _cached_defcon_probabilities(
    season: str, as_of_gw: int, min_minutes: int
) -> pl.DataFrame:
    """Cache deterministic DefCon probabilities for default snapshots.

    Callers share the returned frame, so derive new frames from it and never
    modify it in place.
    """
    return _compute_defcon_probabilities(
        _load_history(), _load_all_seasons(), season, as_of_gw, min_minutes
    )


@app.get("/players/defcon-probability")
def players_defcon_probability(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    now: Annotated[datetime, Depends(get_current_time)],
    position: Position | None = None,
    min_games: int = Query(0, ge=0),
    min_minutes: int = Query(
        DEFAULT_DEFCON_PROBABILITY_MIN_MINUTES,
        ge=0,
        description=(
            "Minimum minutes for eligible appearances; probabilities are "
            "conditional on meeting this threshold."
        ),
    ),
    top_k: int | None = Query(None, ge=1),
    as_of_gw: int | None = Query(None, ge=1, description=AS_OF_GW_DESCRIPTION),
    fdr_horizon: int = Query(DEFAULT_FDR_HORIZON, ge=1, le=10),
) -> list[DefconProbabilityPlayer]:
    """Rank players by their calibrated DefCon probability given 60+ minutes.

    Uses a recalibrated contribution-count model over all eligible appearances
    up to ``as_of_gw`` (defaults to the latest gameweek), incorporating
    prior-season counts when available. The probability is conditional on
    playing at least ``min_minutes`` (60 by default) and adjusts for whether
    the player's next fixture is at home or away. For live requests, the next
    fixture starts from the first gameweek managers can still plan for rather
    than a locked gameweek already in progress.
    """
    _require_current_history(history)
    gw = _resolve_as_of_gw(history, as_of_gw)
    probabilities = _defcon_probabilities(
        history, all_seasons, current_season, gw, min_minutes
    )
    is_live = as_of_gw is None
    planning_gw = _resolve_planning_start_gw(events, now) if is_live else None
    venue_after_gw = max(gw, (planning_gw or 0) - 1)
    venue_fixtures = (
        fixtures_data
        if is_live
        else _resolve_fixtures_as_of(fixtures_data, fixture_snapshots, gw)
    )
    ranked = defcon.flag_defcon_probabilities(
        _at_next_venue(
            probabilities,
            venue_fixtures,
            teams,
            venue_after_gw,
            fdr_horizon,
        ),
        min_games=min_games,
        position=position.value if position is not None else None,
        top_k=top_k,
    )
    # Join the price and value/playing-time context (over the default window) so
    # the probability table matches the DefCon form columns.
    element_codes = _element_codes_from_history(history, gw)
    context_table = form.compute_form_table(history, gw, form.DEFAULT_WINDOW)
    if as_of_gw is None:
        context_table = _overlay_live_prices(
            context_table, players, element_codes=element_codes
        )
    context = context_table.select(PROBABILITY_CONTEXT_COLUMNS)
    ranked = ranked.join(context, on="element", how="left")
    ranked = _attach_context(
        ranked,
        fixtures_data,
        fixture_snapshots,
        teams,
        players,
        gw,
        fdr_horizon,
        element_codes=element_codes,
    )
    return [
        DefconProbabilityPlayer(**row)
        for row in ranked.select(DEFCON_PROBABILITY_COLUMNS).to_dicts()
    ]


def _compute_defcon_probability_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    bins: int,
    min_minutes: int,
    season: str | None,
) -> DefconProbabilityValidation:
    """Backtest the live model defaults and use bins only for reported calibration."""
    selected = _validation_history(
        season, history, all_seasons, current_season, DEFCON_START_SEASON
    )
    prior = _resolve_prior_defcon(
        all_seasons,
        season or current_season,
        min_minutes,
        using_live_history=(season is None or season == current_season),
    )
    scored = defcon.backtest_defcon_count_probabilities(
        selected,
        min_minutes=min_minutes,
        prior=prior,
    )
    if scored.is_empty():
        return DefconProbabilityValidation(
            n_predictions=0,
            model_brier=None,
            binary_model_brier=None,
            count_model_brier=None,
            raw_rate_brier=None,
            constant_brier=None,
            model_ece=None,
            binary_model_ece=None,
            count_model_ece=None,
            raw_rate_ece=None,
            model_improvement_vs_raw=None,
            model_improvement_vs_binary=None,
            model_improvement_vs_count=None,
            model_improvement_vs_constant=None,
            calibration=[],
        )

    # Carry the last available rate across gameweeks with no eligible games.
    scored = scored.sort("as_of_gw").join_asof(
        defcon.expanding_hit_rate(selected, min_minutes),
        on="as_of_gw",
        strategy="backward",
    )
    model_brier = _brier_or_none(scored, "prob")
    binary_model_brier = _brier_or_none(scored, "binary_prob")
    count_model_brier = _brier_or_none(scored, "count_prob")
    raw_rate_brier = _brier_or_none(scored, "raw_rate")
    constant_brier = _brier_or_none(scored, "constant_prob")
    calibration, model_ece = _calibration_bins(scored, "prob", bins)
    _, binary_model_ece = _calibration_bins(scored, "binary_prob", bins)
    _, count_model_ece = _calibration_bins(scored, "count_prob", bins)
    _, raw_rate_ece = _calibration_bins(scored, "raw_rate", bins)

    return DefconProbabilityValidation(
        n_predictions=scored.height,
        model_brier=model_brier,
        binary_model_brier=binary_model_brier,
        count_model_brier=count_model_brier,
        raw_rate_brier=raw_rate_brier,
        constant_brier=constant_brier,
        model_ece=model_ece,
        binary_model_ece=binary_model_ece,
        count_model_ece=count_model_ece,
        raw_rate_ece=raw_rate_ece,
        model_improvement_vs_raw=_relative_improvement(model_brier, raw_rate_brier),
        model_improvement_vs_binary=_relative_improvement(
            model_brier, binary_model_brier
        ),
        model_improvement_vs_count=_relative_improvement(
            model_brier, count_model_brier
        ),
        model_improvement_vs_constant=_relative_improvement(
            model_brier, constant_brier
        ),
        calibration=calibration,
    )


@lru_cache(maxsize=32)
def _cached_defcon_probability_validation(
    bins: int, min_minutes: int, season: str | None
) -> DefconProbabilityValidation:
    """Cache deterministic DefCon validation results for default snapshots."""
    return _compute_defcon_probability_validation(
        _load_history(),
        _load_all_seasons(),
        _current_season(),
        bins,
        min_minutes,
        season,
    )


@app.get("/players/defcon-probability-validation")
def players_defcon_probability_validation(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    bins: int = Query(DEFAULT_CALIBRATION_BINS, ge=2, le=20),
    min_minutes: int = Query(DEFAULT_DEFCON_PROBABILITY_MIN_MINUTES, ge=0),
    season: str | None = Query(
        None, pattern=SEASON_PATTERN, description=VALIDATION_SEASON_DESCRIPTION
    ),
) -> DefconProbabilityValidation:
    """Backtest the DefCon probability models against next-GW outcomes.

    The replay is point-in-time: each as-of gameweek predicts the following
    gameweek, then Brier score and calibration are computed from the realised
    DefCon threshold hit. The constant benchmark uses the league hit rate
    through the as-of gameweek. The bins parameter controls the reliability
    diagram and ECE only. Model calibration uses the live model's defaults.
    """
    if _using_default_snapshots(history, all_seasons, current_season):
        return _cached_defcon_probability_validation(bins, min_minutes, season)
    return _compute_defcon_probability_validation(
        history, all_seasons, current_season, bins, min_minutes, season
    )


def _compute_expected_points_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    fixture_snapshots: pl.DataFrame,
    player_snapshots: pl.DataFrame,
    horizon: int,
    season: str | None,
) -> ExpectedPointsValidation:
    """Run the point-in-time expected points backtest for one season."""
    selected = _validation_history(season, history, all_seasons, current_season)
    target_season = season or current_season
    using_live_history = season is None or season == current_season
    prior = _resolve_prior_rates(all_seasons, target_season)
    defcon_prior = _resolve_prior_defcon(
        all_seasons,
        target_season,
        expected_points.FULL_APPEARANCE_MINUTES,
        using_live_history=using_live_history,
    )
    if using_live_history:
        season_fixtures = fixture_snapshots
        season_players = player_snapshots
    elif (
        get_all_seasons not in app.dependency_overrides
        and all_seasons is _load_all_seasons()
    ):
        season_fixtures = _load_season_fixture_snapshots(target_season)
        season_players = _load_season_player_snapshots(target_season)
    else:
        season_fixtures = pl.DataFrame(schema=data.FIXTURE_SNAPSHOT_SCHEMA)
        season_players = pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)

    scored = expected_points.backtest_expected_points(
        selected,
        horizon=horizon,
        prior=prior,
        defcon_prior=defcon_prior,
        fixture_snapshots=None if season_fixtures.is_empty() else season_fixtures,
        player_snapshots=None if season_players.is_empty() else season_players,
    )
    if scored.is_empty():
        return ExpectedPointsValidation(
            horizon=horizon,
            top_k=expected_points.BACKTEST_TOP_K,
            n_predictions=0,
            n_gameweeks=0,
            signals=[],
            ep_next_n_predictions=0,
            ep_next_n_gameweeks=0,
            ep_next_signals=[],
        )

    full = scored.drop_nulls(EXPECTED_POINTS_VALIDATION_SIGNALS)
    if full.is_empty():
        n_predictions = 0
        n_gameweeks = 0
        signals: list[ExpectedPointsSignalValidation] = []
    else:
        n_predictions = full.height
        n_gameweeks = full["as_of_gw"].n_unique()
        signals = [
            ExpectedPointsSignalValidation(**row)
            for row in expected_points.summarise_backtest(
                full, EXPECTED_POINTS_VALIDATION_SIGNALS
            ).to_dicts()
        ]

    if horizon == 1 and not full.is_empty():
        ep_next_scored = full.drop_nulls(EXPECTED_POINTS_EP_NEXT_SIGNALS)
    else:
        ep_next_scored = pl.DataFrame()

    if ep_next_scored.is_empty():
        ep_next_n_predictions = 0
        ep_next_n_gameweeks = 0
        ep_next_signals: list[ExpectedPointsSignalValidation] = []
    else:
        ep_next_n_predictions = ep_next_scored.height
        ep_next_n_gameweeks = ep_next_scored["as_of_gw"].n_unique()
        ep_next_signals = [
            ExpectedPointsSignalValidation(**row)
            for row in expected_points.summarise_backtest(
                ep_next_scored, EXPECTED_POINTS_EP_NEXT_SIGNALS
            ).to_dicts()
        ]

    return ExpectedPointsValidation(
        horizon=horizon,
        top_k=expected_points.BACKTEST_TOP_K,
        n_predictions=n_predictions,
        n_gameweeks=n_gameweeks,
        signals=signals,
        ep_next_n_predictions=ep_next_n_predictions,
        ep_next_n_gameweeks=ep_next_n_gameweeks,
        ep_next_signals=ep_next_signals,
    )


@lru_cache(maxsize=32)
def _cached_expected_points_validation(
    horizon: int, season: str | None
) -> ExpectedPointsValidation:
    """Cache deterministic expected-points validation for default snapshots."""
    return _compute_expected_points_validation(
        _load_history(),
        _load_all_seasons(),
        _current_season(),
        _load_fixture_snapshots(),
        _load_player_snapshots(),
        horizon,
        season,
    )


@app.get("/players/expected-points-validation")
def players_expected_points_validation(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    player_snapshots: Annotated[pl.DataFrame, Depends(get_player_snapshots)],
    horizon: int = Query(1, ge=1, le=5),
    season: str | None = Query(
        None, pattern=SEASON_PATTERN, description=VALIDATION_SEASON_DESCRIPTION
    ),
) -> ExpectedPointsValidation:
    """Backtest expected FPL points rankings over one or more gameweeks.

    Each as-of gameweek projects fixtures across ``horizon`` future gameweeks
    point-in-time and scores signals against realised FPL points. At a 1-GW
    horizon, also compares against FPL's ``ep_next`` on rows with a pre-deadline
    player snapshot.
    """
    if (
        _using_default_snapshots(history, all_seasons, current_season)
        and fixture_snapshots is _load_fixture_snapshots()
        and player_snapshots is _load_player_snapshots()
    ):
        return _cached_expected_points_validation(horizon, season)
    return _compute_expected_points_validation(
        history,
        all_seasons,
        current_season,
        fixture_snapshots,
        player_snapshots,
        horizon,
        season,
    )


@app.get("/clubs/form")
def clubs_form(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    window: int = Query(club.DEFAULT_WINDOW, ge=1, le=20),
    top_k: int | None = Query(None, ge=1),
    as_of_gw: int | None = Query(None, ge=1, description=AS_OF_GW_DESCRIPTION),
    fdr_horizon: int = Query(DEFAULT_FDR_HORIZON, ge=1, le=10),
) -> list[ClubForm]:
    """Rank clubs by recent attacking and defensive form.

    The table compares each club's recent per-match xG and xGC against its
    season-to-date baseline, then attaches upcoming fixture difficulty.
    """
    _require_current_history(history)
    gw = _resolve_as_of_gw(history, as_of_gw)
    table = club.compute_club_form_table(history, gw, window)
    if top_k is not None:
        table = table.head(top_k)
    table = _attach_club_fdr(
        table, fixtures_data, fixture_snapshots, teams, gw, fdr_horizon
    )
    return [ClubForm(**row) for row in table.select(CLUB_FORM_COLUMNS).to_dicts()]


def _compute_club_form_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    window: int,
    horizon: int,
    min_train_rows: int,
    season: str | None,
) -> list[ClubFormValidation]:
    """Run the club-form validation backtest for one season."""
    selected = _validation_history(season, history, all_seasons, current_season)
    scored = club.backtest_club_form_signals(
        selected,
        window=window,
        horizon=horizon,
        min_train_rows=min_train_rows,
    )
    summary = club.summarise_club_form_validation(scored)
    return [
        ClubFormValidation(**row)
        for row in summary.select(CLUB_FORM_VALIDATION_COLUMNS).to_dicts()
    ]


@lru_cache(maxsize=32)
def _cached_club_form_validation(
    window: int, horizon: int, min_train_rows: int, season: str | None
) -> tuple[ClubFormValidation, ...]:
    """Cache deterministic club-form validation results for default snapshots."""
    return tuple(
        _compute_club_form_validation(
            _load_history(),
            _load_all_seasons(),
            _current_season(),
            window,
            horizon,
            min_train_rows,
            season,
        )
    )


@app.get("/clubs/form-validation")
def clubs_form_validation(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    current_season: Annotated[str, Depends(get_current_season)],
    window: int = Query(club.DEFAULT_WINDOW, ge=1, le=20),
    horizon: int = Query(DEFAULT_FDR_HORIZON, ge=1, le=10),
    min_train_rows: int = Query(
        club.DEFAULT_VALIDATION_MIN_TRAIN_ROWS,
        ge=1,
        description="Minimum prior club/GW rows before an as-of GW is scored.",
    ),
    season: str | None = Query(
        None, pattern=SEASON_PATTERN, description=VALIDATION_SEASON_DESCRIPTION
    ),
) -> list[ClubFormValidation]:
    """Validate whether club form improves a season-to-date baseline.

    The backtest compares season-baseline and baseline-plus-form linear models.
    Training includes only rows whose complete future target horizon was known
    by the scored as-of gameweek. Historical FDR is excluded because the
    archive does not contain point-in-time FDR revisions.
    """
    if _using_default_snapshots(history, all_seasons, current_season):
        return list(
            _cached_club_form_validation(window, horizon, min_train_rows, season)
        )
    return _compute_club_form_validation(
        history, all_seasons, current_season, window, horizon, min_train_rows, season
    )


@dataclass(frozen=True)
class _PlayerMetadata:
    """Resolved player identity and club metadata for PlayerDetail."""

    web_name: str
    position: str | None
    team_id: int | None
    team_name: str | None


def _resolve_team_id(latest: dict, teams: pl.DataFrame) -> int | None:
    """Resolve a player's club id from their latest row or team metadata."""
    team_id = latest.get("team")
    if isinstance(team_id, int) and not isinstance(team_id, bool):
        return team_id
    team_name = latest.get("team_name")
    if not isinstance(team_name, str) or not team_name:
        return None
    labels = fixtures.team_labels(teams)
    if labels.is_empty():
        return None
    matched = labels.filter(pl.col("name") == team_name)
    if matched.is_empty():
        return None
    return cast(int, matched["id"][0])


def _snapshot_player_metadata(
    snapshot_row: pl.DataFrame,
    teams: pl.DataFrame,
    later_rows: pl.DataFrame,
    *,
    include_club: bool,
) -> _PlayerMetadata | None:
    """Resolve current-season metadata when a player has no rows by cutoff.

    Prefer the live players snapshot for ``web_name`` and ``position``, which
    only label the player, and fall back to their earliest later row. Resolve
    the club from the live snapshot only when ``include_club`` is set, because
    no archived source records a player's club before their first row. Return
    ``None`` when no non-empty ``web_name`` can be resolved.
    """
    snapshot = {} if snapshot_row.is_empty() else snapshot_row.row(0, named=True)
    later = {} if later_rows.is_empty() else later_rows.sort("round").row(0, named=True)

    web_name = next(
        (
            name.strip()
            for name in (snapshot.get("web_name"), later.get("web_name"))
            if isinstance(name, str) and name.strip()
        ),
        None,
    )
    if web_name is None:
        return None
    position = ELEMENT_TYPE_TO_POSITION.get(
        cast(int, snapshot.get("element_type"))
    ) or cast(str | None, later.get("position"))

    team_id = cast(int | None, snapshot.get("team")) if include_club else None
    team_name: str | None = None
    labels = fixtures.team_labels(teams)
    if team_id is not None and not labels.is_empty():
        matched = labels.filter(pl.col("id") == team_id)
        if matched.is_empty():
            team_id = None
        else:
            team_name = cast(str, matched["name"][0])
    return _PlayerMetadata(
        web_name=web_name,
        position=position,
        team_id=team_id,
        team_name=team_name,
    )


@app.get("/players/{element}")
def player_detail(
    element: Annotated[int, ApiPath(ge=1)],
    all_seasons: Annotated[pl.DataFrame, Depends(get_all_seasons)],
    history: Annotated[pl.DataFrame, Depends(get_history)],
    current_season: Annotated[str, Depends(get_current_season)],
    players: Annotated[pl.DataFrame, Depends(get_players_snapshot)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    teams: Annotated[pl.DataFrame, Depends(get_teams)],
    load_season_teams: Annotated[SeasonTeamsLoader, Depends(get_season_teams_loader)],
    events: Annotated[pl.DataFrame, Depends(get_events)],
    now: Annotated[datetime, Depends(get_current_time)],
    window: int = Query(player.DEFAULT_ROLLING_WINDOW, ge=1, le=20),
    season: str | None = None,
    as_of_gw: int | None = Query(None, ge=1, description=AS_OF_GW_DESCRIPTION),
) -> PlayerDetail:
    """Return a player's selected-season per-gameweek form and season history.

    ``element`` is the current-season FPL id; the player is tracked across
    seasons by their stable ``code``. Rolling figures use a trailing ``window``.
    Resolve the cutoff within the selected season, keeping the live-history
    limit for current-season requests.

    Known current-season players without gameweek rows by the cutoff return
    metadata-only detail with empty ``gameweeks``. Omitting ``as_of_gw`` fills
    their club and upcoming fixtures from the live snapshot. An explicit
    ``as_of_gw`` leaves ``team_name`` null and ``next_fixtures`` empty, because
    their club is then only knowable from later data. Name, position, and the
    live snapshot fields stay present-day in both cases.
    """
    selected_season = season or current_season
    is_current_season = selected_season == current_season
    if is_current_season:
        _require_current_history(history)
    if all_seasons.is_empty() and not is_current_season:
        raise HTTPException(status_code=404, detail="Season not found for player")

    current_identity = (pl.col("season") == current_season) & (
        pl.col("element") == element
    )
    current = (
        all_seasons.filter(current_identity)
        if not all_seasons.is_empty()
        else pl.DataFrame()
    )
    snapshot_row = (
        players.filter(pl.col("id").cast(pl.Int64) == element).head(1)
        if not players.is_empty() and "id" in players.columns
        else pl.DataFrame()
    )
    if current.is_empty() and snapshot_row.is_empty():
        raise HTTPException(status_code=404, detail="Player not found")

    code = (
        current.sort("round")["code"][-1]
        if not current.is_empty() and "code" in current.columns
        else None
    )
    if code is None and not snapshot_row.is_empty() and "code" in snapshot_row.columns:
        code = snapshot_row["code"][0]

    # Keep current rows by element even when their stable code is missing.
    if all_seasons.is_empty():
        player_history = pl.DataFrame()
    elif code is not None:
        player_history = all_seasons.filter(
            ((pl.col("season") != current_season) & (pl.col("code") == code))
            | current_identity
        )
    else:
        player_history = current

    available_seasons = (
        sorted(
            (str(value) for value in player_history["season"].drop_nulls().unique()),
            key=data.season_sort_key,
        )
        if not player_history.is_empty() and "season" in player_history.columns
        else []
    )
    selected_history = (
        player_history.filter(pl.col("season") == selected_season)
        if not player_history.is_empty() and "season" in player_history.columns
        else pl.DataFrame()
    )
    if selected_history.is_empty() and not is_current_season:
        raise HTTPException(status_code=404, detail="Season not found for player")

    cutoff_history = (
        history
        if is_current_season
        else all_seasons.filter(pl.col("season") == selected_season)
    )
    gw = _resolve_as_of_gw(cutoff_history, as_of_gw)
    season_history = (
        selected_history.filter(pl.col("round") <= gw)
        if not selected_history.is_empty()
        else pl.DataFrame()
    )

    if season_history.is_empty():
        if not is_current_season:
            raise HTTPException(status_code=404, detail="Season not found for player")
        metadata = _snapshot_player_metadata(
            snapshot_row, teams, current, include_club=as_of_gw is None
        )
        if metadata is None:
            raise HTTPException(status_code=404, detail="Season not found for player")
        if selected_season not in available_seasons:
            available_seasons = sorted(
                [*available_seasons, selected_season],
                key=data.season_sort_key,
            )
    else:
        latest = season_history.sort("round", "kickoff_time").row(-1, named=True)
        metadata = _PlayerMetadata(
            web_name=cast(str, latest["web_name"]),
            position=cast(str | None, latest.get("position")),
            team_id=_resolve_team_id(latest, teams),
            team_name=cast(str | None, latest.get("team_name")),
        )

    summary_history = (
        player_history.filter(
            (pl.col("season") < selected_season)
            | ((pl.col("season") == selected_season) & (pl.col("round") <= gw))
        )
        if not player_history.is_empty()
        else pl.DataFrame()
    )
    season_cols = list(PlayerSeasonSummary.model_fields)
    seasons_list = (
        [
            PlayerSeasonSummary(**row)
            for row in player.season_summaries(summary_history)
            .select(season_cols)
            .to_dicts()
        ]
        if not summary_history.is_empty()
        else []
    )

    gw_cols = list(PlayerGameweek.model_fields)
    if season_history.is_empty():
        gameweeks_list: list[PlayerGameweek] = []
    else:
        # Resolve opponent ids against the selected season's own teams snapshot
        # so promoted/relegated ids never mismatch live team metadata.
        season_teams = (
            teams if is_current_season else load_season_teams(selected_season)
        )
        gameweeks = player.player_gameweeks(season_history, window, teams=season_teams)
        gameweeks_list = [
            PlayerGameweek(**row) for row in gameweeks.select(gw_cols).to_dicts()
        ]

    next_fixtures: list[UpcomingFixture] = []
    if is_current_season and metadata.team_id is not None:
        point_in_time_fixtures = _resolve_fixtures_as_of(
            fixtures_data, fixture_snapshots, gw
        )
        upcoming = fixtures.team_upcoming_fixtures(
            point_in_time_fixtures, teams, gw, DEFAULT_FDR_HORIZON
        ).filter(pl.col("team") == metadata.team_id)
        next_fixtures = [
            UpcomingFixture(**item)
            for items in upcoming["next_fixtures"].to_list()
            for item in items
        ]

    expected_code = (
        code if isinstance(code, int) and not isinstance(code, bool) else None
    )
    live_status = (
        _live_player_status(players, element, expected_code=expected_code)
        if is_current_season
        else _empty_live_status()
    )
    club_matches_played = (
        _live_club_matches_played(
            fixtures_data,
            players,
            element,
            metadata.team_id,
            expected_code=expected_code,
        )
        if is_current_season
        else None
    )
    ep_value: float | None = None
    ep_gw: int | None = None
    ep_3gw: float | None = None
    ep_5gw: float | None = None
    ep_breakdown: ExpectedPointsBreakdown | None = None
    if (
        is_current_season
        and not season_history.is_empty()
        and {"team", *form.EXPECTED_STATS.values()}.issubset(history.columns)
        and not history.filter(
            (pl.col("element") == element) & (pl.col("round") <= gw)
        ).is_empty()
    ):
        is_live = as_of_gw is None
        planning_gw = _resolve_planning_start_gw(events, now) if is_live else None
        ep_fixtures = (
            fixtures_data
            if is_live
            else _resolve_fixtures_as_of(fixtures_data, fixture_snapshots, gw)
        )
        ep_target_gw = max(gw + 1, planning_gw or 0) if is_live else gw + 1
        if not expected_points.horizon_schedule(
            ep_fixtures, ep_target_gw, 5
        ).is_empty():
            ep_row = _attach_expected_points(
                pl.DataFrame(
                    {
                        "element": [element],
                        "status": [cast(str | None, live_status["status"])],
                        "chance_of_playing_next_round": [
                            cast(
                                int | None,
                                live_status["chance_of_playing_next_round"],
                            )
                        ],
                    },
                    schema={
                        "element": pl.Int64,
                        "status": pl.String,
                        "chance_of_playing_next_round": pl.Int64,
                    },
                ),
                history,
                all_seasons,
                current_season,
                _resolve_prior_rates(all_seasons, current_season),
                ep_fixtures,
                gw,
                ep_target_gw,
                window,
                live_players=players if is_live else None,
                element_codes=_element_codes_from_history(history, gw),
            ).row(0, named=True)
            ep_value = cast(float | None, ep_row["expected_points"])
            ep_gw = cast(int | None, ep_row["expected_points_gw"])
            ep_3gw = cast(float | None, ep_row["expected_points_3gw"])
            ep_5gw = cast(float | None, ep_row["expected_points_5gw"])
            raw_breakdown = cast(
                dict[str, float] | None, ep_row["expected_points_breakdown"]
            )
            if raw_breakdown is not None:
                ep_breakdown = ExpectedPointsBreakdown(**raw_breakdown)

    return PlayerDetail(
        element=element,
        code=code,
        as_of_gw=gw,
        web_name=metadata.web_name,
        position=metadata.position,
        team_name=metadata.team_name,
        rolling_window=window,
        selected_season=selected_season,
        available_seasons=available_seasons,
        next_fixtures=next_fixtures,
        gameweeks=gameweeks_list,
        seasons=seasons_list,
        status=cast(str | None, live_status["status"]),
        chance_of_playing_next_round=cast(
            int | None, live_status["chance_of_playing_next_round"]
        ),
        news=cast(str | None, live_status["news"]),
        yellow_cards=cast(int | None, live_status["yellow_cards"]),
        club_matches_played=club_matches_played,
        penalties_order=cast(int | None, live_status["penalties_order"]),
        corners_order=cast(int | None, live_status["corners_order"]),
        direct_freekicks_order=cast(int | None, live_status["direct_freekicks_order"]),
        expected_points=ep_value,
        expected_points_gw=ep_gw,
        expected_points_3gw=ep_3gw,
        expected_points_5gw=ep_5gw,
        expected_points_breakdown=ep_breakdown,
    )
