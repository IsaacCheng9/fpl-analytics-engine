"""Compute upcoming-fixture difficulty (FDR) from the FPL fixtures feed.

The FPL API rates every fixture's difficulty from each side's perspective:
``team_h_difficulty`` is how hard the fixture is for the home team and
``team_a_difficulty`` for the away team (1 easiest, 5 hardest). This module
reshapes the feed to one row per team per fixture, then summarises the next few
gameweeks so the form views can be read alongside an upcoming-difficulty signal.
"""

from datetime import UTC, datetime
from typing import cast

import polars as pl

DEFAULT_HORIZON = 5
_UTC_DTYPE = pl.Datetime("us", "UTC")

# Per-team-per-fixture schema, cast explicitly so empty or all-null source
# columns never yield Null-typed output.
_FIXTURE_SCHEMA = pl.Schema(
    {
        "team": pl.Int64,
        "opponent": pl.Int64,
        "event": pl.Int64,
        "kickoff_time": _UTC_DTYPE,
        "fixture_order": pl.Int64,
        "was_home": pl.Boolean,
        "difficulty": pl.Int64,
    }
)
_SUMMARY_SCHEMA = {
    "team": pl.Int64,
    "n_fixtures": pl.UInt32,
    "avg_difficulty": pl.Float64,
    "total_difficulty": pl.Int64,
    "next_fixture_gw": pl.Int64,
    "next_opponent": pl.Int64,
    "next_was_home": pl.Boolean,
    "next_fdr": pl.Int64,
}
_TEAM_LABEL_SCHEMA = {
    "id": pl.Int64,
    "name": pl.String,
    "short_name": pl.String,
}
UPCOMING_FIXTURE_DTYPE = pl.List(
    pl.Struct(
        {
            "gw": pl.Int64,
            "opponent_name": pl.String,
            "opponent_short_name": pl.String,
            "was_home": pl.Boolean,
            "fdr": pl.Int64,
        }
    )
)
_UPCOMING_FRAME_SCHEMA = {
    "team": pl.Int64,
    "next_fixtures": UPCOMING_FIXTURE_DTYPE,
}
_FUSED_SUMMARY_SCHEMA = {
    **_SUMMARY_SCHEMA,
    "next_fixtures": UPCOMING_FIXTURE_DTYPE,
}
_CLUB_MATCHES_SCHEMA = {
    "team": pl.Int64,
    "club_matches_played": pl.Int64,
}
_REQUIRED_FIXTURE_COLUMNS = frozenset(
    {"event", "team_h", "team_a", "team_h_difficulty", "team_a_difficulty"}
)


def club_completed_matches(fixtures: pl.DataFrame) -> pl.DataFrame:
    """Count finished league fixtures per club across home and away rows.

    Use the ``finished`` flag from the current fixtures snapshot so
    postponements and double gameweeks produce each club's true completed
    league match count rather than a gameweek number. Clubs with only
    scheduled ``finished == False`` rows (such as in preseason) receive ``0``.
    Return an empty frame when ``fixtures`` is empty, lacks required columns
    or valid dtypes, or has no non-null ``finished`` flags.

    Args:
        fixtures: Current season fixture records with ``finished``,
            ``team_h``, and ``team_a`` columns.

    Returns:
        A frame with ``team`` (Int64) and ``club_matches_played`` (Int64),
        sorted by ``team``.
    """
    required = {"finished", "team_h", "team_a"}
    if fixtures.is_empty() or not required.issubset(fixtures.columns):
        return pl.DataFrame(schema=_CLUB_MATCHES_SCHEMA)
    if fixtures.schema["finished"] not in (pl.Boolean, pl.Null):
        return pl.DataFrame(schema=_CLUB_MATCHES_SCHEMA)
    for team_col in ("team_h", "team_a"):
        dtype = fixtures.schema[team_col]
        if dtype != pl.Null and not dtype.is_integer():
            return pl.DataFrame(schema=_CLUB_MATCHES_SCHEMA)

    known = fixtures.filter(pl.col("finished").is_not_null())
    if known.is_empty():
        return pl.DataFrame(schema=_CLUB_MATCHES_SCHEMA)

    is_finished = pl.col("finished").cast(pl.Boolean).cast(pl.Int64)
    home = known.select(
        pl.col("team_h").cast(pl.Int64).alias("team"),
        is_finished.alias("_finished"),
    )
    away = known.select(
        pl.col("team_a").cast(pl.Int64).alias("team"),
        is_finished.alias("_finished"),
    )
    return (
        pl.concat([home, away])
        .filter(pl.col("team").is_not_null())
        .group_by("team")
        .agg(pl.col("_finished").sum().cast(pl.Int64).alias("club_matches_played"))
        .sort("team")
    )


