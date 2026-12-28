"""Backfill historical season data from the vaastav archive for comparison.

Only seasons from 2022-23 carry expected stats (xG/xA/xGI/xGC), and
defensive-contribution data does not exist before 2025-26, so the DefCon
columns are written null. The adapter maps vaastav's merged per-gameweek CSV
into the same enriched schema the analytics layer consumes, so the same
form functions work across seasons.
"""

import io
from collections.abc import Sequence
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
VAASTAV_TEAMS_URL = (
    "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
    "master/data/{season}/teams.csv"
)
VAASTAV_FIXTURES_URL = (
    "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
    "master/data/{season}/fixtures.csv"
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
# Per-fixture match-context columns matching live enriched snapshots (2025-26+).
MATCH_CONTEXT_SCHEMA: dict[str, type[pl.DataType]] = {
    "fixture": pl.Int64,
    "team": pl.Int64,
    "opponent_team": pl.Int64,
    "was_home": pl.Boolean,
    "team_h": pl.Int64,
    "team_a": pl.Int64,
    "team_h_score": pl.Int64,
    "team_a_score": pl.Int64,
    "goals_scored": pl.Int64,
    "assists": pl.Int64,
    "clean_sheets": pl.Int64,
    "goals_conceded": pl.Int64,
    "saves": pl.Int64,
    "bonus": pl.Int64,
}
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
    *MATCH_CONTEXT_SCHEMA,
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


def _optional_int(frame: pl.DataFrame, name: str) -> pl.Expr:
    """Select an optional integer column, falling back to typed nulls."""
    if name not in frame.columns:
        return pl.lit(None, dtype=pl.Int64).alias(name)
    return pl.col(name).cast(pl.Int64).alias(name)


def _optional_bool(frame: pl.DataFrame, name: str) -> pl.Expr:
    """Select an optional boolean column, parsing string values if needed."""
    if name not in frame.columns:
        return pl.lit(None, dtype=pl.Boolean).alias(name)
    if frame.schema[name] == pl.String:
        return (
            pl.col(name)
            .str.strip_chars()
            .str.to_lowercase()
            .replace_strict({"true": True, "false": False}, default=None)
            .cast(pl.Boolean)
            .alias(name)
        )
    return pl.col(name).cast(pl.Boolean).alias(name)


def adapt_vaastav_season(
    raw: pl.DataFrame,
    players_raw: pl.DataFrame,
    season: str,
    teams_raw: pl.DataFrame | None = None,
    fixtures_raw: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Map a vaastav merged-gameweek frame to the enriched schema.

    When ``fixtures_raw`` is supplied, ``team``, ``team_h``, ``team_a``, and
    ``opponent_team`` are derived from the fixture table using ``was_home`` so
    mid-season transfers keep their fixture-time club. When ``teams_raw`` is
    also supplied, ``team_name`` resolves from the fixture-time club id and
    name lookup serves as a fallback if ``fixtures_raw`` is omitted.

    Args:
        raw: The raw ``merged_gw.csv`` contents for one season.
        players_raw: The season's ``players_raw.csv``, providing the stable
            ``code`` and FPL ``web_name`` for each element id.
        season: Season label (e.g. '2024-25') to stamp on every row.
        teams_raw: Optional ``teams.csv`` providing club ``id`` and ``name``.
        fixtures_raw: Optional ``fixtures.csv`` providing ``id``, ``team_h``,
            ``team_a``, and optional fixture scores.

    Returns:
        An enriched per-gameweek frame with match-context columns matching
        live snapshots and null DefCon columns, keyed by the stable player
        code and the FPL web_name.
    """
    player_meta = players_raw.select(
        pl.col("id").cast(pl.Int64).alias("element"),
        pl.col("code").cast(pl.Int64),
        pl.col("web_name").cast(pl.String),
    )
    frame = (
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
            pl.col("team").cast(pl.String).alias("_raw_team_name"),
            _optional_int(raw, "fixture"),
            _optional_int(raw, "opponent_team"),
            _optional_bool(raw, "was_home"),
            _optional_int(raw, "team_h_score"),
            _optional_int(raw, "team_a_score"),
            _optional_int(raw, "goals_scored"),
            _optional_int(raw, "assists"),
            _optional_int(raw, "clean_sheets"),
            _optional_int(raw, "goals_conceded"),
            _optional_int(raw, "saves"),
            _optional_int(raw, "bonus"),
        )
        .pipe(repair_corrupt_xgi)
        # Stable code and FPL web_name come from players_raw, not merged_gw
        # (whose `name` is the full name and does not match the current season).
        .join(player_meta, on="element", how="left")
    )

    if fixtures_raw is not None and {"id", "team_h", "team_a"}.issubset(
        fixtures_raw.columns
    ):
        fixture_meta = fixtures_raw.select(
            pl.col("id").cast(pl.Int64).alias("fixture"),
            pl.col("team_h").cast(pl.Int64).alias("_fix_team_h"),
            pl.col("team_a").cast(pl.Int64).alias("_fix_team_a"),
            _optional_int(fixtures_raw, "team_h_score").alias("_fix_team_h_score"),
            _optional_int(fixtures_raw, "team_a_score").alias("_fix_team_a_score"),
        )
        frame = frame.join(fixture_meta, on="fixture", how="left", validate="m:1")
    else:
        frame = frame.with_columns(
            pl.lit(None, dtype=pl.Int64).alias("_fix_team_h"),
            pl.lit(None, dtype=pl.Int64).alias("_fix_team_a"),
            pl.lit(None, dtype=pl.Int64).alias("_fix_team_h_score"),
            pl.lit(None, dtype=pl.Int64).alias("_fix_team_a_score"),
        )

    has_teams = teams_raw is not None and {"id", "name"}.issubset(teams_raw.columns)
    if has_teams and teams_raw is not None:
        team_by_name = teams_raw.select(
            pl.col("name").cast(pl.String).alias("_raw_team_name"),
            pl.col("id").cast(pl.Int64).alias("_name_team"),
        )
        frame = frame.join(
            team_by_name, on="_raw_team_name", how="left", validate="m:1"
        )
    else:
        frame = frame.with_columns(pl.lit(None, dtype=pl.Int64).alias("_name_team"))

    # Prefer fixture-time club id from fixtures.csv so mid-season transfers
    # never inherit a player's end-of-season team label.
    fixture_team = (
        pl.when(pl.col("was_home"))
        .then(pl.col("_fix_team_h"))
        .when(~pl.col("was_home"))
        .then(pl.col("_fix_team_a"))
        .otherwise(None)
    )
    fixture_opponent = (
        pl.when(pl.col("was_home"))
        .then(pl.col("_fix_team_a"))
        .when(~pl.col("was_home"))
        .then(pl.col("_fix_team_h"))
        .otherwise(None)
    )
    frame = frame.with_columns(
        pl.coalesce(fixture_team, pl.col("_name_team")).cast(pl.Int64).alias("team"),
        pl.coalesce(fixture_opponent, pl.col("opponent_team"))
        .cast(pl.Int64)
        .alias("opponent_team"),
        pl.coalesce(pl.col("team_h_score"), pl.col("_fix_team_h_score"))
        .cast(pl.Int64)
        .alias("team_h_score"),
        pl.coalesce(pl.col("team_a_score"), pl.col("_fix_team_a_score"))
        .cast(pl.Int64)
        .alias("team_a_score"),
    ).with_columns(
        pl.coalesce(
            pl.col("_fix_team_h"),
            pl.when(pl.col("was_home"))
            .then(pl.col("team"))
            .when(~pl.col("was_home"))
            .then(pl.col("opponent_team"))
            .otherwise(None),
        )
        .cast(pl.Int64)
        .alias("team_h"),
        pl.coalesce(
            pl.col("_fix_team_a"),
            pl.when(pl.col("was_home"))
            .then(pl.col("opponent_team"))
            .when(~pl.col("was_home"))
            .then(pl.col("team"))
            .otherwise(None),
        )
        .cast(pl.Int64)
        .alias("team_a"),
    )

    if has_teams and teams_raw is not None:
        team_by_id = teams_raw.select(
            pl.col("id").cast(pl.Int64).alias("team"),
            pl.col("name").cast(pl.String).alias("_fixture_team_name"),
        )
        frame = frame.join(
            team_by_id, on="team", how="left", validate="m:1"
        ).with_columns(
            pl.coalesce(pl.col("_fixture_team_name"), pl.col("_raw_team_name"))
            .cast(pl.String)
            .alias("team_name")
        )
    else:
        frame = frame.with_columns(
            pl.col("_raw_team_name").cast(pl.String).alias("team_name")
        )

    return frame.with_columns(
        pl.lit(None, dtype=pl.Boolean).alias("defcon_hit"),
        pl.lit(None, dtype=pl.Int64).alias("defcon_threshold"),
        pl.lit(None, dtype=pl.Int64).alias("defensive_contribution"),
        pl.lit(season).alias("season"),
    ).select(CANONICAL_COLUMNS)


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


def fetch_vaastav_teams(season: str) -> pl.DataFrame:
    """Download one season's ``teams.csv`` from the vaastav archive."""
    return _fetch_csv(VAASTAV_TEAMS_URL.format(season=season))


def fetch_vaastav_fixtures(season: str) -> pl.DataFrame:
    """Download one season's ``fixtures.csv`` from the vaastav archive."""
    return _fetch_csv(VAASTAV_FIXTURES_URL.format(season=season))


def _stamp_current_season(enriched: pl.DataFrame, season: str) -> pl.DataFrame:
    """Stamp the full current-season enriched frame for cross-season loading."""
    return enriched.with_columns(
        pl.col("position").cast(POSITION_DTYPE),
        pl.lit(season).alias("season"),
    )


def backfill(
    data_dir: Path = Path("data"),
    current_season: str | None = None,
    seasons: Sequence[str] | None = None,
) -> dict[str, Path]:
    """Archive each historical season plus a canonical view of the current one.

    Args:
        data_dir: Root directory holding per-season folders.
        current_season: Live-archived season to canonicalise. Detected from
            ``data_dir`` when not supplied.
        seasons: Historical seasons to fetch from vaastav. Defaults to
            :data:`SEASONS`.

    Returns:
        A mapping of season to the ``enriched.parquet`` path written.
    """
    paths: dict[str, Path] = {}
    for season in SEASONS if seasons is None else seasons:
        enriched = adapt_vaastav_season(
            fetch_vaastav_season(season),
            fetch_vaastav_players(season),
            season,
            fetch_vaastav_teams(season),
            fetch_vaastav_fixtures(season),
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
