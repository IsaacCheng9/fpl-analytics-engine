"""Project point-in-time expected FPL points (xPts) across gameweek horizons.

Each of a player's fixtures in the horizon is scored separately from expected
goals, assists, minutes, clean sheets, goals conceded, DefCon, bonus and saves,
then summed. A blank therefore scores zero and a double counts both matches.
"""

import math
from functools import reduce
from operator import add
from typing import cast

import polars as pl

from fpl_analytics_engine import defcon, fixtures, form

# FPL raised goalkeeper goals from 6 to 10 points in 2024-25.
GOAL_POINTS = {"GK": 10, "DEF": 6, "MID": 5, "FWD": 4}
CLEAN_SHEET_POINTS = {"GK": 4, "DEF": 4, "MID": 1, "FWD": 0}
ASSIST_POINTS = 3
DEFCON_POINTS = 2
SAVES_PER_POINT = 3
FULL_APPEARANCE_MINUTES = 60
# Position-average minutes added to each player's own when estimating bonus
# and saves per 90.
RATE_PRIOR_MINUTES = 900
UNAVAILABLE_STATUSES = ("i", "s", "u", "n")
DOUBTFUL_DEFAULT_CHANCE = 50
BACKTEST_MIN_SEASON_MINUTES = 450
BACKTEST_FIRST_GW = 6
BACKTEST_TOP_K = 11
BREAKDOWN_COMPONENTS = (
    "goals",
    "assists",
    "appearance",
    "clean_sheet",
    "conceded",
    "defcon",
    "bonus",
    "saves",
)

_SCHEDULE_SCHEMA = {
    "team": pl.Int64,
    "opponent": pl.Int64,
    "was_home": pl.Boolean,
}
_OUTPUT_SCHEMA = {
    "element": pl.Int64,
    "fixtures": pl.UInt32,
    "expected_points": pl.Float64,
}
_BREAKDOWN_SCHEMA = {
    **_OUTPUT_SCHEMA,
    **{name: pl.Float64 for name in BREAKDOWN_COMPONENTS},
}
_SUMMARY_SCHEMA = {
    "signal": pl.String,
    "rank_correlation": pl.Float64,
    "top_points": pl.Float64,
    "pair_accuracy": pl.Float64,
}


def _horizon_schedule(
    fixtures_data: pl.DataFrame,
    start_gw: int,
    horizon: int,
    *,
    include_event: bool = False,
) -> pl.DataFrame:
    """List each club's fixtures across ``[start_gw, start_gw + horizon)``."""
    if horizon < 1:
        raise ValueError("horizon must be at least 1")
    schema = (
        {"event": pl.Int64, **_SCHEDULE_SCHEMA} if include_event else _SCHEDULE_SCHEMA
    )
    if not {"event", "team_h", "team_a"}.issubset(fixtures_data.columns):
        return pl.DataFrame(schema=schema)
    scheduled = fixtures_data.filter(
        pl.col("event").is_between(start_gw, start_gw + horizon - 1)
    )
    if scheduled.is_empty():
        return pl.DataFrame(schema=schema)
    event_col = [pl.col("event").cast(pl.Int64)] if include_event else []
    return pl.concat(
        scheduled.select(
            *event_col,
            pl.col(team).cast(pl.Int64).alias("team"),
            pl.col(opponent).cast(pl.Int64).alias("opponent"),
            pl.lit(was_home).alias("was_home"),
        )
        for team, opponent, was_home in (
            ("team_h", "team_a", True),
            ("team_a", "team_h", False),
        )
    )


def horizon_schedule(
    fixtures_data: pl.DataFrame, start_gw: int, horizon: int
) -> pl.DataFrame:
    """List each club's fixtures in ``[start_gw, start_gw + horizon)``.

    Args:
        fixtures_data: Fixture records with ``event``, ``team_h`` and
            ``team_a``.
        start_gw: First gameweek included in the horizon.
        horizon: Number of consecutive gameweeks to include (at least 1).

    Returns:
        A frame with ``team``, ``opponent`` and ``was_home``, empty when the
        horizon has no known fixtures.

    Raises:
        ValueError: If ``horizon`` is less than 1.
    """
    return _horizon_schedule(fixtures_data, start_gw, horizon, include_event=False)


def gameweek_schedule(fixtures_data: pl.DataFrame, gw: int) -> pl.DataFrame:
    """List each club's fixtures in one gameweek, one row per club.

    Args:
        fixtures_data: Fixture records with ``event``, ``team_h`` and
            ``team_a``.
        gw: Gameweek to select.

    Returns:
        A frame with ``team``, ``opponent`` and ``was_home``, empty when the
        gameweek has no known fixtures.
    """
    return horizon_schedule(fixtures_data, gw, 1)


def filter_injured_absences(
    history: pl.DataFrame,
    player_snapshots: pl.DataFrame | None,
    as_of_gw: int,
) -> pl.DataFrame:
    """Drop historically unavailable zero-minute matches strictly point-in-time.

    A row ``(element, round)`` with ``round <= as_of_gw`` and ``minutes == 0``
    is dropped only when the latest pre-deadline snapshot strictly preceding
    that round (``as_of_gw < ep_next_gw``, ``ep_next_gw == round``, and
    ``as_of_gw < cutoff``) flagged the player unavailable via
    :func:`is_unavailable`. Tactical zero-minute benchings, post-deadline
    snapshots, and matches with positive minutes are preserved.

    Args:
        history: Single-season player match history containing ``element``,
            ``round``, and ``minutes``.
        player_snapshots: Optional archived per-gameweek player context with
            ``element``, ``as_of_gw``, ``ep_next_gw``, ``status``, and
            optionally ``chance_of_playing_next_round``.
        as_of_gw: Point-in-time gameweek cutoff; later matches and snapshots
            are ignored.

    Returns:
        ``history`` restricted to ``round <= as_of_gw`` with confirmed
        pre-deadline unavailable absences (``minutes == 0``) removed.
    """
    if history.is_empty():
        return history
    point_in_time = history.filter(pl.col("round") <= as_of_gw)
    if (
        point_in_time.is_empty()
        or player_snapshots is None
        or player_snapshots.is_empty()
        or not {"element", "as_of_gw", "ep_next_gw", "status"}.issubset(
            player_snapshots.columns
        )
    ):
        return point_in_time

    sort_cols = ["element", "ep_next_gw", "as_of_gw"]
    if "observed_at" in player_snapshots.columns:
        sort_cols.append("observed_at")
    pre_deadline = (
        player_snapshots.filter(
            pl.col("as_of_gw").is_not_null()
            & pl.col("ep_next_gw").is_not_null()
            & (pl.col("as_of_gw") < pl.col("ep_next_gw"))
            & (pl.col("as_of_gw") < as_of_gw)
            & (pl.col("ep_next_gw") <= as_of_gw)
        )
        .sort(sort_cols)
        .group_by("element", "ep_next_gw", maintain_order=True)
        .last()
    )
    if pre_deadline.is_empty():
        return point_in_time
    if "chance_of_playing_next_round" not in pre_deadline.columns:
        pre_deadline = pre_deadline.with_columns(
            pl.lit(None, dtype=pl.Int64).alias("chance_of_playing_next_round")
        )

    element_dtype = point_in_time.schema["element"]
    round_dtype = point_in_time.schema["round"]
    injured_rounds = (
        pre_deadline.filter(is_unavailable())
        .select(
            pl.col("element").cast(element_dtype),
            pl.col("ep_next_gw").cast(round_dtype).alias("round"),
        )
        .unique()
    )
    if injured_rounds.is_empty():
        return point_in_time
    return (
        point_in_time.join(
            injured_rounds.with_columns(pl.lit(True).alias("_injured_absence")),
            on=["element", "round"],
            how="left",
        )
        .filter(
            ~(
                pl.col("_injured_absence").fill_null(False)
                & (pl.col("minutes") == 0).fill_null(False)
            )
        )
        .drop("_injured_absence")
    )