def team_labels(teams: pl.DataFrame) -> pl.DataFrame:
    """Normalise team ids, names, and three-letter short names.

    Fall back to the first three uppercased letters of ``name`` when
    ``short_name`` is absent, null, or blank (e.g. in synthetic test frames).

    Args:
        teams: Team metadata containing at least ``id`` and ``name`` columns.

    Returns:
        A frame with ``id``, ``name``, and ``short_name`` columns for every
        team with a valid id and non-empty name.
    """
    if teams.is_empty() or not {"id", "name"}.issubset(teams.columns):
        return pl.DataFrame(schema=_TEAM_LABEL_SCHEMA)

    short_col = (
        pl.col("short_name").cast(pl.String).str.strip_chars()
        if "short_name" in teams.columns
        else pl.lit(None, dtype=pl.String)
    )
    name_clean = pl.col("name").cast(pl.String).str.strip_chars()
    fallback_short = name_clean.str.slice(0, 3).str.to_uppercase()
    return (
        teams.select(
            pl.col("id").cast(pl.Int64).alias("id"),
            name_clean.alias("name"),
            pl.when(short_col.is_not_null() & (short_col != ""))
            .then(short_col)
            .otherwise(fallback_short)
            .alias("short_name"),
        )
        .filter(
            pl.col("id").is_not_null(),
            pl.col("name").is_not_null(),
            pl.col("name") != "",
        )
        .unique(subset=["id"], keep="first")
    )


def _opponents_frame(teams: pl.DataFrame) -> pl.DataFrame:
    """Build a typed opponent lookup frame from ``teams``."""
    labels = team_labels(teams)
    if labels.is_empty():
        return pl.DataFrame(
            schema={
                "opponent": pl.Int64,
                "opponent_name": pl.String,
                "opponent_short_name": pl.String,
            }
        )
    return labels.select(
        pl.col("id").alias("opponent"),
        pl.col("name").alias("opponent_name"),
        pl.col("short_name").alias("opponent_short_name"),
    )


def _valid_upcoming_expr() -> pl.Expr:
    """Return whether an exploded fixture row has complete upcoming fields."""
    return (
        pl.col("team").is_not_null()
        & pl.col("event").is_not_null()
        & pl.col("was_home").is_not_null()
        & pl.col("difficulty").is_not_null()
        & pl.col("opponent_name").is_not_null()
    )


def _upcoming_struct_expr() -> pl.Expr:
    """Build the ``UpcomingFixture`` struct expression for an exploded row."""
    return pl.struct(
        pl.col("event").alias("gw"),
        "opponent_name",
        "opponent_short_name",
        "was_home",
        pl.col("difficulty").alias("fdr"),
    )


def _upcoming_fixtures_frame(
    upcoming: pl.DataFrame, teams: pl.DataFrame
) -> pl.DataFrame:
    """Group exploded upcoming rows into ordered per-team fixture lists."""
    opponents = _opponents_frame(teams)
    if upcoming.is_empty() or opponents.is_empty():
        return pl.DataFrame(schema=_UPCOMING_FRAME_SCHEMA)

    return (
        upcoming.join(opponents, on="opponent", how="inner")
        .filter(
            pl.col("team").is_not_null(),
            pl.col("event").is_not_null(),
            pl.col("was_home").is_not_null(),
            pl.col("difficulty").is_not_null(),
        )
        .sort(
            "team",
            "event",
            "kickoff_time",
            "fixture_order",
            "opponent",
            nulls_last=True,
        )
        .group_by("team", maintain_order=True)
        .agg(_upcoming_struct_expr().alias("next_fixtures"))
    )


