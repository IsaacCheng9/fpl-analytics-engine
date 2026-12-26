"""Archive and refresh FPL per-gameweek data via the live API.

The FPL API only retains the current season's per-gameweek detail. When the
next season launches (around mid-July) the element-summary history is wiped, so
this module snapshots the season to local Parquet files for later analysis. The
same ingestion is re-runnable through the season: it auto-detects the current
season label, refreshes the served ``enriched.parquet`` snapshot, and is
resilient to the early-season cold start when no gameweeks have been played.
"""

import json
import time
from datetime import UTC, datetime
from pathlib import Path

import polars as pl

from fpl_analytics_engine import app, data, snapshots

# Politeness delay between element-summary requests (community norm ~1 req/s).
REQUEST_DELAY_SECONDS = 1.0
DEFAULT_DATA_ROOT = Path("data")
EMPTY_HISTORY_SCHEMA = {"element": pl.Int64}
REQUIRED_RAW_SNAPSHOT_FILES = (
    "players.parquet",
    "teams.parquet",
    "events.parquet",
    "fixtures.parquet",
    "player_gw_history.parquet",
)


def detect_season(events: list[dict]) -> str:
    """Derive the season label (e.g. '2025-26') from the bootstrap events.

    Use the earliest gameweek deadline year as the season start, so the label
    follows the live API across the July rollover without manual edits.

    Args:
        events: The bootstrap ``events`` records, each with a deadline time.

    Returns:
        The season label in ``YYYY-YY`` form.

    Raises:
        ValueError: If no event carries a parseable deadline time.
    """
    years: list[int] = []
    for event in events:
        deadline = event.get("deadline_time")
        if not deadline:
            continue
        if not isinstance(deadline, str) or len(deadline) < 4:
            raise ValueError("Event deadline_time must be an ISO date string")
        years.append(int(deadline[:4]))
    if not years:
        raise ValueError("No event deadline times to infer the season from")
    start = min(years)
    return f"{start}-{(start + 1) % 100:02d}"


def _flatten_nested(records: list[dict]) -> list[dict]:
    """JSON-encode nested values so the table writes cleanly to Parquet.

    Some bootstrap fields (e.g. a gameweek's ``overrides`` or ``chip_plays``)
    arrive as dicts or lists, which Polars cannot always represent as a
    writable Parquet column. Encoding them as JSON strings preserves the data
    while keeping a flat, portable schema.

    Args:
        records: The raw records decoded from the FPL API.

    Returns:
        The records with any dict or list value replaced by its JSON string.
    """
    return [
        {
            key: json.dumps(value) if isinstance(value, dict | list) else value
            for key, value in record.items()
        }
        for record in records
    ]


def completed_gameweek_ids(events: list[dict]) -> set[int]:
    """Return gameweeks whose results have been finalised by FPL.

    The scheduled data refresh workflow uses this to decide whether a refresh
    would add anything, so it must stay in step with what archiving keeps.

    Args:
        events: The bootstrap-static ``events`` list.

    Returns:
        IDs of gameweeks marked both finished and data-checked.
    """
    return {
        int(event["id"])
        for event in events
        if event.get("finished") is True and event.get("data_checked") is True
    }


def needs_season_refresh(
    data_root: Path, events: list[dict]
) -> tuple[str, int, int, bool]:
    """Determine whether the live season needs a scheduled snapshot refresh.

    Trigger a refresh when FPL has finalised a newer gameweek than the local
    archive holds, when the detected season directory is missing any required
    raw snapshot (for example, a newly launched preseason before GW1 finishes),
    or when ``enriched.parquet`` is missing once at least one gameweek has been
    archived.

    Args:
        data_root: Root directory holding per-season snapshot folders.
        events: Bootstrap-static ``events`` records for the live season.

    Returns:
        A tuple ``(season, archived_gw, finalised_gw, stale)``.
    """
    season = detect_season(events)
    finalised_gw = max(completed_gameweek_ids(events), default=0)
    season_dir = data_root / season
    history_path = season_dir / "player_gw_history.parquet"
    history = pl.read_parquet(history_path) if history_path.exists() else pl.DataFrame()
    # Preseason snapshots hold an empty history without a round column.
    raw_archived = history["round"].max() if "round" in history.columns else None
    archived_gw = (
        raw_archived
        if isinstance(raw_archived, int) and not isinstance(raw_archived, bool)
        else 0
    )
    missing_raw = any(
        not (season_dir / filename).exists() for filename in REQUIRED_RAW_SNAPSHOT_FILES
    )
    missing_enriched = (
        archived_gw > 0 and not (season_dir / "enriched.parquet").exists()
    )
    stale = finalised_gw > archived_gw or missing_raw or missing_enriched
    return season, archived_gw, finalised_gw, stale


