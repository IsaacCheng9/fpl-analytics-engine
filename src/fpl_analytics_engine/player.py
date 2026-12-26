"""Build a single player's detail view: per-gameweek form and season history.

Rolling form is point-in-time, like the rest of the engine: at each gameweek
the rolling figures use only that gameweek and the ``window - 1`` before it.
Players are tracked across seasons by their stable ``code``, since the FPL
``element`` id is reassigned every season.
"""

import polars as pl

from fpl_analytics_engine import fixtures
from fpl_analytics_engine.domain import (
    PARTIAL_EXPECTED_STAT_SEASON,
    PARTIAL_EXPECTED_STAT_START_GW,
)

DEFAULT_ROLLING_WINDOW = 5
_ATTACKING_STATS = {
    "xg": "expected_goals",
    "xa": "expected_assists",
    "xgi": "expected_goal_involvements",
}
_OPTIONAL_MATCH_COLUMNS = {
    "was_home": pl.Boolean,
    "goals_scored": pl.Int64,
    "assists": pl.Int64,
    "bonus": pl.Int64,
}


def _has_expected_stats() -> pl.Expr:
    """Return whether a row belongs to a gameweek with expected stats."""
    return (pl.col("season") != PARTIAL_EXPECTED_STAT_SEASON) | (
        pl.col("round") >= PARTIAL_EXPECTED_STAT_START_GW
    )


def _observed(column: str) -> pl.Expr:
    """Return whether a row has a usable value for one expected stat."""
    return _has_expected_stats() & pl.col(column).is_not_null()


def _match_order(frame: pl.DataFrame) -> list[str]:
    """Return the columns that put one player's season in playing order."""
    return [name for name in ("round", "kickoff_time") if name in frame.columns]


def _per_90(total: str, minutes: str) -> pl.Expr:
    """Build a per-90 rate that is null when no minutes were observed."""
    return pl.when(pl.col(minutes) > 0).then(pl.col(total) / pl.col(minutes) * 90)


def _attach_match_context(
    frame: pl.DataFrame, teams: pl.DataFrame | None
) -> pl.DataFrame:
    """Attach optional match context and season-specific opponent names."""
    optional_exprs = [
        (
            pl.col(name).cast(dtype)
            if name in frame.columns
            else pl.lit(None, dtype=dtype)
        ).alias(name)
        for name, dtype in _OPTIONAL_MATCH_COLUMNS.items()
    ]
    result = frame.with_columns(optional_exprs)
    existing_opponent_cols = [
        name
        for name in ("opponent_name", "opponent_short_name")
        if name in result.columns
    ]
    if existing_opponent_cols:
        result = result.drop(existing_opponent_cols)

    labels = (
        fixtures.team_labels(teams)
        if teams is not None
        else pl.DataFrame(
            schema={"id": pl.Int64, "name": pl.String, "short_name": pl.String}
        )
    )
    if "opponent_team" not in result.columns or labels.is_empty():
        return result.with_columns(
            pl.lit(None, dtype=pl.String).alias("opponent_name"),
            pl.lit(None, dtype=pl.String).alias("opponent_short_name"),
        )

    opponents = labels.select(
        pl.col("id").alias("opponent_team"),
        pl.col("name").alias("opponent_name"),
        pl.col("short_name").alias("opponent_short_name"),
    )
    return result.with_columns(pl.col("opponent_team").cast(pl.Int64)).join(
        opponents, on="opponent_team", how="left"
    )


