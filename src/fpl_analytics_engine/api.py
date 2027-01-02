"""FastAPI gateway exposing point-in-time form and DefCon player views."""

import re
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, datetime
from functools import _CacheInfo, lru_cache
from pathlib import Path
from typing import Annotated, Protocol, cast

import polars as pl
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi import Path as ApiPath

from fpl_analytics_engine import (
    api_bootstrap,
    api_overlays,
    api_player_detail,
    api_squad,
    api_validation,
    club,
    data,
    defcon,
    expected_points,
    fixtures,
    form,
    player,
)
from fpl_analytics_engine import app as fpl_client
from fpl_analytics_engine.api_bootstrap import (
    _LIVE_BOOTSTRAP_CONDITION as _LIVE_BOOTSTRAP_CONDITION,
)
from fpl_analytics_engine.api_bootstrap import (
    LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS,
    LIVE_BOOTSTRAP_TTL_SECONDS,
    SEASON_PATTERN,
    BootstrapFetcher,
    _LiveBootstrap,
)
from fpl_analytics_engine.api_bootstrap import (
    _clear_live_bootstrap_cache as _clear_live_bootstrap_cache,
)
from fpl_analytics_engine.api_bootstrap import (
    _parse_bootstrap_players as _parse_bootstrap_players,
)
from fpl_analytics_engine.api_bootstrap import (
    _reconcile_live_snapshot_with_disk as _reconcile_live_snapshot_with_disk,
)
from fpl_analytics_engine.api_overlays import (
    LIVE_STATUS_COLUMNS as LIVE_STATUS_COLUMNS,
)
from fpl_analytics_engine.api_overlays import (
    _at_next_venue,
    _attach_club_fdr,
    _attach_context,
    _element_codes_from_history,
    _resolve_fixtures_as_of,
)
from fpl_analytics_engine.api_player_detail import SeasonTeamsLoader
from fpl_analytics_engine.api_squad import (
    EntryHistoryFetcher,
    EntryPicksFetcher,
    EntryTransfersFetcher,
)
from fpl_analytics_engine.api_validation import (
    DEFAULT_CALIBRATION_BINS,
)
from fpl_analytics_engine.domain import Position
from fpl_analytics_engine.schemas import (
    ApiMeta,
    ClubForm,
    ClubFormValidation,
    CurrentPlayerContext,
    DefconPlayer,
    DefconProbabilityPlayer,
    DefconProbabilityValidation,
    ExpectedPointsValidation,
    FormPlayer,
    FormValidation,
    FplTeam,
    PlayerDetail,
)

DATA_ROOT = Path("data")
DEFAULT_FDR_HORIZON = 5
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
# Columns returned by each endpoint, derived from the response schemas.
FORM_COLUMNS = list(FormPlayer.model_fields)
DEFCON_COLUMNS = list(DefconPlayer.model_fields)
DEFCON_PROBABILITY_COLUMNS = list(DefconProbabilityPlayer.model_fields)
CLUB_FORM_COLUMNS = list(ClubForm.model_fields)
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
DEFAULT_DEFCON_PROBABILITY_MIN_MINUTES = 60


class _SingleFlightLRUCache[**P, R]:
    """Cache calls with an LRU policy while coalescing concurrent cold misses."""

    def __init__(self, func: Callable[P, R], *, maxsize: int | None = 128) -> None:
        self._func = func
        self._maxsize = 0 if maxsize is not None and maxsize < 0 else maxsize
        self._condition = threading.Condition()
        self._cache: OrderedDict[tuple[object, ...], R] = OrderedDict()
        self._in_flight: set[tuple[object, ...]] = set()
        self._hits = 0
        self._misses = 0
        self._generation = 0
        self.__name__ = getattr(func, "__name__", type(self).__name__)
        self.__doc__ = func.__doc__

    def __call__(self, *args: P.args, **kwargs: P.kwargs) -> R:
        key: tuple[object, ...] = (args, tuple(sorted(kwargs.items())))
        with self._condition:
            while True:
                if key in self._cache:
                    self._hits += 1
                    self._cache.move_to_end(key)
                    return self._cache[key]
                if key not in self._in_flight:
                    self._in_flight.add(key)
                    self._misses += 1
                    start_generation = self._generation
                    break
                self._condition.wait()

        try:
            value = self._func(*args, **kwargs)
        except BaseException:
            with self._condition:
                self._in_flight.discard(key)
                self._condition.notify_all()
            raise
        with self._condition:
            if self._generation == start_generation and (
                self._maxsize is None or self._maxsize > 0
            ):
                self._cache[key] = value
                self._cache.move_to_end(key)
                if self._maxsize is not None and len(self._cache) > self._maxsize:
                    self._cache.popitem(last=False)
            self._in_flight.discard(key)
            self._condition.notify_all()
        return value

    def cache_info(self) -> _CacheInfo:
        """Return hit, miss, maxsize, and size statistics for the cache."""
        with self._condition:
            return _CacheInfo(self._hits, self._misses, self._maxsize, len(self._cache))

    def cache_clear(self) -> None:
        """Clear all cached entries and reset cache statistics."""
        with self._condition:
            self._cache.clear()
            self._hits = 0
            self._misses = 0
            self._generation += 1