def _build_enriched(output_dir: Path) -> Path | None:
    """Build the served ``enriched.parquet`` snapshot from the raw Parquet.

    The enriched view joins player and team metadata onto the per-gameweek
    history and derives the DefCon hit flag, so the API and UI read it directly.

    Args:
        output_dir: Season directory holding the raw Parquet files.

    Returns:
        The path written, or ``None`` if there is no per-gameweek history yet
        (the early-season cold start before any matches are played).
    """
    history = data.load_player_history(output_dir)
    if history.height == 0:
        print("No per-gameweek history yet (early season); skipped enriched build")
        return None
    season = detect_season(data.load_events(output_dir).to_dicts())
    enriched = data.prepare_history(output_dir).with_columns(
        pl.lit(season).alias("season")
    )
    path = output_dir / "enriched.parquet"
    enriched.write_parquet(path)
    return path


def archive_season(
    output_dir: Path,
    request_delay: float = REQUEST_DELAY_SECONDS,
    limit: int | None = None,
    *,
    bootstrap: dict | None = None,
    enrich: bool = True,
) -> dict[str, Path]:
    """Archive the current FPL season to Parquet files.

    Fetch the bootstrap-static snapshot (players, teams, gameweeks), the
    fixtures, and every player's per-gameweek history, then write them to
    ``output_dir``. Re-runnable: each call overwrites the season's snapshot.

    Args:
        output_dir: Directory to write the Parquet files into; created if it
            does not exist.
        request_delay: Seconds to sleep between per-player requests to stay
            within polite rate limits.
        limit: Optional cap on the number of players to fetch, useful for a
            quick smoke test before a full run.
        bootstrap: A pre-fetched bootstrap payload to reuse, avoiding a second
            request when the caller has already fetched it (e.g. to detect the
            season). Fetched if not supplied.
        enrich: Whether to also build the served ``enriched.parquet`` snapshot.

    Returns:
        A mapping of dataset name to the Parquet file path written. Includes
        ``enriched`` when history exists, and ``fixture_snapshots`` and
        ``player_snapshots`` when preserved or updated.
    """
    if bootstrap is None:
        bootstrap = app.get_fpl_data()
    players = pl.DataFrame(
        _flatten_nested(bootstrap["elements"]), infer_schema_length=None
    )
    teams = pl.DataFrame(_flatten_nested(bootstrap["teams"]), infer_schema_length=None)
    events = pl.DataFrame(
        _flatten_nested(bootstrap["events"]), infer_schema_length=None
    )
    fixtures = pl.DataFrame(
        _flatten_nested(app.get_fixtures()), infer_schema_length=None
    )

    # Timestamp both feeds before the per-player requests take minutes.
    observed_at = datetime.now(UTC).isoformat()
    histories: list[dict] = []
    completed_gameweeks = completed_gameweek_ids(bootstrap["events"])
    if completed_gameweeks:
        element_ids = [element["id"] for element in bootstrap["elements"]]
        if limit is not None:
            element_ids = element_ids[:limit]

        total = len(element_ids)
        for index, element_id in enumerate(element_ids, start=1):
            for row in app.get_player_history(element_id):
                if row.get("round") not in completed_gameweeks:
                    continue
                # Guarantee the player id is present on every row for joins.
                row["element"] = element_id
                histories.append(row)
            if index % 100 == 0 or index == total:
                print(f"Fetched per-gameweek history for {index}/{total} players")
            time.sleep(request_delay)
    else:
        print("No completed and checked gameweeks; skipped per-player history fetches")

    history = (
        pl.DataFrame(_flatten_nested(histories), infer_schema_length=None)
        if histories
        else pl.DataFrame(schema=EMPTY_HISTORY_SCHEMA)
    )

    if completed_gameweeks and history.is_empty():
        raise ValueError("Completed gameweeks exist but no player history was returned")
    previous_path = output_dir / "player_gw_history.parquet"
    if previous_path.exists():
        previous = pl.read_parquet(previous_path)
        if not previous.is_empty():
            keys = ["element", "fixture", "round"]
            if (
                history.is_empty()
                or previous.join(history.select(keys), on=keys, how="anti").height
            ):
                raise ValueError("Refresh would discard previously archived history")

    observation_gw = max(completed_gameweeks) if completed_gameweeks else None
    with snapshots.stage_snapshot(output_dir) as staged:
        paths = _write_snapshot(
            staged,
            players,
            teams,
            events,
            fixtures,
            history,
            enrich,
            observation_gw=observation_gw,
            observed_at=observed_at,
        )
        snapshots.publish_snapshot(staged, output_dir)
    return {name: output_dir / path.name for name, path in paths.items()}


