"""Backfill historical season data from the vaastav archive for comparison.

Only seasons from 2022-23 carry expected stats (xG/xA/xGI/xGC), and
defensive-contribution data does not exist before 2025-26, so the DefCon
columns are written null. The adapter maps vaastav's merged per-gameweek CSV
into the same enriched schema the analytics layer consumes, so the same
form functions work across seasons.
"""

import io
from pathlib import Path

import polars as pl
import requests

from fpl_analytics_engine import data

VAASTAV_URL = (
    "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
    "master/data/{season}/gws/merged_gw.csv"
)
# Maps the season's element id to the stable player code and FPL web_name, so
# historical seasons can be matched to the current one by code (element ids are
# reassigned each season and merged_gw only carries a full name, not web_name).
VAASTAV_PLAYERS_URL = (
    "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
    "master/data/{season}/players_raw.csv"
)
# Historical seasons with expected stats; earlier seasons lack them and are not
# useful here. The current live-archived season is detected from ``data/``.
SEASONS = ["2022-23", "2023-24", "2024-25"]
REQUEST_TIMEOUT_SECONDS = 30
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; fpl-analytics-engine/0.1)"}

# vaastav labels keepers GKP; align with the project's position vocabulary.
VAASTAV_POSITION_MAP = {
    "GKP": "GK",
    "GK": "GK",
    "DEF": "DEF",
    "MID": "MID",
    "FWD": "FWD",
    "AM": "MNG",
    "MNG": "MNG",
}
POSITION_DTYPE = pl.Enum(["GK", "DEF", "MID", "FWD", "MNG"])
# FPL rounds xG, xA, and xGI independently to two decimal places, so valid
# rows can legitimately differ by up to 0.01.
XGI_RECONCILIATION_TOLERANCE = 0.01
XGI_FLOAT_EPSILON = 1e-9
CANONICAL_COLUMNS = [
    "element",
    "code",
    "round",
    "kickoff_time",
    "minutes",
    "total_points",
    "value",
    "expected_goals",
    "expected_assists",
    "expected_goal_involvements",
    "expected_goals_conceded",
    "web_name",
    "position",
    "team_name",
    "defcon_hit",
    "defcon_threshold",
    "defensive_contribution",
    "season",
]


def repair_corrupt_xgi(frame: pl.DataFrame) -> pl.DataFrame:
    """Reconstruct corrupt expected_goal_involvements from xG and xA.

    Upstream vaastav snapshots occasionally record zero or mismatched xGI
    values (for example every 2022-23 GW29 row has xGI == 0.0 despite valid
    xG and xA). Rows whose xGI is null, differs from ``xG + xA`` by more than
    the 0.01 two-decimal rounding tolerance, or belongs to a gameweek whose
    xGI column was entirely zeroed out are reconstructed as
    ``(expected_goals + expected_assists).round(2)``. Legitimate FPL values
    within the rounding tolerance are preserved untouched.

    Args:
        frame: Per-gameweek frame containing ``round``, ``expected_goals``,
            ``expected_assists``, and ``expected_goal_involvements``.

    Returns:
        Frame with corrupt ``expected_goal_involvements`` values repaired.
    """
    xg = pl.col("expected_goals")
    xa = pl.col("expected_assists")
    xgi = pl.col("expected_goal_involvements")
    expected_sum = xg + xa
    reconstructed = expected_sum.round(2)
    finite_components = xg.is_finite().fill_null(False) & xa.is_finite().fill_null(
        False
    )
    out_of_tolerance = finite_components & (
        (xgi - expected_sum).abs() > XGI_RECONCILIATION_TOLERANCE + XGI_FLOAT_EPSILON
    ).fill_null(False)
    # Only repair within-tolerance 0.01 rows in an all-zero round when the
    # round also contains at least one unequivocal xGI mismatch (like GW29).
    round_xgi_zeroed = (
        (xgi.fill_null(0.0).abs().sum().over("round") == 0.0)
        & out_of_tolerance.any().over("round")
        & (reconstructed > 0.0)
    )
    needs_repair = finite_components & (
        xgi.is_null()
        | (~xgi.is_finite()).fill_null(False)
        | out_of_tolerance
        | round_xgi_zeroed
    )
    return frame.with_columns(
        pl.when(needs_repair)
        .then(reconstructed)
        .otherwise(xgi)
        .alias("expected_goal_involvements")
    )


