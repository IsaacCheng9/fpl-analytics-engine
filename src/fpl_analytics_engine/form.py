"""Compute point-in-time player form and backtest which players are flagged.

All form metrics are strictly point-in-time: as of a given gameweek, only data
from that gameweek and earlier is used, for both the recent window and the
season-to-date baseline. This is what lets :func:`backtest_flags` and
:func:`backtest_form_signals` replay each gameweek without leaking future
information.
"""

import math
import random
from typing import cast

import polars as pl

from fpl_analytics_engine.domain import (
    PARTIAL_EXPECTED_STAT_SEASON,
    PARTIAL_EXPECTED_STAT_START_GW,
)

DEFAULT_WINDOW = 5
# Last season's per-90 rate counts as this many extra minutes when estimating a
# player's underlying rate. Backtests over 2022-23 to 2025-26 found 900-1,350
# minutes best; shrinking players without a prior towards a positional mean
# made rankings worse, so they keep their season-to-date rate.
PRIOR_WEIGHT_MINUTES = 900
PRIOR_MIN_MINUTES = 900
# Season-anchored recency blend for projecting minutes per club match and
# playing-time probabilities: 0.20 * last + 0.55 * EWMA(alpha=0.30) +
# 0.25 * season. Beat the 50/50 window/season blend across 2023-24 to 2026-27.
PROJECTED_MINUTES_LAST_WEIGHT = 0.20
PROJECTED_MINUTES_EWMA_WEIGHT = 0.55
PROJECTED_MINUTES_SEASON_WEIGHT = 0.25
PROJECTED_MINUTES_EWMA_ALPHA = 0.30
FULL_APPEARANCE_MINUTES = 60
PRIOR_METRICS = ("xg", "xa", "xgi")
# League-average matches added to each club's record and each venue's sample
# when rating fixtures, so early-season factors stay close to 1.0. Backtests
# over 2023-24 to 2026-27 were flat across 5-20 club matches.
CLUB_PRIOR_MATCHES = 10
VENUE_PRIOR_MATCHES = 20
DEFAULT_VALIDATION_HORIZON = 4
VALIDATION_MIN_SEASON_MINUTES = 450
VALIDATION_MIN_WINDOW_MINUTES = 270
# Later minutes a player needs for a realised per-90 rate. Shorter horizons
# need fewer, as one match can never supply 180 minutes.
VALIDATION_MIN_FUTURE_MINUTES = 180
VALIDATION_MIN_FUTURE_MINUTES_PER_GW = 45
VALIDATION_TOP_K = 20
VALIDATION_BOOTSTRAP_REPS = 1000
# Match the forecast horizon so overlapping multi-GW outcomes stay grouped.
VALIDATION_BOOTSTRAP_BLOCK_SIZE = DEFAULT_VALIDATION_HORIZON
# Ranking signals scored by the validation backtest, in display order.
VALIDATION_SIGNALS = (
    "projected_xgi",
    "projected_xgi_season_minutes",
    "est_xgi90",
    "season_xgi90",
    "window_xgi90",
    "delta_xgi90",
)
# Minutes-per-match forecasts compared against the next gameweeks' matches:
# season only, the recency blend projected minutes uses, and window only.
MINUTES_FORECASTS = (
    "season_mpg",
    "projected_minutes",
    "window_mpg",
)
EXPECTED_STATS = {
    "xg": "expected_goals",
    "xa": "expected_assists",
    "xgi": "expected_goal_involvements",
    "xgc": "expected_goals_conceded",
}
_BACKTEST_FORM_SCHEMA = {
    "as_of_gw": pl.Int32,
    "element": pl.Int64,
    **{signal: pl.Float64 for signal in VALIDATION_SIGNALS},
    "window_minutes": pl.Int64,
    "projected_minutes": pl.Float64,
    "window_mpg": pl.Float64,
    "season_mpg": pl.Float64,
    "future_xgi": pl.Float64,
    "future_xgi_minutes": pl.Float64,
    "future_mpg": pl.Float64,
    "future_points": pl.Int64,
}


def recency_blend_expr(expr: pl.Expr) -> pl.Expr:
    """Build the season-anchored recency blend aggregation for playing time.

    Assumes each player's rows are already sorted in deterministic match order
    (``round``, ``kickoff_time``, ``fixture``) before grouping.

    Args:
        expr: Per-match numeric or boolean playing-time expression.

    Returns:
        An aggregation expression yielding
        ``0.20 * last + 0.55 * EWMA(alpha=0.30, adjust=False) + 0.25 * mean``.
    """
    series = expr.cast(pl.Float64)
    return (
        PROJECTED_MINUTES_LAST_WEIGHT * series.last()
        + PROJECTED_MINUTES_EWMA_WEIGHT
        * series.ewm_mean(
            alpha=PROJECTED_MINUTES_EWMA_ALPHA,
            adjust=False,
        ).last()
        + PROJECTED_MINUTES_SEASON_WEIGHT * series.mean()
    )


def compute_playing_time_blend(
    history: pl.DataFrame,
    as_of_gw: int,
    *,
    full_appearance_minutes: int = FULL_APPEARANCE_MINUTES,
) -> pl.DataFrame:
    """Estimate projected minutes and appearance chances via the recency blend.

    Sorts each player's club-match rows up to and including ``as_of_gw`` in
    deterministic chronological order before applying
    :func:`recency_blend_expr` to minutes, appearances, and 60+ minute games.

    Args:
        history: Single-season player match history containing ``element``,
            ``round``, and ``minutes``.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        full_appearance_minutes: Minutes threshold for a full appearance
            (defaults to 60).

    Returns:
        One row per ``element`` with ``projected_minutes``, ``p_appear``, and
        ``p_60``. Empty with typed schema when no rows exist by ``as_of_gw``.
    """
    schema = {
        "element": pl.Int64,
        "projected_minutes": pl.Float64,
        "p_appear": pl.Float64,
        "p_60": pl.Float64,
    }
    if history.is_empty():
        return pl.DataFrame(schema=schema)
    point_in_time = history.filter(pl.col("round") <= as_of_gw)
    if point_in_time.is_empty():
        return pl.DataFrame(schema=schema)
    sort_cols = [
        column
        for column in ("element", "round", "kickoff_time", "fixture")
        if column in point_in_time.columns
    ]
    ordered = point_in_time.sort(sort_cols) if sort_cols else point_in_time
    return (
        ordered.group_by("element", maintain_order=True)
        .agg(
            recency_blend_expr(pl.col("minutes")).alias("projected_minutes"),
            recency_blend_expr(pl.col("minutes") > 0).alias("p_appear"),
            recency_blend_expr(pl.col("minutes") >= full_appearance_minutes).alias(
                "p_60"
            ),
        )
        .with_columns(
            pl.col("element").cast(pl.Int64),
            pl.col("p_appear").clip(0.0, 1.0),
            pl.col("p_60").clip(0.0, 1.0),
        )
    )


