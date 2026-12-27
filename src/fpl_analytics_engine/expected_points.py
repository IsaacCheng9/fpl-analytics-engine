"""Project point-in-time expected FPL points (xPts) for one gameweek.

Each of a player's fixtures in the gameweek is scored separately from expected
goals, assists, minutes, clean sheets, goals conceded, DefCon, bonus and saves,
then summed. A blank therefore scores zero and a double counts both matches.
"""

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
BACKTEST_MIN_SEASON_MINUTES = 450
BACKTEST_FIRST_GW = 6
BACKTEST_TOP_K = 11

_OUTPUT_SCHEMA = {
    "element": pl.Int64,
    "fixtures": pl.UInt32,
    "expected_points": pl.Float64,
}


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
    if not {"event", "team_h", "team_a"}.issubset(fixtures_data.columns):
        return pl.DataFrame(
            schema={"team": pl.Int64, "opponent": pl.Int64, "was_home": pl.Boolean}
        )
    scheduled = fixtures_data.filter(pl.col("event") == gw)
    return pl.concat(
        scheduled.select(
            pl.col(team).cast(pl.Int64).alias("team"),
            pl.col(opponent).cast(pl.Int64).alias("opponent"),
            pl.lit(was_home).alias("was_home"),
        )
        for team, opponent, was_home in (
            ("team_h", "team_a", True),
            ("team_a", "team_h", False),
        )
    )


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


def compute_expected_points(
    history: pl.DataFrame,
    as_of_gw: int,
    schedule: pl.DataFrame,
    *,
    prior: pl.DataFrame | None = None,
    defcon_probabilities: pl.DataFrame | None = None,
    teams: pl.DataFrame | None = None,
    window: int = form.DEFAULT_WINDOW,
) -> pl.DataFrame:
    """Project each player's points over the fixtures in ``schedule``.

    Only games up to and including ``as_of_gw`` inform the projection; the
    schedule supplies opponents and venues but no results. Clean sheets and
    goals conceded treat a club's conceded goals as Poisson with mean
    ``expected_xgc`` and only count when the player reaches 60 minutes.

    Args:
        history: Enriched single-season history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        schedule: Output of :func:`gameweek_schedule` for the target gameweek.
        prior: Output of :func:`form.prior_season_rates` for the previous
            season.
        defcon_probabilities: Optional calibrated ``prob`` per ``element`` and
            ``was_home``, conditional on 60+ minutes. DefCon points are left
            out without it, as for seasons before the rule existed.
        teams: Optional ``element`` and ``team`` overriding a player's latest
            club, for transfers since their last gameweek.
        window: Recent window blended into minutes and playing-time chances.

    Returns:
        One row per player in ``history`` with their ``fixtures`` count and
        summed ``expected_points``. Empty when no fixture is scheduled or the
        history has no club ids.
    """
    if schedule.is_empty() or "team" not in history.columns:
        return pl.DataFrame(schema=_OUTPUT_SCHEMA)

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
    players = (
        form.compute_form_table(history, as_of_gw, window, prior)
        .select("element", "position", "est_xg90", "est_xa90", "projected_minutes")
        .join(clubs, on="element")
        .join(_playing_time(history, as_of_gw, window), on="element")
        .join(_shrunk_rates(history, as_of_gw), on="element")
    )
    per_fixture = players.join(
        form.fixture_factors(history, as_of_gw, schedule), on="team"
    )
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
    totals = (
        per_fixture.select(
            "element",
            pl.sum_horizontal(
                expr.fill_null(0.0) for expr in components.values()
            ).alias("expected_points"),
        )
        .group_by("element")
        .agg(pl.len().alias("fixtures"), pl.col("expected_points").sum())
    )
    # Clubs without a fixture in the gameweek blank, so their players score 0.
    return (
        players.select("element")
        .join(totals, on="element", how="left")
        .with_columns(pl.col("fixtures", "expected_points").fill_null(0))
    )


def is_unavailable() -> pl.Expr:
    """Flag players ruled out by their FPL status or chance of playing."""
    return (
        pl.col("status").is_in(UNAVAILABLE_STATUSES)
        | (pl.col("chance_of_playing_next_round") == 0)
    ).fill_null(False)