def _single_flight_lru_cache[**P, R](
    maxsize: int | None = 128,
) -> Callable[[Callable[P, R]], _SingleFlightLRUCache[P, R]]:
    """Build a single-flight LRU cache decorator for expensive read-only loaders."""

    def decorator(func: Callable[P, R]) -> _SingleFlightLRUCache[P, R]:
        return _SingleFlightLRUCache(func, maxsize=maxsize)

    return decorator


@lru_cache
def _current_season() -> str:
    """Return the latest live-archived season available to serve."""
    return data.latest_archived_season(DATA_ROOT)


def _current_data_dir() -> Path:
    """Return the data directory for the latest live-archived season."""
    return DATA_ROOT / _current_season()


@_single_flight_lru_cache()
def _load_history() -> pl.DataFrame:
    """Load and cache current-season history when analytics are available."""
    data_dir = _current_data_dir()
    if not (data_dir / "enriched.parquet").exists():
        return pl.DataFrame()
    return data.load_enriched(data_dir)


@_single_flight_lru_cache()
def _load_fixtures() -> pl.DataFrame:
    """Load and cache the archived fixtures (empty if not yet captured)."""
    return data.load_fixtures(_current_data_dir())


@_single_flight_lru_cache()
def _load_fixture_snapshots() -> pl.DataFrame:
    """Load and cache historical fixture snapshots (empty if not captured)."""
    return data.load_fixture_snapshots(_current_data_dir())


@_single_flight_lru_cache()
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


@_single_flight_lru_cache()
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


def _load_live_bootstrap(
    fetcher: BootstrapFetcher, expected_season: str | None = None
) -> _LiveBootstrap:
    """Return TTL-cached live player and event frames, or ``None`` for each."""
    resolved_season = (
        expected_season if expected_season is not None else _current_season()
    )
    return api_bootstrap.load_live_bootstrap(
        fetcher,
        expected_season=resolved_season,
        load_disk_players=_load_players_snapshot,
        ttl_seconds=LIVE_BOOTSTRAP_TTL_SECONDS,
        error_backoff_seconds=LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS,
        monotonic=time.monotonic,
    )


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


def _using_default_history(history: pl.DataFrame) -> bool:
    """Return whether ``history`` matches the cached on-disk current snapshot."""
    return not app.dependency_overrides and history is _load_history()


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


@_single_flight_lru_cache(maxsize=64)
def _cached_form_table(
    season: str, gw: int, window: int, include_prior: bool
) -> pl.DataFrame:
    """Cache deterministic form tables for default on-disk snapshots."""
    prior = _cached_prior_rates(season) if include_prior else None
    return form.compute_form_table(_load_history(), gw, window, prior)


def _resolve_form_table(
    history: pl.DataFrame,
    gw: int,
    window: int,
    *,
    prior: pl.DataFrame | None = None,
    all_seasons: pl.DataFrame | None = None,
    current_season: str | None = None,
    include_prior: bool = False,
) -> pl.DataFrame:
    """Return cached form table for default on-disk snapshots, or compute."""
    if include_prior:
        if (
            all_seasons is not None
            and current_season is not None
            and _using_default_snapshots(history, all_seasons, current_season)
            and prior is _cached_prior_rates(current_season)
        ):
            return _cached_form_table(current_season, gw, window, True)
        return form.compute_form_table(history, gw, window, prior)
    if _using_default_history(history) and (
        current_season is None or current_season == _current_season()
    ):
        return _cached_form_table(_current_season(), gw, window, False)
    return form.compute_form_table(history, gw, window)


@_single_flight_lru_cache(maxsize=64)
def _cached_element_codes(season: str, gw: int) -> pl.DataFrame:
    """Cache per-element stable codes up to ``gw`` for default snapshots."""
    del season  # Keyed by season so season switches stay isolated.
    return _element_codes_from_history(_load_history(), gw)


