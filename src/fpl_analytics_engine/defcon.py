"""Estimate point-in-time DefCon threshold-hit probabilities (empirical Bayes).

Each player's underlying hit rate is modelled as a Beta-Binomial: a Beta prior
per position, updated by their eligible appearances. The posterior mean shrinks
small-sample players toward the position rate and lets established players
approach their own rate, which is more stable than a raw recent hit-rate.

By default the prior's mean and concentration are estimated from the data per
position (empirical Bayes, method of moments) - the concentration follows the
between-player spread in hit rates, so positions where players differ a lot get
weaker shrinkage. A fixed fallback strength is used when the point-in-time
sample is too small to estimate the spread. Everything is point-in-time - only
games up to and including ``as_of_gw`` inform either the prior or the player.
"""

import math
from typing import cast

import polars as pl

# Fallback prior strength (pseudo-count, in games) used when empirical Bayes is
# disabled or the point-in-time sample is too small to estimate the spread. The
# value barely matters on a single season - Brier/ECE are flat across ~4.5-7.
DEFAULT_PRIOR_STRENGTH = 5.0
# Concentration is clamped to this range to avoid degenerate priors.
MIN_CONCENTRATION = 1.0
MAX_CONCENTRATION = 100.0
DEFAULT_COUNT_CALIBRATION_BINS = 10
# Pseudo-predictions used when mapping the raw count probability to observed
# hit rates from prior as-of predictions. Higher values keep more of the count
# model's sharpness; lower values trust the empirical bucket rate faster.
DEFAULT_COUNT_CALIBRATION_PRIOR_STRENGTH = 50.0
# Cross-season player prior settings for the Gamma-Poisson count model.
# Require at least three prior-season appearances and cap their weight at ten
# games so early-season estimates shrink toward stable player rates and fade
# as current-season games accumulate.
PRIOR_MIN_GAMES = 3
PRIOR_MAX_WEIGHT_GAMES = 10.0
# League-average appearances added to each position's home and away samples
# when fitting venue multipliers, so early-season splits stay close to 1.0.
VENUE_PRIOR_APPEARANCES = 300.0

_PRIOR_DEFCON_SCHEMA: dict[str, type[pl.DataType]] = {
    "code": pl.Int64,
    "prior_count": pl.Float64,
    "prior_hits": pl.UInt32,
    "prior_games": pl.UInt32,
    "prior_threshold": pl.Int64,
}


def _eligible_minutes(min_minutes: int) -> pl.Expr:
    """Return a filter expression requiring positive minutes and threshold.

    Enforce ``minutes > 0`` separately from ``min_minutes`` so passing
    ``min_minutes=0`` includes any positive-minute appearance without counting
    zero-minute unused substitutes or unavailable players as appearances.
    """
    return (pl.col("minutes") > 0) & (pl.col("minutes") >= min_minutes)


def prior_season_defcon(history: pl.DataFrame, min_minutes: int = 1) -> pl.DataFrame:
    """Summarise a completed season into per-player DefCon count totals.

    Args:
        history: Enriched history for the previous season, carrying the stable
            cross-season player ``code``.
        min_minutes: Minimum minutes for a game to count as an eligible
            appearance; appearances always require positive minutes.

    Returns:
        One row per ``code`` with ``prior_count`` (sum of
        ``defensive_contribution``), ``prior_hits`` (sum of ``defcon_hit``),
        ``prior_games`` (eligible appearance count), and ``prior_threshold``
        (the player's DefCon rule threshold, or null when absent). Returns a
        typed empty table when ``history`` is empty, lacks required columns,
        or has no eligible DefCon rows.
    """
    required = {"code", "minutes", "defcon_hit", "defensive_contribution"}
    if history.is_empty() or not required.issubset(history.columns):
        return pl.DataFrame(schema=_PRIOR_DEFCON_SCHEMA)

    eligible = history.filter(
        _eligible_minutes(min_minutes)
        & pl.col("defcon_hit").is_not_null()
        & pl.col("defensive_contribution").is_not_null()
        & pl.col("code").is_not_null()
    )
    if eligible.is_empty():
        return pl.DataFrame(schema=_PRIOR_DEFCON_SCHEMA)

    sort_cols = [
        column
        for column in ("code", "round", "kickoff_time", "fixture")
        if column in eligible.columns
    ]
    if sort_cols:
        eligible = eligible.sort(sort_cols)

    if "defcon_threshold" in eligible.columns:
        threshold_expr = (
            pl.col("defcon_threshold").sort_by("round").last()
            if "round" in eligible.columns
            else pl.col("defcon_threshold").last()
        ).cast(pl.Int64)
    else:
        threshold_expr = pl.lit(None, dtype=pl.Int64)

    return (
        eligible.group_by(pl.col("code").cast(pl.Int64), maintain_order=True)
        .agg(
            pl.col("defensive_contribution")
            .sum()
            .cast(pl.Float64)
            .alias("prior_count"),
            pl.col("defcon_hit").sum().cast(pl.UInt32).alias("prior_hits"),
            pl.len().cast(pl.UInt32).alias("prior_games"),
            threshold_expr.alias("prior_threshold"),
        )
        .select("code", "prior_count", "prior_hits", "prior_games", "prior_threshold")
    )