def player_gameweeks(
    season_history: pl.DataFrame,
    window: int,
    teams: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Compute per-gameweek detail for one player within a single season.

    Args:
        season_history: One player's rows for a single season.
        window: Number of gameweeks in the rolling window, including all
            double-gameweek fixtures without backfilling blank gameweeks.
        teams: Season-specific team metadata for resolving ``opponent_team``
            ids to names and short names. Leave null when unavailable.

    Returns:
        The rows sorted by gameweek, with a ``price`` column, optional match
        context, rolling expected attacking output per 90, and the rolling
        mean defensive-contribution count over the trailing ``window``
        gameweeks. Every fixture in a double gameweek shares the same
        end-of-gameweek rolling figures.
    """
    window_size = f"{window}i"
    result = (
        season_history.sort(_match_order(season_history))
        .with_columns(
            (pl.col("value") / 10).alias("price"),
            *(
                pl.when(_observed(column)).then(pl.col(column)).alias(column)
                for column in _ATTACKING_STATS.values()
            ),
            # Pair each stat with only the minutes it was observed over, so a
            # missing value never dilutes the rolling rate.
            *(
                pl.when(_observed(column))
                .then(pl.col("minutes"))
                .otherwise(0)
                .alias(f"_{metric}_minutes")
                for metric, column in _ATTACKING_STATS.items()
            ),
            # Exclude 0-minute rows from rolling DefCon averages while keeping
            # the raw per-gameweek defensive_contribution column intact.
            pl.when(pl.col("minutes") > 0)
            .then(pl.col("defensive_contribution").cast(pl.Float64))
            .otherwise(None)
            .alias("_appeared_defcon"),
        )
        .with_columns(
            *(
                pl.col(column)
                .rolling_sum_by("round", window_size=window_size, min_samples=1)
                .alias(f"_rolling_{metric}")
                for metric, column in _ATTACKING_STATS.items()
            ),
            *(
                pl.col(f"_{metric}_minutes")
                .rolling_sum_by("round", window_size=window_size, min_samples=1)
                .alias(f"_rolling_{metric}_minutes")
                for metric in _ATTACKING_STATS
            ),
            # Mean defensive-contribution count per appearance - a continuous
            # trend that stays informative below the points threshold, unlike a
            # hit-rate that is flat at 0 for most attacking players.
            pl.col("_appeared_defcon")
            .rolling_mean_by("round", window_size=window_size, min_samples=1)
            .alias("rolling_defcon"),
        )
        .with_columns(
            _per_90(f"_rolling_{metric}", f"_rolling_{metric}_minutes").alias(
                f"rolling_{metric}90"
            )
            for metric in _ATTACKING_STATS
        )
        .drop(
            "_appeared_defcon",
            *(f"_{metric}_minutes" for metric in _ATTACKING_STATS),
            *(f"_rolling_{metric}" for metric in _ATTACKING_STATS),
            *(f"_rolling_{metric}_minutes" for metric in _ATTACKING_STATS),
        )
    )
    return _attach_match_context(result, teams)


def season_summaries(player_history: pl.DataFrame) -> pl.DataFrame:
    """Per-season aggregates for one player across every archived season.

    Args:
        player_history: All of a single player's rows, across seasons.

    Returns:
        One row per season with full-season games (every club fixture row),
        appearances (rows with minutes), minutes, points, points per million at
        the closing price, expected attacking output per 90, and DefCon hit-rate
        (null where DefCon data does not exist), sorted by season.
        Expected-stat rates use only the minutes where each stat was observed,
        so 2022-23 counts GW16 onward because the archive has no expected stats
        before then.
    """
    return (
        player_history.group_by("season")
        .agg(
            pl.len().alias("games"),
            (pl.col("minutes") > 0).sum().alias("appearances"),
            pl.col("minutes").sum().alias("minutes"),
            pl.col("total_points").sum().alias("points"),
            *(
                pl.col(column).filter(_observed(column)).sum().alias(f"_{metric}")
                for metric, column in _ATTACKING_STATS.items()
            ),
            *(
                pl.col("minutes")
                .filter(_observed(column))
                .sum()
                .alias(f"_{metric}_minutes")
                for metric, column in _ATTACKING_STATS.items()
            ),
            # Order doubles by kickoff so the later fixture sets the price.
            (pl.col("value").sort_by(_match_order(player_history)).last() / 10).alias(
                "_price"
            ),
            pl.col("defcon_hit")
            .filter(pl.col("minutes") > 0)
            .sum()
            .alias("_defcon_hits"),
            pl.col("defcon_hit")
            .filter(pl.col("minutes") > 0)
            .count()
            .alias("_defcon_games"),
        )
        .with_columns(
            *(
                _per_90(f"_{metric}", f"_{metric}_minutes").alias(f"{metric}90")
                for metric in _ATTACKING_STATS
            ),
            pl.when(pl.col("_price") > 0)
            .then(pl.col("points") / pl.col("_price"))
            .otherwise(None)
            .alias("points_per_million"),
            pl.when(pl.col("_defcon_games") > 0)
            .then(pl.col("_defcon_hits") / pl.col("_defcon_games"))
            .otherwise(None)
            .alias("defcon_hit_rate"),
        )
        .sort("season")
        .drop(
            "_price",
            "_defcon_hits",
            "_defcon_games",
            *(f"_{metric}" for metric in _ATTACKING_STATS),
            *(f"_{metric}_minutes" for metric in _ATTACKING_STATS),
        )
    )