def adapt_vaastav_season(
    raw: pl.DataFrame, players_raw: pl.DataFrame, season: str
) -> pl.DataFrame:
    """Map a vaastav merged-gameweek frame to the enriched schema.

    Args:
        raw: The raw ``merged_gw.csv`` contents for one season.
        players_raw: The season's ``players_raw.csv``, providing the stable
            ``code`` and FPL ``web_name`` for each element id.
        season: Season label (e.g. '2024-25') to stamp on every row.

    Returns:
        An enriched per-gameweek frame with null DefCon columns, keyed by the
        stable player code and the FPL web_name.
    """
    player_meta = players_raw.select(
        pl.col("id").cast(pl.Int64).alias("element"),
        pl.col("code").cast(pl.Int64),
        pl.col("web_name").cast(pl.String),
    )
    return (
        raw.select(
            pl.col("element").cast(pl.Int64),
            pl.col("round").cast(pl.Int64),
            pl.col("kickoff_time").cast(pl.String),
            pl.col("minutes").cast(pl.Int64),
            pl.col("total_points").cast(pl.Int64),
            pl.col("value").cast(pl.Int64),
            pl.col("expected_goals").cast(pl.Float64),
            pl.col("expected_assists").cast(pl.Float64),
            pl.col("expected_goal_involvements").cast(pl.Float64),
            pl.col("expected_goals_conceded").cast(pl.Float64),
            pl.col("position")
            .replace_strict(VAASTAV_POSITION_MAP, default=None)
            .cast(POSITION_DTYPE)
            .alias("position"),
            pl.col("team").cast(pl.String).alias("team_name"),
        )
        .pipe(repair_corrupt_xgi)
        # Stable code and FPL web_name come from players_raw, not merged_gw
        # (whose `name` is the full name and does not match the current season).
        .join(player_meta, on="element", how="left")
        .with_columns(
            pl.lit(None, dtype=pl.Boolean).alias("defcon_hit"),
            pl.lit(None, dtype=pl.Int64).alias("defcon_threshold"),
            pl.lit(None, dtype=pl.Int64).alias("defensive_contribution"),
            pl.lit(season).alias("season"),
        )
        .select(CANONICAL_COLUMNS)
    )


def _fetch_csv(url: str) -> pl.DataFrame:
    """Download and parse a CSV from the vaastav archive."""
    response = requests.get(url, headers=HEADERS, timeout=REQUEST_TIMEOUT_SECONDS)
    response.raise_for_status()
    return pl.read_csv(
        io.BytesIO(response.content), encoding="utf8-lossy", infer_schema_length=None
    )


def fetch_vaastav_season(season: str) -> pl.DataFrame:
    """Download one season's merged-gameweek CSV from the vaastav archive."""
    return _fetch_csv(VAASTAV_URL.format(season=season))


def fetch_vaastav_players(season: str) -> pl.DataFrame:
    """Download one season's ``players_raw.csv`` from the vaastav archive."""
    return _fetch_csv(VAASTAV_PLAYERS_URL.format(season=season))


def _stamp_current_season(enriched: pl.DataFrame, season: str) -> pl.DataFrame:
    """Stamp the full current-season enriched frame for cross-season loading."""
    return enriched.with_columns(
        pl.col("position").cast(POSITION_DTYPE),
        pl.lit(season).alias("season"),
    )


def backfill(
    data_dir: Path = Path("data"), current_season: str | None = None
) -> dict[str, Path]:
    """Archive each historical season plus a canonical view of the current one.

    Args:
        data_dir: Root directory holding per-season folders.
        current_season: Live-archived season to canonicalise. Detected from
            ``data_dir`` when not supplied.

    Returns:
        A mapping of season to the ``enriched.parquet`` path written.
    """
    paths: dict[str, Path] = {}
    for season in SEASONS:
        enriched = adapt_vaastav_season(
            fetch_vaastav_season(season), fetch_vaastav_players(season), season
        )
        path = data_dir / season / "enriched.parquet"
        path.parent.mkdir(parents=True, exist_ok=True)
        enriched.write_parquet(path)
        paths[season] = path
        print(f"Wrote {season}: {enriched.height} rows -> {path}")

    # Re-express the live-archived current season in the same schema. This is
    # deliberately detected so the July rollover does not require code edits.
    live_season = current_season or data.latest_archived_season(data_dir)
    current_dir = data_dir / live_season
    history_path = current_dir / "player_gw_history.parquet"
    if history_path.exists():
        raw_history = data.load_player_history(current_dir)
        if raw_history.height:
            current = _stamp_current_season(
                data.enrich_history(
                    raw_history,
                    data.load_players(current_dir),
                    data.load_teams(current_dir),
                    data.load_fixtures(current_dir),
                ),
                live_season,
            )
            current_path = current_dir / "enriched.parquet"
            current.write_parquet(current_path)
            paths[live_season] = current_path
            print(f"Wrote {live_season}: {current.height} rows -> {current_path}")
        else:
            print(f"Skipped {live_season}: no per-gameweek history yet")
    return paths


if __name__ == "__main__":
    backfill()
