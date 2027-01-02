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
    [pl.DataFrame | None, bool], pl.DataFrame | None
]
_BREAKDOWN_RENAMES = {
    name: f"_ep_{name}" for name in expected_points.BREAKDOWN_COMPONENTS
}
_COMBINED_EP_COLUMNS = (
    "_raw_gw1",
    *_BREAKDOWN_RENAMES.values(),
    "_raw_3gw",
    "_raw_5gw",
)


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


def _null_overlay_exprs() -> list[pl.Expr]:
    """Return typed null expressions for live ownership and status columns."""
    return [
        pl.lit(None, dtype=pl.Float64).alias("current_ownership"),
        pl.lit(None, dtype=pl.String).alias("status"),
        pl.lit(None, dtype=pl.Int64).alias("chance_of_playing_next_round"),
        pl.lit(None, dtype=pl.String).alias("news"),
        pl.lit(None, dtype=pl.Int64).alias("yellow_cards"),
        pl.lit(None, dtype=pl.Int64).alias("penalties_order"),
        pl.lit(None, dtype=pl.Int64).alias("corners_order"),
        pl.lit(None, dtype=pl.Int64).alias("direct_freekicks_order"),
    ]


def _attach_live_player_fields(
    table: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    teams: pl.DataFrame,
    players: pl.DataFrame,
    *,
    element_codes: pl.DataFrame | None = None,
    overlay_live_prices: bool = False,
) -> pl.DataFrame:
    """Attach live prices, ownership, status, and club matches in one pass.

    Consolidate live-price overlay, bootstrap status/ownership fields, and
    present-day club completed league match counts so ``_with_base_code`` and
    ``players`` deduplication/joins run once per request instead of three
    times. When both the base table (or ``element_codes``) and ``players``
    carry positive ``code`` values that disagree for the same ``element``, keep
    historical ``price``, leave live overlay fields null, and fall back to
    ``team_name`` for ``club_matches_played``.
    """
    overlay_columns = ("current_ownership", *LIVE_STATUS_COLUMNS)
    club_matches = fixtures.club_completed_matches(fixtures_data)
    has_live_players = not players.is_empty() and "id" in players.columns
    apply_price_overlay = (
        overlay_live_prices
        and has_live_players
        and not table.is_empty()
        and "now_cost" in players.columns
        and "price" in table.columns
    )

    if has_live_players:
        select_exprs: list[pl.Expr] = [
            pl.col("id").cast(pl.Int64).alias("element"),
            _optional_code_col(players, "code", alias="_live_code"),
            _optional_col(
                players,
                "selected_by_percent",
                pl.Float64,
                alias="current_ownership",
            ),
            *_live_status_exprs(players),
            _optional_col(players, "team", pl.Int64, alias="_live_team"),
        ]
        if apply_price_overlay:
            raw_price = pl.col("now_cost").cast(pl.Float64) / 10
            select_exprs.append(
                pl.when(raw_price.is_finite() & (raw_price > 0))
                .then(raw_price)
                .otherwise(None)
                .alias("_live_price")
            )
        live_snapshot = (
            players.select(select_exprs)
            .filter(pl.col("element").is_not_null())
            .unique(subset=["element"], keep="last")
        )
        matches = _live_code_matches()
        gated_exprs: list[pl.Expr] = [
            pl.when(matches).then(pl.col(col)).otherwise(None).alias(col)
            for col in (*overlay_columns, "_live_team")
        ]
        drop_temp = ["_base_code", "_live_code"]
        if apply_price_overlay:
            gated_exprs.append(
                pl.when(matches)
                .then(pl.coalesce(pl.col("_live_price"), pl.col("price")))
                .otherwise(pl.col("price"))
                .alias("price")
            )
            drop_temp.append("_live_price")
        result = (
            _with_base_code(table, element_codes)
            .join(live_snapshot, on="element", how="left")
            .with_columns(gated_exprs)
            .drop(drop_temp)
        )
        if apply_price_overlay:
            ratio_exprs = [
                pl.when(pl.col("price") > 0)
                .then(pl.col(numerator) / pl.col("price"))
                .otherwise(None)
                .alias(ratio_col)
                for numerator, ratio_col in _VALUE_RATIO_SPECS
                if numerator in result.columns
            ]
            if ratio_exprs:
                result = result.with_columns(ratio_exprs)
    else:
        result = table.with_columns(
            *_null_overlay_exprs(),
            pl.lit(None, dtype=pl.Int64).alias("_live_team"),
        )

    if result.is_empty() or club_matches.is_empty():
        return result.drop("_live_team").with_columns(
            pl.lit(None, dtype=pl.Int64).alias("club_matches_played")
        )

    if "team_name" in result.columns:
        labels = fixtures.team_labels(teams)
        name_teams = (
            labels.select(
                pl.col("name").alias("team_name"),
                pl.col("id").alias("_name_team"),
            ).unique(subset=["team_name"], keep="first")
            if not labels.is_empty()
            else pl.DataFrame(schema={"team_name": pl.String, "_name_team": pl.Int64})
        )
        result = result.join(name_teams, on="team_name", how="left")
        team_expr = pl.coalesce(pl.col("_live_team"), pl.col("_name_team"))
        drop_cols = ["_live_team", "_name_team", "_club_team"]
    else:
        team_expr = pl.col("_live_team")
        drop_cols = ["_live_team", "_club_team"]

    return (
        result.with_columns(team_expr.alias("_club_team"))
        .join(
            club_matches.rename({"team": "_club_team"}),
            on="_club_team",
            how="left",
        )
        .drop(drop_cols)
    )