def _resolve_element_codes(history: pl.DataFrame, gw: int) -> pl.DataFrame:
    """Return cached element codes for default on-disk history, or compute."""
    if _using_default_history(history):
        return _cached_element_codes(_current_season(), gw)
    return _element_codes_from_history(history, gw)


@_single_flight_lru_cache(maxsize=64)
def _cached_club_form_table(season: str, gw: int, window: int) -> pl.DataFrame:
    """Cache deterministic club-form tables for default on-disk snapshots."""
    del season  # Keyed by season so season switches stay isolated.
    return club.compute_club_form_table(_load_history(), gw, window)


def _resolve_club_form_table(
    history: pl.DataFrame, gw: int, window: int
) -> pl.DataFrame:
    """Return cached club-form table for default on-disk history, or compute."""
    if _using_default_history(history):
        return _cached_club_form_table(_current_season(), gw, window)
    return club.compute_club_form_table(history, gw, window)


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
    return api_squad.build_fpl_team_response(
        entry_id=entry_id,
        latest_gw=_latest_gw(history),
        players=players,
        teams=teams,
        fetch_entry_picks=fetch_entry_picks,
        fetch_entry_transfers=fetch_entry_transfers,
        fetch_entry_history=fetch_entry_history,
        events=events,
        now=now,
        event=event,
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
    start_gw = _resolve_planning_start_gw(events, now)
    return api_overlays.build_players_current_context(
        players, teams, fixtures_data, start_gw=start_gw, now=now
    )


@_single_flight_lru_cache(maxsize=32)
def _cached_expected_points_horizons(
    data_root: Path,
    season: str,
    gw: int,
    target_gw: int,
    window: int,
    use_live_fixtures: bool,
    live_teams_key: api_overlays.LiveTeamsKey | None,
    filter_injured: bool = False,
) -> pl.DataFrame | None:
    """Cache pre-joined 1/3/5-GW expected-points horizons for default snapshots.

    Callers share the returned frame, so derive new frames from it and never
    modify it in place.
    """
    del data_root  # Keyed by DATA_ROOT so test overrides stay isolated.
    history = _load_history()
    all_seasons = _load_all_seasons()
    fixtures_data = (
        _load_fixtures()
        if use_live_fixtures
        else _resolve_fixtures_as_of(_load_fixtures(), _load_fixture_snapshots(), gw)
    )
    horizons = expected_points.compute_expected_points_horizons(
        history,
        gw,
        fixtures_data,
        target_gw,
        (1, 3, 5),
        breakdown_horizons=(1,),
        prior=_cached_prior_rates(season),
        defcon_probabilities=_defcon_probabilities(
            history,
            all_seasons,
            season,
            gw,
            expected_points.FULL_APPEARANCE_MINUTES,
        ),
        teams=api_overlays.live_teams_from_cache_key(live_teams_key),
        window=window,
        form_table=_cached_form_table(season, gw, window, True),
        player_snapshots=_load_player_snapshots() if filter_injured else None,
    )
    return api_overlays.combine_expected_points_horizons(horizons)


def _build_expected_points_horizons_loader(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    season: str,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    player_snapshots: pl.DataFrame,
    gw: int,
    target_gw: int,
    window: int,
    *,
    is_live: bool,
) -> api_overlays.ExpectedPointsHorizonsLoader | None:
    """Return a cached horizons loader for default snapshots, else ``None``."""
    use_default_fixtures = api_player_detail.use_default_fixtures(
        has_dependency_overrides=bool(app.dependency_overrides),
        is_live=is_live,
        fixtures_data=fixtures_data,
        fixture_snapshots=fixture_snapshots,
        player_snapshots=player_snapshots,
        load_fixtures=_load_fixtures,
        load_fixture_snapshots=_load_fixture_snapshots,
        load_player_snapshots=_load_player_snapshots,
    )
    if not (
        use_default_fixtures and _using_default_snapshots(history, all_seasons, season)
    ):
        return None
    can_filter_injured = is_live and not player_snapshots.is_empty()

    def _load_cached(
        live_teams: pl.DataFrame | None,
        filter_injured: bool,
    ) -> pl.DataFrame | None:
        return _cached_expected_points_horizons(
            DATA_ROOT,
            season,
            gw,
            target_gw,
            window,
            is_live,
            api_overlays.live_teams_cache_key(live_teams),
            filter_injured and can_filter_injured,
        )

    return _load_cached


@app.get("/players/form")
def players_form(
    history: Annotated[pl.DataFrame, Depends(get_history)],
    fixtures_data: Annotated[pl.DataFrame, Depends(get_fixtures_data)],
    fixture_snapshots: Annotated[pl.DataFrame, Depends(get_fixture_snapshots)],
    player_snapshots: Annotated[pl.DataFrame, Depends(get_player_snapshots)],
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
    ``as_of_gw``. Live availability rules out unavailable players, scales
    doubtful ones, and excludes prior pre-deadline unavailable absences from
    playing-time estimates only when ``as_of_gw`` is omitted.
    """
    _require_current_history(history)
    gw = _resolve_as_of_gw(history, as_of_gw)
    table = _resolve_form_table(
        history,
        gw,
        window,
        prior=prior,
        all_seasons=all_seasons,
        current_season=current_season,
        include_prior=True,
    )
    flagged = form.flag_players(
        table,
        min_window_minutes=min_minutes,
        min_delta_xgi90=min_delta,
        position=position.value if position is not None else None,
        top_k=top_k,
    )
    element_codes = _resolve_element_codes(history, gw)
    is_live = as_of_gw is None
    flagged = _attach_context(
        flagged,
        fixtures_data,
        fixture_snapshots,
        teams,
        players,
        gw,
        fdr_horizon,
        element_codes=element_codes,
        overlay_live_prices=is_live,
    )
    planning_gw = _resolve_planning_start_gw(events, now) if is_live else None
    ep_target_gw = max(gw + 1, planning_gw or 0)
    load_horizons = _build_expected_points_horizons_loader(
        history,
        all_seasons,
        current_season,
        fixtures_data,
        fixture_snapshots,
        player_snapshots,
        gw,
        ep_target_gw,
        window,
        is_live=is_live,
    )
    flagged = api_overlays._attach_expected_points(
        flagged,
        history,
        all_seasons,
        current_season,
        prior,
        fixtures_data
        if is_live
        else _resolve_fixtures_as_of(fixtures_data, fixture_snapshots, gw),
        gw,
        ep_target_gw,
        window,
        load_defcon_probabilities=_defcon_probabilities,
        load_horizons=load_horizons,
        live_players=players if is_live else None,
        element_codes=element_codes,
        form_table=table,
        player_snapshots=player_snapshots if is_live else None,
    )
    return [FormPlayer(**row) for row in flagged.select(FORM_COLUMNS).to_dicts()]


@lru_cache(maxsize=32)
def _cached_form_validation(
    window: int, horizon: int, season: str | None
) -> FormValidation:
    """Cache deterministic form-validation results for default snapshots."""
    return api_validation._compute_form_validation(
        _load_history(),
        _load_all_seasons(),
        _current_season(),
        window,
        horizon,
        season,
        resolve_prior_rates=_resolve_prior_rates,
        require_current_history=_require_current_history,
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
    return api_validation._compute_form_validation(
        history,
        all_seasons,
        current_season,
        window,
        horizon,
        season,
        resolve_prior_rates=_resolve_prior_rates,
        require_current_history=_require_current_history,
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
    table = _resolve_form_table(history, gw, window)
    flagged = form.flag_defcon(
        table,
        min_window_minutes=min_minutes,
        min_hit_rate=min_hit_rate,
        position=position.value if position is not None else None,
        top_k=top_k,
    )
    element_codes = _resolve_element_codes(history, gw)
    flagged = _attach_context(
        flagged,
        fixtures_data,
        fixture_snapshots,
        teams,
        players,
        gw,
        fdr_horizon,
        element_codes=element_codes,
        overlay_live_prices=as_of_gw is None,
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
    element_codes = _resolve_element_codes(history, gw)
    context_table = _resolve_form_table(
        history,
        gw,
        form.DEFAULT_WINDOW,
        current_season=current_season,
    )
    context_cols = list(PROBABILITY_CONTEXT_COLUMNS)
    if is_live:
        context_cols.extend(
            col
            for col in ("window_xgi90", "season_points")
            if col in context_table.columns
        )
    context = context_table.select(context_cols)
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
        overlay_live_prices=is_live,
    )
    return [
        DefconProbabilityPlayer(**row)
        for row in ranked.select(DEFCON_PROBABILITY_COLUMNS).to_dicts()
    ]


@lru_cache(maxsize=32)
def _cached_defcon_probability_validation(
    bins: int, min_minutes: int, season: str | None
) -> DefconProbabilityValidation:
    """Cache deterministic DefCon validation results for default snapshots."""
    return api_validation._compute_defcon_probability_validation(
        _load_history(),
        _load_all_seasons(),
        _current_season(),
        bins,
        min_minutes,
        season,
        resolve_prior_defcon=_resolve_prior_defcon,
        require_current_history=_require_current_history,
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
    return api_validation._compute_defcon_probability_validation(
        history,
        all_seasons,
        current_season,
        bins,
        min_minutes,
        season,
        resolve_prior_defcon=_resolve_prior_defcon,
        require_current_history=_require_current_history,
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
    use_disk_season_snapshots = (
        get_all_seasons not in app.dependency_overrides
        and all_seasons is _load_all_seasons()
    )
    return api_validation._compute_expected_points_validation(
        history,
        all_seasons,
        current_season,
        fixture_snapshots,
        player_snapshots,
        horizon,
        season,
        resolve_prior_rates=_resolve_prior_rates,
        resolve_prior_defcon=_resolve_prior_defcon,
        load_season_fixture_snapshots=(
            _load_season_fixture_snapshots if use_disk_season_snapshots else None
        ),
        load_season_player_snapshots=(
            _load_season_player_snapshots if use_disk_season_snapshots else None
        ),
        require_current_history=_require_current_history,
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
    table = _resolve_club_form_table(history, gw, window)
    if top_k is not None:
        table = table.head(top_k)
    table = _attach_club_fdr(
        table, fixtures_data, fixture_snapshots, teams, gw, fdr_horizon
    )
    return [ClubForm(**row) for row in table.select(CLUB_FORM_COLUMNS).to_dicts()]


@lru_cache(maxsize=32)
def _cached_club_form_validation(
    window: int, horizon: int, min_train_rows: int, season: str | None
) -> tuple[ClubFormValidation, ...]:
    """Cache deterministic club-form validation results for default snapshots."""
    return tuple(
        api_validation._compute_club_form_validation(
            _load_history(),
            _load_all_seasons(),
            _current_season(),
            window,
            horizon,
            min_train_rows,
            season,
            require_current_history=_require_current_history,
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
    return api_validation._compute_club_form_validation(
        history,
        all_seasons,
        current_season,
        window,
        horizon,
        min_train_rows,
        season,
        require_current_history=_require_current_history,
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
    player_snapshots: Annotated[pl.DataFrame, Depends(get_player_snapshots)],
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
    return api_player_detail.build_player_detail_response(
        element=element,
        all_seasons=all_seasons,
        history=history,
        current_season=current_season,
        players=players,
        fixtures_data=fixtures_data,
        fixture_snapshots=fixture_snapshots,
        player_snapshots=player_snapshots,
        teams=teams,
        load_season_teams=load_season_teams,
        events=events,
        now=now,
        window=window,
        season=season,
        as_of_gw=as_of_gw,
        fdr_horizon=DEFAULT_FDR_HORIZON,
        require_current_history=_require_current_history,
        resolve_as_of_gw=_resolve_as_of_gw,
        resolve_planning_start_gw=_resolve_planning_start_gw,
        resolve_prior_rates=_resolve_prior_rates,
        resolve_element_codes=_resolve_element_codes,
        load_defcon_probabilities=_defcon_probabilities,
        make_horizons_loader=lambda gw, target_gw, win, *, is_live: (
            _build_expected_points_horizons_loader(
                history,
                all_seasons,
                current_season,
                fixtures_data,
                fixture_snapshots,
                player_snapshots,
                gw,
                target_gw,
                win,
                is_live=is_live,
            )
        ),
    )


class _ClearableCache(Protocol):
    """Protocol for cached loaders and derived caches supporting reset."""

    def cache_clear(self) -> None:
        """Clear all entries from the cache."""


_ALL_CACHES: tuple[_ClearableCache, ...] = (
    _current_season,
    _load_history,
    _load_fixtures,
    _load_fixture_snapshots,
    _load_player_snapshots,
    _load_season_fixture_snapshots,
    _load_season_player_snapshots,
    _load_teams,
    _load_season_teams,
    _load_events,
    _load_players_snapshot,
    _load_all_seasons,
    _cached_prior_rates,
    _cached_prior_defcon,
    _cached_form_table,
    _cached_element_codes,
    _cached_club_form_table,
    _cached_expected_points_horizons,
    _cached_defcon_probabilities,
    _cached_form_validation,
    _cached_defcon_probability_validation,
    _cached_expected_points_validation,
    _cached_club_form_validation,
)


def clear_all_caches() -> None:
    """Clear every cached data loader, derived model cache, and live bootstrap."""
    for cache in _ALL_CACHES:
        cache.cache_clear()
    _clear_live_bootstrap_cache()