def _expected_aggregates(prefix: str, covered: pl.Expr) -> list[pl.Expr]:
    """Sum each expected stat with only its matching observed minutes."""
    expressions = []
    for metric, column in EXPECTED_STATS.items():
        available = covered & pl.col(column).is_not_null()
        expressions.extend(
            (
                pl.col(column).filter(available).sum().alias(f"{prefix}_{metric}"),
                pl.col("minutes")
                .filter(available)
                .sum()
                .alias(f"_{prefix}_{metric}_minutes"),
            )
        )
    return expressions


def _covered(history: pl.DataFrame) -> pl.Expr:
    """Mark rows inside expected-stat coverage (GW16 onwards in 2022-23)."""
    if "season" not in history.columns:
        return pl.lit(True)
    return (pl.col("season") != PARTIAL_EXPECTED_STAT_SEASON) | (
        pl.col("round") >= PARTIAL_EXPECTED_STAT_START_GW
    )


def _per_90(total: str, minutes: str) -> pl.Expr:
    """Build a per-90 rate expression, guarding against zero minutes.

    Args:
        total: Name of the column holding the summed stat.
        minutes: Name of the column holding the summed minutes.

    Returns:
        An expression yielding the per-90 rate, or null when minutes are zero.
    """
    return (
        pl.when(pl.col(minutes) > 0)
        .then(pl.col(total) / pl.col(minutes) * 90)
        .otherwise(None)
    )


def prior_season_rates(history: pl.DataFrame) -> pl.DataFrame:
    """Summarise a completed season into per-player per-90 expected rates.

    Args:
        history: Enriched history for the previous season, with the stable
            cross-season player ``code``.

    Returns:
        One row per ``code`` with ``prior_{metric}90`` and the covered minutes
        behind it as ``prior_{metric}_minutes``, for xG, xA and xGI.
    """
    if history.is_empty() or "code" not in history.columns:
        return pl.DataFrame(schema={"code": pl.Int64})
    sort_cols = [
        column
        for column in ("code", "round", "kickoff_time", "fixture")
        if column in history.columns
    ]
    ordered = history.sort(sort_cols) if sort_cols else history
    return (
        ordered.group_by("code", maintain_order=True)
        .agg(*_expected_aggregates("prior", _covered(ordered)))
        .select(
            "code",
            *(
                _per_90(f"prior_{metric}", f"_prior_{metric}_minutes").alias(
                    f"prior_{metric}90"
                )
                for metric in PRIOR_METRICS
            ),
            *(
                pl.col(f"_prior_{metric}_minutes").alias(f"prior_{metric}_minutes")
                for metric in PRIOR_METRICS
            ),
        )
    )


def _shrunk_ratio(stat: str, mean: float, prior_matches: int) -> pl.Expr:
    """Average a per-match stat relative to the league, shrunk towards 1.0."""
    return (pl.col(stat).sum() / mean + prior_matches) / (pl.len() + prior_matches)


def fixture_factors(
    history: pl.DataFrame, as_of_gw: int, schedule: pl.DataFrame
) -> pl.DataFrame:
    """Rate scheduled fixtures by venue and opponent from past club xG.

    Club xG is the sum of its players' xG in a match, and xGC is the
    opponent's. Each club's attack and defence, and each venue's attack, are
    expressed relative to the league mean and shrunk towards 1.0. Only matches
    up to and including ``as_of_gw`` inform them.

    Args:
        history: Enriched single-season history with fixture-time ``team`` and
            ``was_home`` columns.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        schedule: Fixtures to rate, one row per club, with ``team``,
            ``opponent`` and ``was_home``.

    Returns:
        ``schedule`` with ``attack_factor``, which scales a player's expected
        attacking output for the fixture, and ``expected_xgc``, the xG the club
        should concede. Clubs without a past match rate as average. Both
        columns are neutral (1.0 and null) when no club xG is available.
    """
    required = {"fixture", "team", "was_home", "expected_goals"}
    match_order = ["fixture", "team", "was_home"]
    if "element" in history.columns:
        match_order.append("element")
    matches = (
        history.filter(pl.col("round") <= as_of_gw)
        .drop_nulls(["fixture", "team", "was_home"])
        .sort(match_order)
        .group_by("fixture", "team", "was_home", maintain_order=True)
        .agg(pl.col("expected_goals").sum().alias("xg"))
        if required.issubset(history.columns)
        else pl.DataFrame()
    )
    mean = 0.0 if matches.is_empty() else cast(float, matches["xg"].mean())
    if mean <= 0:
        return schedule.with_columns(
            pl.lit(1.0).alias("attack_factor"),
            pl.lit(None, dtype=pl.Float64).alias("expected_xgc"),
        )

    conceded = matches.select("fixture", ~pl.col("was_home"), pl.col("xg").alias("xgc"))
    clubs = (
        matches.join(conceded, on=["fixture", "was_home"])
        .sort("fixture", "team", "was_home")
        .group_by("team", maintain_order=True)
        .agg(
            _shrunk_ratio("xg", mean, CLUB_PRIOR_MATCHES).alias("attack"),
            _shrunk_ratio("xgc", mean, CLUB_PRIOR_MATCHES).alias("defence"),
        )
    )
    venue_attack = matches.group_by("was_home", maintain_order=True).agg(
        _shrunk_ratio("xg", mean, VENUE_PRIOR_MATCHES).alias("venue")
    )
    return (
        schedule.join(clubs.select("team", "defence"), on="team", how="left")
        .join(
            clubs.select(
                pl.col("team").alias("opponent"),
                pl.col("attack").alias("opponent_attack"),
                pl.col("defence").alias("opponent_defence"),
            ),
            on="opponent",
            how="left",
        )
        .join(venue_attack, on="was_home", how="left")
        .join(
            venue_attack.select(
                ~pl.col("was_home"), pl.col("venue").alias("opponent_venue")
            ),
            on="was_home",
            how="left",
        )
        .with_columns(
            pl.col(
                "defence",
                "opponent_attack",
                "opponent_defence",
                "venue",
                "opponent_venue",
            ).fill_null(1.0)
        )
        .select(
            *schedule.columns,
            (pl.col("venue") * pl.col("opponent_defence")).alias("attack_factor"),
            (
                mean
                * pl.col("opponent_venue")
                * pl.col("opponent_attack")
                * pl.col("defence")
            ).alias("expected_xgc"),
        )
    )


def _estimate_per_90(metric: str) -> pl.Expr:
    """Shrink a season-to-date per-90 rate towards last season's rate.

    Last season's rate is added as ``PRIOR_WEIGHT_MINUTES`` of extra minutes,
    so it dominates early in the season and fades as this season's minutes
    accumulate. Players without ``PRIOR_MIN_MINUTES`` last season keep their
    season-to-date rate.
    """
    minutes = pl.col(f"_season_{metric}_minutes")
    shrunk = (
        (
            pl.col(f"season_{metric}")
            + pl.col(f"prior_{metric}90") * PRIOR_WEIGHT_MINUTES / 90
        )
        / (minutes + PRIOR_WEIGHT_MINUTES)
        * 90
    )
    return (
        pl.when(pl.col(f"prior_{metric}_minutes") >= PRIOR_MIN_MINUTES)
        .then(shrunk)
        .otherwise(pl.col(f"season_{metric}90"))
    )