def _as_utc(moment: datetime) -> datetime:
    """Convert a datetime to UTC, treating a naive value as already UTC."""
    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def _parse_utc(value: str | None) -> datetime | None:
    """Parse an ISO 8601 timestamp to UTC, or return ``None`` if malformed.

    Treat a timestamp without an offset as UTC, matching the FPL feed.
    """
    if value is None:
        return None
    try:
        return _as_utc(datetime.fromisoformat(value))
    except ValueError, OverflowError:
        return None


def _utc_times(timestamps: pl.Series) -> pl.Series:
    """Parse a timestamp column to UTC datetimes, nulling malformed values."""
    return pl.Series(
        timestamps.name,
        [_parse_utc(value) for value in timestamps.cast(pl.String)],
        dtype=_UTC_DTYPE,
    )


def next_actionable_event(
    events: pl.DataFrame, now: datetime | None = None
) -> tuple[int | None, str | None]:
    """Return the next actionable gameweek id and deadline from event metadata.

    Select the earliest ``id`` flagged with ``is_next == True`` once and derive
    both fields from that same row so ``next_gw`` and ``next_deadline`` never
    disagree. When ``now`` is given and the flagged deadline has already
    passed, or no event is flagged, advance to the earliest event with a
    future deadline so stale or incomplete metadata never hides the next open
    gameweek. Treat malformed deadlines as unknown rather than reporting them.
    Return ``(None, None)`` when ``events`` is empty, lacks valid flag/id
    columns, has no flagged event and no ``now`` to fall back on, or every
    deadline has passed.

    Args:
        events: Gameweek metadata from the live bootstrap or
            ``events.parquet``.
        now: Optional current time used to detect stale or missing flags.

    Returns:
        Tuple of ``(next_gw, next_deadline)``, either of which may be ``None``.
    """
    if events.is_empty() or "is_next" not in events.columns:
        return None, None
    if events.schema["is_next"] not in (pl.Boolean, pl.Null):
        return None, None
    has_id = "id" in events.columns
    if has_id:
        id_dtype = events.schema["id"]
        if id_dtype != pl.Null and not id_dtype.is_integer():
            return None, None
        events = events.filter(pl.col("id").is_not_null()).sort("id")

    upcoming = events.filter(pl.col("is_next").cast(pl.Boolean).fill_null(False))
    if now is not None and "deadline_time" in events.columns:
        flagged = _utc_times(upcoming["deadline_time"])
        if flagged.is_empty() or (
            flagged[0] is not None and flagged[0] <= _as_utc(now)
        ):
            deadlines = _utc_times(events["deadline_time"]).alias("_deadline")
            upcoming = (
                events.with_columns(deadlines)
                .filter(pl.col("_deadline") > _as_utc(now))
                .sort("_deadline")
            )
    if upcoming.is_empty():
        return None, None

    gw_val = upcoming["id"].cast(pl.Int64)[0] if has_id else None
    next_gw = (
        gw_val if isinstance(gw_val, int) and not isinstance(gw_val, bool) else None
    )
    deadline_val = (
        upcoming["deadline_time"][0] if "deadline_time" in upcoming.columns else None
    )
    next_deadline = str(deadline_val) if deadline_val is not None else None
    if _parse_utc(next_deadline) is None:
        next_deadline = None
    return next_gw, next_deadline


def next_actionable_gw(events: pl.DataFrame, now: datetime | None = None) -> int | None:
    """Return the next actionable FPL deadline gameweek from event metadata.

    Args:
        events: Gameweek metadata from the live bootstrap or
            ``events.parquet``.
        now: Optional current time used to detect stale or missing flags.

    Returns:
        The next actionable gameweek number, or ``None`` if unavailable.
    """
    return next_actionable_event(events, now)[0]


