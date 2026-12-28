"""Project point-in-time expected FPL points (xPts) across gameweek horizons.

Each of a player's fixtures in the horizon is scored separately from expected
goals, assists, minutes, clean sheets, goals conceded, DefCon, bonus and saves,
then summed. A blank therefore scores zero and a double counts both matches.
"""

from functools import reduce
from operator import add
from typing import cast

import polars as pl

from fpl_analytics_engine import data, defcon, fixtures, form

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


def _playing_time(history: pl.DataFrame, as_of_gw: int, window: int) -> pl.DataFrame:
    """Estimate each player's chance of appearing and of reaching 60 minutes.

    Blend the window and season shares of club matches evenly, matching how
    projected minutes are blended.
    """
    season = history.filter(pl.col("round") <= as_of_gw)
    shares = [
        (pl.col("minutes") > 0).mean().alias("p_appear"),
        (pl.col("minutes") >= FULL_APPEARANCE_MINUTES).mean().alias("p_60"),
    ]
    recent = season.filter(pl.col("round") > as_of_gw - window)
    weight = form.PROJECTED_MINUTES_WINDOW_WEIGHT
    return (
        season.group_by("element")
        .agg(shares)
        .join(
            recent.group_by("element").agg(shares),
            on="element",
            how="left",
            suffix="_window",
        )
        .select(
            "element",
            *(
                (
                    weight * pl.col(f"{name}_window").fill_null(pl.col(name))
                    + (1 - weight) * pl.col(name)
                ).alias(name)
                for name in ("p_appear", "p_60")
            ),
        )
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
        base.select("element", "position", "est_xg90", "est_xa90", "projected_minutes")
        .join(clubs, on="element")
        .join(_playing_time(history, as_of_gw, window), on="element")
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
        window: Recent window blended into minutes and playing-time chances.
        include_breakdown: Include the 8 summed component columns
            (``BREAKDOWN_COMPONENTS``) whose sum equals ``expected_points``.

    Returns:
        One row per player in ``history`` with their ``fixtures`` count,
        summed ``expected_points``, and (when ``include_breakdown`` is true)
        the 8 component columns. Empty when no fixture is scheduled or the
        history has no club ids.
    """
    schema = _BREAKDOWN_SCHEMA if include_breakdown else _OUTPUT_SCHEMA
    if schedule.is_empty() or "team" not in history.columns:
        return pl.DataFrame(schema=schema)

    players = _prepare_players(history, as_of_gw, window, prior, teams)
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
        window: Recent window blended into minutes and playing-time chances.
        form_table: Optional precomputed output of
            :func:`form.compute_form_table` for ``(history, as_of_gw, window,
            prior)`` to avoid recomputation.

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
        history, as_of_gw, window, prior, teams, form_table=form_table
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


def _calibrate_count_probabilities(
    predictions: pl.DataFrame,
    bin_counts: dict[int, int],
    bin_hits: dict[int, float],
    *,
    bins: int = defcon.DEFAULT_COUNT_CALIBRATION_BINS,
    prior_strength: float = defcon.DEFAULT_COUNT_CALIBRATION_PRIOR_STRENGTH,
) -> pl.DataFrame:
    """Shrink raw DefCon count probabilities towards prior bucket hit rates."""
    if predictions.is_empty():
        return predictions.select("element", "was_home", "prob")
    if not bin_counts:
        return predictions.select("element", "was_home", "prob")

    calibration = pl.DataFrame(
        {
            "calibration_bin": list(bin_counts.keys()),
            "calibration_n": list(bin_counts.values()),
            "calibration_hits": [bin_hits[b] for b in bin_counts],
        },
        schema={
            "calibration_bin": pl.Int64,
            "calibration_n": pl.Int64,
            "calibration_hits": pl.Float64,
        },
    )
    return (
        predictions.with_columns(
            (pl.col("prob") * bins)
            .floor()
            .clip(0, bins - 1)
            .cast(pl.Int64)
            .alias("calibration_bin")
        )
        .join(calibration, on="calibration_bin", how="left")
        .with_columns(
            pl.col("calibration_n").fill_null(0),
            pl.col("calibration_hits").fill_null(0.0),
        )
        .select(
            "element",
            "was_home",
            (
                (pl.col("calibration_hits") + prior_strength * pl.col("prob"))
                / (pl.col("calibration_n") + prior_strength)
            ).alias("prob"),
        )
    )


def _update_calibration_buckets(
    raw_probs: pl.DataFrame,
    next_appearances: pl.DataFrame,
    bin_counts: dict[int, int],
    bin_hits: dict[int, float],
    *,
    bins: int = defcon.DEFAULT_COUNT_CALIBRATION_BINS,
) -> None:
    """Accumulate realised next-gameweek DefCon hits into calibration bins."""
    if raw_probs.is_empty() or next_appearances.is_empty():
        return
    matched = raw_probs.select("element", "was_home", "prob").join(
        next_appearances.select("element", "was_home", "hit"),
        on=["element", "was_home"],
        how="inner",
        nulls_equal=True,
    )
    if matched.is_empty():
        return
    grouped = (
        matched.with_columns(
            (pl.col("prob") * bins)
            .floor()
            .clip(0, bins - 1)
            .cast(pl.Int64)
            .alias("calibration_bin")
        )
        .group_by("calibration_bin")
        .agg(pl.len().alias("n"), pl.col("hit").sum().alias("hits"))
    )
    for bucket, n, hits in grouped.iter_rows():
        bin_counts[bucket] = bin_counts.get(bucket, 0) + int(n)
        bin_hits[bucket] = bin_hits.get(bucket, 0.0) + float(hits)


def _defcon_appearances(history: pl.DataFrame) -> pl.DataFrame:
    """Extract eligible 60+ minute DefCon appearances with venue and outcome."""
    venue = (
        pl.col("was_home").cast(pl.Boolean)
        if "was_home" in history.columns
        else pl.lit(None, dtype=pl.Boolean).alias("was_home")
    )
    return history.filter(
        (pl.col("minutes") >= FULL_APPEARANCE_MINUTES)
        & pl.col("defcon_hit").is_not_null()
    ).select(
        "element",
        pl.col("round").cast(pl.Int64).alias("next_round"),
        venue,
        pl.col("defcon_hit").cast(pl.Float64).alias("hit"),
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
            supplies ``ep_next``, rules out unavailable players, and scales
            doubtful players at 1 GW.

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
    max_gw = cast(int, history["round"].max())
    last_as_of_gw = max_gw - horizon
    if last_as_of_gw < BACKTEST_FIRST_GW:
        return pl.DataFrame()

    played = history.select(
        pl.col("round").alias("event"), "team_h", "team_a", "fixture"
    ).unique("fixture")
    points_by_round = history.group_by("element", "round").agg(
        pl.col("total_points").sum().alias("points")
    )
    has_defcon = history["defcon_hit"].count() > 0
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
    )
    appearances = _defcon_appearances(history) if has_defcon else pl.DataFrame()
    bin_counts: dict[int, int] = {}
    bin_hits: dict[int, float] = {}

    # Warm up DefCon calibration buckets across GW1..(BACKTEST_FIRST_GW - 1)
    # in one linear pass rather than refitting all prior GWs on every step.
    if has_defcon:
        for gw in range(1, BACKTEST_FIRST_GW):
            next_app = appearances.filter(pl.col("next_round") == gw + 1)
            raw_probs = defcon.defcon_count_probabilities(
                history.filter(pl.col("round") <= gw),
                gw,
                min_minutes=FULL_APPEARANCE_MINUTES,
                prior=defcon_prior,
                venues=next_app.select("element", "was_home"),
            )
            _update_calibration_buckets(raw_probs, next_app, bin_counts, bin_hits)

    frames = []
    for as_of_gw in range(BACKTEST_FIRST_GW, last_as_of_gw + 1):
        next_gw = as_of_gw + 1
        history_as_of = history.filter(pl.col("round") <= as_of_gw)
        effective_fixtures = (
            played
            if fixture_snapshots is None
            else fixtures.fixtures_as_of(played, fixture_snapshots, as_of_gw)
        )
        schedule = horizon_schedule(effective_fixtures, next_gw, horizon)

        defcon_probs: pl.DataFrame | None = None
        if has_defcon:
            next_app = appearances.filter(pl.col("next_round") == next_gw)
            # Combine the projection venues with next_app venues in one fit so
            # calibration updates reuse the same raw count probabilities.
            gw_venues = (
                pl.concat([venues, next_app.select("element", "was_home")])
                if not next_app.is_empty()
                else venues
            )
            raw_probs = defcon.defcon_count_probabilities(
                history_as_of,
                as_of_gw,
                min_minutes=FULL_APPEARANCE_MINUTES,
                prior=defcon_prior,
                venues=gw_venues,
            )
            # Calibrate using only outcomes realised through as_of_gw.
            defcon_probs = _calibrate_count_probabilities(
                raw_probs.filter(pl.col("was_home").is_not_null()),
                bin_counts,
                bin_hits,
            )
            _update_calibration_buckets(raw_probs, next_app, bin_counts, bin_hits)

        form_table = form.compute_form_table(history_as_of, as_of_gw, prior=prior)
        if schedule.is_empty() or "team" not in history_as_of.columns:
            projected = pl.DataFrame(schema=_OUTPUT_SCHEMA)
        else:
            players = _prepare_players(
                history_as_of,
                as_of_gw,
                form.DEFAULT_WINDOW,
                prior,
                None,
                form_table=form_table,
            )
            rated = form.fixture_factors(history_as_of, as_of_gw, schedule)
            per_fixture = _score_per_fixture(players, rated, defcon_probs)
            projected = _aggregate_expected_points(
                players, per_fixture, include_breakdown=False
            )

        points = (
            points_by_round.filter(
                pl.col("round").is_between(next_gw, as_of_gw + horizon)
            )
            .group_by("element")
            .agg(pl.col("points").sum())
        )
        scored = (
            form_table.filter(
                pl.col("season_minutes") >= BACKTEST_MIN_SEASON_MINUTES,
                pl.col("position").cast(pl.String).is_in(list(GOAL_POINTS)),
                pl.col("est_xgi90").is_not_null(),
            )
            .join(projected, on="element")
            .join(points, on="element", how="left")
        )
        if horizon == 1:
            context = (
                data.player_snapshots_as_of(
                    pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)
                    if player_snapshots is None
                    else player_snapshots,
                    as_of_gw,
                )
                .filter(pl.col("ep_next_gw") == next_gw)
                .select(
                    "element",
                    "ep_next",
                    availability_factor().alias("availability_factor"),
                )
            )
            scored = scored.join(context, on="element", how="left").select(
                "as_of_gw",
                "element",
                pl.col("position").cast(pl.String),
                "est_xgi90",
                (pl.col("projected_xgi") * pl.col("fixtures")).alias("projected_xgi"),
                "expected_points",
                pl.when(pl.col("availability_factor").is_not_null())
                .then(pl.col("expected_points") * pl.col("availability_factor"))
                .alias("available_expected_points"),
                "ep_next",
                pl.col("points").fill_null(0),
            )
        else:
            scored = scored.select(
                "as_of_gw",
                "element",
                pl.col("position").cast(pl.String),
                "est_xgi90",
                (pl.col("projected_xgi") * pl.col("fixtures")).alias("projected_xgi"),
                "expected_points",
                pl.lit(None, dtype=pl.Float64).alias("available_expected_points"),
                pl.lit(None, dtype=pl.Float64).alias("ep_next"),
                pl.col("points").fill_null(0),
            )
        frames.append(scored)
    return pl.concat(frames) if frames else pl.DataFrame()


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
        defenders = ranked.filter(pl.col("position") == "DEF")
        attackers = ranked.filter(pl.col("position").is_in(["MID", "FWD"]))
        order = (pl.col("signal") - pl.col("signal_other")).sign() * (
            pl.col("points") - pl.col("points_other")
        ).sign()
        correlations = (
            ranked.group_by("as_of_gw")
            .agg(pl.corr("signal", "points", method="spearman").alias("rho"))
            .filter(pl.col("rho").is_not_nan())
        )
        rows.append(
            {
                "signal": signal,
                "rank_correlation": correlations["rho"].mean(),
                "top_points": ranked.sort("signal", "element", descending=[True, False])
                .group_by("as_of_gw")
                .head(BACKTEST_TOP_K)["points"]
                .mean(),
                "pair_accuracy": defenders.join(
                    attackers, on="as_of_gw", suffix="_other"
                )
                .filter(pl.col("points") != pl.col("points_other"))
                .select(((order + 1) / 2).mean())
                .item(),
            }
        )
    return pl.DataFrame(rows, schema=_SUMMARY_SCHEMA)