def _venue_col(history: pl.DataFrame) -> pl.Expr:
    """Select the home flag, falling back to nulls when it is not archived."""
    if "was_home" in history.columns:
        return pl.col("was_home").cast(pl.Boolean)
    return pl.lit(None, dtype=pl.Boolean).alias("was_home")


def venue_multipliers(
    history: pl.DataFrame, as_of_gw: int, min_minutes: int = 1
) -> pl.DataFrame:
    """Fit shrunk home and away DefCon count multipliers per position.

    Divide each position's mean count at a venue by its mean count overall,
    after adding ``VENUE_PRIOR_APPEARANCES`` average appearances to the venue
    sample. The multiplier therefore starts at 1.0 and only moves towards the
    observed split as evidence accumulates.

    Args:
        history: Enriched per-gameweek history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        min_minutes: Minimum minutes for a game to count as an appearance;
            appearances always require positive minutes.

    Returns:
        One row per ``position`` and ``was_home`` with a ``multiplier``.
        Empty when no eligible appearance records its venue.
    """
    eligible = history.filter(
        (pl.col("round") <= as_of_gw)
        & _eligible_minutes(min_minutes)
        & pl.col("defcon_hit").is_not_null()
    ).with_columns(
        _venue_col(history),
        pl.col("defensive_contribution").alias("count"),
    )
    sort_cols = [
        column
        for column in ("position", "was_home", "element", "round", "fixture")
        if column in eligible.columns
    ]
    position_mean = pl.col("count").mean().over("position")
    return (
        eligible.drop_nulls(["position", "was_home", "count"])
        .sort(sort_cols)
        .select("position", "was_home", "count")
        .with_columns(position_mean.alias("mean"))
        .filter(pl.col("mean") > 0)
        .group_by("position", "was_home", maintain_order=True)
        .agg(
            ((pl.col("count").sum() / pl.col("mean").first()) + VENUE_PRIOR_APPEARANCES)
            .truediv(pl.len() + VENUE_PRIOR_APPEARANCES)
            .alias("multiplier")
        )
    )


def _next_appearances(history: pl.DataFrame, min_minutes: int) -> pl.DataFrame:
    """Return each eligible appearance's venue and realised DefCon hit."""
    return history.filter(
        _eligible_minutes(min_minutes) & pl.col("defcon_hit").is_not_null()
    ).select(
        "element",
        pl.col("round").cast(pl.Int64).alias("next_round"),
        _venue_col(history),
        pl.col("defcon_hit").cast(pl.Float64).alias("hit"),
    )


def _attach_outcomes(
    predictions: pl.DataFrame, appearances: pl.DataFrame
) -> pl.DataFrame:
    """Pair each venue-specific prediction with its realised appearances."""
    return predictions.join(
        appearances,
        on=["element", "next_round", "was_home"],
        how="inner",
        nulls_equal=True,
        maintain_order="left_right",
    )


def _empty_probabilities_frame(
    position_dtype: pl.DataType | type[pl.DataType],
) -> pl.DataFrame:
    """Return a typed empty probability table matching model outputs."""
    return pl.DataFrame(
        schema={
            "element": pl.Int64,
            "web_name": pl.String,
            "position": position_dtype,
            "team_name": pl.String,
            "games": pl.UInt32,
            "hits": pl.UInt32,
            "raw_rate": pl.Float64,
            "prob": pl.Float64,
            "as_of_gw": pl.Int64,
        }
    )


def _latest_player_meta(history: pl.DataFrame, as_of_gw: int) -> pl.DataFrame:
    """Return each player's latest metadata as of ``as_of_gw``."""
    point_in_time = history.filter(pl.col("round") <= as_of_gw)
    sort_cols = ["round"]
    if "kickoff_time" in point_in_time.columns:
        sort_cols.append("kickoff_time")
    if "fixture" in point_in_time.columns:
        sort_cols.append("fixture")
    aggs = [
        pl.col("web_name").last(),
        pl.col("position").last(),
        pl.col("team_name").last(),
    ]
    if "code" in point_in_time.columns:
        aggs.append(pl.col("code").cast(pl.Int64).last().alias("code"))
    return (
        point_in_time.sort(sort_cols, nulls_last=True)
        .group_by("element", maintain_order=True)
        .agg(aggs)
    )


