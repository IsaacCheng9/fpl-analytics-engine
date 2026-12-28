"""Live FPL bootstrap parsing, validation, reconciliation, and TTL caching."""

import math
import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import NamedTuple

import polars as pl
import requests

from fpl_analytics_engine import archive

SEASON_PATTERN = r"^\d{4}-\d{2}$"
LIVE_BOOTSTRAP_TTL_SECONDS = 900
LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS = 60
BootstrapFetcher = Callable[[], dict]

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


def load_live_bootstrap(
    fetcher: BootstrapFetcher,
    *,
    expected_season: str,
    load_disk_players: Callable[[], pl.DataFrame],
    ttl_seconds: float = LIVE_BOOTSTRAP_TTL_SECONDS,
    error_backoff_seconds: float = LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS,
    monotonic: Callable[[], float] = time.monotonic,
) -> _LiveBootstrap:
    """Return TTL-cached live player and event frames, or ``None`` for each.

    Release the cache lock before performing network I/O. Warm refreshes serve
    the last good same-season frames immediately to concurrent callers while
    one worker refreshes, cold concurrent callers coalesce on a condition
    variable, and transient failures keep serving the last good frames (or
    ``None``, so callers use the on-disk snapshots) for the error-backoff
    window. Season mismatches count as failures that also discard the cached
    players and events, so callers fall back to disk for both.

    Args:
        fetcher: Zero-argument callable returning the decoded live bootstrap
            JSON payload.
        expected_season: Archived season label that live events must match.
        load_disk_players: Callable returning the on-disk players snapshot for
            reconciliation against colliding live player codes.
        ttl_seconds: Cache lifetime in seconds for successful fetches.
        error_backoff_seconds: Cache lifetime in seconds after a failed fetch.
        monotonic: Clock function returning monotonic seconds.

    Returns:
        A :class:`_LiveBootstrap` tuple containing the cached player and event
        frames (or ``None``) and whether the fetch failed or is degraded.
    """
    with _LIVE_BOOTSTRAP_CONDITION:
        while True:
            now = monotonic()
            if (
                _LIVE_BOOTSTRAP_CACHE.fetcher != fetcher
                or _LIVE_BOOTSTRAP_CACHE.season != expected_season
            ):
                _LIVE_BOOTSTRAP_CACHE.fetcher = fetcher
                _LIVE_BOOTSTRAP_CACHE.season = expected_season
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
        parsed = _parse_bootstrap_players(payload, expected_season=expected_season)
        events = _parse_bootstrap_events(payload)
        snapshot = _reconcile_live_snapshot_with_disk(parsed, load_disk_players())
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
                    _LIVE_BOOTSTRAP_CACHE.expires_at = monotonic() + ttl_seconds
                elif failed:
                    if season_mismatch:
                        _LIVE_BOOTSTRAP_CACHE.snapshot = None
                        _LIVE_BOOTSTRAP_CACHE.events = None
                    _LIVE_BOOTSTRAP_CACHE.expires_at = (
                        monotonic() + error_backoff_seconds
                    )
                _LIVE_BOOTSTRAP_CONDITION.notify_all()

    if season_mismatch:
        return _LiveBootstrap(None, None, failed=True)
    if snapshot is None:
        return stale._replace(failed=True)
    return _LiveBootstrap(snapshot, events, failed=False)
