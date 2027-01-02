"""Player detail assembly and shared default-fixture snapshot checks."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol, cast

import polars as pl
from fastapi import HTTPException

from fpl_analytics_engine import data, expected_points, fixtures, form, player
from fpl_analytics_engine.api_overlays import (
    _empty_live_status,
    _live_club_matches_played,
    _live_player_status,
    _resolve_fixtures_as_of,
)
from fpl_analytics_engine.domain import ELEMENT_TYPE_TO_POSITION
from fpl_analytics_engine.schemas import (
    ExpectedPointsBreakdown,
    PlayerDetail,
    PlayerGameweek,
    PlayerSeasonSummary,
    UpcomingFixture,
)

SeasonTeamsLoader = Callable[[str], pl.DataFrame]


class ExpectedPointsAttacher(Protocol):
    """Callable signature matching ``api._attach_expected_points``."""

    def __call__(
        self,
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
        *,
        player_snapshots: pl.DataFrame | None = None,
        use_default_fixtures: bool = False,
        use_live_fixtures: bool = True,
    ) -> pl.DataFrame:
        """Attach expected-points projections to ``table``."""


def use_default_fixtures(
    *,
    has_dependency_overrides: bool,
    is_live: bool,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    player_snapshots: pl.DataFrame,
    load_fixtures: Callable[[], pl.DataFrame],
    load_fixture_snapshots: Callable[[], pl.DataFrame],
    load_player_snapshots: Callable[[], pl.DataFrame],
) -> bool:
    """Return whether fixture and player snapshots match default disk loaders.

    Evaluate loaders lazily so overridden requests never touch ``DATA_ROOT``.
    """
    return (
        not has_dependency_overrides
        and fixtures_data is load_fixtures()
        and (is_live or fixture_snapshots is load_fixture_snapshots())
        and (not is_live or player_snapshots is load_player_snapshots())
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


def build_player_detail_response(
    *,
    element: int,
    all_seasons: pl.DataFrame,
    history: pl.DataFrame,
    current_season: str,
    players: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    player_snapshots: pl.DataFrame,
    teams: pl.DataFrame,
    load_season_teams: SeasonTeamsLoader,
    events: pl.DataFrame,
    now: datetime,
    window: int,
    season: str | None,
    as_of_gw: int | None,
    fdr_horizon: int,
    require_current_history: Callable[[pl.DataFrame], None],
    resolve_as_of_gw: Callable[[pl.DataFrame, int | None], int],
    resolve_planning_start_gw: Callable[[pl.DataFrame, datetime], int | None],
    resolve_prior_rates: Callable[[pl.DataFrame, str], pl.DataFrame | None],
    resolve_element_codes: Callable[[pl.DataFrame, int], pl.DataFrame],
    use_default_fixtures_for_mode: Callable[[bool], bool],
    attach_expected_points: ExpectedPointsAttacher,
) -> PlayerDetail:
    """Assemble a player's per-gameweek form, season history, and xPts.

    Args:
        element: Current-season FPL player id.
        all_seasons: Cross-season enriched history.
        history: Current-season enriched history.
        current_season: Active season label.
        players: Current bootstrap player metadata.
        fixtures_data: Current season fixtures.
        fixture_snapshots: Point-in-time fixture observations.
        player_snapshots: Point-in-time player observations.
        teams: Current season team metadata.
        load_season_teams: Loader returning team metadata for a given season.
        events: Gameweek metadata frame.
        now: Current UTC timestamp.
        window: Trailing rolling window size.
        season: Optional archived season label; defaults to ``current_season``.
        as_of_gw: Optional point-in-time cutoff gameweek.
        fdr_horizon: Upcoming fixture horizon length.
        require_current_history: Guard rejecting empty current-season history.
        resolve_as_of_gw: Cutoff gameweek resolver and validator.
        resolve_planning_start_gw: First unlocked gameweek resolver.
        resolve_prior_rates: Prior-season rates resolver.
        resolve_element_codes: Stable player-code extractor up to ``gw``.
        use_default_fixtures_for_mode: Predicate returning whether default disk
            fixture and player snapshots are active for a live or historical
            request.
        attach_expected_points: Expected-points projection attacher.

    Returns:
        Populated :class:`PlayerDetail` payload.
    """
    selected_season = season or current_season
    is_current_season = selected_season == current_season
    if is_current_season:
        require_current_history(history)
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
    gw = resolve_as_of_gw(cutoff_history, as_of_gw)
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
            point_in_time_fixtures, teams, gw, fdr_horizon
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
        planning_gw = resolve_planning_start_gw(events, now) if is_live else None
        ep_fixtures = (
            fixtures_data
            if is_live
            else _resolve_fixtures_as_of(fixtures_data, fixture_snapshots, gw)
        )
        ep_target_gw = max(gw + 1, planning_gw or 0) if is_live else gw + 1
        if not expected_points.horizon_schedule(
            ep_fixtures, ep_target_gw, 5
        ).is_empty():
            ep_row = attach_expected_points(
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
                resolve_prior_rates(all_seasons, current_season),
                ep_fixtures,
                gw,
                ep_target_gw,
                window,
                live_players=players if is_live else None,
                element_codes=resolve_element_codes(history, gw),
                player_snapshots=player_snapshots if is_live else None,
                use_default_fixtures=use_default_fixtures_for_mode(is_live),
                use_live_fixtures=is_live,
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