def compute_form_table(
    history: pl.DataFrame,
    as_of_gw: int,
    window: int = DEFAULT_WINDOW,
    prior: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Compute each player's recent-window form versus season-to-date form.

    Only games up to and including ``as_of_gw`` are used, so the result is the
    exact view that would have been available at that point in the season. Both
    the window and the season-to-date baseline respect this cut-off, so there
    is no look-ahead. Expected-stat rates exclude minutes outside coverage
    (GW1-15 in 2022-23) or with a missing stat. Minutes and points totals still
    cover the full selected period.

    Args:
        history: Enriched single-season history. Include the ``season`` label
            for historical coverage rules; unlabelled live history is treated
            as fully covered apart from null stats.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        window: Number of gameweeks ending at ``as_of_gw``. Include every
            fixture in that range; do not backfill blanks with older games.
        prior: Output of :func:`prior_season_rates` for the previous season.
            Without it (or without a ``code`` column in ``history``), the
            estimated rates equal the season-to-date rates.

    Returns:
        One row per player with window and season-to-date per-90 expected
        stats, their deltas, actual goal and assist counts and per-90 rates
        with the goals minus xG and assists minus xA over/underperformance
        deltas (totals and per 90), estimated underlying rates, window and
        season minutes per club match since the player joined, projected
        minutes and xGI per club match, the window DefCon hit-rate, and
        ``as_of_gw``.
    """
    # The per-gameweek start flag is absent from older canonical snapshots; when
    # missing, the start rate is reported null rather than a misleading zero.
    has_starts = "starts" in history.columns
    if not has_starts:
        history = history.with_columns(pl.lit(None, dtype=pl.Int64).alias("starts"))

    # DefCon counts only exist from 2025-26; guard so the mean is null elsewhere.
    if "defensive_contribution" not in history.columns:
        history = history.with_columns(
            pl.lit(None, dtype=pl.Int64).alias("defensive_contribution")
        )

    point_in_time = history.filter(pl.col("round") <= as_of_gw)
    # Actual goals and assists let the dashboard compare finishing against the
    # expected stats; older unenriched frames may lack them or carry all-null
    # placeholder columns. Check each column independently on point-in-time
    # rows so future gameweeks cannot flip an all-null prefix to 0s.
    has_goals = (
        "goals_scored" in point_in_time.columns
        and point_in_time["goals_scored"].null_count() < point_in_time.height
    )
    has_assists = (
        "assists" in point_in_time.columns
        and point_in_time["assists"].null_count() < point_in_time.height
    )
    for actual_column in ("goals_scored", "assists"):
        if actual_column not in point_in_time.columns:
            point_in_time = point_in_time.with_columns(
                pl.lit(None, dtype=pl.Int64).alias(actual_column)
            )
    sort_cols = [
        column
        for column in ("element", "round", "kickoff_time", "fixture")
        if column in point_in_time.columns
    ]
    if sort_cols:
        point_in_time = point_in_time.sort(sort_cols)
    recent = point_in_time.filter(pl.col("round") > as_of_gw - window)
    covered = _covered(history)
    has_code = "code" in history.columns
    if prior is None or not has_code or "prior_xgi90" not in prior.columns:
        prior = pl.DataFrame(
            schema={
                "code": pl.Int64,
                **{f"prior_{metric}90": pl.Float64 for metric in PRIOR_METRICS},
                **{f"prior_{metric}_minutes": pl.Int64 for metric in PRIOR_METRICS},
            }
        )

    appeared = pl.col("minutes") > 0
    # Rows whose xG/xA are observed; the goals/assists-versus-expected deltas
    # sum the actual stat over exactly these rows so both sides of the
    # subtraction cover the same matches (relevant in partial expected-stat
    # seasons where early gameweeks have no expected stats).
    xg_observed = covered & pl.col("expected_goals").is_not_null()
    xa_observed = covered & pl.col("expected_assists").is_not_null()
    window_agg = recent.group_by("element", maintain_order=True).agg(
        pl.len().alias("window_games"),
        pl.col("minutes").sum().alias("window_minutes"),
        *_expected_aggregates("window", covered),
        pl.when(pl.lit(has_goals))
        .then(pl.col("goals_scored").sum())
        .otherwise(None)
        .alias("window_goals"),
        pl.when(pl.lit(has_assists))
        .then(pl.col("assists").sum())
        .otherwise(None)
        .alias("window_assists"),
        pl.when(pl.lit(has_goals) & xg_observed.any())
        .then(pl.col("goals_scored").filter(xg_observed).sum())
        .otherwise(None)
        .alias("_window_goals_for_xg"),
        pl.when(pl.lit(has_assists) & xa_observed.any())
        .then(pl.col("assists").filter(xa_observed).sum())
        .otherwise(None)
        .alias("_window_assists_for_xa"),
        pl.col("total_points").sum().alias("window_points"),
        pl.col("starts").sum().alias("window_starts"),
        # Appearances exclude 0-minute games, so a cameo counts but an unused
        # substitute does not.
        appeared.sum().alias("window_appearances"),
        # Scope DefCon hits, eligible appearances and mean count to matches
        # the player actually entered so 0-minute rows do not dilute rates.
        pl.col("defcon_hit").filter(appeared).sum().alias("window_defcon_hits"),
        pl.col("defcon_hit").filter(appeared).count().alias("window_defcon_games"),
        # Mean defensive-contribution count per window appearance - how close
        # the player runs to the threshold, regardless of whether they clear it.
        pl.col("defensive_contribution").filter(appeared).mean().alias("window_defcon"),
    )
    season_agg = point_in_time.group_by("element", maintain_order=True).agg(
        pl.col("minutes").sum().alias("season_minutes"),
        *_expected_aggregates("season", covered),
        pl.when(pl.lit(has_goals))
        .then(pl.col("goals_scored").sum())
        .otherwise(None)
        .alias("season_goals"),
        pl.when(pl.lit(has_assists))
        .then(pl.col("assists").sum())
        .otherwise(None)
        .alias("season_assists"),
        pl.when(pl.lit(has_goals) & xg_observed.any())
        .then(pl.col("goals_scored").filter(xg_observed).sum())
        .otherwise(None)
        .alias("_season_goals_for_xg"),
        pl.when(pl.lit(has_assists) & xa_observed.any())
        .then(pl.col("assists").filter(xa_observed).sum())
        .otherwise(None)
        .alias("_season_assists_for_xa"),
        pl.col("total_points").sum().alias("season_points"),
        pl.len().alias("_season_games"),
        recency_blend_expr(pl.col("minutes")).alias("projected_minutes"),
    )
    # Static metadata plus point-in-time price (the value at the latest game).
    meta = point_in_time.group_by("element", maintain_order=True).agg(
        pl.col("web_name").last(),
        pl.col("position").last(),
        pl.col("team_name").last(),
        (pl.col("value").last() / 10).alias("price"),
        (pl.col("code") if has_code else pl.lit(None, dtype=pl.Int64))
        .last()
        .alias("code"),
    )
    return (
        meta.join(window_agg, on="element", how="left")
        .join(season_agg, on="element")
        .join(prior, on="code", how="left")
        .with_columns(
            # Window aggregates default to 0 for players with no window match,
            # except the actual goal/assist stats: a missing column or no
            # window match means unknown, so they stay null rather than a
            # misleading 0.
            pl.col(
                window_agg.drop(
                    "element",
                    "window_defcon",
                    "window_goals",
                    "window_assists",
                    "_window_goals_for_xg",
                    "_window_assists_for_xa",
                ).columns
            ).fill_null(0)
        )
        .with_columns(
            *(
                _per_90(f"{period}_{metric}", f"_{period}_{metric}_minutes").alias(
                    f"{period}_{metric}90"
                )
                for period in ("window", "season")
                for metric in EXPECTED_STATS
            ),
            *(
                _per_90(f"{period}_{stat}", f"{period}_minutes").alias(
                    f"{period}_{stat}90"
                )
                for period in ("window", "season")
                for stat in ("goals", "assists")
            ),
        )
        .with_columns(
            (pl.col("window_xg90") - pl.col("season_xg90")).alias("delta_xg90"),
            (pl.col("window_xa90") - pl.col("season_xa90")).alias("delta_xa90"),
            (pl.col("window_xgi90") - pl.col("season_xgi90")).alias("delta_xgi90"),
            # Finishing over/underperformance: actual goals or assists minus
            # the expected stat summed over the same observed rows (totals and
            # per-90 rates over the observed minutes). Null when no expected
            # stats (or zero observed minutes for per-90) were recorded.
            (pl.col("_window_goals_for_xg") - pl.col("window_xg")).alias(
                "window_goals_minus_xg"
            ),
            (pl.col("_season_goals_for_xg") - pl.col("season_xg")).alias(
                "season_goals_minus_xg"
            ),
            (pl.col("_window_assists_for_xa") - pl.col("window_xa")).alias(
                "window_assists_minus_xa"
            ),
            (pl.col("_season_assists_for_xa") - pl.col("season_xa")).alias(
                "season_assists_minus_xa"
            ),
            (
                _per_90("_window_goals_for_xg", "_window_xg_minutes")
                - pl.col("window_xg90")
            ).alias("window_goals_minus_xg90"),
            (
                _per_90("_season_goals_for_xg", "_season_xg_minutes")
                - pl.col("season_xg90")
            ).alias("season_goals_minus_xg90"),
            (
                _per_90("_window_assists_for_xa", "_window_xa_minutes")
                - pl.col("window_xa90")
            ).alias("window_assists_minus_xa90"),
            (
                _per_90("_season_assists_for_xa", "_season_xa_minutes")
                - pl.col("season_xa90")
            ).alias("season_assists_minus_xa90"),
            pl.when(pl.col("window_defcon_games") > 0)
            .then(pl.col("window_defcon_hits") / pl.col("window_defcon_games"))
            .otherwise(None)
            .alias("window_defcon_hit_rate"),
            # Value efficiency, point-in-time on the window's closing price.
            pl.when(pl.col("price") > 0)
            .then(pl.col("window_xg90") / pl.col("price"))
            .otherwise(None)
            .alias("window_xg90_per_million"),
            pl.when(pl.col("price") > 0)
            .then(pl.col("window_xa90") / pl.col("price"))
            .otherwise(None)
            .alias("window_xa90_per_million"),
            pl.when(pl.col("price") > 0)
            .then(pl.col("window_xgi90") / pl.col("price"))
            .otherwise(None)
            .alias("window_xgi90_per_million"),
            pl.when(pl.col("price") > 0)
            .then(pl.col("season_points") / pl.col("price"))
            .otherwise(None)
            .alias("season_points_per_million"),
            # Window start rate as a point-in-time rotation signal.
            pl.when(pl.lit(has_starts) & (pl.col("window_games") > 0))
            .then(pl.col("window_starts") / pl.col("window_games"))
            .otherwise(None)
            .alias("window_start_rate"),
            # Average minutes per appearance, point-in-time (0-minute games
            # excluded from the denominator).
            pl.when(pl.col("window_appearances") > 0)
            .then(pl.col("window_minutes") / pl.col("window_appearances"))
            .otherwise(None)
            .alias("window_mins_per_appearance"),
            pl.lit(as_of_gw).alias("as_of_gw"),
            *(
                _estimate_per_90(metric).alias(f"est_{metric}90")
                for metric in PRIOR_METRICS
            ),
            # History holds one row per club match from when a player joins the
            # game, including unused appearances. Dividing by rows therefore
            # counts both double-gameweek fixtures, skips blanks, and averages
            # a mid-season signing over their own matches only.
            (pl.col("season_minutes") / pl.col("_season_games")).alias("season_mpg"),
        )
        .with_columns(
            # A window made up entirely of blanks says nothing about playing
            # time, so fall back to the season rate rather than zero.
            pl.when(pl.col("window_games") > 0)
            .then(pl.col("window_minutes") / pl.col("window_games"))
            .otherwise(pl.col("season_mpg"))
            .alias("window_mpg"),
        )
        .with_columns(
            # Expected xGI per club match: underlying rate times expected
            # minutes.
            (pl.col("est_xgi90") * pl.col("projected_minutes") / 90).alias(
                "projected_xgi"
            )
        )
        .drop(
            "code",
            "_season_games",
            "_window_goals_for_xg",
            "_window_assists_for_xa",
            "_season_goals_for_xg",
            "_season_assists_for_xa",
            *(f"prior_{metric}90" for metric in PRIOR_METRICS),
            *(f"prior_{metric}_minutes" for metric in PRIOR_METRICS),
            *(
                f"_{period}_{metric}_minutes"
                for period in ("window", "season")
                for metric in EXPECTED_STATS
            ),
        )
    )


def flag_players(
    form_table: pl.DataFrame,
    min_window_minutes: int = 0,
    min_delta_xgi90: float | None = None,
    position: str | None = None,
    top_k: int | None = None,
) -> pl.DataFrame:
    """Filter and rank a form table to the players worth a look.

    Args:
        form_table: Output of :func:`compute_form_table`.
        min_window_minutes: Minimum minutes in the window to qualify, to drop
            small-sample noise.
        min_delta_xgi90: Optional minimum xGI90 swing over the season
            baseline. Off by default, because the swing does not persist; when
            set, players with a null delta (no window minutes) are dropped.
        position: Optional position filter ('GK', 'DEF', 'MID', 'FWD').
        top_k: Optional cap on the number of players returned.

    Returns:
        The qualifying players sorted by ``projected_xgi`` descending, because
        backtests found it ranks future xGI best while the delta does not
        persist.
    """
    flagged = form_table.filter(pl.col("window_minutes") >= min_window_minutes)
    if min_delta_xgi90 is not None:
        flagged = flagged.filter(pl.col("delta_xgi90") >= min_delta_xgi90)
    if position is not None:
        flagged = flagged.filter(pl.col("position") == position)
    # Break ties on the estimated rate, then element, so equal projections
    # still rank deterministically.
    flagged = flagged.sort(
        "projected_xgi",
        "est_xgi90",
        "element",
        descending=[True, True, False],
        nulls_last=True,
    )
    if top_k is not None:
        flagged = flagged.head(top_k)
    return flagged


def flag_defcon(
    form_table: pl.DataFrame,
    min_window_minutes: int = 0,
    min_hit_rate: float = 0.0,
    position: str | None = None,
    top_k: int | None = None,
) -> pl.DataFrame:
    """Filter and rank players by recent DefCon hit-rate.

    Args:
        form_table: Output of :func:`compute_form_table`.
        min_window_minutes: Minimum minutes in the window to qualify.
        min_hit_rate: Minimum window DefCon hit-rate; this also drops ineligible
            positions (GK and managers), whose hit-rate is null.
        position: Optional position filter ('DEF', 'MID', 'FWD').
        top_k: Optional cap on the number of players returned.

    Returns:
        The qualifying players sorted by ``window_defcon_hit_rate`` descending.
    """
    flagged = form_table.filter(
        pl.col("window_minutes") >= min_window_minutes,
        pl.col("window_defcon_hit_rate") >= min_hit_rate,
    )
    if position is not None:
        flagged = flagged.filter(pl.col("position") == position)
    flagged = flagged.sort(
        "window_defcon_hit_rate",
        "window_defcon",
        "element",
        descending=[True, True, False],
        nulls_last=True,
    )
    if top_k is not None:
        flagged = flagged.head(top_k)
    return flagged


def backtest_flags(
    history: pl.DataFrame,
    window: int = DEFAULT_WINDOW,
    gw_range: range | None = None,
    *,
    prior: pl.DataFrame | None = None,
    min_window_minutes: int = 0,
    min_delta_xgi90: float | None = None,
    position: str | None = None,
    top_k: int | None = None,
) -> pl.DataFrame:
    """Replay the flagging logic point-in-time across a range of gameweeks.

    For each gameweek the form table is built from only the data available then
    and :func:`flag_players` is applied, so the result shows exactly which
    players would have been flagged after each gameweek.

    Args:
        history: Enriched per-gameweek history.
        window: Form-window size passed to :func:`compute_form_table`.
        gw_range: Gameweeks to evaluate; defaults to ``window`` through the last
            gameweek present in the data.
        prior: Forwarded to :func:`compute_form_table`, so the replay ranks
            on the same estimated rates as the live view.
        min_window_minutes: Forwarded to :func:`flag_players`.
        min_delta_xgi90: Forwarded to :func:`flag_players`.
        position: Forwarded to :func:`flag_players`.
        top_k: Forwarded to :func:`flag_players`.

    Returns:
        The flagged players across all evaluated gameweeks, tagged with
        ``as_of_gw``.
    """
    if gw_range is None:
        max_round = cast(int, history["round"].max())
        gw_range = range(window, max_round + 1)
    frames = [
        flag_players(
            compute_form_table(history, as_of_gw, window, prior),
            min_window_minutes=min_window_minutes,
            min_delta_xgi90=min_delta_xgi90,
            position=position,
            top_k=top_k,
        )
        for as_of_gw in gw_range
    ]
    return pl.concat(frames, how="vertical") if frames else pl.DataFrame()


def evaluate_flags(history: pl.DataFrame, flags: pl.DataFrame) -> pl.DataFrame:
    """Attach each flagged player's points in the following gameweek.

    This is the backtest's outcome step and is deliberately separate from the
    point-in-time flagging - it is the only place future data is used, and only
    to score how the flags performed.

    Args:
        history: Complete, finalised single-season history, including unused
            players. Treat gameweeks present in it as completed; do not pass
            provisional or player-filtered history.
        flags: Output of :func:`backtest_flags` (must include ``as_of_gw``).

    Returns:
        The flags with a ``next_gw_points`` column for gameweek ``as_of_gw + 1``
        summed across double-gameweek fixtures. A missing player row in a
        completed gameweek counts as zero points. Entirely absent gameweeks
        and recorded results with missing points remain null, not zero.
    """
    next_points = history.group_by("element", "round").agg(
        pl.when(pl.col("total_points").count() == pl.len())
        .then(pl.col("total_points").sum())
        .otherwise(None)
        .alias("next_gw_points"),
        pl.lit(True).alias("_has_outcome"),
    )
    completed_rounds = history["round"].drop_nulls().unique()
    return (
        flags.with_columns((pl.col("as_of_gw") + 1).alias("_next_gw"))
        .join(
            next_points,
            left_on=["element", "_next_gw"],
            right_on=["element", "round"],
            how="left",
        )
        .with_columns(
            pl.when(
                pl.col("_has_outcome").is_null()
                & pl.col("_next_gw").is_in(completed_rounds.implode())
            )
            .then(0)
            .otherwise(pl.col("next_gw_points"))
            .alias("next_gw_points")
        )
        .drop("_next_gw", "_has_outcome")
    )


def backtest_form_signals(
    history: pl.DataFrame,
    prior: pl.DataFrame | None = None,
    window: int = DEFAULT_WINDOW,
    horizon: int = DEFAULT_VALIDATION_HORIZON,
) -> pl.DataFrame:
    """Replay the form table point-in-time and attach each player's next games.

    Each as-of gameweek after the first ``window`` with a complete ``horizon``
    of later results is scored. Until then the window covers the whole season,
    so the window rate repeats the season rate and every delta is zero.
    Outfield players with ``VALIDATION_MIN_SEASON_MINUTES`` season minutes are
    kept; future outcomes are the only use of later data. Players without any
    later rows count as playing zero minutes, unless their club has no matches
    in the horizon either.

    Args:
        history: Complete, finalised single-season history.
        prior: Output of :func:`prior_season_rates` for the previous season.
        window: Form-window size passed to :func:`compute_form_table`.
        horizon: Number of later gameweeks to score.

    Returns:
        One row per player per scored as-of gameweek with the ranking signals,
        past and future minutes per club match, and next-``horizon`` xGI and
        points. ``future_mpg`` is null when the player's club blanks for the
        whole horizon, because there is no match to score.
    """
    if history.is_empty():
        return pl.DataFrame()
    max_round = cast(int | None, history["round"].max())
    if max_round is None:
        return pl.DataFrame()
    as_of_gws = list(range(window + 1, max_round - horizon + 1))
    if not as_of_gws:
        return pl.DataFrame()

    sort_cols = [
        col
        for col in ("element", "round", "kickoff_time", "fixture")
        if col in history.columns
    ]
    ordered = (
        history.filter(pl.col("round").is_not_null())
        .with_columns(
            pl.col("element").cast(pl.Int64),
            pl.col("round").cast(pl.Int64),
        )
        .sort(sort_cols)
    )

    xgi_avail = _covered(ordered) & pl.col("expected_goal_involvements").is_not_null()
    has_code = "code" in ordered.columns
    mins_f = pl.col("minutes").cast(pl.Float64)
    mins_nn = mins_f.is_not_null().cast(pl.Int64).cum_sum().over("element")
    cum_mins_mean = (
        pl.when(mins_nn > 0)
        .then(mins_f.fill_null(0.0).cum_sum().over("element") / mins_nn)
        .otherwise(None)
    )
    proj_mins = (
        PROJECTED_MINUTES_LAST_WEIGHT * mins_f
        + PROJECTED_MINUTES_EWMA_WEIGHT
        * mins_f.ewm_mean(
            alpha=PROJECTED_MINUTES_EWMA_ALPHA,
            adjust=False,
        ).over("element")
        + PROJECTED_MINUTES_SEASON_WEIGHT * cum_mins_mean
    )

    per_round = (
        ordered.with_columns(
            pl.col("minutes")
            .cast(pl.Int64)
            .fill_null(0)
            .cum_sum()
            .over("element")
            .alias("_cum_minutes"),
            pl.int_range(1, pl.len() + 1)
            .cast(pl.Int64)
            .over("element")
            .alias("_cum_games"),
            mins_nn.alias("_cum_mins_nn"),
            pl.when(xgi_avail)
            .then(pl.col("expected_goal_involvements").cast(pl.Float64))
            .otherwise(0.0)
            .alias("_row_xgi"),
            pl.when(xgi_avail)
            .then(pl.col("minutes").cast(pl.Int64).fill_null(0))
            .otherwise(0)
            .cum_sum()
            .over("element")
            .alias("_cum_xgi_minutes"),
            xgi_avail.cast(pl.Int64).cum_sum().over("element").alias("_cum_xgi_rows"),
            pl.col("total_points")
            .cast(pl.Int64)
            .fill_null(0)
            .cum_sum()
            .over("element")
            .alias("_cum_points"),
            proj_mins.alias("projected_minutes"),
        )
        .with_columns(
            pl.col("_row_xgi").cum_sum().over("element").alias("_cum_xgi"),
        )
        .group_by("element", "round", maintain_order=True)
        .agg(
            pl.col("position").cast(pl.String).last(),
            pl.col("team_name").cast(pl.String).last(),
            (
                pl.col("code").cast(pl.Int64).last()
                if has_code
                else pl.lit(None, dtype=pl.Int64)
            ).alias("code"),
            pl.col("_cum_minutes").last(),
            pl.col("_cum_games").last(),
            pl.col("_cum_mins_nn").last(),
            pl.col("_cum_xgi").last(),
            pl.col("_cum_xgi_minutes").last(),
            pl.col("_cum_xgi_rows").last(),
            pl.col("_cum_points").last(),
            pl.col("projected_minutes").last(),
        )
        .sort("round", "element")
    )

    elements = per_round.select("element").unique().sort("element")
    grid = (
        pl.DataFrame({"as_of_gw": as_of_gws}, schema={"as_of_gw": pl.Int64})
        .join(elements, how="cross")
        .sort("as_of_gw", "element")
    )

    # Point-in-time state at as_of_gw (reads strictly round <= as_of_gw).
    panel = (
        grid.join_asof(
            per_round,
            left_on="as_of_gw",
            right_on="round",
            by="element",
            strategy="backward",
            check_sortedness=False,
        )
        .filter(
            pl.col("round").is_not_null(),
            pl.col("position") != "GK",
            pl.col("_cum_minutes") >= VALIDATION_MIN_SEASON_MINUTES,
            pl.col("_cum_xgi_minutes") > 0,
        )
        .drop("round")
    )
    if panel.is_empty():
        return pl.DataFrame(schema=_BACKTEST_FORM_SCHEMA)

    # Exact integer cumulative lookup for trailing window and forward horizon.
    cum_lookup = per_round.select(
        "element",
        "round",
        "_cum_minutes",
        "_cum_games",
        "_cum_mins_nn",
        "_cum_xgi_minutes",
        "_cum_xgi_rows",
        "_cum_points",
    )

    # Sum covered per-row float xGI over each trailing window and forward
    # horizon without prefix-sum subtraction or per-round pre-grouping,
    # preserving exact chronological row order inside every (as_of_gw, element)
    # group so Spearman ties stay deterministic across Polars thread counts.
    min_as_of_gw = as_of_gws[0]
    max_as_of_gw = as_of_gws[-1]
    xgi_rows = ordered.filter(xgi_avail).select(
        "element",
        "round",
        pl.col("expected_goal_involvements").cast(pl.Float64).alias("_row_xgi"),
    )
    win_slices = [
        xgi_rows.select(
            (pl.col("round") + lag).alias("as_of_gw"),
            "element",
            "_row_xgi",
        ).filter(pl.col("as_of_gw").is_between(min_as_of_gw, max_as_of_gw))
        for lag in range(window - 1, -1, -1)
    ]
    win_xgi = (
        pl.concat(win_slices, how="vertical")
        .group_by("as_of_gw", "element", maintain_order=True)
        .agg(pl.col("_row_xgi").sum().alias("_window_xgi"))
        if win_slices
        else pl.DataFrame(
            schema={
                "as_of_gw": pl.Int64,
                "element": pl.Int64,
                "_window_xgi": pl.Float64,
            }
        )
    )
    fut_slices = [
        xgi_rows.select(
            (pl.col("round") - lead).alias("as_of_gw"),
            "element",
            "_row_xgi",
        ).filter(pl.col("as_of_gw").is_between(min_as_of_gw, max_as_of_gw))
        for lead in range(1, horizon + 1)
    ]
    fut_xgi = (
        pl.concat(fut_slices, how="vertical")
        .group_by("as_of_gw", "element", maintain_order=True)
        .agg(pl.col("_row_xgi").sum().alias("future_xgi"))
        if fut_slices
        else pl.DataFrame(
            schema={
                "as_of_gw": pl.Int64,
                "element": pl.Int64,
                "future_xgi": pl.Float64,
            }
        )
    )

    panel = (
        panel.with_columns(
            (pl.col("as_of_gw") - window).alias("_win_start"),
            (pl.col("as_of_gw") + horizon).alias("_fut_end"),
        )
        .sort("_win_start", "element")
        .join_asof(
            cum_lookup.select(
                "element",
                "round",
                pl.col("_cum_minutes").alias("_win_prev_minutes"),
                pl.col("_cum_games").alias("_win_prev_games"),
                pl.col("_cum_xgi_minutes").alias("_win_prev_xgi_minutes"),
                pl.col("_cum_xgi_rows").alias("_win_prev_xgi_rows"),
            ),
            left_on="_win_start",
            right_on="round",
            by="element",
            strategy="backward",
            check_sortedness=False,
        )
        .drop("round")
        .sort("_fut_end", "element")
        .join_asof(
            cum_lookup.select(
                "element",
                "round",
                pl.col("_cum_minutes").alias("_fut_end_minutes"),
                pl.col("_cum_mins_nn").alias("_fut_end_mins_nn"),
                pl.col("_cum_xgi_minutes").alias("_fut_end_xgi_minutes"),
                pl.col("_cum_points").alias("_fut_end_points"),
            ),
            left_on="_fut_end",
            right_on="round",
            by="element",
            strategy="backward",
            check_sortedness=False,
        )
        .drop("round")
        .join(win_xgi, on=["as_of_gw", "element"], how="left")
        .join(fut_xgi, on=["as_of_gw", "element"], how="left")
    )

    # Identify which clubs played at least once in (as_of_gw, as_of_gw + horizon]
    # so missing player rows distinguish dropped players (0.0) from blanks (null).
    club_rounds: dict[str, set[int]] = {}
    for team_name, rnd in ordered.select("team_name", "round").unique().iter_rows():
        if team_name is not None and rnd is not None:
            club_rounds.setdefault(str(team_name), set()).add(int(rnd))
    played_gw: list[int] = []
    played_team: list[str] = []
    for gw in as_of_gws:
        horizon_range = range(gw + 1, gw + horizon + 1)
        for team_name, rounds in club_rounds.items():
            if any(r in rounds for r in horizon_range):
                played_gw.append(gw)
                played_team.append(team_name)
    club_played_frame = pl.DataFrame(
        {
            "as_of_gw": played_gw,
            "team_name": played_team,
            "_club_played": [True] * len(played_gw),
        },
        schema={
            "as_of_gw": pl.Int64,
            "team_name": pl.String,
            "_club_played": pl.Boolean,
        },
    )

    prior_schema = {
        "code": pl.Int64,
        "prior_xgi90": pl.Float64,
        "prior_xgi_minutes": pl.Int64,
    }
    if prior is None or not has_code or "prior_xgi90" not in prior.columns:
        prior_frame = pl.DataFrame(schema=prior_schema)
    else:
        prior_frame = prior.select(
            pl.col("code").cast(pl.Int64),
            pl.col("prior_xgi90").cast(pl.Float64),
            pl.col("prior_xgi_minutes").cast(pl.Int64),
        )

    panel = (
        panel.join(club_played_frame, on=["as_of_gw", "team_name"], how="left")
        .join(prior_frame, on="code", how="left")
        .with_columns(
            (pl.col("_cum_minutes") - pl.col("_win_prev_minutes").fill_null(0)).alias(
                "window_minutes"
            ),
            (pl.col("_cum_games") - pl.col("_win_prev_games").fill_null(0)).alias(
                "_window_games"
            ),
            pl.when(pl.col("_win_prev_xgi_rows").fill_null(0) == 0)
            .then(pl.col("_cum_xgi"))
            .otherwise(pl.col("_window_xgi").fill_null(0.0))
            .alias("_window_xgi"),
            (
                pl.col("_cum_xgi_minutes")
                - pl.col("_win_prev_xgi_minutes").fill_null(0)
            ).alias("_window_xgi_minutes"),
            (pl.col("_cum_xgi") / pl.col("_cum_xgi_minutes") * 90).alias(
                "season_xgi90"
            ),
            (pl.col("_cum_minutes") / pl.col("_cum_games")).alias("season_mpg"),
            pl.col("future_xgi").fill_null(0.0).cast(pl.Float64),
            (pl.col("_fut_end_xgi_minutes") - pl.col("_cum_xgi_minutes"))
            .cast(pl.Float64)
            .alias("future_xgi_minutes"),
            (pl.col("_fut_end_minutes") - pl.col("_cum_minutes")).alias(
                "_future_minutes"
            ),
            (pl.col("_fut_end_mins_nn") - pl.col("_cum_mins_nn")).alias(
                "_future_mins_nn"
            ),
            (pl.col("_fut_end_points") - pl.col("_cum_points")).alias("future_points"),
            pl.col("_club_played").fill_null(False),
        )
        .with_columns(
            _per_90("_window_xgi", "_window_xgi_minutes").alias("window_xgi90"),
            pl.when(pl.col("prior_xgi_minutes") >= PRIOR_MIN_MINUTES)
            .then(
                (pl.col("_cum_xgi") + pl.col("prior_xgi90") * PRIOR_WEIGHT_MINUTES / 90)
                / (pl.col("_cum_xgi_minutes") + PRIOR_WEIGHT_MINUTES)
                * 90
            )
            .otherwise(pl.col("season_xgi90"))
            .alias("est_xgi90"),
            pl.when(pl.col("_window_games") > 0)
            .then(pl.col("window_minutes") / pl.col("_window_games"))
            .otherwise(pl.col("season_mpg"))
            .alias("window_mpg"),
            pl.when(pl.col("_future_mins_nn") > 0)
            .then(pl.col("_future_minutes") / pl.col("_future_mins_nn"))
            .when(pl.col("_club_played"))
            .then(0.0)
            .otherwise(None)
            .alias("future_mpg"),
        )
        .with_columns(
            (pl.col("window_xgi90") - pl.col("season_xgi90")).alias("delta_xgi90"),
            (pl.col("est_xgi90") * pl.col("projected_minutes") / 90).alias(
                "projected_xgi"
            ),
            (pl.col("est_xgi90") * pl.col("season_mpg") / 90).alias(
                "projected_xgi_season_minutes"
            ),
        )
        .select(
            pl.col("as_of_gw").cast(pl.Int32),
            "element",
            *VALIDATION_SIGNALS,
            "window_minutes",
            "projected_minutes",
            "window_mpg",
            "season_mpg",
            "future_xgi",
            "future_xgi_minutes",
            "future_mpg",
            "future_points",
        )
        .sort("as_of_gw", "element")
    )
    return panel


def _slate_slope(
    scored: pl.DataFrame,
    change: pl.Expr,
    swing: pl.Expr,
    weight: pl.Expr,
    block_size: int = VALIDATION_BOOTSTRAP_BLOCK_SIZE,
) -> tuple[float | None, float | None, float | None]:
    """Estimate how much of a recent swing persists, with a bootstrap CI.

    The slope is the weighted no-intercept regression of the realised change
    (future minus baseline) on the recent swing (window minus baseline): 1
    means the swing fully persists, 0 means players revert to their baseline.
    Intervals use a moving-block bootstrap over contiguous blocks of sorted
    as-of gameweeks so overlapping multi-gameweek outcomes remain grouped
    rather than being treated as independent slates.

    Args:
        scored: Backtest frame containing an ``as_of_gw`` column.
        change: Expression for the realised future-minus-baseline change.
        swing: Expression for the recent window-minus-baseline swing.
        weight: Non-negative observation weight expression.
        block_size: Number of contiguous sorted slates per bootstrap block.
            Clamped to ``len(pairs) // 2`` on short backtests so at least two
            disjoint blocks exist.

    Returns:
        ``(slope, low, high)`` where ``low`` and ``high`` are the 95%
        moving-block bootstrap bounds, or ``None`` when fewer than two slates
        carry a non-zero swing.

    Raises:
        ValueError: If ``block_size`` is less than 1.
    """
    if block_size < 1:
        raise ValueError("block_size must be at least 1")
    sort_cols = ["as_of_gw", "element"] if "element" in scored.columns else ["as_of_gw"]
    sums = (
        scored.sort(sort_cols)
        .group_by("as_of_gw", maintain_order=True)
        .agg(
            (weight * swing * change).sum().alias("num"),
            (weight * swing**2).sum().alias("den"),
        )
    )
    # A slate without any swing carries no information about persistence, and
    # counting it would let a single real slate pass for a bootstrap interval.
    pairs = [
        (num, den)
        for num, den in zip(sums["num"].to_list(), sums["den"].to_list(), strict=True)
        if den > 0
    ]
    if not pairs:
        return None, None, None
    slope = sum(num for num, _ in pairs) / sum(den for _, den in pairs)
    n_slates = len(pairs)
    if n_slates < 2:
        return slope, None, None
    # Cap the block length at half the sample so at least two disjoint blocks
    # exist; larger blocks force interior slates into every draw and collapse
    # the interval on short backtests.
    effective_block = min(block_size, n_slates // 2)
    blocks = [
        pairs[start : start + effective_block]
        for start in range(n_slates - effective_block + 1)
    ]
    n_blocks = math.ceil(n_slates / effective_block)
    rng = random.Random(0)
    samples: list[float] = []
    for _ in range(VALIDATION_BOOTSTRAP_REPS):
        draw: list[tuple[float, float]] = []
        for _ in range(n_blocks):
            draw.extend(rng.choice(blocks))
        draw = draw[:n_slates]
        draw_den = sum(pair[1] for pair in draw)
        if draw_den > 0:
            samples.append(sum(pair[0] for pair in draw) / draw_den)
    if not samples:
        return slope, None, None
    samples.sort()
    low = samples[int(0.025 * len(samples))]
    high = samples[int(0.975 * len(samples)) - 1]
    return slope, low, high


def summarise_form_validation(
    scored: pl.DataFrame,
    top_k: int = VALIDATION_TOP_K,
    block_size: int = VALIDATION_BOOTSTRAP_BLOCK_SIZE,
    horizon: int = DEFAULT_VALIDATION_HORIZON,
) -> dict:
    """Score each ranking signal and the persistence of recent swings.

    Args:
        scored: Output of :func:`backtest_form_signals`.
        top_k: Players picked per as-of gameweek by each signal.
        block_size: Moving-block bootstrap length passed to
            :func:`_slate_slope` (defaults to
            ``VALIDATION_BOOTSTRAP_BLOCK_SIZE``).
        horizon: Later gameweeks scored by the backtest, which sets the later
            minutes a player needs to count towards xGI persistence.

    Returns:
        A summary with the number of predictions and gameweeks, the share of
        the recent xGI90 swing and of the recent minutes swing that persists,
        the mean absolute error of each ``MINUTES_FORECASTS`` entry against
        next-horizon minutes per club match, and, per signal, the mean
        per-gameweek Spearman correlation with next-horizon xGI plus the
        next-horizon xGI and points of its top ``top_k`` picks. Every signal is
        scored on the same players: those with a value for all of them, which
        the prediction and gameweek counts describe. Minutes persistence and
        forecasts keep every scored player whose club plays in the horizon,
        because dropping out of the side is itself a minutes change.

    Raises:
        ValueError: If ``block_size`` is less than 1.
    """
    if block_size < 1:
        raise ValueError("block_size must be at least 1")
    empty = {
        "n_predictions": 0,
        "n_gameweeks": 0,
        "swing_persistence": None,
        "swing_persistence_low": None,
        "swing_persistence_high": None,
        "minutes_persistence": None,
        "minutes_forecast": [],
        "signals": [],
    }
    if scored.is_empty():
        return empty

    # Per-90 persistence needs enough minutes on both sides to be a rate.
    rates = scored.filter(
        pl.col("window_minutes") >= VALIDATION_MIN_WINDOW_MINUTES,
        pl.col("future_xgi_minutes")
        >= min(
            VALIDATION_MIN_FUTURE_MINUTES,
            VALIDATION_MIN_FUTURE_MINUTES_PER_GW * horizon,
        ),
        pl.col("delta_xgi90").is_not_null(),
    )
    swing, low, high = _slate_slope(
        rates,
        change=pl.col("future_xgi") / pl.col("future_xgi_minutes") * 90
        - pl.col("season_xgi90"),
        swing=pl.col("delta_xgi90"),
        weight=pl.col("future_xgi_minutes"),
        block_size=block_size,
    )
    # Drop null outcomes so they do not count in the slope's denominator only.
    minutes, _, _ = _slate_slope(
        scored.drop_nulls("future_mpg"),
        change=pl.col("future_mpg") - pl.col("season_mpg"),
        swing=pl.col("window_mpg") - pl.col("season_mpg"),
        weight=pl.lit(1.0),
        block_size=block_size,
    )

    scored_ordered = (
        scored.sort("as_of_gw", "element")
        if {"as_of_gw", "element"}.issubset(scored.columns)
        else scored
    )
    minutes_forecast = [
        {
            "forecast": forecast,
            "mean_absolute_error": scored_ordered.select(
                (pl.col(forecast) - pl.col("future_mpg")).abs().mean()
            ).item(),
        }
        for forecast in MINUTES_FORECASTS
    ]

    # Window and delta are null without window minutes; dropping those players
    # from every signal keeps the comparison on one population.
    ranked = scored_ordered.drop_nulls(list(VALIDATION_SIGNALS))
    signals = []
    for signal in VALIDATION_SIGNALS:
        correlations = (
            ranked.group_by("as_of_gw", maintain_order=True)
            .agg(pl.corr(signal, "future_xgi", method="spearman").alias("rho"))
            .filter(pl.col("rho").is_not_nan())
        )
        # Break ties on element so the picks do not depend on row order.
        top = (
            ranked.sort("as_of_gw", signal, "element", descending=[False, True, False])
            .group_by("as_of_gw", maintain_order=True)
            .head(top_k)
        )
        signals.append(
            {
                "signal": signal,
                "mean_rank_correlation": correlations["rho"].rechunk().mean(),
                "top_future_xgi": top["future_xgi"].mean(),
                "top_future_points": top["future_points"].mean(),
            }
        )
    return {
        "n_predictions": ranked.height,
        "n_gameweeks": ranked["as_of_gw"].n_unique(),
        "swing_persistence": swing,
        "swing_persistence_low": low,
        "swing_persistence_high": high,
        "minutes_persistence": minutes,
        "minutes_forecast": minutes_forecast,
        "signals": signals,
    }
