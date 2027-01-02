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

    Sum the PMF over 0..threshold-1 via the exact recurrence
    ``pmf[k] = pmf[k - 1] * (shape + k - 1) / k * (1 - prob)`` without SciPy,
    falling back to log-gamma only if ``pmf[0]`` underflows to zero. Treat zero
    shape or unit success probability as a point mass at zero.
    """
    if threshold <= 0:
        return 1.0
    if shape <= 0 or prob >= 1.0:
        return 0.0
    if prob <= 0.0:
        return 1.0

    q = 1.0 - prob
    log_prob = math.log(prob)
    pmf = math.exp(shape * log_prob)
    if pmf == 0.0:
        log_complement = math.log1p(-prob)
        lgamma_shape = math.lgamma(shape)
        cdf = 0.0
        for k in range(threshold):
            cdf += math.exp(
                math.lgamma(k + shape)
                - lgamma_shape
                - math.lgamma(k + 1)
                + shape * log_prob
                + k * log_complement
            )
        return max(0.0, 1.0 - cdf)

    cdf = pmf
    for k in range(1, threshold):
        pmf *= (shape + k - 1.0) / k * q
        cdf += pmf
    return max(0.0, 1.0 - cdf)


def _prob_bin_index(prob: float, bins: int) -> int:
    """Map a scalar probability to its calibration bucket index."""
    bucket = math.floor(prob * bins)
    if bucket < 0:
        return 0
    if bucket >= bins:
        return bins - 1
    return bucket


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


def _build_prior_lookup(
    prior: pl.DataFrame | None, has_code: bool
) -> dict[int, tuple[float, float, int | None]]:
    """Index cross-season DefCon priors by stable player ``code``."""
    if (
        prior is None
        or prior.is_empty()
        or not has_code
        or not {"code", "prior_count", "prior_games"}.issubset(prior.columns)
    ):
        return {}
    has_threshold = "prior_threshold" in prior.columns
    selected = prior.select(
        pl.col("code").cast(pl.Int64),
        pl.col("prior_count").cast(pl.Float64),
        pl.col("prior_games").cast(pl.Float64),
        (
            pl.col("prior_threshold").cast(pl.Int64)
            if has_threshold
            else pl.lit(None, dtype=pl.Int64)
        ).alias("prior_threshold"),
    )
    lookup: dict[int, tuple[float, float, int | None]] = {}
    for code, count, games, threshold in selected.iter_rows():
        if code is not None and count is not None and games is not None:
            lookup[int(code)] = (
                float(count),
                float(games),
                None if threshold is None else int(threshold),
            )
    return lookup


def _appearances_by_round(
    history: pl.DataFrame, min_minutes: int, max_round: int
) -> dict[int, list[tuple[int, bool | None, float]]]:
    """Partition eligible appearances by round in deterministic order."""
    eligible = history.filter(
        (pl.col("round") <= max_round)
        & _eligible_minutes(min_minutes)
        & pl.col("defcon_hit").is_not_null()
    )
    if eligible.is_empty():
        return {}
    venue_expr = _venue_col(history)
    ordered = eligible.with_columns(
        pl.col("round").cast(pl.Int64).alias("_round"),
        pl.col("element").cast(pl.Int64).alias("_element"),
        venue_expr.alias("_was_home"),
        pl.col("defcon_hit").cast(pl.Float64).alias("_hit"),
    )
    sort_cols = ["_round", "_element", "_was_home"]
    for col in ("kickoff_time", "fixture"):
        if col in ordered.columns:
            sort_cols.append(col)
    sort_cols.append("_hit")
    ordered = ordered.sort(sort_cols, nulls_last=True)

    by_round: dict[int, list[tuple[int, bool | None, float]]] = {}
    for rnd, element, was_home, hit in ordered.select(
        "_round", "_element", "_was_home", "_hit"
    ).iter_rows():
        by_round.setdefault(int(rnd), []).append((int(element), was_home, float(hit)))
    return by_round


class _DefconReplayState:
    """Maintain point-in-time DefCon player, venue, and calibration state.

    Pre-aggregates per-round increments once in ``O(N log N)`` time so stepping
    across gameweeks updates running dictionaries in ``O(1)`` per player-match
    with deterministic summation order across Polars thread counts.
    """

    def __init__(
        self,
        history: pl.DataFrame,
        max_state_gw: int,
        *,
        min_minutes: int,
        prior_strength: float,
        empirical_bayes: bool,
        min_games_for_prior: int,
        prior: pl.DataFrame | None,
    ) -> None:
        """Pre-aggregate per-round player metadata, counts, and venue splits."""
        self.prior_strength = prior_strength
        self.empirical_bayes = empirical_bayes
        self.min_games_for_prior = min_games_for_prior
        self.position_dtype: pl.DataType | type[pl.DataType] = history.schema.get(
            "position", pl.String
        )
        has_code = "code" in history.columns
        self.prior_by_code = _build_prior_lookup(prior, has_code)

        # Running state updated strictly in ascending round order.
        self.player_meta: dict[
            int, tuple[str | None, str | None, str | None, int | None]
        ] = {}
        # element -> [threshold, total_count, hits, games]
        self.player_stats: dict[int, list[int | float]] = {}
        # (position, was_home) -> [count_sum, appearances]
        self.venue_stats: dict[tuple[str, bool], list[int | float]] = {}
        # position -> [count_sum, appearances]
        self.pos_venue_totals: dict[str, list[int | float]] = {}
        self.bin_counts: dict[int, int] = {}
        self.bin_hits: dict[int, float] = {}
        self.current_gw = 0

        self._meta_by_round: dict[
            int, list[tuple[int, str | None, str | None, str | None, int | None]]
        ] = {}
        self._player_by_round: dict[int, list[tuple[int, int, float, int, int]]] = {}
        self._venue_by_round: dict[int, list[tuple[str, bool, float, int]]] = {}

        if history.is_empty() or max_state_gw < 1:
            return

        pit = history.filter(pl.col("round") <= max_state_gw)
        if pit.is_empty():
            return

        # Resolve latest metadata from ALL point-in-time rows, not only
        # eligible appearances, so mid-season transfers update immediately.
        meta_sort = ["round"]
        if "kickoff_time" in pit.columns:
            meta_sort.append("kickoff_time")
        if "fixture" in pit.columns:
            meta_sort.append("fixture")
        meta_aggs = [
            pl.col("web_name").last(),
            pl.col("position").cast(pl.String).last(),
            pl.col("team_name").last(),
            (
                pl.col("code").cast(pl.Int64).last()
                if has_code
                else pl.lit(None, dtype=pl.Int64)
            ).alias("code"),
        ]
        meta_rounds = (
            pit.sort(meta_sort, nulls_last=True)
            .group_by(
                pl.col("round").cast(pl.Int64).alias("_round"),
                pl.col("element").cast(pl.Int64).alias("_element"),
                maintain_order=True,
            )
            .agg(meta_aggs)
            .sort("_element", "_round")
            .filter(
                pl.col("_round").eq(pl.col("_round").first().over("_element"))
                | pl.col("web_name").ne_missing(
                    pl.col("web_name").shift(1).over("_element")
                )
                | pl.col("position").ne_missing(
                    pl.col("position").shift(1).over("_element")
                )
                | pl.col("team_name").ne_missing(
                    pl.col("team_name").shift(1).over("_element")
                )
                | pl.col("code").ne_missing(pl.col("code").shift(1).over("_element"))
            )
            .sort("_round", "_element")
        )
        for rnd, el, web_name, pos, team_name, code in meta_rounds.iter_rows():
            self._meta_by_round.setdefault(int(rnd), []).append(
                (
                    int(el),
                    web_name,
                    pos,
                    team_name,
                    None if code is None else int(code),
                )
            )

        eligible = pit.filter(
            _eligible_minutes(min_minutes) & pl.col("defcon_hit").is_not_null()
        )
        if eligible.is_empty():
            return

        elig_sort = [
            col
            for col in ("round", "element", "kickoff_time", "fixture")
            if col in eligible.columns
        ]
        if elig_sort:
            eligible = eligible.sort(elig_sort)

        player_rounds = (
            eligible.group_by(
                pl.col("round").cast(pl.Int64).alias("_round"),
                pl.col("element").cast(pl.Int64).alias("_element"),
                maintain_order=True,
            )
            .agg(
                pl.col("defcon_threshold").first().cast(pl.Int64).alias("threshold"),
                pl.col("defensive_contribution")
                .sum()
                .cast(pl.Float64)
                .alias("total_count"),
                pl.col("defcon_hit").sum().cast(pl.Int64).alias("hits"),
                pl.len().cast(pl.Int64).alias("games"),
            )
            .sort("_round", "_element")
        )
        for rnd, el, threshold, total_count, hits, games in player_rounds.iter_rows():
            self._player_by_round.setdefault(int(rnd), []).append(
                (
                    int(el),
                    int(threshold),
                    float(total_count),
                    int(hits),
                    int(games),
                )
            )

        if "was_home" in eligible.columns:
            venue_rows = (
                eligible.with_columns(
                    pl.col("round").cast(pl.Int64).alias("_round"),
                    pl.col("position").cast(pl.String).alias("_position"),
                    pl.col("was_home").cast(pl.Boolean).alias("_was_home"),
                    pl.col("defensive_contribution").cast(pl.Float64).alias("_count"),
                )
                .drop_nulls(["_position", "_was_home", "_count"])
                .group_by("_round", "_position", "_was_home")
                .agg(
                    pl.col("_count").sum().alias("count_sum"),
                    pl.len().cast(pl.Int64).alias("n"),
                )
                .sort("_round", "_position", "_was_home")
            )
            for rnd, pos, was_home, count_sum, n in venue_rows.iter_rows():
                self._venue_by_round.setdefault(int(rnd), []).append(
                    (str(pos), bool(was_home), float(count_sum), int(n))
                )

        # Ingest any pre-GW1 rows so state matches ``round <= gw`` exactly.
        pre_rounds = sorted(
            {
                r
                for r in (
                    set(self._meta_by_round)
                    | set(self._player_by_round)
                    | set(self._venue_by_round)
                )
                if r < 1
            }
        )
        for rnd in pre_rounds:
            self._ingest_round(rnd)

    def _ingest_round(self, rnd: int) -> None:
        """Apply one gameweek's pre-aggregated increments to running state."""
        for el, web_name, pos, team_name, code in self._meta_by_round.get(rnd, ()):
            self.player_meta[el] = (web_name, pos, team_name, code)
        for el, threshold, total_count, hits, games in self._player_by_round.get(
            rnd, ()
        ):
            existing = self.player_stats.get(el)
            if existing is None:
                self.player_stats[el] = [threshold, total_count, hits, games]
            else:
                existing[1] += total_count
                existing[2] += hits
                existing[3] += games
        for pos, was_home, count_sum, n in self._venue_by_round.get(rnd, ()):
            key = (pos, was_home)
            venue_entry = self.venue_stats.get(key)
            if venue_entry is None:
                self.venue_stats[key] = [count_sum, n]
            else:
                venue_entry[0] += count_sum
                venue_entry[1] += n
            pos_entry = self.pos_venue_totals.get(pos)
            if pos_entry is None:
                self.pos_venue_totals[pos] = [count_sum, n]
            else:
                pos_entry[0] += count_sum
                pos_entry[1] += n

    def advance(self, gw: int) -> None:
        """Advance running state inclusively through gameweek ``gw``."""
        for rnd in range(self.current_gw + 1, gw + 1):
            self._ingest_round(rnd)
        if gw > self.current_gw:
            self.current_gw = gw

    def gamma_priors(self) -> dict[str, tuple[float, float]]:
        """Estimate Gamma(shape, rate) priors per position deterministically."""
        by_pos: dict[str, list[tuple[float, int]]] = {}
        for el in sorted(self.player_stats):
            meta = self.player_meta.get(el)
            pos = None if meta is None else meta[1]
            if pos is None:
                continue
            stats = self.player_stats[el]
            by_pos.setdefault(pos, []).append((float(stats[1]), int(stats[3])))

        priors: dict[str, tuple[float, float]] = {}
        for pos in sorted(by_pos):
            entries = by_pos[pos]
            total_games = sum(games for _, games in entries)
            if total_games == 0:
                continue
            mean = sum(count for count, _ in entries) / total_games
            rate = self.prior_strength
            if self.empirical_bayes and mean > 0.0:
                rated = [
                    (count, games)
                    for count, games in entries
                    if games >= self.min_games_for_prior
                ]
                n_rated = len(rated)
                if n_rated >= 2:
                    rates = [count / games for count, games in rated]
                    mean_rate = sum(rates) / n_rated
                    observed_var = sum((r - mean_rate) ** 2 for r in rates) / (
                        n_rated - 1
                    )
                    sampling_var = sum(mean / games for _, games in rated) / n_rated
                    between_var = observed_var - sampling_var
                    if between_var <= 0.0:
                        rate = MAX_CONCENTRATION
                    else:
                        rate = min(
                            max(mean / between_var, MIN_CONCENTRATION),
                            MAX_CONCENTRATION,
                        )
            priors[pos] = (mean * rate, rate)
        return priors

    def binary_priors(self) -> dict[str, tuple[float, float]]:
        """Estimate Beta(alpha, beta) priors per position deterministically."""
        by_pos: dict[str, list[tuple[int, int]]] = {}
        for el in sorted(self.player_stats):
            meta = self.player_meta.get(el)
            pos = None if meta is None else meta[1]
            if pos is None:
                continue
            stats = self.player_stats[el]
            by_pos.setdefault(pos, []).append((int(stats[2]), int(stats[3])))

        priors: dict[str, tuple[float, float]] = {}
        for pos in sorted(by_pos):
            entries = by_pos[pos]
            total_games = sum(games for _, games in entries)
            if total_games == 0:
                continue
            mean = sum(hits for hits, _ in entries) / total_games
            concentration = self.prior_strength
            if self.empirical_bayes and 0.0 < mean < 1.0:
                rated = [
                    (hits, games)
                    for hits, games in entries
                    if games >= self.min_games_for_prior
                ]
                n_rated = len(rated)
                if n_rated >= 2:
                    rates = [hits / games for hits, games in rated]
                    mean_rate = sum(rates) / n_rated
                    observed_var = sum((r - mean_rate) ** 2 for r in rates) / (
                        n_rated - 1
                    )
                    sampling_var = (
                        sum(mean * (1.0 - mean) / games for _, games in rated) / n_rated
                    )
                    between_var = observed_var - sampling_var
                    if between_var > 0.0:
                        estimate = mean * (1.0 - mean) / between_var - 1.0
                        concentration = min(
                            max(estimate, MIN_CONCENTRATION), MAX_CONCENTRATION
                        )
            priors[pos] = (mean * concentration, (1.0 - mean) * concentration)
        return priors

    def venue_multipliers(self) -> dict[tuple[str, bool], float]:
        """Compute current shrunk venue multipliers per (position, was_home)."""
        mults: dict[tuple[str, bool], float] = {}
        for (pos, was_home), (v_count, v_n) in self.venue_stats.items():
            p_count, p_n = self.pos_venue_totals[pos]
            if p_count > 0.0:
                pos_mean = p_count / p_n
                mults[(pos, was_home)] = (
                    (v_count / pos_mean) + VENUE_PRIOR_APPEARANCES
                ) / (v_n + VENUE_PRIOR_APPEARANCES)
        return mults

    def count_prob(
        self,
        element: int,
        was_home: bool | None,
        priors: dict[str, tuple[float, float]],
        mults: dict[tuple[str, bool], float],
    ) -> float:
        """Compute raw Negative-Binomial DefCon hit probability for one row."""
        threshold, total_count, _hits, games = self.player_stats[element]
        meta = self.player_meta.get(element)
        pos = None if meta is None else meta[1]
        code = None if meta is None else meta[3]

        shape_prior, rate_prior = (
            priors.get(pos, (self.prior_strength, 1.0))
            if pos is not None
            else (self.prior_strength, 1.0)
        )
        prior_entry = None if code is None else self.prior_by_code.get(code)
        if prior_entry is not None:
            p_count, p_games, p_thresh = prior_entry
            if p_games >= PRIOR_MIN_GAMES and (
                p_thresh is None or p_thresh == int(threshold)
            ):
                weight = min(p_games, PRIOR_MAX_WEIGHT_GAMES)
                prior_mean = p_count / p_games
                post_shape = shape_prior + prior_mean * weight + float(total_count)
                post_rate = rate_prior + weight + int(games)
            else:
                post_shape = shape_prior + float(total_count)
                post_rate = rate_prior + int(games)
        else:
            post_shape = shape_prior + float(total_count)
            post_rate = rate_prior + int(games)

        multiplier = (
            1.0
            if (was_home is None or pos is None)
            else mults.get((pos, was_home), 1.0)
        )
        return _negbin_at_least(
            int(threshold), post_shape, post_rate / (post_rate + multiplier)
        )

    def binary_prob(
        self, element: int, b_priors: dict[str, tuple[float, float]]
    ) -> float | None:
        """Compute Beta-Binomial DefCon hit probability for one player."""
        meta = self.player_meta.get(element)
        pos = None if meta is None else meta[1]
        if pos is None or pos not in b_priors:
            return None
        _threshold, _total_count, hits, games = self.player_stats[element]
        alpha_prior, beta_prior = b_priors[pos]
        alpha = alpha_prior + int(hits)
        beta = beta_prior + (int(games) - int(hits))
        return alpha / (alpha + beta)

    def calibrate(
        self, count_prob: float, bins: int, calibration_prior_strength: float
    ) -> float:
        """Shrink one raw count probability towards prior bucket hit rates."""
        if not self.bin_counts:
            return count_prob
        bucket = _prob_bin_index(count_prob, bins)
        n = self.bin_counts.get(bucket, 0)
        hits = self.bin_hits.get(bucket, 0.0)
        return (hits + calibration_prior_strength * count_prob) / (
            n + calibration_prior_strength
        )

    def update_calibration(
        self,
        next_appearances: list[tuple[int, bool | None, float]],
        bins: int,
        priors: dict[str, tuple[float, float]],
        mults: dict[tuple[str, bool], float],
        prob_cache: dict[tuple[int, bool | None], float],
    ) -> None:
        """Accumulate realised next-round appearances into calibration bins."""
        for element, was_home, hit in next_appearances:
            if element not in self.player_stats:
                continue
            key = (element, was_home)
            raw_prob = prob_cache.get(key)
            if raw_prob is None:
                raw_prob = self.count_prob(element, was_home, priors, mults)
                prob_cache[key] = raw_prob
            bucket = _prob_bin_index(raw_prob, bins)
            self.bin_counts[bucket] = self.bin_counts.get(bucket, 0) + 1
            self.bin_hits[bucket] = self.bin_hits.get(bucket, 0.0) + hit