REQUIRED_FIXTURE_SNAPSHOT_COLUMNS = (
    "id",
    "team_h",
    "team_a",
    "team_h_difficulty",
    "team_a_difficulty",
)
REQUIRED_FIXTURE_SNAPSHOT_SCHEMA_COLUMNS = (
    *REQUIRED_FIXTURE_SNAPSHOT_COLUMNS,
    "event",
)


def _build_fixture_snapshot(
    fixtures: pl.DataFrame, observation_gw: int, observed_at: str
) -> pl.DataFrame:
    """Project and validate fixture rows onto the point-in-time schema."""
    if fixtures.is_empty():
        return pl.DataFrame(schema=data.FIXTURE_SNAPSHOT_SCHEMA)
    missing = [
        column
        for column in REQUIRED_FIXTURE_SNAPSHOT_SCHEMA_COLUMNS
        if column not in fixtures.columns
    ]
    if missing:
        raise ValueError(
            "Fixtures snapshot missing required columns: " + ", ".join(missing)
        )
    expressions: list[pl.Expr] = [
        pl.lit(observation_gw, dtype=pl.Int64).alias("as_of_gw")
    ]
    for column, dtype in data.FIXTURE_SNAPSHOT_SCHEMA.items():
        if column == "as_of_gw":
            continue
        if column == "observed_at":
            expressions.append(pl.lit(observed_at).alias(column))
        elif column in fixtures.columns:
            expressions.append(pl.col(column).cast(dtype).alias(column))
        else:
            expressions.append(pl.lit(None, dtype=dtype).alias(column))
    projected = fixtures.select(expressions)
    null_required = [
        column
        for column in REQUIRED_FIXTURE_SNAPSHOT_COLUMNS
        if projected[column].null_count() > 0
    ]
    if null_required:
        raise ValueError(
            "Fixtures snapshot contains nulls in required columns: "
            + ", ".join(null_required)
        )
    if projected["event"].null_count() == projected.height:
        raise ValueError("Fixtures snapshot has no scheduled gameweek events")
    duplicates = projected["id"].is_duplicated().sum()
    if duplicates:
        raise ValueError(
            f"Fixtures snapshot contains {duplicates} duplicate fixture id rows"
        )
    return projected