def current_gw(events: pl.DataFrame, now: datetime) -> int | None:
    """Return the latest gameweek whose deadline has passed.

    Combine the ``is_current`` flag with deadlines at or before ``now``, since
    the flag lags until FPL finishes processing a deadline.

    Args:
        events: Gameweek metadata from the live bootstrap or
            ``events.parquet``.
        now: Current time compared against each deadline.

    Returns:
        The current gameweek number, or ``None`` before the first deadline or
        when the metadata is unusable.
    """
    if "id" not in events.columns or not events.schema["id"].is_integer():
        return None
    is_current = pl.lit(False)
    if events.schema.get("is_current") == pl.Boolean:
        is_current = is_current | pl.col("is_current").fill_null(False)
    if "deadline_time" in events.columns:
        passed = _utc_times(events["deadline_time"]) <= _as_utc(now)
        is_current = is_current | pl.lit(passed.fill_null(False))
    return cast(int | None, events.filter(is_current)["id"].max())


def planning_start_gw(events: pl.DataFrame, now: datetime) -> int | None:
    """Return the first gameweek that managers can still plan for.

    Prefer the next actionable gameweek. When none remains, start after the
    current gameweek so an exhausted schedule yields a gameweek beyond the
    season, which has no fixtures, instead of exposing locked ones.

    Args:
        events: Gameweek metadata from the live bootstrap or
            ``events.parquet``.
        now: Current time compared against each deadline.

    Returns:
        The first unlocked gameweek number, which exceeds the final gameweek
        once every deadline has passed, or ``None`` when the metadata
        identifies neither a next nor a current gameweek.
    """
    next_gw = next_actionable_gw(events, now)
    if next_gw is not None:
        return next_gw
    current = current_gw(events, now)
    return current + 1 if current is not None else None


def _filter_current_unstarted(
    fixtures: pl.DataFrame,
    window_start_gw: int | None = None,
    now: datetime | None = None,
) -> pl.DataFrame:
    """Return scheduled, unstarted fixture rows from the current snapshot.

    Drop gameweeks before ``window_start_gw``, whose deadlines have passed,
    and kickoffs at or before ``now``, whose archived status flags are stale.
    """
    required = {
        "event",
        "kickoff_time",
        "finished",
        "started",
        "team_h",
        "team_a",
        "team_h_difficulty",
        "team_a_difficulty",
    }
    if fixtures.is_empty() or not required.issubset(fixtures.columns):
        return pl.DataFrame()
    scheduled = fixtures.filter(
        pl.col("event").is_not_null(),
        pl.col("kickoff_time").is_not_null(),
        ~pl.col("finished").fill_null(True),
        ~pl.col("started").fill_null(False),
    )
    if window_start_gw is not None:
        scheduled = scheduled.filter(pl.col("event") >= window_start_gw)
    if now is not None:
        scheduled = scheduled.filter(
            _utc_times(scheduled["kickoff_time"]) > _as_utc(now)
        )
    return scheduled


def fixtures_as_of(
    fixtures: pl.DataFrame,
    fixture_snapshots: pl.DataFrame,
    as_of_gw: int,
) -> pl.DataFrame:
    """Return the fixture table as observed at ``as_of_gw``.

    Select the archived point-in-time observation for ``as_of_gw`` when present
    so historical FDR and upcoming fixture strips reflect the schedule and
    difficulty ratings known at that gameweek. Use the latest fixtures only
    for seasons without any archived observations.

    Args:
        fixtures: Current season fixture records used as fallback.
        fixture_snapshots: Archived per-gameweek fixture observations with an
            ``as_of_gw`` column.
        as_of_gw: Point-in-time cutoff gameweek.

    Returns:
        Fixture records without observation metadata, or a typed empty frame
        for a gap in an archived season.
    """
    if fixture_snapshots.is_empty():
        return fixtures
    if "as_of_gw" not in fixture_snapshots.columns:
        return fixtures.clear()
    matched = fixture_snapshots.filter(pl.col("as_of_gw") == as_of_gw)
    return matched.drop("as_of_gw", "observed_at", strict=False)