def _estimate_position_priors(
    per_player: pl.DataFrame,
    min_games_for_prior: int,
    fallback_strength: float,
    empirical_bayes: bool,
) -> pl.DataFrame:
    """Estimate a Beta(alpha, beta) prior per position.

    With empirical Bayes the concentration is derived by moment-matching: the
    observed between-player variance in hit rates, minus the binomial sampling
    component, gives the overdispersion that sets the prior strength. Keep
    the fallback for non-positive estimates, as maximum shrinkage worsened
    binary calibration in both the 2025-26 and 2026-27 GW16 replays.

    Args:
        per_player: One row per player with ``position``, ``hits`` and
            ``games``.
        min_games_for_prior: Minimum games for a player to inform the variance
            estimate.
        fallback_strength: Concentration used when the spread cannot be
            estimated.
        empirical_bayes: Estimate the concentration from the data when True;
            otherwise use ``fallback_strength`` for every position.

    Returns:
        One row per position with ``alpha_prior`` and ``beta_prior``.
    """
    if "element" in per_player.columns:
        per_player = per_player.sort("element")
    rows: list[dict[str, object]] = []
    for position in per_player["position"].unique().sort().to_list():
        group = per_player.filter(pl.col("position") == position)
        total_games = int(group["games"].sum())
        if total_games == 0:
            continue
        mean = int(group["hits"].sum()) / total_games

        concentration = fallback_strength
        if empirical_bayes and 0.0 < mean < 1.0:
            rated = group.filter(pl.col("games") >= min_games_for_prior).rechunk()
            if rated.height >= 2:
                rates = rated["hits"] / rated["games"]
                observed_var = rates.var()
                sampling_var = (mean * (1 - mean) / rated["games"]).mean()
                if observed_var is not None and sampling_var is not None:
                    between_var = cast(float, observed_var) - cast(float, sampling_var)
                    if between_var > 0:
                        estimate = mean * (1 - mean) / between_var - 1
                        concentration = min(
                            max(estimate, MIN_CONCENTRATION), MAX_CONCENTRATION
                        )

        rows.append(
            {
                "position": position,
                "alpha_prior": mean * concentration,
                "beta_prior": (1 - mean) * concentration,
            }
        )
    if not rows:
        return pl.DataFrame(
            schema={
                "position": per_player.schema["position"],
                "alpha_prior": pl.Float64,
                "beta_prior": pl.Float64,
            }
        )
    return pl.DataFrame(rows).with_columns(
        pl.col("position").cast(per_player.schema["position"])
    )


def defcon_probabilities(
    history: pl.DataFrame,
    as_of_gw: int,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
) -> pl.DataFrame:
    """Estimate each player's probability of hitting the DefCon threshold.

    Args:
        history: Enriched per-gameweek history from
            :func:`fpl_analytics_engine.data.prepare_history`.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        prior_strength: Fallback prior concentration (see module docstring).
        min_minutes: Minimum minutes for a game to count as an appearance;
            appearances always require positive minutes.
        empirical_bayes: Estimate the prior concentration per position from the
            data; falls back to ``prior_strength`` for small samples.
        min_games_for_prior: Minimum games for a player to inform the prior.

    Returns:
        One row per eligible player with the empirical hit rate, the
        shrinkage-adjusted probability, and the supporting game counts.
    """
    position_dtype = history.schema.get("position", pl.String)
    eligible = history.filter(
        (pl.col("round") <= as_of_gw)
        & _eligible_minutes(min_minutes)
        & pl.col("defcon_hit").is_not_null()
    )
    if eligible.is_empty():
        return _empty_probabilities_frame(position_dtype)

    # Resolve club and labels from full point-in-time history so mid-season
    # transfers always carry their latest club even before a 60+ min game.
    meta = _latest_player_meta(history, as_of_gw)
    sort_cols = [
        column
        for column in ("element", "round", "kickoff_time", "fixture")
        if column in eligible.columns
    ]
    if sort_cols:
        eligible = eligible.sort(sort_cols)
    per_player = (
        eligible.group_by("element", maintain_order=True)
        .agg(
            pl.col("defcon_hit").sum().alias("hits"),
            pl.len().alias("games"),
        )
        .join(meta, on="element", how="left")
        .sort("element")
    )
    priors = _estimate_position_priors(
        per_player, min_games_for_prior, prior_strength, empirical_bayes
    )

    return (
        per_player.join(priors, on="position", how="left")
        .with_columns(
            alpha=pl.col("alpha_prior") + pl.col("hits"),
            beta=pl.col("beta_prior") + (pl.col("games") - pl.col("hits")),
        )
        .with_columns(
            (pl.col("hits") / pl.col("games")).alias("raw_rate"),
            (pl.col("alpha") / (pl.col("alpha") + pl.col("beta"))).alias("prob"),
            pl.lit(as_of_gw).alias("as_of_gw"),
        )
        .select(
            "element",
            "web_name",
            "position",
            "team_name",
            "games",
            "hits",
            "raw_rate",
            "prob",
            "as_of_gw",
        )
    )