def _write_fixture_snapshots(
    output_dir: Path,
    fixtures: pl.DataFrame,
    observation_gw: int | None,
    observed_at: str,
) -> Path | None:
    """Preserve prior fixture snapshots and append ``observation_gw`` if new.

    Existing ``as_of_gw`` observations are never overwritten so a mid-week
    refresh cannot leak later FDR revisions or schedule changes into an already
    archived gameweek. Preseason refreshes (``observation_gw is None``) leave
    any existing file untouched and skip creating a new file when absent.
    """
    path = output_dir / "fixture_snapshots.parquet"
    if observation_gw is None:
        return path if path.exists() else None

    existing = data.load_fixture_snapshots(output_dir)
    if (
        not existing.is_empty()
        and "as_of_gw" in existing.columns
        and existing.filter(pl.col("as_of_gw") == observation_gw).height > 0
    ):
        return path

    observed = _build_fixture_snapshot(fixtures, observation_gw, observed_at)
    if observed.is_empty():
        return path if path.exists() else None

    if existing.is_empty():
        combined = observed
    else:
        previous_ids = set(existing["id"].cast(pl.Int64).drop_nulls().to_list())
        observed_ids = set(observed["id"].cast(pl.Int64).drop_nulls().to_list())
        missing_ids = sorted(previous_ids - observed_ids)
        if missing_ids:
            sample = ", ".join(str(fid) for fid in missing_ids[:10])
            suffix = (
                f" (+{len(missing_ids) - 10} more)" if len(missing_ids) > 10 else ""
            )
            raise ValueError(
                f"Fixtures snapshot missing {len(missing_ids)} previously "
                f"archived fixture id(s): {sample}{suffix}"
            )
        existing_aligned = existing.select(
            [
                pl.col(column).cast(dtype).alias(column)
                if column in existing.columns
                else pl.lit(None, dtype=dtype).alias(column)
                for column, dtype in data.FIXTURE_SNAPSHOT_SCHEMA.items()
            ]
        )
        combined = pl.concat([existing_aligned, observed], how="vertical")
    combined.sort("as_of_gw", "id", nulls_last=True).write_parquet(path)
    return path


# Bootstrap fields that every player must carry in each observation.
REQUIRED_PLAYER_SNAPSHOT_COLUMNS = ("id", "code", "team", "now_cost")


def _next_event_id(events: pl.DataFrame) -> int | None:
    """Return the smallest positive event id flagged ``is_next`` at capture."""
    if (
        events.is_empty()
        or "id" not in events.columns
        or "is_next" not in events.columns
    ):
        return None
    if events.schema["is_next"] not in (pl.Boolean, pl.Null):
        return None
    id_dtype = events.schema["id"]
    if id_dtype != pl.Null and not id_dtype.is_integer():
        return None
    next_ids = (
        events.filter(
            pl.col("is_next").cast(pl.Boolean).fill_null(False)
            & pl.col("id").is_not_null()
        )
        .select(pl.col("id").cast(pl.Int64))
        .filter(pl.col("id") > 0)
        .sort("id")
    )
    if next_ids.is_empty():
        return None
    return int(next_ids["id"][0])


def _build_player_snapshot(
    players: pl.DataFrame,
    observation_gw: int,
    observed_at: str,
    ep_next_gw: int | None = None,
) -> pl.DataFrame:
    """Project and validate bootstrap players onto the point-in-time schema."""
    missing = [
        column
        for column in REQUIRED_PLAYER_SNAPSHOT_COLUMNS
        if column not in players.columns
    ]
    if missing:
        raise ValueError(
            "Player snapshot missing required columns: " + ", ".join(missing)
        )
    null_required = [
        column
        for column in REQUIRED_PLAYER_SNAPSHOT_COLUMNS
        if players[column].null_count() > 0
    ]
    if null_required:
        raise ValueError(
            "Player snapshot contains nulls in required columns: "
            + ", ".join(null_required)
        )
    duplicates = players["id"].is_duplicated().sum()
    if duplicates:
        raise ValueError(
            f"Player snapshot contains {duplicates} duplicate player id rows"
        )

    observed = players.rename({"id": "element"}).with_columns(
        pl.lit(observation_gw, dtype=pl.Int64).alias("as_of_gw"),
        pl.lit(observed_at, dtype=pl.String).alias("observed_at"),
        pl.lit(ep_next_gw, dtype=pl.Int64).alias("ep_next_gw"),
    )
    # FPL sends decimals as strings, so null blank or malformed values.
    return observed.select(
        pl.col(column).cast(dtype, strict=dtype != pl.Float64)
        if column in observed.columns
        else pl.lit(None, dtype=dtype).alias(column)
        for column, dtype in data.PLAYER_SNAPSHOT_SCHEMA.items()
    )