def team_upcoming_fixtures(
    fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    as_of_gw: int,
    horizon: int = DEFAULT_HORIZON,
) -> pl.DataFrame:
    """Build point-in-time upcoming fixtures for the next ``horizon`` GWs.

    Only fixtures in ``(as_of_gw, as_of_gw + horizon]`` are included.

    Args:
        fixtures: Archived fixture records.
        teams: Team metadata with ``id``, ``name``, and optional
            ``short_name``.
        as_of_gw: Point-in-time cutoff gameweek.
        horizon: Number of upcoming gameweeks to include.

    Returns:
        One row per team with its ordered ``next_fixtures`` list. Empty when
        no fixtures fall in the window.
    """
    required = {"event", "team_h", "team_a", "team_h_difficulty", "team_a_difficulty"}
    if fixtures.is_empty() or not required.issubset(fixtures.columns):
        return pl.DataFrame(schema=_UPCOMING_FRAME_SCHEMA)

    scheduled = fixtures.filter(
        pl.col("event").is_not_null(),
        pl.col("event") > as_of_gw,
        pl.col("event") <= as_of_gw + horizon,
    )
    if scheduled.is_empty():
        return pl.DataFrame(schema=_UPCOMING_FRAME_SCHEMA)
    return _upcoming_fixtures_frame(_explode_to_team_rows(scheduled), teams)


def current_team_upcoming_fixtures(
    fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    horizon: int = DEFAULT_HORIZON,
    *,
    window_start_gw: int | None = None,
    now: datetime | None = None,
) -> pl.DataFrame:
    """Build current unstarted fixtures for the next ``horizon`` GWs.

    Anchor the ``[start_gw, start_gw + horizon)`` window at ``window_start_gw``
    when provided (e.g. the next actionable deadline gameweek), or fall back to
    the gameweek of the earliest scheduled, unstarted kickoff in the snapshot.

    Args:
        fixtures: Current archived fixture records, including status flags.
        teams: Team metadata with ``id``, ``name``, and optional
            ``short_name``.
        horizon: Number of upcoming gameweeks to include.
        window_start_gw: Optional gameweek anchoring the start of the
            ``horizon``-gameweek planning window.
        now: Optional current time; earlier kickoffs are excluded.

    Returns:
        One row per team with its ordered ``next_fixtures`` list. Empty when
        no fixtures fall in the window.
    """
    scheduled = _filter_current_unstarted(fixtures, window_start_gw, now)
    if scheduled.is_empty():
        return pl.DataFrame(schema=_UPCOMING_FRAME_SCHEMA)
    upcoming = _explode_to_team_rows(scheduled)
    start_gw = (
        window_start_gw
        if window_start_gw is not None
        else upcoming.sort("kickoff_time", "fixture_order", "team", nulls_last=True)[
            "event"
        ][0]
    )
    in_window = upcoming.filter(
        pl.col("event").is_between(start_gw, start_gw + horizon, closed="left")
    )
    return _upcoming_fixtures_frame(in_window, teams)


def _explode_to_team_rows(fixtures: pl.DataFrame) -> pl.DataFrame:
    """Reshape fixtures into one row per team per fixture.

    Args:
        fixtures: Fixture records with home/away team ids and difficulties.

    Returns:
        A long frame keyed by team, carrying the opponent, gameweek, home
        flag, and that team's difficulty rating for the fixture. Kickoffs are
        parsed to UTC so mixed offsets sort by instant, with malformed or
        missing values null, and every column is cast to its expected type.
    """
    fixture_order = (
        pl.col("id").cast(pl.Int64)
        if "id" in fixtures.columns
        else pl.col("_row_order").cast(pl.Int64)
    )
    ordered = fixtures.with_row_index("_row_order").with_columns(
        _utc_times(fixtures["kickoff_time"])
        if "kickoff_time" in fixtures.columns
        else pl.lit(None, dtype=_UTC_DTYPE).alias("kickoff_time")
    )
    home = ordered.select(
        pl.col("team_h").alias("team"),
        pl.col("team_a").alias("opponent"),
        pl.col("event"),
        pl.col("kickoff_time"),
        fixture_order.alias("fixture_order"),
        pl.lit(True).alias("was_home"),
        pl.col("team_h_difficulty").alias("difficulty"),
    ).cast(_FIXTURE_SCHEMA)
    away = ordered.select(
        pl.col("team_a").alias("team"),
        pl.col("team_h").alias("opponent"),
        pl.col("event"),
        pl.col("kickoff_time"),
        fixture_order.alias("fixture_order"),
        pl.lit(False).alias("was_home"),
        pl.col("team_a_difficulty").alias("difficulty"),
    ).cast(_FIXTURE_SCHEMA)
    return pl.concat([home, away])