def flag_defcon_probabilities(
    probabilities: pl.DataFrame,
    min_games: int = 0,
    position: str | None = None,
    top_k: int | None = None,
) -> pl.DataFrame:
    """Filter and rank DefCon probabilities for display.

    Args:
        probabilities: Output of :func:`defcon_probabilities`.
        min_games: Minimum eligible appearances to include.
        position: Optional position filter ('DEF', 'MID', 'FWD').
        top_k: Optional cap on the number of players returned.

    Returns:
        The qualifying players sorted by ``prob`` descending.
    """
    ranked = probabilities.filter(pl.col("games") >= min_games)
    if position is not None:
        ranked = ranked.filter(pl.col("position") == position)
    ranked = ranked.sort(
        "prob", "games", "element", descending=[True, True, False], nulls_last=True
    )
    if top_k is not None:
        ranked = ranked.head(top_k)
    return ranked


def backtest_defcon_probabilities(
    history: pl.DataFrame,
    gw_range: range | None = None,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
) -> pl.DataFrame:
    """Score the model against the following gameweek's actual outcomes.

    For each gameweek it predicts every eligible player point-in-time, then
    scores that same prediction against each eligible appearance in the next
    gameweek. Double gameweeks contribute separate hit/miss observations, not
    a hit-at-least-once target. Players without an eligible next-gameweek
    appearance are dropped, so the target is ``P(hit | eligible appearance)``.

    Args:
        history: Enriched per-gameweek history.
        gw_range: Gameweeks to evaluate; defaults to GW1 through the
            second-to-last (a following gameweek must exist).
        prior_strength: Forwarded to :func:`defcon_probabilities`.
        min_minutes: Forwarded to :func:`defcon_probabilities`.
        empirical_bayes: Forwarded to :func:`defcon_probabilities`.
        min_games_for_prior: Forwarded to :func:`defcon_probabilities`.

    Returns:
        Per-appearance rows with ``prob``, the raw-rate baseline, and the
        realised ``hit`` (0.0 or 1.0).
    """
    if history.is_empty():
        return pl.DataFrame()
    max_round = cast(int, history["round"].max())
    if gw_range is None:
        gw_range = range(1, max_round)

    next_hit = history.filter(
        _eligible_minutes(min_minutes) & pl.col("defcon_hit").is_not_null()
    ).select("element", "round", pl.col("defcon_hit").alias("hit"))

    frames = [
        defcon_probabilities(
            history,
            as_of_gw,
            prior_strength,
            min_minutes,
            empirical_bayes,
            min_games_for_prior,
        ).with_columns((pl.lit(as_of_gw) + 1).alias("next_round"))
        for as_of_gw in gw_range
    ]
    if not frames:
        return pl.DataFrame()

    return (
        pl.concat(frames, how="vertical")
        .join(
            next_hit,
            left_on=["element", "next_round"],
            right_on=["element", "round"],
            how="left",
        )
        .filter(pl.col("hit").is_not_null())
        .with_columns(pl.col("hit").cast(pl.Float64))
    )


def expanding_hit_rate(history: pl.DataFrame, min_minutes: int) -> pl.DataFrame:
    """Compute the league hit rate through each gameweek with eligible games.

    Args:
        history: Enriched history for the season being scored.
        min_minutes: Minimum minutes for a positive-minute appearance.

    Returns:
        One constant probability per as-of gameweek, including appearances
        without a previous prediction and counting each fixture separately.
    """
    return (
        history.filter(
            _eligible_minutes(min_minutes) & pl.col("defcon_hit").is_not_null()
        )
        .group_by(pl.col("round").cast(pl.Int64).alias("as_of_gw"))
        .agg(pl.col("defcon_hit").sum().alias("hits"), pl.len().alias("games"))
        .sort("as_of_gw")
        .select(
            "as_of_gw",
            (pl.col("hits").cum_sum() / pl.col("games").cum_sum()).alias(
                "constant_prob"
            ),
        )
    )


def brier_score(scored: pl.DataFrame, prob_col: str = "prob") -> float:
    """Return the Brier score (mean squared error) of a prediction column.

    Args:
        scored: Output of :func:`backtest_defcon_probabilities`.
        prob_col: Name of the probability column to score.

    Returns:
        The mean squared difference between prediction and realised outcome;
        lower is better.
    """
    return scored.select((pl.col(prob_col) - pl.col("hit")).pow(2).mean()).item()


def calibration_table(
    scored: pl.DataFrame, prob_col: str = "prob", bins: int = 10
) -> pl.DataFrame:
    """Bin predictions and compare mean prediction to observed frequency.

    Args:
        scored: Output of :func:`backtest_defcon_probabilities`.
        prob_col: Name of the probability column to assess.
        bins: Number of equal-width probability bins.

    Returns:
        One row per occupied bin with the count, mean prediction, and observed
        hit rate; a well-calibrated model has the latter two roughly equal.
    """
    return (
        scored.with_columns(
            (pl.col(prob_col) * bins)
            .floor()
            .clip(0, bins - 1)
            .cast(pl.Int64)
            .alias("bin")
        )
        .group_by("bin")
        .agg(
            pl.len().alias("n"),
            pl.col(prob_col).mean().alias("mean_predicted"),
            pl.col("hit").mean().alias("observed_rate"),
        )
        .sort("bin")
    )


