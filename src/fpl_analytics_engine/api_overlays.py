"""Live player status/price overlays, fixture context, and xPts attachment."""

from collections.abc import Callable
from datetime import datetime
from typing import cast

import polars as pl

from fpl_analytics_engine import expected_points, fixtures
from fpl_analytics_engine.domain import ELEMENT_TYPE_TO_POSITION
from fpl_analytics_engine.schemas import CurrentPlayerContext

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
# Price-derived value ratios recomputed when live prices are overlaid.
_VALUE_RATIO_SPECS = (
    ("window_xg90", "window_xg90_per_million"),
    ("window_xa90", "window_xa90_per_million"),
    ("window_xgi90", "window_xgi90_per_million"),
    ("season_points", "season_points_per_million"),
)

DefconProbabilitiesLoader = Callable[
    [pl.DataFrame, pl.DataFrame, str, int, int], pl.DataFrame
]
ExpectedPointsHorizonsLoader = Callable[
    [pl.DataFrame | None, bool], dict[int, pl.DataFrame | None]
]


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


def build_players_current_context(
    players: pl.DataFrame,
    teams: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    *,
    start_gw: int | None,
    now: datetime,
) -> list[CurrentPlayerContext]:
    """Assemble current squad context rows from live snapshots and fixtures.

    Args:
        players: Current bootstrap players snapshot.
        teams: Team metadata frame.
        fixtures_data: Archived fixtures frame.
        start_gw: First actionable gameweek to plan from, or ``None`` to fall
            back to the earliest future kickoff.
        now: Current UTC timestamp.

    Returns:
        Sorted list of :class:`CurrentPlayerContext` entries for all known
        players in ``players``.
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
    typed_players = raw_players.select(
        (pl.col(name) if name in raw_players.columns else pl.lit(None))
        .cast(dtype)
        .alias(name)
        for name, dtype in player_schema.items()
    )
    typed_teams = teams.select(
        (pl.col(name) if name in teams.columns else pl.lit(None))
        .cast(dtype)
        .alias(name)
        for name, dtype in {
            "id": pl.Int64,
            "name": pl.String,
            "short_name": pl.String,
        }.items()
    )
    metadata = _player_snapshot_metadata(typed_players, typed_teams)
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
    fdr = fixtures.current_team_fixture_difficulty(
        fixtures_data, window_start_gw=start_gw, now=now
    )
    upcoming = fixtures.current_team_upcoming_fixtures(
        fixtures_data, typed_teams, window_start_gw=start_gw, now=now
    )
    club_matches = fixtures.club_completed_matches(fixtures_data)
    opponents = typed_teams.select(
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


def _extract_live_teams(
    live_players: pl.DataFrame | None,
    element_codes: pl.DataFrame | None = None,
) -> pl.DataFrame | None:
    """Resolve code-verified live ``(element, team)`` club overrides."""
    if live_players is None or not {"id", "team"}.issubset(live_players.columns):
        return None
    raw_live_teams = (
        live_players.select(
            pl.col("id").cast(pl.Int64).alias("element"),
            _optional_code_col(live_players, "code", alias="_live_code"),
            pl.col("team").cast(pl.Int64),
        )
        .filter(pl.col("element").is_not_null())
        .unique(subset=["element"], keep="last")
    )
    return (
        _with_base_code(raw_live_teams, element_codes)
        .filter(_live_code_matches())
        .select("element", "team")
    )


def _has_current_availability(table: pl.DataFrame) -> pl.Expr:
    """Return whether a row carries usable live availability fields."""
    has_status = (
        pl.col("status").cast(pl.String).str.strip_chars().ne("").fill_null(False)
        if "status" in table.columns
        else pl.lit(False)
    )
    has_chance = (
        pl.col("chance_of_playing_next_round").is_not_null()
        if "chance_of_playing_next_round" in table.columns
        else pl.lit(False)
    )
    return has_status | has_chance


def _select_horizons_by_availability(
    table: pl.DataFrame,
    has_availability: pl.Expr,
    filtered_horizons: dict[int, pl.DataFrame | None],
    unfiltered_horizons: dict[int, pl.DataFrame | None],
) -> dict[int, pl.DataFrame | None]:
    """Pick filtered projections for available rows and unfiltered otherwise."""
    available_ids = table.filter(has_availability).select("element").unique()
    merged: dict[int, pl.DataFrame | None] = {}
    for horizon_gw, unfiltered in unfiltered_horizons.items():
        filtered = filtered_horizons.get(horizon_gw)
        if filtered is None or unfiltered is None:
            merged[horizon_gw] = unfiltered if filtered is None else filtered
            continue
        typed_ids = available_ids.select(
            pl.col("element").cast(unfiltered.schema["element"])
        )
        merged[horizon_gw] = pl.concat(
            [
                filtered.join(typed_ids, on="element", how="semi"),
                unfiltered.join(typed_ids, on="element", how="anti"),
            ],
            how="vertical",
        )
    return merged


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
    *,
    load_defcon_probabilities: DefconProbabilitiesLoader,
    load_horizons: ExpectedPointsHorizonsLoader | None = None,
    live_players: pl.DataFrame | None = None,
    element_codes: pl.DataFrame | None = None,
    form_table: pl.DataFrame | None = None,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Attach 1-GW breakdown and 1/3/5-GW expected points from ``target_gw``.

    Pass ``live_players`` only for the live view. It moves transferred players
    to their current club unless both sides carry positive ``code`` values that
    disagree, excludes confirmed prior pre-deadline unavailable absences from
    playing-time estimates when ``player_snapshots`` is non-empty and the row
    carries usable current availability (retaining unfiltered playing time for
    players lacking current availability), rules out unavailable players to
    zero across every horizon and breakdown component, and scales doubtful
    players ('d') by their chance of playing (defaulting to 50% when null) for
    1-GW projections while discounting only the GW1 contribution on 3-GW and
    5-GW horizons. Any horizon with no scheduled fixtures stays null.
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
    live_teams = _extract_live_teams(live_players, element_codes)
    effective_snapshots = (
        player_snapshots
        if live_players is not None
        and player_snapshots is not None
        and not player_snapshots.is_empty()
        else None
    )
    defcon_probs: pl.DataFrame | None = None

    def _compute_horizons(filter_injured: bool) -> dict[int, pl.DataFrame | None]:
        if load_horizons is not None:
            return load_horizons(live_teams, filter_injured)
        nonlocal defcon_probs
        if defcon_probs is None:
            defcon_probs = load_defcon_probabilities(
                history,
                all_seasons,
                season,
                gw,
                expected_points.FULL_APPEARANCE_MINUTES,
            )
        return expected_points.compute_expected_points_horizons(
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
            player_snapshots=effective_snapshots if filter_injured else None,
        )

    if effective_snapshots is None:
        horizons = _compute_horizons(False)
    else:
        has_availability = _has_current_availability(table)
        availability_mask = table.select(has_availability.alias("_has_avail"))[
            "_has_avail"
        ]
        if not bool((~availability_mask).any()):
            horizons = _compute_horizons(True)
        elif not bool(availability_mask.any()):
            horizons = _compute_horizons(False)
        else:
            horizons = _select_horizons_by_availability(
                table,
                has_availability,
                _compute_horizons(True),
                _compute_horizons(False),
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