def _summarise_point_in_time(
    fixtures: pl.DataFrame,
    as_of_gw: int,
    horizon: int,
    *,
    teams: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Compute point-in-time FDR summary and optional upcoming strips in one pass."""
    empty_schema = _FUSED_SUMMARY_SCHEMA if teams is not None else _SUMMARY_SCHEMA
    if fixtures.is_empty() or not _REQUIRED_FIXTURE_COLUMNS.issubset(fixtures.columns):
        return pl.DataFrame(schema=empty_schema)

    scheduled = fixtures.filter(
        pl.col("event").is_not_null(),
        pl.col("event") > as_of_gw,
        pl.col("event") <= as_of_gw + horizon,
    )
    if scheduled.is_empty():
        return pl.DataFrame(schema=empty_schema)

    upcoming = _explode_to_team_rows(scheduled)
    aggs = [
        pl.len().alias("n_fixtures"),
        pl.col("difficulty").mean().alias("avg_difficulty"),
        pl.col("difficulty").sum().alias("total_difficulty"),
        pl.col("event").first().alias("next_fixture_gw"),
        pl.col("opponent").first().alias("next_opponent"),
        pl.col("was_home").first().alias("next_was_home"),
        pl.col("difficulty").first().alias("next_fdr"),
    ]
    if teams is not None:
        upcoming = upcoming.join(_opponents_frame(teams), on="opponent", how="left")
        aggs.append(
            _upcoming_struct_expr()
            .filter(_valid_upcoming_expr())
            .alias("next_fixtures")
        )
    return (
        upcoming.sort(
            "team",
            "event",
            "kickoff_time",
            "fixture_order",
            "opponent",
            nulls_last=True,
        )
        .group_by("team", maintain_order=True)
        .agg(aggs)
        .sort("avg_difficulty", "team")
    )


def team_fixture_difficulty(
    fixtures: pl.DataFrame, as_of_gw: int, horizon: int = DEFAULT_HORIZON
) -> pl.DataFrame:
    """Summarise each team's fixture difficulty over the next ``horizon`` GWs.

    Strictly forward-looking from ``as_of_gw``: only fixtures in gameweeks
    ``(as_of_gw, as_of_gw + horizon]`` count, so the result is the upcoming-run
    view as it would have looked at that point in the season.

    Args:
        fixtures: Archived fixture records.
        as_of_gw: The gameweek the view is anchored at; fixtures up to and
            including it are excluded as already played.
        horizon: Number of upcoming gameweeks to include.

    Returns:
        One row per team with the count of upcoming fixtures, their mean and
        total difficulty, and the first upcoming fixture in the window. Empty
        when no fixtures fall in the window.
    """
    return _summarise_point_in_time(fixtures, as_of_gw, horizon)


def team_fixture_summary_and_upcoming(
    fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    as_of_gw: int,
    horizon: int = DEFAULT_HORIZON,
) -> pl.DataFrame:
    """Compute point-in-time FDR summary and upcoming fixture strips together.

    Args:
        fixtures: Archived fixture records.
        teams: Team metadata with ``id``, ``name``, and optional
            ``short_name``.
        as_of_gw: Point-in-time cutoff gameweek.
        horizon: Number of upcoming gameweeks to include.

    Returns:
        One row per team carrying all :func:`team_fixture_difficulty` columns
        plus ``next_fixtures`` (empty list when no valid upcoming fixtures
        exist for that team).
    """
    return _summarise_point_in_time(fixtures, as_of_gw, horizon, teams=teams)


_CURRENT_SUMMARY_SCHEMA = {
    **_SUMMARY_SCHEMA,
    "scheduled_fixture_gws": pl.List(pl.Int64),
}
_FUSED_CURRENT_SUMMARY_SCHEMA = {
    **_CURRENT_SUMMARY_SCHEMA,
    "next_fixtures": UPCOMING_FIXTURE_DTYPE,
}


def _summarise_current_unstarted(
    fixtures: pl.DataFrame,
    horizon: int = DEFAULT_HORIZON,
    *,
    window_start_gw: int | None = None,
    now: datetime | None = None,
    teams: pl.DataFrame | None = None,
) -> pl.DataFrame:
    """Summarise current unstarted fixtures with optional upcoming strips."""
    empty_schema = (
        _FUSED_CURRENT_SUMMARY_SCHEMA if teams is not None else _CURRENT_SUMMARY_SCHEMA
    )
    scheduled = _filter_current_unstarted(fixtures, window_start_gw, now)
    if scheduled.is_empty():
        return pl.DataFrame(schema=empty_schema)

    upcoming = _explode_to_team_rows(scheduled)
    start_gw = (
        window_start_gw
        if window_start_gw is not None
        else upcoming.sort("kickoff_time", "fixture_order", "team", nulls_last=True)[
            "event"
        ][0]
    )
    in_window = upcoming.filter(
        pl.col("event").is_between(start_gw, start_gw + horizon, closed="left")
    )
    if teams is not None:
        summary = (
            in_window.join(_opponents_frame(teams), on="opponent", how="left")
            .sort(
                "team",
                "event",
                "kickoff_time",
                "fixture_order",
                "opponent",
                nulls_last=True,
            )
            .group_by("team", maintain_order=True)
            .agg(
                pl.len().alias("n_fixtures"),
                pl.col("difficulty").mean().alias("avg_difficulty"),
                pl.col("difficulty").sum().alias("total_difficulty"),
                # Rows are already sorted by event within each team.
                pl.col("event").cast(pl.Int64).alias("scheduled_fixture_gws"),
                _upcoming_struct_expr()
                .filter(_valid_upcoming_expr())
                .alias("next_fixtures"),
            )
        )
    else:
        summary = in_window.group_by("team").agg(
            pl.len().alias("n_fixtures"),
            pl.col("difficulty").mean().alias("avg_difficulty"),
            pl.col("difficulty").sum().alias("total_difficulty"),
            # Keep one entry per fixture so doubles stay countable.
            pl.col("event").cast(pl.Int64).sort().alias("scheduled_fixture_gws"),
        )
    next_fixture = (
        upcoming.sort(
            "team", "kickoff_time", "fixture_order", "opponent", nulls_last=True
        )
        .group_by("team", maintain_order=True)
        .agg(
            pl.col("event").first().alias("next_fixture_gw"),
            pl.col("opponent").first().alias("next_opponent"),
            pl.col("was_home").first().alias("next_was_home"),
            pl.col("difficulty").first().alias("next_fdr"),
        )
    )
    fill_exprs = [
        pl.col("n_fixtures").fill_null(0),
        pl.col("total_difficulty").fill_null(0),
        pl.col("scheduled_fixture_gws").fill_null(pl.lit([], dtype=pl.List(pl.Int64))),
    ]
    if teams is not None:
        fill_exprs.append(
            pl.col("next_fixtures").fill_null(pl.lit([], dtype=UPCOMING_FIXTURE_DTYPE))
        )
    return next_fixture.join(summary, on="team", how="left").with_columns(fill_exprs)


def current_team_fixture_difficulty(
    fixtures: pl.DataFrame,
    horizon: int = DEFAULT_HORIZON,
    *,
    window_start_gw: int | None = None,
    now: datetime | None = None,
) -> pl.DataFrame:
    """Summarise scheduled, unstarted fixtures from the current snapshot.

    Use kickoff order for the next fixture, independently of the FDR horizon
    and analytical history. Anchor the aggregate gameweek range
    ``[start_gw, start_gw + horizon)`` at ``window_start_gw`` when provided
    (e.g. the next actionable deadline gameweek), or fall back to the gameweek
    of the earliest scheduled, unstarted kickoff anywhere in the snapshot.
    Exclude gameweeks outside that range, including rearranged earlier rounds.
    When ``window_start_gw`` is provided, earlier gameweeks are locked and
    cannot supply the next fixture either.
    Require an assigned gameweek and kickoff so postponements without a
    schedule cannot be next. List each fixture's gameweek in
    ``scheduled_fixture_gws``, so a double gameweek appears twice, across the
    window independently of FDR or opponent completeness.
    Null ``started`` is normal for future FPL fixtures; unknown ``finished``
    or missing status columns cannot establish that a fixture is unplayed.

    Args:
        fixtures: Current archived fixture records, including status flags.
        horizon: Number of gameweeks to include in the difficulty aggregate.
        window_start_gw: Optional gameweek anchoring the start of the
            ``horizon``-gameweek aggregate window.
        now: Optional current time; earlier kickoffs are excluded.

    Returns:
        One row per team with a scheduled, unstarted fixture, plus
        ``scheduled_fixture_gws``. The next fixture can lie outside the
        aggregate window. Empty if none are known.
    """
    return _summarise_current_unstarted(
        fixtures, horizon, window_start_gw=window_start_gw, now=now
    )


def current_team_fixture_summary_and_upcoming(
    fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    horizon: int = DEFAULT_HORIZON,
    *,
    window_start_gw: int | None = None,
    now: datetime | None = None,
) -> pl.DataFrame:
    """Compute current unstarted FDR summary and upcoming strips in one pass.

    Args:
        fixtures: Current archived fixture records, including status flags.
        teams: Team metadata with ``id``, ``name``, and optional
            ``short_name``.
        horizon: Number of gameweeks to include in the planning window.
        window_start_gw: Optional gameweek anchoring the start of the
            ``horizon``-gameweek planning window.
        now: Optional current time; earlier kickoffs are excluded.

    Returns:
        One row per team with all :func:`current_team_fixture_difficulty`
        columns plus ``next_fixtures``.
    """
    return _summarise_current_unstarted(
        fixtures,
        horizon,
        window_start_gw=window_start_gw,
        now=now,
        teams=teams,
    )


def attach_team_fdr(
    form_table: pl.DataFrame,
    fixtures: pl.DataFrame,
    teams: pl.DataFrame,
    as_of_gw: int,
    horizon: int = DEFAULT_HORIZON,
) -> pl.DataFrame:
    """Attach each player's upcoming-fixture difficulty to a form table.

    Join the per-team summary onto the form table by team name (the bridge from
    fixture team ids to names comes from ``teams``), so each player row gains the
    count and mean difficulty of their team's next ``horizon`` gameweeks. Players
    whose team has no upcoming fixtures in the window get null context.

    Args:
        form_table: Output of
            :func:`fpl_analytics_engine.form.compute_form_table`.
        fixtures: Archived fixtures (the FPL fixtures feed).
        teams: Team metadata with ``id`` and ``name`` columns.
        as_of_gw: The gameweek the view is anchored at.
        horizon: Number of upcoming gameweeks to summarise.

    Returns:
        The form table with ``upcoming_fixtures`` and ``avg_fdr`` columns.
    """
    summary = team_fixture_summary_and_upcoming(fixtures, teams, as_of_gw, horizon)
    team_names = teams.select(
        pl.col("id").alias("team"), pl.col("name").alias("team_name")
    )
    opponent_names = teams.select(
        pl.col("id").alias("next_opponent"),
        pl.col("name").alias("next_opponent_name"),
    )
    named = (
        summary.join(team_names, on="team", how="left")
        .join(opponent_names, on="next_opponent", how="left")
        .select(
            "team_name",
            pl.col("n_fixtures").alias("upcoming_fixtures"),
            pl.col("avg_difficulty").alias("avg_fdr"),
            "next_fixture_gw",
            "next_opponent_name",
            "next_was_home",
            "next_fdr",
            "next_fixtures",
        )
    )
    return form_table.join(named, on="team_name", how="left").with_columns(
        pl.col("next_fixtures").fill_null(pl.lit([], dtype=UPCOMING_FIXTURE_DTYPE))
    )