def _playing_time(
    history: pl.DataFrame,
    as_of_gw: int,
    *,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Estimate projected minutes and appearance chances via the recency blend.

    Reuses :func:`form.compute_playing_time_blend` so ``projected_minutes``,
    ``p_appear``, and ``p_60`` share the exact same season-anchored recency
    blend and deterministic match ordering. When ``player_snapshots`` is
    provided, confirmed pre-deadline unavailable absences are excluded from the
    playing-time series, falling back to the unfiltered estimate if all of a
    player's rows were filtered out.
    """
    unfiltered = form.compute_playing_time_blend(
        history,
        as_of_gw,
        full_appearance_minutes=FULL_APPEARANCE_MINUTES,
    )
    if unfiltered.is_empty() or player_snapshots is None or player_snapshots.is_empty():
        return unfiltered
    point_in_time = history.filter(pl.col("round") <= as_of_gw)
    filtered_history = filter_injured_absences(
        point_in_time, player_snapshots, as_of_gw
    )
    if filtered_history.height == point_in_time.height:
        return unfiltered
    filtered = form.compute_playing_time_blend(
        filtered_history,
        as_of_gw,
        full_appearance_minutes=FULL_APPEARANCE_MINUTES,
    )
    return unfiltered.join(
        filtered,
        on="element",
        how="left",
        suffix="_filtered",
    ).select(
        "element",
        *(
            pl.coalesce(pl.col(f"{name}_filtered"), pl.col(name)).alias(name)
            for name in ("projected_minutes", "p_appear", "p_60")
        ),
    )


def _shrunk_rates(history: pl.DataFrame, as_of_gw: int) -> pl.DataFrame:
    """Estimate bonus and saves per 90, shrunk towards the position average."""
    season = history.filter(pl.col("round") <= as_of_gw).select(
        "element",
        "position",
        "minutes",
        *(
            pl.col(stat).fill_null(0)
            if stat in history.columns
            else pl.lit(0).alias(stat)
            for stat in ("bonus", "saves")
        ),
    )
    totals = season.group_by("element").agg(
        pl.col("position").last(), pl.col("minutes", "bonus", "saves").sum()
    )
    return totals.select(
        "element",
        *(
            (
                (
                    pl.col(stat)
                    + RATE_PRIOR_MINUTES
                    * pl.col(stat).sum().over("position")
                    / pl.col("minutes").sum().over("position").clip(1)
                )
                / (pl.col("minutes") + RATE_PRIOR_MINUTES)
                * 90
            ).alias(f"{stat}90")
            for stat in ("bonus", "saves")
        ),
    )


def _prepare_players(
    history: pl.DataFrame,
    as_of_gw: int,
    window: int,
    prior: pl.DataFrame | None,
    teams: pl.DataFrame | None,
    form_table: pl.DataFrame | None = None,
    *,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Assemble per-player rates, playing-time probabilities and club ids."""
    clubs = (
        history.filter(pl.col("round") <= as_of_gw)
        .sort("round", "kickoff_time")
        .group_by("element")
        .agg(pl.col("team").last().cast(pl.Int64))
    )
    if teams is not None:
        clubs = clubs.update(
            teams.select("element", "team").unique(subset=["element"], keep="last"),
            on="element",
        )
    base = (
        form.compute_form_table(history, as_of_gw, window, prior)
        if form_table is None
        else form_table
    )
    return (
        base.select("element", "position", "est_xg90", "est_xa90")
        .join(clubs, on="element")
        .join(
            _playing_time(history, as_of_gw, player_snapshots=player_snapshots),
            on="element",
        )
        .join(_shrunk_rates(history, as_of_gw), on="element")
    )


def _score_per_fixture(
    players: pl.DataFrame,
    rated_schedule: pl.DataFrame,
    defcon_probabilities: pl.DataFrame | None,
    *,
    include_event: bool = False,
) -> pl.DataFrame:
    """Compute the 8 expected-points components for each player-fixture row."""
    per_fixture = players.join(rated_schedule, on="team")
    if defcon_probabilities is None:
        per_fixture = per_fixture.with_columns(pl.lit(0.0).alias("prob"))
    else:
        per_fixture = per_fixture.join(
            defcon_probabilities.select("element", "was_home", "prob"),
            on=["element", "was_home"],
            how="left",
        )

    position = pl.col("position").cast(pl.String)
    nineties = pl.col("projected_minutes") / 90
    xgc = pl.col("expected_xgc")
    concedes = position.is_in(["GK", "DEF"])
    components = {
        "goals": position.replace_strict(GOAL_POINTS, default=0)
        * pl.col("est_xg90")
        * nineties
        * pl.col("attack_factor"),
        "assists": ASSIST_POINTS
        * pl.col("est_xa90")
        * nineties
        * pl.col("attack_factor"),
        "appearance": pl.col("p_appear") + pl.col("p_60"),
        "clean_sheet": position.replace_strict(CLEAN_SHEET_POINTS, default=0)
        * (-xgc).exp()
        * pl.col("p_60"),
        # One point is lost per two goals conceded, and for a Poisson mean m
        # E[floor(X / 2)] = m / 2 - (1 - exp(-2m)) / 4.
        "conceded": -pl.when(concedes)
        .then(xgc / 2 - (1 - (-2 * xgc).exp()) / 4)
        .otherwise(0.0)
        * pl.col("p_60"),
        "defcon": DEFCON_POINTS * pl.col("prob") * pl.col("p_60"),
        "bonus": pl.col("bonus90") * nineties,
        "saves": pl.col("saves90") / SAVES_PER_POINT * nineties,
    }
    leading = ["element", "event"] if include_event else ["element"]
    sort_cols = (
        ["element", "event", "opponent", "was_home"]
        if include_event
        else ["element", "opponent", "was_home"]
    )
    return per_fixture.sort(sort_cols).select(
        *leading,
        *(expr.fill_null(0.0).alias(name) for name, expr in components.items()),
    )


def _aggregate_expected_points(
    players: pl.DataFrame,
    per_fixture: pl.DataFrame,
    *,
    include_breakdown: bool = False,
) -> pl.DataFrame:
    """Sum per-fixture components by player and zero-fill blanking clubs."""
    totals = (
        per_fixture.group_by("element", maintain_order=True)
        .agg(
            pl.len().alias("fixtures"),
            *(pl.col(name).sum() for name in BREAKDOWN_COMPONENTS),
        )
        .with_columns(
            reduce(add, (pl.col(name) for name in BREAKDOWN_COMPONENTS)).alias(
                "expected_points"
            ),
        )
    )
    columns = (
        ["element", "fixtures", "expected_points", *BREAKDOWN_COMPONENTS]
        if include_breakdown
        else ["element", "fixtures", "expected_points"]
    )
    float_cols = (
        ["expected_points", *BREAKDOWN_COMPONENTS]
        if include_breakdown
        else ["expected_points"]
    )
    # Clubs without a fixture in the horizon blank, so their players score 0.
    return (
        players.select("element")
        .join(totals.select(columns), on="element", how="left")
        .with_columns(
            pl.col("fixtures").fill_null(0),
            pl.col(float_cols).fill_null(0.0),
        )
    )


def compute_expected_points(
    history: pl.DataFrame,
    as_of_gw: int,
    schedule: pl.DataFrame,
    *,
    prior: pl.DataFrame | None = None,
    defcon_probabilities: pl.DataFrame | None = None,
    teams: pl.DataFrame | None = None,
    window: int = form.DEFAULT_WINDOW,
    include_breakdown: bool = False,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Project each player's points over the fixtures in ``schedule``.

    Only games up to and including ``as_of_gw`` inform the projection; the
    schedule supplies opponents and venues but no results. Clean sheets and
    goals conceded treat a club's conceded goals as Poisson with mean
    ``expected_xgc`` and only count when the player reaches 60 minutes.

    Args:
        history: Enriched single-season history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        schedule: Output of :func:`gameweek_schedule` or
            :func:`horizon_schedule` for the target window.
        prior: Output of :func:`form.prior_season_rates` for the previous
            season.
        defcon_probabilities: Optional calibrated ``prob`` per ``element`` and
            ``was_home``, conditional on 60+ minutes. DefCon points are left
            out without it, as for seasons before the rule existed.
        teams: Optional ``element`` and ``team`` overriding a player's latest
            club, for transfers since their last gameweek.
        window: Recent window forwarded to :func:`form.compute_form_table`.
        include_breakdown: Include the 8 summed component columns
            (``BREAKDOWN_COMPONENTS``) whose sum equals ``expected_points``.
        player_snapshots: Optional archived player snapshots used to exclude
            confirmed pre-deadline unavailable absences from playing-time
            estimates. Only pass this when the caller also applies current
            availability scaling.

    Returns:
        One row per player in ``history`` with their ``fixtures`` count,
        summed ``expected_points``, and (when ``include_breakdown`` is true)
        the 8 component columns. Empty when no fixture is scheduled or the
        history has no club ids.
    """
    schema = _BREAKDOWN_SCHEMA if include_breakdown else _OUTPUT_SCHEMA
    if schedule.is_empty() or "team" not in history.columns:
        return pl.DataFrame(schema=schema)

    players = _prepare_players(
        history,
        as_of_gw,
        window,
        prior,
        teams,
        player_snapshots=player_snapshots,
    )
    rated_schedule = form.fixture_factors(history, as_of_gw, schedule)
    per_fixture = _score_per_fixture(players, rated_schedule, defcon_probabilities)
    return _aggregate_expected_points(
        players, per_fixture, include_breakdown=include_breakdown
    )


def compute_expected_points_horizons(
    history: pl.DataFrame,
    as_of_gw: int,
    fixtures_data: pl.DataFrame,
    start_gw: int,
    horizons: tuple[int, ...] = (1, 3, 5),
    *,
    breakdown_horizons: tuple[int, ...] = (1,),
    prior: pl.DataFrame | None = None,
    defcon_probabilities: pl.DataFrame | None = None,
    teams: pl.DataFrame | None = None,
    window: int = form.DEFAULT_WINDOW,
    form_table: pl.DataFrame | None = None,
    player_snapshots: pl.DataFrame | None = None,
) -> dict[int, pl.DataFrame | None]:
    """Project expected points over multiple horizons in one shared pass.

    Compute player form, playing time, shrunk rates, fixture factors, and
    per-fixture components once across the longest horizon, then aggregate each
    requested window ``[start_gw, start_gw + h)``.

    Args:
        history: Enriched single-season history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        fixtures_data: Fixture records with ``event``, ``team_h`` and
            ``team_a``.
        start_gw: First gameweek included in every horizon.
        horizons: Positive gameweek horizons to aggregate.
        breakdown_horizons: Horizons that should include the 8 component
            columns.
        prior: Output of :func:`form.prior_season_rates` for the previous
            season.
        defcon_probabilities: Optional calibrated ``prob`` per ``element`` and
            ``was_home``, conditional on 60+ minutes.
        teams: Optional ``element`` and ``team`` overriding a player's latest
            club.
        window: Recent window forwarded to :func:`form.compute_form_table`.
        form_table: Optional precomputed output of
            :func:`form.compute_form_table` for ``(history, as_of_gw, window,
            prior)`` to avoid recomputation.
        player_snapshots: Optional archived player snapshots used to exclude
            confirmed pre-deadline unavailable absences from playing-time
            estimates. Only pass this when the caller also applies current
            availability scaling.

    Returns:
        Mapping from each horizon to its projected player table, or ``None``
        when that horizon has no known fixtures or ``history`` lacks club ids.

    Raises:
        ValueError: If ``horizons`` is empty or contains a value less than 1.
    """
    if not horizons or any(horizon < 1 for horizon in horizons):
        raise ValueError("horizons must be non-empty positive integers")
    empty_result: dict[int, pl.DataFrame | None] = {
        horizon: None for horizon in horizons
    }
    if "team" not in history.columns:
        return empty_result

    max_horizon = max(horizons)
    combined_schedule = _horizon_schedule(
        fixtures_data, start_gw, max_horizon, include_event=True
    )
    if combined_schedule.is_empty():
        return empty_result

    players = _prepare_players(
        history,
        as_of_gw,
        window,
        prior,
        teams,
        form_table=form_table,
        player_snapshots=player_snapshots,
    )
    rated_schedule = form.fixture_factors(history, as_of_gw, combined_schedule)
    per_fixture = _score_per_fixture(
        players, rated_schedule, defcon_probabilities, include_event=True
    )
    results: dict[int, pl.DataFrame | None] = {}
    for horizon in horizons:
        end_gw = start_gw + horizon
        if combined_schedule.filter(pl.col("event") < end_gw).is_empty():
            results[horizon] = None
            continue
        results[horizon] = _aggregate_expected_points(
            players,
            per_fixture.filter(pl.col("event") < end_gw),
            include_breakdown=horizon in breakdown_horizons,
        )
    return results


def is_unavailable() -> pl.Expr:
    """Flag players ruled out by their FPL status or chance of playing."""
    return (
        pl.col("status").is_in(UNAVAILABLE_STATUSES)
        | (pl.col("chance_of_playing_next_round") == 0)
    ).fill_null(False)


def availability_factor() -> pl.Expr:
    """Return a [0, 1] availability multiplier from FPL status and chance.

    Ruled-out players return 0.0, doubtful players ('d') scale by
    ``chance_of_playing_next_round / 100`` (defaulting to
    ``DOUBTFUL_DEFAULT_CHANCE`` when null), and all other players return 1.0.
    """
    doubtful_chance = (
        pl.col("chance_of_playing_next_round")
        .cast(pl.Float64)
        .fill_null(float(DOUBTFUL_DEFAULT_CHANCE))
        .clip(0.0, 100.0)
        / 100.0
    )
    return (
        pl.when(is_unavailable())
        .then(0.0)
        .when(pl.col("status") == "d")
        .then(doubtful_chance)
        .otherwise(1.0)
    )


def _backtest_cumulative_playing_time(ordered: pl.DataFrame) -> pl.DataFrame:
    """Compute per-(element, round) cumulative playing-time blend in one pass.

    Assumes ``ordered`` is sorted chronologically by
    ``(element, round, kickoff_time, fixture)``. Double gameweeks collapse to
    each round's final chronological row, giving the exact point-in-time
    recency blend as of the end of that round.
    """
    mins = pl.col("minutes").cast(pl.Float64)
    appeared = (pl.col("minutes") > 0).cast(pl.Float64)
    played_60 = (pl.col("minutes") >= FULL_APPEARANCE_MINUTES).cast(pl.Float64)

    def _blend(series: pl.Expr, alias: str) -> pl.Expr:
        count = series.is_not_null().cum_sum().over("element")
        cum_mean = (
            pl.when(count > 0)
            .then(series.fill_null(0.0).cum_sum().over("element") / count)
            .otherwise(None)
        )
        return (
            form.PROJECTED_MINUTES_LAST_WEIGHT * series
            + form.PROJECTED_MINUTES_EWMA_WEIGHT
            * series.ewm_mean(
                alpha=form.PROJECTED_MINUTES_EWMA_ALPHA,
                adjust=False,
            ).over("element")
            + form.PROJECTED_MINUTES_SEASON_WEIGHT * cum_mean
        ).alias(alias)

    return (
        ordered.with_columns(
            _blend(mins, "projected_minutes"),
            _blend(appeared, "p_appear").clip(0.0, 1.0),
            _blend(played_60, "p_60").clip(0.0, 1.0),
        )
        .group_by("element", "round", maintain_order=True)
        .agg(
            pl.col("projected_minutes").last(),
            pl.col("p_appear").last(),
            pl.col("p_60").last(),
        )
        .sort("round", "element")
    )


def _causal_injured_rounds(
    player_snapshots: pl.DataFrame | None,
) -> pl.DataFrame:
    """Identify pre-deadline unavailable (element, round) absences once.

    Because ``as_of_gw < ep_next_gw == round`` implies ``as_of_gw < cutoff``
    for every ``cutoff >= round``, a match's injury-absence mask is invariant
    once the round has been played and needs no per-gameweek refitting.
    """
    schema = {"element": pl.Int64, "round": pl.Int64}
    if (
        player_snapshots is None
        or player_snapshots.is_empty()
        or not {"element", "as_of_gw", "ep_next_gw", "status"}.issubset(
            player_snapshots.columns
        )
    ):
        return pl.DataFrame(schema=schema)

    sort_cols = ["element", "ep_next_gw", "as_of_gw"]
    if "observed_at" in player_snapshots.columns:
        sort_cols.append("observed_at")
    pre_deadline = (
        player_snapshots.filter(
            pl.col("as_of_gw").is_not_null()
            & pl.col("ep_next_gw").is_not_null()
            & (pl.col("as_of_gw") < pl.col("ep_next_gw"))
        )
        .sort(sort_cols)
        .group_by("element", "ep_next_gw", maintain_order=True)
        .last()
    )
    if pre_deadline.is_empty():
        return pl.DataFrame(schema=schema)
    if "chance_of_playing_next_round" not in pre_deadline.columns:
        pre_deadline = pre_deadline.with_columns(
            pl.lit(None, dtype=pl.Int64).alias("chance_of_playing_next_round")
        )
    return (
        pre_deadline.filter(is_unavailable())
        .select(
            pl.col("element").cast(pl.Int64),
            pl.col("ep_next_gw").cast(pl.Int64).alias("round"),
        )
        .unique()
    )


def _sequential_rated_schedules(
    history: pl.DataFrame,
    schedule_by_gw: dict[int, list[tuple[int, int, bool]]],
    max_as_of_gw: int,
) -> pl.DataFrame:
    """Rate every backtest gameweek's fixtures in one sequential club-xG pass.

    Pre-aggregates club match xG once across the season (~760 rows) and
    accumulates league mean, venue multipliers, and club attack/defence ratios
    in deterministic round and fixture order so floating-point sums remain
    bit-identical across Polars thread counts.
    """
    schema = {
        "as_of_gw": pl.Int64,
        "team": pl.Int64,
        "opponent": pl.Int64,
        "was_home": pl.Boolean,
        "attack_factor": pl.Float64,
        "expected_xgc": pl.Float64,
    }
    required = {"fixture", "team", "was_home", "expected_goals"}
    matches_by_round: dict[int, list[tuple[int, bool, float, float | None]]] = {}
    if required.issubset(history.columns):
        match_order = ["round", "fixture", "team", "was_home"]
        if "element" in history.columns:
            match_order.append("element")
        matches = (
            history.filter(pl.col("round") <= max_as_of_gw)
            .drop_nulls(["fixture", "team", "was_home"])
            .sort(match_order)
            .group_by(
                pl.col("round").cast(pl.Int64).alias("round"),
                pl.col("fixture").cast(pl.Int64).alias("fixture"),
                pl.col("team").cast(pl.Int64).alias("team"),
                pl.col("was_home").cast(pl.Boolean).alias("was_home"),
                maintain_order=True,
            )
            .agg(pl.col("expected_goals").cast(pl.Float64).sum().alias("xg"))
        )
        conceded = matches.select(
            "round",
            "fixture",
            (~pl.col("was_home")).alias("was_home"),
            pl.col("xg").alias("xgc"),
        )
        paired = matches.join(
            conceded, on=["round", "fixture", "was_home"], how="left"
        ).sort("round", "fixture", "team", "was_home")
        for rnd, _fix, team, was_home, xg, xgc in paired.iter_rows():
            matches_by_round.setdefault(int(rnd), []).append(
                (
                    int(team),
                    bool(was_home),
                    float(xg),
                    None if xgc is None else float(xgc),
                )
            )

    total_xg = 0.0
    total_n = 0
    venue_xg: dict[bool, float] = {}
    venue_n: dict[bool, int] = {}
    club_xg: dict[int, float] = {}
    club_xgc: dict[int, float] = {}
    club_n: dict[int, int] = {}

    club_prior = form.CLUB_PRIOR_MATCHES
    venue_prior = form.VENUE_PRIOR_MATCHES

    def _ingest_match_round(rnd: int) -> None:
        nonlocal total_xg, total_n
        for team, was_home, xg, xgc in matches_by_round.get(rnd, ()):
            total_xg += xg
            total_n += 1
            venue_xg[was_home] = venue_xg.get(was_home, 0.0) + xg
            venue_n[was_home] = venue_n.get(was_home, 0) + 1
            if xgc is not None:
                club_xg[team] = club_xg.get(team, 0.0) + xg
                club_xgc[team] = club_xgc.get(team, 0.0) + xgc
                club_n[team] = club_n.get(team, 0) + 1

    for rnd in sorted(r for r in matches_by_round if r < 1):
        _ingest_match_round(rnd)

    out_gw: list[int] = []
    out_team: list[int] = []
    out_opp: list[int] = []
    out_home: list[bool] = []
    out_attack: list[float] = []
    out_xgc: list[float | None] = []

    for gw in range(1, max_as_of_gw + 1):
        _ingest_match_round(gw)
        gw_schedule = schedule_by_gw.get(gw)
        if not gw_schedule:
            continue
        mean = total_xg / total_n if total_n > 0 else 0.0
        if mean <= 0.0:
            for team, opp, was_home in gw_schedule:
                out_gw.append(gw)
                out_team.append(team)
                out_opp.append(opp)
                out_home.append(was_home)
                out_attack.append(1.0)
                out_xgc.append(None)
            continue

        v_factor = {
            h: (venue_xg[h] / mean + venue_prior) / (venue_n[h] + venue_prior)
            for h in venue_n
        }
        c_attack = {
            t: (club_xg[t] / mean + club_prior) / (club_n[t] + club_prior)
            for t in club_n
        }
        c_defence = {
            t: (club_xgc[t] / mean + club_prior) / (club_n[t] + club_prior)
            for t in club_n
        }
        for team, opp, was_home in gw_schedule:
            venue = v_factor.get(was_home, 1.0)
            opp_venue = v_factor.get(not was_home, 1.0)
            defence = c_defence.get(team, 1.0)
            opp_attack = c_attack.get(opp, 1.0)
            opp_defence = c_defence.get(opp, 1.0)
            out_gw.append(gw)
            out_team.append(team)
            out_opp.append(opp)
            out_home.append(was_home)
            out_attack.append(venue * opp_defence)
            out_xgc.append(mean * opp_venue * opp_attack * defence)

    if not out_gw:
        return pl.DataFrame(schema=schema)
    return pl.DataFrame(
        {
            "as_of_gw": out_gw,
            "team": out_team,
            "opponent": out_opp,
            "was_home": out_home,
            "attack_factor": out_attack,
            "expected_xgc": out_xgc,
        },
        schema=schema,
    )


def backtest_expected_points(
    history: pl.DataFrame,
    *,
    horizon: int = 1,
    prior: pl.DataFrame | None = None,
    defcon_prior: pl.DataFrame | None = None,
    fixture_snapshots: pl.DataFrame | None = None,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Replay each gameweek's projection and attach the points that followed.

    Every projection uses results up to its as-of gameweek. Fixtures come from
    ``fixture_snapshots`` when given, otherwise from the matches later played.
    For ``horizon == 1``, player snapshots count only when ``ep_next_gw`` is
    the next gameweek, because later captures could reveal post-deadline news.
    Multi-gameweek horizons leave ``available_expected_points`` and ``ep_next``
    null because FPL's ``ep_next`` covers one gameweek only.

    Args:
        history: Complete, finalised single-season history.
        horizon: Number of consecutive future gameweeks to project and score
            (at least 1).
        prior: Output of :func:`form.prior_season_rates` for the previous
            season.
        defcon_prior: Output of :func:`defcon.prior_season_defcon` for the
            previous season.
        fixture_snapshots: Optional archived per-gameweek fixtures.
        player_snapshots: Optional archived per-gameweek player context, which
            supplies ``ep_next``, excludes prior pre-deadline unavailable
            absences from playing-time estimates for
            ``available_expected_points``, rules out unavailable players, and
            scales doubtful players at 1 GW.

    Returns:
        One row per player with ``BACKTEST_MIN_SEASON_MINUTES`` season minutes
        per as-of gameweek from ``BACKTEST_FIRST_GW``, with ``est_xgi90``,
        ``projected_xgi`` scaled by the horizon's fixtures,
        ``expected_points``, ``available_expected_points``, ``ep_next``, and
        the realised ``points`` summed over the horizon. The availability-aware
        and ``ep_next`` columns are null without a valid snapshot or when
        ``horizon > 1``.

    Raises:
        ValueError: If ``horizon`` is less than 1.
    """
    if horizon < 1:
        raise ValueError("horizon must be at least 1")
    if history.is_empty():
        return pl.DataFrame()
    max_gw = cast(int | None, history["round"].max())
    if max_gw is None:
        return pl.DataFrame()
    last_as_of_gw = max_gw - horizon
    if last_as_of_gw < BACKTEST_FIRST_GW:
        return pl.DataFrame()

    output_schema = {
        "as_of_gw": pl.Int32,
        "element": pl.Int64,
        "position": pl.String,
        "est_xgi90": pl.Float64,
        "projected_xgi": pl.Float64,
        "expected_points": pl.Float64,
        "available_expected_points": pl.Float64,
        "ep_next": pl.Float64,
        "points": pl.Int64,
    }
    if "team" not in history.columns:
        return pl.DataFrame(schema=output_schema)

    played = history.select(
        pl.col("round").cast(pl.Int64).alias("event"),
        pl.col("team_h").cast(pl.Int64),
        pl.col("team_a").cast(pl.Int64),
        pl.col("fixture"),
    ).unique("fixture")

    schedule_by_gw: dict[int, list[tuple[int, int, bool]]] = {}
    for as_of_gw in range(BACKTEST_FIRST_GW, last_as_of_gw + 1):
        effective = (
            played
            if fixture_snapshots is None
            else fixtures.fixtures_as_of(played, fixture_snapshots, as_of_gw)
        )
        sched = horizon_schedule(effective, as_of_gw + 1, horizon)
        if not sched.is_empty():
            schedule_by_gw[as_of_gw] = [
                (int(t), int(o), bool(h))
                for t, o, h in sched.select("team", "opponent", "was_home").iter_rows()
            ]
    non_empty_gws = sorted(schedule_by_gw)
    if not non_empty_gws:
        return pl.DataFrame(schema=output_schema)

    # Sort once chronologically so cumulative sums and EWMAs execute in a
    # single vectorised pass per player.
    sort_cols = [
        col
        for col in ("element", "round", "kickoff_time", "fixture")
        if col in history.columns
    ]
    ordered = history.with_columns(
        pl.col("element").cast(pl.Int64),
        pl.col("round").cast(pl.Int64),
        pl.col("team").cast(pl.Int64),
    ).sort(sort_cols)

    ordered_pit = ordered.filter(pl.col("round") <= last_as_of_gw)
    covered = form._covered(ordered_pit)
    has_code = "code" in ordered_pit.columns

    stat_exprs: list[pl.Expr] = [
        pl.col("minutes")
        .cast(pl.Int64)
        .fill_null(0)
        .cum_sum()
        .over("element")
        .alias("season_minutes"),
        (pl.col("bonus").fill_null(0) if "bonus" in ordered_pit.columns else pl.lit(0))
        .cast(pl.Int64)
        .cum_sum()
        .over("element")
        .alias("_cum_bonus"),
        (pl.col("saves").fill_null(0) if "saves" in ordered_pit.columns else pl.lit(0))
        .cast(pl.Int64)
        .cum_sum()
        .over("element")
        .alias("_cum_saves"),
    ]
    for metric in form.PRIOR_METRICS:
        col_name = form.EXPECTED_STATS[metric]
        avail = covered & pl.col(col_name).is_not_null()
        stat_exprs.extend(
            (
                pl.when(avail)
                .then(pl.col(col_name).cast(pl.Float64))
                .otherwise(0.0)
                .cum_sum()
                .over("element")
                .alias(f"season_{metric}"),
                pl.when(avail)
                .then(pl.col("minutes").cast(pl.Int64).fill_null(0))
                .otherwise(0)
                .cum_sum()
                .over("element")
                .alias(f"_season_{metric}_minutes"),
            )
        )

    per_round_stats = (
        ordered_pit.with_columns(stat_exprs)
        .group_by("element", "round", maintain_order=True)
        .agg(
            pl.col("position").cast(pl.String).last(),
            pl.col("team").last(),
            (
                pl.col("code").cast(pl.Int64).last()
                if has_code
                else pl.lit(None, dtype=pl.Int64)
            ).alias("code"),
            pl.col("season_minutes").last(),
            pl.col("_cum_bonus").last(),
            pl.col("_cum_saves").last(),
            *(pl.col(f"season_{m}").last() for m in form.PRIOR_METRICS),
            *(pl.col(f"_season_{m}_minutes").last() for m in form.PRIOR_METRICS),
        )
        .sort("round", "element")
    )
    per_round_pt = _backtest_cumulative_playing_time(ordered_pit)
    per_round = per_round_stats.join(
        per_round_pt, on=["element", "round"], how="left"
    ).sort("round", "element")

    # Project cumulative player state onto every (as_of_gw, element) pair via
    # backward join_asof before computing position-wide shrunk bonus/saves
    # rates so every player in history <= as_of_gw informs the position prior.
    elements = per_round.select("element").unique().sort("element")
    grid = (
        pl.DataFrame({"as_of_gw": non_empty_gws}, schema={"as_of_gw": pl.Int64})
        .join(elements, how="cross")
        .sort("as_of_gw", "element")
    )
    panel = grid.join_asof(
        per_round,
        left_on="as_of_gw",
        right_on="round",
        by="element",
        strategy="backward",
        check_sortedness=False,
    ).filter(pl.col("round").is_not_null())

    # Compute position-shrunk bonus and saves per 90 from all players present
    # at as_of_gw (integer sums are exact and thread-independent).
    panel = panel.with_columns(
        *(
            (
                (
                    pl.col(f"_cum_{stat}")
                    + RATE_PRIOR_MINUTES
                    * pl.col(f"_cum_{stat}").sum().over("as_of_gw", "position")
                    / pl.col("season_minutes")
                    .sum()
                    .over("as_of_gw", "position")
                    .clip(1)
                )
                / (pl.col("season_minutes") + RATE_PRIOR_MINUTES)
                * 90
            ).alias(f"{stat}90")
            for stat in ("bonus", "saves")
        )
    )

    # Apply prior-season rate shrinkage for xG, xA, and xGI.
    prior_schema = {
        "code": pl.Int64,
        **{f"prior_{m}90": pl.Float64 for m in form.PRIOR_METRICS},
        **{f"prior_{m}_minutes": pl.Int64 for m in form.PRIOR_METRICS},
    }
    if prior is None or not has_code or "prior_xgi90" not in prior.columns:
        prior_frame = pl.DataFrame(schema=prior_schema)
    else:
        prior_frame = prior.select(
            pl.col("code").cast(pl.Int64),
            *(pl.col(f"prior_{m}90").cast(pl.Float64) for m in form.PRIOR_METRICS),
            *(pl.col(f"prior_{m}_minutes").cast(pl.Int64) for m in form.PRIOR_METRICS),
        )

    panel = (
        panel.join(prior_frame, on="code", how="left")
        .with_columns(
            *(
                form._per_90(f"season_{m}", f"_season_{m}_minutes").alias(
                    f"season_{m}90"
                )
                for m in form.PRIOR_METRICS
            )
        )
        .with_columns(
            *(form._estimate_per_90(m).alias(f"est_{m}90") for m in form.PRIOR_METRICS)
        )
    )

    # Restrict to qualifying players after position-wide priors are computed.
    qualifying = panel.filter(
        pl.col("season_minutes") >= BACKTEST_MIN_SEASON_MINUTES,
        pl.col("position").is_in(list(GOAL_POINTS)),
        pl.col("est_xgi90").is_not_null(),
    )
    if qualifying.is_empty():
        return pl.DataFrame(schema=output_schema)

    # For h=1 with archived player snapshots, prepare pre-deadline context and
    # the causal injury-filtered playing-time series once across all GWs.
    has_injury_filter = False
    context_all = pl.DataFrame(
        schema={
            "as_of_gw": pl.Int64,
            "element": pl.Int64,
            "ep_next": pl.Float64,
            "availability_factor": pl.Float64,
        }
    )
    if (
        horizon == 1
        and player_snapshots is not None
        and not player_snapshots.is_empty()
        and {"as_of_gw", "ep_next_gw", "element", "status"}.issubset(
            player_snapshots.columns
        )
    ):
        snaps = player_snapshots
        if "chance_of_playing_next_round" not in snaps.columns:
            snaps = snaps.with_columns(
                pl.lit(None, dtype=pl.Int64).alias("chance_of_playing_next_round")
            )
        if "ep_next" not in snaps.columns:
            snaps = snaps.with_columns(pl.lit(None, dtype=pl.Float64).alias("ep_next"))
        context_all = snaps.filter(
            pl.col("as_of_gw").is_in(non_empty_gws)
            & (pl.col("ep_next_gw") == pl.col("as_of_gw") + 1)
        ).select(
            pl.col("as_of_gw").cast(pl.Int64),
            pl.col("element").cast(pl.Int64),
            pl.col("ep_next").cast(pl.Float64),
            availability_factor().alias("availability_factor"),
        )
        if not context_all.is_empty():
            injured_rounds = _causal_injured_rounds(snaps)
            if not injured_rounds.is_empty():
                filtered_pit = (
                    ordered_pit.join(
                        injured_rounds.with_columns(
                            pl.lit(True).alias("_injured_absence")
                        ),
                        on=["element", "round"],
                        how="left",
                    )
                    .filter(
                        ~(
                            pl.col("_injured_absence").fill_null(False)
                            & (pl.col("minutes") == 0).fill_null(False)
                        )
                    )
                    .drop("_injured_absence")
                )
                if filtered_pit.height < ordered_pit.height:
                    has_injury_filter = True
                    filtered_per_round = _backtest_cumulative_playing_time(
                        filtered_pit
                    ).rename(
                        {
                            "projected_minutes": "_f_projected_minutes",
                            "p_appear": "_f_p_appear",
                            "p_60": "_f_p_60",
                        }
                    )
                    qualifying = (
                        qualifying.sort("as_of_gw", "element")
                        .join_asof(
                            filtered_per_round,
                            left_on="as_of_gw",
                            right_on="round",
                            by="element",
                            strategy="backward",
                            suffix="_filt",
                            check_sortedness=False,
                        )
                        .with_columns(
                            pl.coalesce(
                                pl.col("_f_projected_minutes"),
                                pl.col("projected_minutes"),
                            ).alias("_f_projected_minutes"),
                            pl.coalesce(
                                pl.col("_f_p_appear"), pl.col("p_appear")
                            ).alias("_f_p_appear"),
                            pl.coalesce(pl.col("_f_p_60"), pl.col("p_60")).alias(
                                "_f_p_60"
                            ),
                        )
                        .drop("round_filt", strict=False)
                    )

    rated_schedules = _sequential_rated_schedules(
        history, schedule_by_gw, last_as_of_gw
    )
    per_fixture = qualifying.join(rated_schedules, on=["as_of_gw", "team"], how="inner")

    has_defcon = "defcon_hit" in history.columns and history["defcon_hit"].count() > 0
    if has_defcon and not per_fixture.is_empty():
        venues_by_gw: dict[int, list[tuple[int, bool | None]]] = {}
        for gw, el, was_home in (
            per_fixture.select("as_of_gw", "element", "was_home")
            .unique()
            .sort("as_of_gw", "element", "was_home")
            .iter_rows()
        ):
            venues_by_gw.setdefault(int(gw), []).append((int(el), bool(was_home)))
        defcon_probs = defcon.replay_calibrated_defcon_probabilities(
            history,
            score_gameweeks=non_empty_gws,
            min_minutes=FULL_APPEARANCE_MINUTES,
            prior=defcon_prior,
            venues_by_gw=venues_by_gw,
        )
        per_fixture = per_fixture.join(
            defcon_probs, on=["as_of_gw", "element", "was_home"], how="left"
        )
    else:
        per_fixture = per_fixture.with_columns(pl.lit(0.0).alias("prob"))

    def _component_exprs(
        mins_col: str, p_app_col: str, p_60_col: str, prefix: str
    ) -> list[pl.Expr]:
        position = pl.col("position")
        nineties = pl.col(mins_col) / 90
        xgc = pl.col("expected_xgc")
        concedes = position.is_in(["GK", "DEF"])
        raw = {
            "goals": position.replace_strict(GOAL_POINTS, default=0)
            * pl.col("est_xg90")
            * nineties
            * pl.col("attack_factor"),
            "assists": ASSIST_POINTS
            * pl.col("est_xa90")
            * nineties
            * pl.col("attack_factor"),
            "appearance": pl.col(p_app_col) + pl.col(p_60_col),
            "clean_sheet": position.replace_strict(CLEAN_SHEET_POINTS, default=0)
            * (-xgc).exp()
            * pl.col(p_60_col),
            "conceded": -pl.when(concedes)
            .then(xgc / 2 - (1 - (-2 * xgc).exp()) / 4)
            .otherwise(0.0)
            * pl.col(p_60_col),
            "defcon": DEFCON_POINTS * pl.col("prob") * pl.col(p_60_col),
            "bonus": pl.col("bonus90") * nineties,
            "saves": pl.col("saves90") / SAVES_PER_POINT * nineties,
        }
        return [
            expr.fill_null(0.0).alias(f"{prefix}{name}") for name, expr in raw.items()
        ]

    comp_exprs = _component_exprs("projected_minutes", "p_appear", "p_60", "")
    if has_injury_filter:
        comp_exprs.extend(
            _component_exprs("_f_projected_minutes", "_f_p_appear", "_f_p_60", "_f_")
        )

    agg_exprs: list[pl.Expr] = [
        pl.len().cast(pl.UInt32).alias("fixtures"),
        *(pl.col(name).sum() for name in BREAKDOWN_COMPONENTS),
    ]
    if has_injury_filter:
        agg_exprs.extend(pl.col(f"_f_{name}").sum() for name in BREAKDOWN_COMPONENTS)

    totals = (
        per_fixture.sort("as_of_gw", "element", "opponent", "was_home")
        .select("as_of_gw", "element", *comp_exprs)
        .group_by("as_of_gw", "element", maintain_order=True)
        .agg(agg_exprs)
        .with_columns(
            reduce(add, (pl.col(name) for name in BREAKDOWN_COMPONENTS)).alias(
                "expected_points"
            ),
            *(
                [
                    reduce(
                        add, (pl.col(f"_f_{name}") for name in BREAKDOWN_COMPONENTS)
                    ).alias("_filtered_expected_points")
                ]
                if has_injury_filter
                else []
            ),
        )
    )

    # Realised points over (as_of_gw, as_of_gw + horizon] via cumulative diff.
    pts_cum = (
        ordered.group_by("element", "round", maintain_order=True)
        .agg(pl.col("total_points").cast(pl.Int64).sum().alias("_round_pts"))
        .sort("element", "round")
        .with_columns(pl.col("_round_pts").cum_sum().over("element").alias("_cum_pts"))
        .sort("round", "element")
        .select("element", "round", "_cum_pts")
    )
    scored = (
        qualifying.select(
            "as_of_gw",
            "element",
            "position",
            "est_xgi90",
            (pl.col("est_xgi90") * pl.col("projected_minutes") / 90).alias(
                "_match_projected_xgi"
            ),
        )
        .join(
            totals.select(
                "as_of_gw",
                "element",
                "fixtures",
                "expected_points",
                *(["_filtered_expected_points"] if has_injury_filter else []),
            ),
            on=["as_of_gw", "element"],
            how="left",
        )
        .with_columns(
            pl.col("fixtures").fill_null(0),
            pl.col("expected_points").fill_null(0.0),
            *(
                [pl.col("_filtered_expected_points").fill_null(0.0)]
                if has_injury_filter
                else []
            ),
            (pl.col("as_of_gw") + horizon).alias("_end_gw"),
        )
        .sort("as_of_gw", "element")
        .join_asof(
            pts_cum.rename({"_cum_pts": "_pts_start"}),
            left_on="as_of_gw",
            right_on="round",
            by="element",
            strategy="backward",
            check_sortedness=False,
        )
        .drop("round")
        .sort("_end_gw", "element")
        .join_asof(
            pts_cum.rename({"_cum_pts": "_pts_end"}),
            left_on="_end_gw",
            right_on="round",
            by="element",
            strategy="backward",
            check_sortedness=False,
        )
        .with_columns(
            (pl.col("_pts_end").fill_null(0) - pl.col("_pts_start").fill_null(0)).alias(
                "points"
            )
        )
    )

    if horizon == 1:
        avail_base = (
            pl.coalesce(pl.col("_filtered_expected_points"), pl.col("expected_points"))
            if has_injury_filter
            else pl.col("expected_points")
        )
        scored = scored.join(context_all, on=["as_of_gw", "element"], how="left")
        avail_expr = pl.when(pl.col("availability_factor").is_not_null()).then(
            avail_base * pl.col("availability_factor")
        )
        ep_next_expr = pl.col("ep_next")
    else:
        avail_expr = pl.lit(None, dtype=pl.Float64)
        ep_next_expr = pl.lit(None, dtype=pl.Float64)

    return scored.select(
        pl.col("as_of_gw").cast(pl.Int32),
        pl.col("element").cast(pl.Int64),
        pl.col("position").cast(pl.String),
        pl.col("est_xgi90").cast(pl.Float64),
        (pl.col("_match_projected_xgi") * pl.col("fixtures")).alias("projected_xgi"),
        pl.col("expected_points").cast(pl.Float64),
        avail_expr.cast(pl.Float64).alias("available_expected_points"),
        ep_next_expr.cast(pl.Float64).alias("ep_next"),
        pl.col("points").cast(pl.Int64),
    ).sort("as_of_gw", "element")


def _defender_attacker_pair_accuracy(ranked: pl.DataFrame) -> float | None:
    """Compute defender-attacker concordance in ``O(N log N)`` via Fenwick trees.

    Counts every cross-position pair ``(d, a)`` in the same gameweek with
    ``d.points != a.points`` and non-null finite signal values, awarding 1.0
    when the higher-scoring player also carries the higher signal and 0.5 on a
    signal tie. Sweeps players in ascending points order per gameweek with two
    Fenwick trees over compressed signal ranks, keeping exact integer totals
    without materialising the ``O(D * A)`` Cartesian join.
    """
    filtered = ranked.filter(
        pl.col("position").is_in(["DEF", "MID", "FWD"])
        & pl.col("points").is_not_null()
        & pl.col("signal").is_not_null()
        & pl.col("signal").is_not_nan()
    ).select("as_of_gw", "position", "points", "signal")
    if filtered.is_empty():
        return None

    by_gw: dict[int, list[tuple[int, float, bool]]] = {}
    for gw, pos, pts, sig in filtered.iter_rows():
        sig_f = float(sig)
        if math.isnan(sig_f):
            continue
        by_gw.setdefault(int(gw), []).append((int(pts), sig_f, pos == "DEF"))

    total_pairs = 0
    twice_correct = 0

    for items in by_gw.values():
        has_def = any(is_def for _, _, is_def in items)
        has_att = any(not is_def for _, _, is_def in items)
        if not (has_def and has_att):
            continue

        unique_signals = sorted({sig for _, sig, _ in items})
        rank_of = {val: idx + 1 for idx, val in enumerate(unique_signals)}
        size = len(unique_signals)

        def_bit = [0] * (size + 1)
        att_bit = [0] * (size + 1)
        def_at_rank = [0] * (size + 1)
        att_at_rank = [0] * (size + 1)
        def_seen = 0
        att_seen = 0

        ordered_items = sorted(items, key=lambda item: item[0])
        idx = 0
        n_items = len(ordered_items)
        while idx < n_items:
            pts = ordered_items[idx][0]
            end = idx + 1
            while end < n_items and ordered_items[end][0] == pts:
                end += 1

            # Score the entire equal-points group against strictly lower-points
            # players already inserted into the Fenwick trees.
            for j in range(idx, end):
                _, sig, is_def = ordered_items[j]
                r = rank_of[sig]
                if is_def:
                    total_pairs += att_seen
                    less = 0
                    k = r - 1
                    while k > 0:
                        less += att_bit[k]
                        k -= k & -k
                    twice_correct += 2 * less + att_at_rank[r]
                else:
                    total_pairs += def_seen
                    less = 0
                    k = r - 1
                    while k > 0:
                        less += def_bit[k]
                        k -= k & -k
                    twice_correct += 2 * less + def_at_rank[r]

            # Insert the equal-points group after scoring so same-points pairs
            # are excluded.
            for j in range(idx, end):
                _, sig, is_def = ordered_items[j]
                r = rank_of[sig]
                if is_def:
                    def_seen += 1
                    def_at_rank[r] += 1
                    k = r
                    while k <= size:
                        def_bit[k] += 1
                        k += k & -k
                else:
                    att_seen += 1
                    att_at_rank[r] += 1
                    k = r
                    while k <= size:
                        att_bit[k] += 1
                        k += k & -k

            idx = end

    if total_pairs == 0:
        return None
    return twice_correct / (2 * total_pairs)


def summarise_backtest(scored: pl.DataFrame, signals: list[str]) -> pl.DataFrame:
    """Score how well each signal ranks players by future points.

    Args:
        scored: Output of :func:`backtest_expected_points`. Drop rows without
            a value for every signal first, so all signals face the same
            players.
        signals: Names of the ranking columns to compare.

    Returns:
        One row per signal with the mean per-gameweek Spearman correlation,
        the mean points of its top ``BACKTEST_TOP_K`` players, and the share
        of defender-attacker pairs it orders correctly, where a tied signal
        counts as half and pairs level on points are skipped.
    """
    if scored.is_empty():
        return pl.DataFrame(schema=_SUMMARY_SCHEMA)
    rows = []
    for signal in signals:
        ranked = scored.select(
            "as_of_gw", "element", "position", "points", pl.col(signal).alias("signal")
        )
        correlations = (
            ranked.sort("as_of_gw", "element")
            .group_by("as_of_gw", maintain_order=True)
            .agg(pl.corr("signal", "points", method="spearman").alias("rho"))
            .filter(pl.col("rho").is_not_nan())
        )
        rows.append(
            {
                "signal": signal,
                "rank_correlation": correlations["rho"].mean(),
                "top_points": ranked.sort(
                    "as_of_gw", "signal", "element", descending=[False, True, False]
                )
                .group_by("as_of_gw", maintain_order=True)
                .head(BACKTEST_TOP_K)["points"]
                .mean(),
                "pair_accuracy": _defender_attacker_pair_accuracy(ranked),
            }
        )
    return pl.DataFrame(rows, schema=_SUMMARY_SCHEMA)