def backtest_expected_points(
    history: pl.DataFrame,
    *,
    prior: pl.DataFrame | None = None,
    defcon_prior: pl.DataFrame | None = None,
    fixture_snapshots: pl.DataFrame | None = None,
    player_snapshots: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Replay each gameweek's projection and attach the points that followed.

    Every projection uses results up to its as-of gameweek. Fixtures come from
    ``fixture_snapshots`` when given, otherwise from the matches later played.
    Player snapshots count only when ``ep_next_gw`` is the next gameweek,
    because later captures could reveal post-deadline news.

    Args:
        history: Complete, finalised single-season history.
        prior: Output of :func:`form.prior_season_rates` for the previous
            season.
        defcon_prior: Output of :func:`defcon.prior_season_defcon` for the
            previous season.
        fixture_snapshots: Optional archived per-gameweek fixtures.
        player_snapshots: Optional archived per-gameweek player context, which
            supplies ``ep_next`` and rules out unavailable players.

    Returns:
        One row per player with ``BACKTEST_MIN_SEASON_MINUTES`` season minutes
        per as-of gameweek from ``BACKTEST_FIRST_GW``, with ``est_xgi90``,
        ``projected_xgi`` over the gameweek's fixtures, ``expected_points``,
        ``available_expected_points``, ``ep_next``, and the realised
        ``points``. The last two projections are null without a valid snapshot.
    """
    if history.is_empty():
        return pl.DataFrame()
    played = history.select(
        pl.col("round").alias("event"), "team_h", "team_a", "fixture"
    ).unique("fixture")
    has_defcon = history["defcon_hit"].count() > 0
    venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False]}), how="cross")
    )
    frames = []
    for as_of_gw in range(BACKTEST_FIRST_GW, cast(int, history["round"].max())):
        next_gw = as_of_gw + 1
        schedule = gameweek_schedule(
            played
            if fixture_snapshots is None
            else fixtures.fixtures_as_of(played, fixture_snapshots, as_of_gw),
            next_gw,
        )
        projected = compute_expected_points(
            history,
            as_of_gw,
            schedule,
            prior=prior,
            defcon_probabilities=(
                defcon.calibrated_defcon_count_probabilities(
                    history,
                    as_of_gw,
                    min_minutes=FULL_APPEARANCE_MINUTES,
                    prior=defcon_prior,
                    include_binary=False,
                    venues=venues,
                )
                if has_defcon
                else None
            ),
        )
        points = (
            history.filter(pl.col("round") == next_gw)
            .group_by("element")
            .agg(pl.col("total_points").sum().alias("points"))
        )
        context = (
            data.player_snapshots_as_of(
                pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)
                if player_snapshots is None
                else player_snapshots,
                as_of_gw,
            )
            .filter(pl.col("ep_next_gw") == next_gw)
            .select("element", "ep_next", is_unavailable().alias("unavailable"))
        )
        frames.append(
            form.compute_form_table(history, as_of_gw, prior=prior)
            .filter(
                pl.col("season_minutes") >= BACKTEST_MIN_SEASON_MINUTES,
                pl.col("position").cast(pl.String).is_in(list(GOAL_POINTS)),
                pl.col("est_xgi90").is_not_null(),
            )
            .join(projected, on="element")
            .join(points, on="element", how="left")
            .join(context, on="element", how="left")
            .select(
                "as_of_gw",
                "element",
                pl.col("position").cast(pl.String),
                "est_xgi90",
                (pl.col("projected_xgi") * pl.col("fixtures")).alias("projected_xgi"),
                "expected_points",
                pl.when(pl.col("unavailable"))
                .then(0.0)
                .when(pl.col("unavailable").is_not_null())
                .then("expected_points")
                .alias("available_expected_points"),
                "ep_next",
                pl.col("points").fill_null(0),
            )
        )
    return pl.concat(frames) if frames else pl.DataFrame()


def summarise_backtest(scored: pl.DataFrame, signals: list[str]) -> pl.DataFrame:
    """Score how well each signal ranks players by next-gameweek points.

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
        rows.append(
            {
                "signal": signal,
                "rank_correlation": ranked.group_by("as_of_gw")
                .agg(pl.corr("signal", "points", method="spearman").alias("rho"))["rho"]
                .mean(),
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
    return pl.DataFrame(rows)