def _write_player_snapshots(
    output_dir: Path,
    players: pl.DataFrame,
    events: pl.DataFrame,
    observation_gw: int | None,
    observed_at: str,
) -> Path | None:
    """Preserve prior player snapshots and append ``observation_gw`` if new.

    Existing ``as_of_gw`` observations are never overwritten so a post-deadline
    or forced refresh before the next gameweek completes cannot replace
    pre-deadline prices, news, or expected points. Preseason refreshes
    (``observation_gw is None``) leave any existing file untouched and skip
    creating a new file when absent.
    """
    path = output_dir / "player_snapshots.parquet"
    if observation_gw is None:
        return path if path.exists() else None

    existing = data.load_player_snapshots(output_dir)
    if (
        not existing.is_empty()
        and "as_of_gw" in existing.columns
        and existing.filter(pl.col("as_of_gw") == observation_gw).height > 0
    ):
        return path

    observed = _build_player_snapshot(
        players, observation_gw, observed_at, ep_next_gw=_next_event_id(events)
    )
    if existing.is_empty():
        combined = observed
    else:
        existing_aligned = existing.select(
            [
                pl.col(column).cast(dtype).alias(column)
                if column in existing.columns
                else pl.lit(None, dtype=dtype).alias(column)
                for column, dtype in data.PLAYER_SNAPSHOT_SCHEMA.items()
            ]
        )
        combined = pl.concat([existing_aligned, observed], how="vertical")
    combined.sort("as_of_gw", "element").write_parquet(path)
    return path


def _write_snapshot(
    output_dir: Path,
    players: pl.DataFrame,
    teams: pl.DataFrame,
    events: pl.DataFrame,
    fixtures: pl.DataFrame,
    history: pl.DataFrame,
    enrich: bool,
    *,
    observation_gw: int | None,
    observed_at: str,
) -> dict[str, Path]:
    """Write raw and served data into the unpublished snapshot directory."""
    paths = {
        "players": output_dir / "players.parquet",
        "teams": output_dir / "teams.parquet",
        "events": output_dir / "events.parquet",
        "fixtures": output_dir / "fixtures.parquet",
        "player_gw_history": output_dir / "player_gw_history.parquet",
    }
    players.write_parquet(paths["players"])
    teams.write_parquet(paths["teams"])
    events.write_parquet(paths["events"])
    fixtures.write_parquet(paths["fixtures"])
    history.write_parquet(paths["player_gw_history"])

    fixture_snapshots_path = _write_fixture_snapshots(
        output_dir, fixtures, observation_gw, observed_at
    )
    if fixture_snapshots_path is not None:
        paths["fixture_snapshots"] = fixture_snapshots_path

    player_snapshots_path = _write_player_snapshots(
        output_dir, players, events, observation_gw, observed_at
    )
    if player_snapshots_path is not None:
        paths["player_snapshots"] = player_snapshots_path

    enriched_path = _build_enriched(output_dir) if enrich else None
    if enriched_path is not None:
        paths["enriched"] = enriched_path
    else:
        # Do not keep an outdated served view beside refreshed raw inputs.
        (output_dir / "enriched.parquet").unlink(missing_ok=True)
    return paths


def ingest_current_season(
    data_root: Path = DEFAULT_DATA_ROOT,
    request_delay: float = REQUEST_DELAY_SECONDS,
    limit: int | None = None,
    enrich: bool = True,
) -> tuple[str, dict[str, Path]]:
    """Refresh the current season into its auto-detected ``data/<season>/`` dir.

    Fetch the bootstrap once, derive the season label from it, then archive into
    the matching season directory. This is the live data path: the same command
    targets the right season across the July rollover with no manual edits.

    Args:
        data_root: Root directory holding per-season folders.
        request_delay: Seconds to sleep between per-player requests.
        limit: Optional cap on the number of players to fetch.
        enrich: Whether to also build the served ``enriched.parquet`` snapshot.

    Returns:
        The detected season label and the mapping of dataset name to path.
    """
    bootstrap = app.get_fpl_data()
    season = detect_season(bootstrap["events"])
    paths = archive_season(
        data_root / season,
        request_delay,
        limit,
        bootstrap=bootstrap,
        enrich=enrich,
    )
    return season, paths


def main() -> None:
    """Refresh the current season into its auto-detected season directory."""
    season, paths = ingest_current_season()
    print(f"Ingested season {season}")
    for name, path in paths.items():
        print(f"Wrote {name} -> {path}")


if __name__ == "__main__":
    main()