def replay_calibrated_defcon_probabilities(
    history: pl.DataFrame,
    score_gameweeks: range | list[int],
    *,
    prior_strength: float = DEFAULT_PRIOR_STRENGTH,
    min_minutes: int = 1,
    empirical_bayes: bool = True,
    min_games_for_prior: int = 3,
    calibration_bins: int = DEFAULT_COUNT_CALIBRATION_BINS,
    calibration_prior_strength: float = DEFAULT_COUNT_CALIBRATION_PRIOR_STRENGTH,
    prior: pl.DataFrame | None = None,
    venues_by_gw: dict[int, list[tuple[int, bool | None]]] | None = None,
) -> pl.DataFrame:
    """Replay calibrated DefCon count probabilities in a single pass.

    Maintain point-in-time player stats, venue multipliers, and calibration
    buckets across gameweeks ``1..max(score_gameweeks)`` so callers such as
    expected-points backtests avoid refitting DefCon from scratch per week.

    Args:
        history: Enriched per-gameweek history.
        score_gameweeks: As-of gameweeks for which calibrated probabilities are
            emitted.
        prior_strength: Fallback Gamma rate (in games) for small samples.
        min_minutes: Minimum minutes for an eligible DefCon appearance.
        empirical_bayes: Estimate the Gamma rate per position from the data.
        min_games_for_prior: Minimum games for a player to inform the prior.
        calibration_bins: Number of probability buckets for count calibration.
        calibration_prior_strength: Pseudo-prediction strength for each bucket.
        prior: Optional output of :func:`prior_season_defcon` for the previous
            season.
        venues_by_gw: Optional mapping from ``as_of_gw`` to the list of
            ``(element, was_home)`` pairs to score. When omitted, emits both
            ``True`` and ``False`` venues for every eligible player.

    Returns:
        DataFrame with ``as_of_gw``, ``element``, ``was_home``, and calibrated
        ``prob``.
    """
    schema = {
        "as_of_gw": pl.Int64,
        "element": pl.Int64,
        "was_home": pl.Boolean,
        "prob": pl.Float64,
    }
    gws = sorted({int(gw) for gw in score_gameweeks if int(gw) >= 1})
    if history.is_empty() or not gws:
        return pl.DataFrame(schema=schema)

    max_gw = gws[-1]
    score_set = set(gws)
    state = _DefconReplayState(
        history,
        max_state_gw=max_gw,
        min_minutes=min_minutes,
        prior_strength=prior_strength,
        empirical_bayes=empirical_bayes,
        min_games_for_prior=min_games_for_prior,
        prior=prior,
    )
    app_by_round = _appearances_by_round(history, min_minutes, max_round=max_gw + 1)

    out_gw: list[int] = []
    out_el: list[int] = []
    out_home: list[bool | None] = []
    out_prob: list[float] = []

    for gw in range(1, max_gw + 1):
        state.advance(gw)
        if not state.player_stats:
            continue
        priors = state.gamma_priors()
        mults = state.venue_multipliers()
        prob_cache: dict[tuple[int, bool | None], float] = {}

        if gw in score_set:
            if venues_by_gw is None:
                requested = [
                    (el, was_home)
                    for el in sorted(state.player_stats)
                    for was_home in (False, True)
                ]
            else:
                requested = venues_by_gw.get(gw, [])
            for el, was_home in requested:
                if el not in state.player_stats:
                    continue
                key = (el, was_home)
                raw = prob_cache.get(key)
                if raw is None:
                    raw = state.count_prob(el, was_home, priors, mults)
                    prob_cache[key] = raw
                out_gw.append(gw)
                out_el.append(el)
                out_home.append(was_home)
                out_prob.append(
                    state.calibrate(raw, calibration_bins, calibration_prior_strength)
                )

        if gw < max_gw:
            next_app = app_by_round.get(gw + 1)
            if next_app:
                state.update_calibration(
                    next_app, calibration_bins, priors, mults, prob_cache
                )

    if not out_gw:
        return pl.DataFrame(schema=schema)
    return pl.DataFrame(
        {
            "as_of_gw": out_gw,
            "element": out_el,
            "was_home": out_home,
            "prob": out_prob,
        },
        schema=schema,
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
    *,
    include_binary: bool = True,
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
        include_binary: Compute the diagnostic ``binary_prob`` column from the
            same running player stats when True.

    Returns:
        Per-appearance rows with calibrated ``prob``, uncalibrated
        ``count_prob``, optional ``binary_prob``, and realised ``hit``.
    """
    if history.is_empty():
        return pl.DataFrame()
    max_round = cast(int | None, history["round"].max())
    if max_round is None or max_round < 2:
        return pl.DataFrame()
    if gw_range is None:
        gw_range = range(1, max_round)
    score_gameweeks = [gw for gw in gw_range if 1 <= gw < max_round]
    if not score_gameweeks:
        return pl.DataFrame()

    last_gw = max(score_gameweeks)
    score_set = set(score_gameweeks)
    state = _DefconReplayState(
        history,
        max_state_gw=last_gw,
        min_minutes=min_minutes,
        prior_strength=prior_strength,
        empirical_bayes=empirical_bayes,
        min_games_for_prior=min_games_for_prior,
        prior=prior,
    )
    app_by_round = _appearances_by_round(history, min_minutes, max_round=last_gw + 1)

    rows_by_gw: dict[int, list[tuple[object, ...]]] = {}
    for gw in range(1, last_gw + 1):
        state.advance(gw)
        if not state.player_stats:
            continue
        next_app = app_by_round.get(gw + 1)
        if not next_app:
            continue

        priors = state.gamma_priors()
        mults = state.venue_multipliers()
        b_priors = (
            state.binary_priors() if (include_binary and gw in score_set) else None
        )
        prob_cache: dict[tuple[int, bool | None], float] = {}
        binary_cache: dict[int, float | None] = {}

        if gw in score_set:
            gw_rows: list[tuple[object, ...]] = []
            for element, was_home, hit in next_app:
                if element not in state.player_stats:
                    continue
                key = (element, was_home)
                c_prob = prob_cache.get(key)
                if c_prob is None:
                    c_prob = state.count_prob(element, was_home, priors, mults)
                    prob_cache[key] = c_prob
                cal_prob = state.calibrate(
                    c_prob, calibration_bins, calibration_prior_strength
                )
                meta = state.player_meta.get(element)
                web_name, pos, team_name = (
                    (None, None, None) if meta is None else meta[:3]
                )
                _threshold, _total_count, hits, games = state.player_stats[element]
                games_i, hits_i = int(games), int(hits)
                raw_rate = hits_i / games_i
                prefix = (
                    element,
                    web_name,
                    pos,
                    team_name,
                    games_i,
                    hits_i,
                    raw_rate,
                    c_prob,
                    was_home,
                    gw,
                )
                if b_priors is not None:
                    if element not in binary_cache:
                        binary_cache[element] = state.binary_prob(element, b_priors)
                    gw_rows.append(
                        (*prefix, binary_cache[element], gw + 1, hit, cal_prob)
                    )
                else:
                    gw_rows.append((*prefix, gw + 1, hit, cal_prob))
            if gw_rows:
                rows_by_gw[gw] = gw_rows

        if gw < last_gw:
            state.update_calibration(
                next_app, calibration_bins, priors, mults, prob_cache
            )

    ordered_rows: list[tuple[object, ...]] = []
    for gw in score_gameweeks:
        gw_rows_out = rows_by_gw.get(gw)
        if gw_rows_out:
            ordered_rows.extend(gw_rows_out)
    if not ordered_rows:
        return pl.DataFrame()

    schema: dict[str, pl.DataType | type[pl.DataType]] = {
        "element": pl.Int64,
        "web_name": pl.String,
        "position": state.position_dtype,
        "team_name": pl.String,
        "games": pl.UInt32,
        "hits": pl.UInt32,
        "raw_rate": pl.Float64,
        "count_prob": pl.Float64,
        "was_home": pl.Boolean,
        "as_of_gw": pl.Int64,
        **({"binary_prob": pl.Float64} if include_binary else {}),
        "next_round": pl.Int64,
        "hit": pl.Float64,
        "prob": pl.Float64,
    }
    return pl.DataFrame(ordered_rows, schema=schema, orient="row")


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
    position_dtype = history.schema.get("position", pl.String)
    schema: dict[str, pl.DataType | type[pl.DataType]] = {
        "element": pl.Int64,
        "web_name": pl.String,
        "position": position_dtype,
        "team_name": pl.String,
        "games": pl.UInt32,
        "hits": pl.UInt32,
        "raw_rate": pl.Float64,
        "prob": pl.Float64,
        "count_prob": pl.Float64,
        **({"binary_prob": pl.Float64} if include_binary else {}),
        "was_home": pl.Boolean,
        "as_of_gw": pl.Int64,
    }
    if history.is_empty() or as_of_gw < 1:
        return pl.DataFrame(schema=schema)
    max_round = cast(int | None, history["round"].max())
    if max_round is None:
        return pl.DataFrame(schema=schema)

    state_end = min(as_of_gw, max_round)
    state = _DefconReplayState(
        history,
        max_state_gw=state_end,
        min_minutes=min_minutes,
        prior_strength=prior_strength,
        empirical_bayes=empirical_bayes,
        min_games_for_prior=min_games_for_prior,
        prior=prior,
    )
    last_cal_gw = min(as_of_gw - 1, max_round - 1)
    app_by_round = (
        _appearances_by_round(history, min_minutes, max_round=last_cal_gw + 1)
        if last_cal_gw >= 1
        else {}
    )
    for gw in range(1, last_cal_gw + 1):
        state.advance(gw)
        if not state.player_stats:
            continue
        next_app = app_by_round.get(gw + 1)
        if not next_app:
            continue
        priors = state.gamma_priors()
        mults = state.venue_multipliers()
        state.update_calibration(next_app, calibration_bins, priors, mults, {})

    state.advance(state_end)
    if not state.player_stats:
        return pl.DataFrame(schema=schema)

    priors = state.gamma_priors()
    mults = state.venue_multipliers()
    b_priors = state.binary_priors() if include_binary else None

    venues_by_el: dict[int, list[bool | None]] = {}
    if venues is not None and not venues.is_empty():
        unique_venues = (
            venues.select(
                pl.col("element").cast(pl.Int64),
                pl.col("was_home").cast(pl.Boolean),
            )
            .unique()
            .sort("element", "was_home", nulls_last=True)
        )
        for el, was_home in unique_venues.iter_rows():
            if el is not None:
                venues_by_el.setdefault(int(el), []).append(was_home)

    rows: list[tuple[object, ...]] = []
    for el in sorted(state.player_stats):
        meta = state.player_meta.get(el)
        web_name, pos, team_name = (None, None, None) if meta is None else meta[:3]
        _threshold, _total_count, hits, games = state.player_stats[el]
        games_i, hits_i = int(games), int(hits)
        raw_rate = hits_i / games_i
        b_prob = None if b_priors is None else state.binary_prob(el, b_priors)
        for was_home in venues_by_el.get(el, [None]):
            c_prob = state.count_prob(el, was_home, priors, mults)
            cal_prob = state.calibrate(
                c_prob, calibration_bins, calibration_prior_strength
            )
            prefix = (
                el,
                web_name,
                pos,
                team_name,
                games_i,
                hits_i,
                raw_rate,
                cal_prob,
                c_prob,
            )
            rows.append(
                (*prefix, b_prob, was_home, as_of_gw)
                if include_binary
                else (*prefix, was_home, as_of_gw)
            )

    return pl.DataFrame(rows, schema=schema, orient="row")
