"""FastAPI gateway exposing point-in-time form and DefCon player views."""

import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Annotated, cast

import polars as pl
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi import Path as ApiPath

from fpl_analytics_engine import (
    api_bootstrap,
    api_overlays,
    api_squad,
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
    CONTEXT_COLUMNS,
    _at_next_venue,
    _attach_club_fdr,
    _attach_context,
    _element_codes_from_history,
    _empty_live_status,
    _live_club_matches_played,
    _live_player_status,
    _overlay_live_prices,
    _resolve_fixtures_as_of,
)
from fpl_analytics_engine.api_overlays import (
    LIVE_STATUS_COLUMNS as LIVE_STATUS_COLUMNS,
)
from fpl_analytics_engine.api_squad import (
    EntryHistoryFetcher,
    EntryPicksFetcher,
    EntryTransfersFetcher,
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
    FplTeam,
    PlayerDetail,
    PlayerGameweek,
    PlayerSeasonSummary,
    UpcomingFixture,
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
SeasonTeamsLoader = Callable[[str], pl.DataFrame]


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
    """Attach 1-GW breakdown and 1/3/5-GW expected points from ``target_gw``."""
    return api_overlays._attach_expected_points(
        table,
        history,
        all_seasons,
        season,
        prior,
        fixtures_data,
        gw,
        target_gw,
        window,
        load_defcon_probabilities=_defcon_probabilities,
        live_players=live_players,
        element_codes=element_codes,
        form_table=form_table,
    )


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