def _resolve_fixtures_as_of(
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    gw: int,
) -> pl.DataFrame:
    """Return point-in-time fixtures for ``gw``."""
    return fixtures.fixtures_as_of(fixtures_data, fixture_snapshots, gw)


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
    required = {"finished", "team_h", "team_a"}
    if fixtures_data.is_empty() or not required.issubset(fixtures_data.columns):
        return None
    if fixtures_data.schema["finished"] not in (pl.Boolean, pl.Null):
        return None
    for team_col in ("team_h", "team_a"):
        dtype = fixtures_data.schema[team_col]
        if dtype != pl.Null and not dtype.is_integer():
            return None
    home_match = (pl.col("team_h") == team_id).fill_null(False)
    away_match = (pl.col("team_a") == team_id).fill_null(False)
    known = fixtures_data.filter(
        pl.col("finished").is_not_null() & (home_match | away_match)
    )
    if known.is_empty():
        return None
    count = known.select(
        (
            pl.col("finished").cast(pl.Boolean).cast(pl.Int64)
            * (home_match.cast(pl.Int64) + away_match.cast(pl.Int64))
        ).sum()
    ).item()
    return int(count or 0)


def _attach_context(
    table: pl.DataFrame,
    fixtures_data: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    teams: pl.DataFrame,
    players: pl.DataFrame,
    gw: int,
    horizon: int,
    element_codes: pl.DataFrame | None = None,
    *,
    overlay_live_prices: bool = False,
) -> pl.DataFrame:
    """Attach fixture difficulty and the live-snapshot overlay to a table."""
    point_in_time_fixtures = _resolve_fixtures_as_of(
        fixtures_data, fixture_snapshots, gw
    )
    with_fdr = fixtures.attach_team_fdr(
        table, point_in_time_fixtures, teams, gw, horizon
    )
    return _attach_live_player_fields(
        with_fdr,
        fixtures_data,
        teams,
        players,
        element_codes=element_codes,
        overlay_live_prices=overlay_live_prices,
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
    summary = fixtures.team_fixture_summary_and_upcoming(
        point_in_time_fixtures, teams, gw, horizon
    )
    context = summary.select(
        "team",
        pl.col("n_fixtures").alias("upcoming_fixtures"),
        pl.col("avg_difficulty").alias("avg_fdr"),
        "next_fixtures",
    )
    return table.join(context, on="team", how="left").with_columns(
        pl.col("next_fixtures").fill_null(
            pl.lit([], dtype=fixtures.UPCOMING_FIXTURE_DTYPE)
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
    fdr = fixtures.current_team_fixture_summary_and_upcoming(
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


LiveTeamsKey = tuple[tuple[int, int | None], ...]


def live_teams_cache_key(live_teams: pl.DataFrame | None) -> LiveTeamsKey | None:
    """Build a hashable cache key for code-verified live club overrides."""
    if live_teams is None:
        return None
    return tuple(live_teams.sort("element").iter_rows())


def live_teams_from_cache_key(
    live_teams_key: LiveTeamsKey | None,
) -> pl.DataFrame | None:
    """Reconstruct a typed ``(element, team)`` frame from a cache key."""
    if live_teams_key is None:
        return None
    return pl.DataFrame(
        {
            "element": [element for element, _ in live_teams_key],
            "team": [team for _, team in live_teams_key],
        },
        schema={"element": pl.Int64, "team": pl.Int64},
    )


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


def combine_expected_points_horizons(
    horizons: dict[int, pl.DataFrame | None],
) -> pl.DataFrame | None:
    """Pre-join 1/3/5-GW expected-points horizons into one per-element frame.

    Return ``None`` when every horizon is ``None`` (no scheduled fixtures).
    """
    one_gw = horizons.get(1)
    three_gw = horizons.get(3)
    five_gw = horizons.get(5)
    present = [frame for frame in (one_gw, three_gw, five_gw) if frame is not None]
    if not present:
        return None

    elements = pl.concat(
        [frame.select(pl.col("element").cast(pl.Int64)) for frame in present],
        how="vertical",
    ).unique()

    if one_gw is not None:
        combined = elements.join(
            one_gw.select(
                pl.col("element").cast(pl.Int64),
                pl.col("expected_points").cast(pl.Float64).alias("_raw_gw1"),
                *(
                    pl.col(name).cast(pl.Float64).alias(alias)
                    for name, alias in _BREAKDOWN_RENAMES.items()
                ),
            ),
            on="element",
            how="left",
        )
    else:
        combined = elements.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("_raw_gw1"),
            *(
                pl.lit(None, dtype=pl.Float64).alias(alias)
                for alias in _BREAKDOWN_RENAMES.values()
            ),
        )

    for projected, col_name in ((three_gw, "_raw_3gw"), (five_gw, "_raw_5gw")):
        if projected is not None:
            combined = combined.join(
                projected.select(
                    pl.col("element").cast(pl.Int64),
                    pl.col("expected_points").cast(pl.Float64).alias(col_name),
                ),
                on="element",
                how="left",
            )
        else:
            combined = combined.with_columns(
                pl.lit(None, dtype=pl.Float64).alias(col_name)
            )
    return combined


def _select_combined_by_availability(
    table: pl.DataFrame,
    has_availability: pl.Expr,
    filtered: pl.DataFrame | None,
    unfiltered: pl.DataFrame | None,
) -> pl.DataFrame | None:
    """Pick filtered projections for available rows and unfiltered otherwise."""
    if filtered is None or unfiltered is None:
        return unfiltered if filtered is None else filtered
    available_ids = (
        table.filter(has_availability)
        .select(pl.col("element").cast(unfiltered.schema["element"]))
        .unique()
    )
    return pl.concat(
        [
            filtered.join(available_ids, on="element", how="semi"),
            unfiltered.join(available_ids, on="element", how="anti"),
        ],
        how="vertical",
    )


def _resolve_combined_horizons(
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
    load_horizons: ExpectedPointsHorizonsLoader | None,
    live_teams: pl.DataFrame | None,
    form_table: pl.DataFrame | None,
    effective_snapshots: pl.DataFrame | None,
) -> Callable[[bool], pl.DataFrame | None]:
    """Return a memoising loader for pre-joined 1/3/5-GW horizons."""
    defcon_probs: pl.DataFrame | None = None

    def _compute(filter_injured: bool) -> pl.DataFrame | None:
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
        return combine_expected_points_horizons(
            expected_points.compute_expected_points_horizons(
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
        )

    return _compute


def _null_expected_points_exprs(breakdown_dtype: pl.DataType) -> list[pl.Expr]:
    """Return typed null expressions for every attached expected-points column."""
    return [
        pl.lit(None, dtype=pl.Float64).alias("expected_points"),
        pl.lit(None, dtype=pl.Int64).alias("expected_points_gw"),
        pl.lit(None, dtype=breakdown_dtype).alias("expected_points_breakdown"),
        pl.lit(None, dtype=pl.Float64).alias("expected_points_per_million"),
        pl.lit(None, dtype=pl.Float64).alias("expected_points_3gw"),
        pl.lit(None, dtype=pl.Float64).alias("expected_points_5gw"),
    ]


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
        return table.with_columns(_null_expected_points_exprs(breakdown_dtype))
    live_teams = _extract_live_teams(live_players, element_codes)
    effective_snapshots = (
        player_snapshots
        if live_players is not None
        and player_snapshots is not None
        and not player_snapshots.is_empty()
        else None
    )
    compute_combined = _resolve_combined_horizons(
        history,
        all_seasons,
        season,
        prior,
        fixtures_data,
        gw,
        target_gw,
        window,
        load_defcon_probabilities=load_defcon_probabilities,
        load_horizons=load_horizons,
        live_teams=live_teams,
        form_table=form_table,
        effective_snapshots=effective_snapshots,
    )

    if effective_snapshots is None:
        combined = compute_combined(False)
    else:
        has_availability = _has_current_availability(table)
        availability_mask = table.select(has_availability.alias("_has_avail"))[
            "_has_avail"
        ]
        if not bool((~availability_mask).any()):
            combined = compute_combined(True)
        elif not bool(availability_mask.any()):
            combined = compute_combined(False)
        else:
            combined = _select_combined_by_availability(
                table,
                has_availability,
                compute_combined(True),
                compute_combined(False),
            )
    if combined is None:
        return table.with_columns(_null_expected_points_exprs(breakdown_dtype))

    ruled_out = (
        pl.lit(False) if live_players is None else expected_points.is_unavailable()
    )
    avail_factor = (
        pl.lit(1.0) if live_players is None else expected_points.availability_factor()
    )
    per_million = (
        pl.when(pl.col("expected_points").is_not_null() & (pl.col("price") > 0))
        .then(pl.col("expected_points") / pl.col("price"))
        .otherwise(None)
        .alias("expected_points_per_million")
        if "price" in table.columns
        else pl.lit(None, dtype=pl.Float64).alias("expected_points_per_million")
    )

    def _multi_gw_expr(raw_col: str, out_col: str) -> pl.Expr:
        discounted = pl.max_horizontal(
            pl.lit(0.0),
            pl.col(raw_col) - pl.col("_raw_gw1") + pl.col("_raw_gw1") * avail_factor,
        )
        return (
            pl.when(pl.col(raw_col).is_null())
            .then(None)
            .when(ruled_out)
            .then(0.0)
            .when(
                (avail_factor < 1.0)
                & pl.col("_raw_gw1").is_not_null()
                & (pl.col("_raw_gw1") != 0.0)
            )
            .then(discounted)
            .otherwise(pl.col(raw_col))
            .alias(out_col)
        )

    return (
        table.join(combined, on="element", how="left")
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
                    for name, alias in _BREAKDOWN_RENAMES.items()
                )
            )
            .otherwise(None)
            .alias("expected_points_breakdown"),
            _multi_gw_expr("_raw_3gw", "expected_points_3gw"),
            _multi_gw_expr("_raw_5gw", "expected_points_5gw"),
        )
        .with_columns(per_million)
        .drop(list(_COMBINED_EP_COLUMNS))
    )


def lookup_player_expected_points(
    element: int,
    status: str | None,
    chance_of_playing_next_round: int | None,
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
    player_snapshots: pl.DataFrame | None = None,
) -> tuple[
    float | None,
    int | None,
    float | None,
    float | None,
    dict[str, float] | None,
]:
    """Look up one player's 1/3/5-GW expected points directly from combined rows.

    Match :func:`_attach_expected_points` exactly for availability scaling and
    injured-absence filtering while avoiding single-row DataFrame joins.
    """
    if (
        "team" not in history.columns
        or expected_points.horizon_schedule(fixtures_data, target_gw, 5).is_empty()
    ):
        return None, None, None, None, None

    live_teams = _extract_live_teams(live_players, element_codes)
    effective_snapshots = (
        player_snapshots
        if live_players is not None
        and player_snapshots is not None
        and not player_snapshots.is_empty()
        else None
    )
    has_availability = bool(status and status.strip()) or (
        chance_of_playing_next_round is not None
    )
    compute_combined = _resolve_combined_horizons(
        history,
        all_seasons,
        season,
        prior,
        fixtures_data,
        gw,
        target_gw,
        window,
        load_defcon_probabilities=load_defcon_probabilities,
        load_horizons=load_horizons,
        live_teams=live_teams,
        form_table=None,
        effective_snapshots=effective_snapshots,
    )
    combined = compute_combined(effective_snapshots is not None and has_availability)
    if combined is None:
        return None, None, None, None, None

    matched = combined.filter(pl.col("element") == element)
    if matched.is_empty():
        return None, None, None, None, None
    row = matched.row(0, named=True)

    is_live = live_players is not None
    ruled_out = is_live and (
        status in expected_points.UNAVAILABLE_STATUSES
        or chance_of_playing_next_round == 0
    )
    if not is_live:
        avail_factor = 1.0
    elif ruled_out:
        avail_factor = 0.0
    elif status == "d":
        raw_chance = (
            float(expected_points.DOUBTFUL_DEFAULT_CHANCE)
            if chance_of_playing_next_round is None
            else float(chance_of_playing_next_round)
        )
        avail_factor = min(max(raw_chance, 0.0), 100.0) / 100.0
    else:
        avail_factor = 1.0

    raw_gw1 = cast(float | None, row["_raw_gw1"])
    if raw_gw1 is None:
        ep_value: float | None = None
        ep_gw: int | None = None
        ep_breakdown: dict[str, float] | None = None
    else:
        ep_value = 0.0 if ruled_out else raw_gw1 * avail_factor
        ep_gw = target_gw
        ep_breakdown = {
            name: (0.0 if ruled_out else cast(float, row[alias]) * avail_factor)
            for name, alias in _BREAKDOWN_RENAMES.items()
        }

    def _scale_multi(raw_total: float | None) -> float | None:
        if raw_total is None:
            return None
        if ruled_out:
            return 0.0
        if avail_factor < 1.0 and raw_gw1 is not None and raw_gw1 != 0.0:
            return max(0.0, raw_total - raw_gw1 + raw_gw1 * avail_factor)
        return raw_total

    ep_3gw = _scale_multi(cast(float | None, row["_raw_3gw"]))
    ep_5gw = _scale_multi(cast(float | None, row["_raw_5gw"]))
    return ep_value, ep_gw, ep_3gw, ep_5gw, ep_breakdown