def expected_calibration_error(calibration: pl.DataFrame) -> float | None:
    """Return the weighted mean absolute calibration gap.

    Args:
        calibration: Output of :func:`calibration_table`.

    Returns:
        The prediction-count-weighted absolute difference between mean
        prediction and observed rate, or ``None`` when no predictions exist.
    """
    if calibration.height == 0:
        return None
    total = int(calibration["n"].sum())
    if total == 0:
        return None
    return cast(
        float,
        calibration.select(
            (
                pl.col("n") * (pl.col("mean_predicted") - pl.col("observed_rate")).abs()
            ).sum()
            / total
        ).item(),
    )


def _negbin_at_least(threshold: int, shape: float, prob: float) -> float:
    """Return P(X >= threshold) for X ~ NegativeBinomial(shape, prob).

    Computed by summing the PMF over 0..threshold-1 with ``math.lgamma`` so it
    works for a non-integer shape without SciPy. Treat zero shape or unit
    success probability as a point mass at zero.
    """
    if threshold <= 0:
        return 1.0
    if shape <= 0 or prob >= 1.0:
        return 0.0

    log_prob = math.log(prob)
    log_complement = math.log1p(-prob)
    cdf = 0.0
    for k in range(threshold):
        log_pmf = (
            math.lgamma(k + shape)
            - math.lgamma(shape)
            - math.lgamma(k + 1)
            + shape * log_prob
            + k * log_complement
        )
        cdf += math.exp(log_pmf)
    return max(0.0, 1.0 - cdf)


def _probability_bin(prob: str, bins: int) -> pl.Expr:
    """Return an expression that maps a probability column to a bucket."""
    return (pl.col(prob) * bins).floor().clip(0, bins - 1).cast(pl.Int64)


def _gamma_position_priors(
    per_player: pl.DataFrame,
    min_games_for_prior: int,
    fallback_strength: float,
    empirical_bayes: bool,
) -> dict[str, tuple[float, float]]:
    """Estimate a Gamma(shape, rate) prior on the per-game count per position.

    The rate (concentration in games) follows the between-player spread in
    per-game counts via method of moments. A zero mean supplies zero prior
    counts, leaving room for evidence from a previous season.
    """
    if "element" in per_player.columns:
        per_player = per_player.sort("element")
    priors: dict[str, tuple[float, float]] = {}
    for position in per_player["position"].unique().sort().to_list():
        group = per_player.filter(pl.col("position") == position)
        total_games = int(group["games"].sum())
        if total_games == 0:
            continue
        mean = int(group["total_count"].sum()) / total_games
        rate = fallback_strength
        if empirical_bayes and mean > 0:
            rated = group.filter(pl.col("games") >= min_games_for_prior).rechunk()
            if rated.height >= 2:
                rates = rated["total_count"] / rated["games"]
                observed_var = rates.var()
                sampling_var = (mean / rated["games"]).mean()
                if observed_var is not None and sampling_var is not None:
                    between_var = cast(float, observed_var) - cast(float, sampling_var)
                    # Cap the limiting rate as the estimated spread vanishes.
                    if between_var <= 0:
                        rate = MAX_CONCENTRATION
                    else:
                        rate = min(
                            max(mean / between_var, MIN_CONCENTRATION),
                            MAX_CONCENTRATION,
                        )
        priors[position] = (mean * rate, rate)
    return priors


def defcon_count_probabilities(
    history: pl.DataFrame,
    as_of_gw: int,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
    prior: pl.DataFrame | None = None,
    venues: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Estimate DefCon hit probability from the contribution count.

    Models per-game ``defensive_contribution`` as Gamma-Poisson (empirical
    Bayes per position), then returns ``P(count >= positional threshold)`` from
    the Negative-Binomial predictive. Unlike :func:`defcon_probabilities`, this
    uses the size of each contribution, so comfortably-over-threshold players
    score higher than those who scrape it. Columns mirror that function.

    When a previous-season ``prior`` from :func:`prior_season_defcon` is
    supplied and ``history`` carries ``code``, each player with at least
    ``PRIOR_MIN_GAMES`` prior appearances adds capped prior-season count
    evidence (up to ``PRIOR_MAX_WEIGHT_GAMES`` games) on top of the
    current-season positional Gamma prior, provided the DefCon rule threshold
    matches (skipping ``DEF`` to/from ``MID``/``FWD`` reclassifications whose
    CBIT and CBIRT counts are on different scales).

    When ``venues`` gives the next fixture's home flag, the player's expected
    count is scaled by the position's :func:`venue_multipliers` before the
    threshold probability is taken, because defenders in particular record
    more contributions away from home.

    Note: back-testing shows this is sharper than the binary model (lower Brier)
    but overconfident at the extremes (worse calibration), so the dashboard
    surfaces its recalibrated version.

    Args:
        history: Enriched per-gameweek history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        prior_strength: Fallback Gamma rate (in games) for small samples.
        min_minutes: Minimum minutes for a game to count as an appearance;
            appearances always require positive minutes.
        empirical_bayes: Estimate the Gamma rate per position from the data.
        min_games_for_prior: Minimum games for a player to inform the prior.
        prior: Optional output of :func:`prior_season_defcon` for the previous
            season. Ignored when empty or when ``history`` has no ``code``.
        venues: Optional ``element`` and ``was_home`` rows for the fixtures
            being predicted. Players without a row get a venue-neutral
            probability.

    Returns:
        One row per eligible player with the empirical hit rate, the
        count-model probability, and ``was_home``. A player listed at both
        venues gets one row for each.
    """
    position_dtype = history.schema.get("position", pl.String)
    eligible = history.filter(
        (pl.col("round") <= as_of_gw)
        & _eligible_minutes(min_minutes)
        & pl.col("defcon_hit").is_not_null()
    )
    if eligible.is_empty():
        return _empty_probabilities_frame(position_dtype).insert_column(
            -1, pl.Series("was_home", [], dtype=pl.Boolean)
        )

    # Resolve club and labels from full point-in-time history so mid-season
    # transfers always carry their latest club even before a 60+ min game.
    meta = _latest_player_meta(history, as_of_gw)
    sort_cols = [
        column
        for column in ("element", "round", "kickoff_time", "fixture")
        if column in eligible.columns
    ]
    if sort_cols:
        eligible = eligible.sort(sort_cols)
    per_player = (
        eligible.group_by("element", maintain_order=True)
        .agg(
            pl.col("defcon_threshold").first().alias("threshold"),
            pl.col("defensive_contribution").sum().alias("total_count"),
            pl.col("defcon_hit").sum().alias("hits"),
            pl.len().alias("games"),
        )
        .join(meta, on="element", how="left")
        .sort("element")
    )
    priors = _gamma_position_priors(
        per_player, min_games_for_prior, prior_strength, empirical_bayes
    )

    has_prior = (
        prior is not None
        and not prior.is_empty()
        and "code" in per_player.columns
        and {"code", "prior_count", "prior_games"}.issubset(prior.columns)
    )
    if has_prior and prior is not None:
        has_prior_threshold = "prior_threshold" in prior.columns
        prior_lookup = prior.select(
            pl.col("code").cast(pl.Int64),
            pl.col("prior_count").cast(pl.Float64),
            pl.col("prior_games").cast(pl.Float64),
            (
                pl.col("prior_threshold").cast(pl.Int64)
                if has_prior_threshold
                else pl.lit(None, dtype=pl.Int64)
            ).alias("prior_threshold"),
        )
        per_player = per_player.join(prior_lookup, on="code", how="left")

    if venues is None:
        venues = pl.DataFrame(schema={"element": pl.Int64, "was_home": pl.Boolean})
    per_player = (
        per_player.join(
            venues.select("element", "was_home").unique(), on="element", how="left"
        )
        .join(
            venue_multipliers(history, as_of_gw, min_minutes),
            on=["position", "was_home"],
            how="left",
        )
        .sort("element", "was_home", nulls_last=True)
    )

    records = []
    for row in per_player.iter_rows(named=True):
        shape_prior, rate_prior = priors.get(row["position"], (prior_strength, 1.0))
        # Skip cross-season priors when DEF (CBIT, 10) <-> MID/FWD (CBIRT, 12)
        # reclassification changes the underlying count definition.
        threshold_matches = not has_prior or (
            row["prior_threshold"] is None
            or int(row["prior_threshold"]) == int(row["threshold"])
        )
        if (
            has_prior
            and threshold_matches
            and row["prior_games"] is not None
            and row["prior_count"] is not None
            and row["prior_games"] >= PRIOR_MIN_GAMES
        ):
            weight = min(float(row["prior_games"]), PRIOR_MAX_WEIGHT_GAMES)
            prior_mean = float(row["prior_count"]) / float(row["prior_games"])
            post_shape = shape_prior + prior_mean * weight + row["total_count"]
            post_rate = rate_prior + weight + row["games"]
        else:
            post_shape = shape_prior + row["total_count"]
            post_rate = rate_prior + row["games"]
        # Scaling the Poisson rate by m keeps the predictive distribution
        # negative binomial, with success probability rate / (rate + m).
        multiplier = 1.0 if row["multiplier"] is None else row["multiplier"]
        prob = _negbin_at_least(
            int(row["threshold"]), post_shape, post_rate / (post_rate + multiplier)
        )
        records.append(
            {
                "element": row["element"],
                "web_name": row["web_name"],
                "position": row["position"],
                "team_name": row["team_name"],
                "games": row["games"],
                "hits": row["hits"],
                "raw_rate": row["hits"] / row["games"],
                "prob": prob,
                "was_home": row["was_home"],
                "as_of_gw": as_of_gw,
            }
        )
    return pl.DataFrame(
        records,
        schema={
            "element": pl.Int64,
            "web_name": pl.String,
            "position": position_dtype,
            "team_name": pl.String,
            "games": pl.UInt32,
            "hits": pl.UInt32,
            "raw_rate": pl.Float64,
            "prob": pl.Float64,
            "was_home": pl.Boolean,
            "as_of_gw": pl.Int64,
        },
    )


def _count_and_binary_probabilities(
    history: pl.DataFrame,
    as_of_gw: int,
    prior_strength: float,
    min_minutes: int,
    empirical_bayes: bool,
    min_games_for_prior: int,
    prior: pl.DataFrame | None = None,
    venues: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Return count and binary model probabilities for one as-of gameweek."""
    count_model = defcon_count_probabilities(
        history,
        as_of_gw,
        prior_strength,
        min_minutes,
        empirical_bayes,
        min_games_for_prior,
        prior,
        venues,
    ).rename({"prob": "count_prob"})
    binary_model = defcon_probabilities(
        history,
        as_of_gw,
        prior_strength,
        min_minutes,
        empirical_bayes,
        min_games_for_prior,
    ).select(
        "element",
        "as_of_gw",
        pl.col("prob").alias("binary_prob"),
    )
    return count_model.join(binary_model, on=["element", "as_of_gw"], how="left")


def _apply_count_calibration(
    predictions: pl.DataFrame,
    calibration_rows: pl.DataFrame,
    bins: int,
    prior_strength: float,
) -> pl.DataFrame:
    """Calibrate count probabilities from prior prediction buckets.

    The raw count model is sharp but overconfident. For each probability bucket,
    prior scored appearances provide an observed hit rate, counting each
    double-gameweek fixture separately. Each current prediction is then shrunk
    toward that bucket outcome, using its own raw count probability as the
    prior mean so unseen buckets degrade gracefully.
    """
    if predictions.is_empty():
        return predictions

    if calibration_rows.is_empty():
        return predictions.with_columns(pl.col("count_prob").alias("prob"))

    calibration = (
        calibration_rows.with_columns(
            _probability_bin("count_prob", bins).alias("calibration_bin")
        )
        .group_by("calibration_bin", maintain_order=True)
        .agg(
            pl.len().alias("calibration_n"),
            pl.col("hit").sum().alias("calibration_hits"),
        )
    )
    return (
        predictions.with_columns(
            _probability_bin("count_prob", bins).alias("calibration_bin")
        )
        .join(calibration, on="calibration_bin", how="left")
        .with_columns(
            pl.col("calibration_n").fill_null(0),
            pl.col("calibration_hits").fill_null(0),
        )
        .with_columns(
            (
                (pl.col("calibration_hits") + prior_strength * pl.col("count_prob"))
                / (pl.col("calibration_n") + prior_strength)
            ).alias("prob")
        )
        .drop("calibration_bin", "calibration_n", "calibration_hits")
    )


def backtest_defcon_count_probabilities(
    history: pl.DataFrame,
    gw_range: range | None = None,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
    calibration_bins: int = DEFAULT_COUNT_CALIBRATION_BINS,
    calibration_prior_strength: float = DEFAULT_COUNT_CALIBRATION_PRIOR_STRENGTH,
    prior: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Score the recalibrated count model against following-GW outcomes.

    Score each eligible next-gameweek appearance separately, adjusting the
    as-of prediction for the venue of that fixture. Calibration is nested
    point-in-time: predictions made after GW N use only scored appearances
    through GW N, never outcomes from the target gameweek N + 1. Retain all
    preceding calibration appearances regardless of the scored range.

    Args:
        history: Enriched per-gameweek history.
        gw_range: Gameweeks to score; defaults to GW1 through the
            second-to-last.
        prior_strength: Forwarded to the binary and count probability models.
        min_minutes: Forwarded to the probability models and target frame.
        empirical_bayes: Forwarded to the probability models.
        min_games_for_prior: Forwarded to the probability models.
        calibration_bins: Number of probability buckets for count calibration.
        calibration_prior_strength: Pseudo-prediction strength for each bucket.
        prior: Optional output of :func:`prior_season_defcon` forwarded to the
            count probability model.

    Returns:
        Per-appearance rows with calibrated ``prob``, uncalibrated
        ``count_prob``, ``binary_prob`` and realised ``hit``.
    """
    if history.is_empty():
        return pl.DataFrame()
    max_round = cast(int, history["round"].max())
    if gw_range is None:
        gw_range = range(1, max_round)
    score_gameweeks = [gw for gw in gw_range if 1 <= gw < max_round]
    if not score_gameweeks:
        return pl.DataFrame()

    appearances = _next_appearances(history, min_minutes)

    frames = [
        _count_and_binary_probabilities(
            history,
            as_of_gw,
            prior_strength,
            min_minutes,
            empirical_bayes,
            min_games_for_prior,
            prior,
            appearances.filter(pl.col("next_round") == as_of_gw + 1),
        ).with_columns(pl.lit(as_of_gw + 1, dtype=pl.Int64).alias("next_round"))
        for as_of_gw in range(1, max(score_gameweeks) + 1)
    ]
    if not frames:
        return pl.DataFrame()

    raw_scored = _attach_outcomes(pl.concat(frames, how="vertical"), appearances)

    calibrated_frames = []
    for as_of_gw in score_gameweeks:
        predictions = raw_scored.filter(pl.col("as_of_gw") == as_of_gw)
        calibration_rows = raw_scored.filter(pl.col("next_round") <= as_of_gw)
        if predictions.is_empty():
            continue
        calibrated_frames.append(
            _apply_count_calibration(
                predictions,
                calibration_rows,
                calibration_bins,
                calibration_prior_strength,
            )
        )
    if not calibrated_frames:
        return pl.DataFrame()
    return pl.concat(calibrated_frames, how="vertical")


def _raw_count_calibration_rows(
    history: pl.DataFrame,
    max_as_of_gw: int,
    prior_strength: float,
    min_minutes: int,
    empirical_bayes: bool,
    min_games_for_prior: int,
    prior: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Build point-in-time raw count predictions paired with realised next-GW hits.

    Skip both the unused binary model and nested per-gameweek calibration loops
    because :func:`_apply_count_calibration` only reads ``count_prob`` and
    ``hit``.
    """
    if history.is_empty() or max_as_of_gw < 1:
        return pl.DataFrame()
    max_round = cast(int, history["round"].max())
    last_gw = min(max_as_of_gw, max_round - 1)
    if last_gw < 1:
        return pl.DataFrame()

    appearances = _next_appearances(history, min_minutes)

    frames = [
        defcon_count_probabilities(
            history,
            gw,
            prior_strength,
            min_minutes,
            empirical_bayes,
            min_games_for_prior,
            prior,
            appearances.filter(pl.col("next_round") == gw + 1),
        ).select(
            "element",
            "was_home",
            pl.col("prob").alias("count_prob"),
            pl.lit(gw + 1, dtype=pl.Int64).alias("next_round"),
        )
        for gw in range(1, last_gw + 1)
    ]
    return _attach_outcomes(pl.concat(frames, how="vertical"), appearances)


def calibrated_defcon_count_probabilities(
    history: pl.DataFrame,
    as_of_gw: int,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
    calibration_bins: int = DEFAULT_COUNT_CALIBRATION_BINS,
    calibration_prior_strength: float = DEFAULT_COUNT_CALIBRATION_PRIOR_STRENGTH,
    prior: pl.DataFrame | None = None,
    *,
    include_binary: bool = True,
    venues: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Estimate calibrated DefCon hit probabilities from contribution counts.

    Args:
        history: Enriched per-gameweek history.
        as_of_gw: Gameweek to evaluate as of; later gameweeks are ignored.
        prior_strength: Forwarded to the binary and count probability models.
        min_minutes: Minimum minutes for a game to count as an appearance;
            appearances always require positive minutes.
        empirical_bayes: Forwarded to the probability models.
        min_games_for_prior: Minimum games for a player to inform the prior.
        calibration_bins: Number of probability buckets for count calibration.
        calibration_prior_strength: Pseudo-prediction strength for each bucket.
        prior: Optional output of :func:`prior_season_defcon` forwarded to the
            count model and its calibration history.
        include_binary: Also fit the binary model for the diagnostic
            ``binary_prob`` column, which never affects ``prob``.
        venues: Optional ``element`` and ``was_home`` rows for the fixtures
            being predicted, forwarded to :func:`defcon_count_probabilities`.

    Returns:
        One row per eligible player and venue with calibrated ``prob``, raw
        hit-rate, uncalibrated count probability, ``was_home``, and, when
        ``include_binary`` is set, binary-model probability.
    """
    columns = [
        "element",
        "web_name",
        "position",
        "team_name",
        "games",
        "hits",
        "raw_rate",
        "prob",
        "count_prob",
        *(["binary_prob"] if include_binary else []),
        "was_home",
        "as_of_gw",
    ]
    model_args = (
        history,
        as_of_gw,
        prior_strength,
        min_minutes,
        empirical_bayes,
        min_games_for_prior,
        prior,
        venues,
    )
    current = (
        _count_and_binary_probabilities(*model_args)
        if include_binary
        else defcon_count_probabilities(*model_args).rename({"prob": "count_prob"})
    )
    if current.is_empty():
        return current.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("prob")
        ).select(columns)

    calibration_rows = _raw_count_calibration_rows(
        history,
        max_as_of_gw=as_of_gw - 1,
        prior_strength=prior_strength,
        min_minutes=min_minutes,
        empirical_bayes=empirical_bayes,
        min_games_for_prior=min_games_for_prior,
        prior=prior,
    )
    calibrated = _apply_count_calibration(
        current,
        calibration_rows,
        calibration_bins,
        calibration_prior_strength,
    )
    return calibrated.select(columns)
