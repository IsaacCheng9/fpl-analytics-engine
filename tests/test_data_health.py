"""Tests for local data-health validation."""

import shutil
from pathlib import Path

import polars as pl
import pytest

from fpl_analytics_engine import data, data_health

_LIVE_ARCHIVE_FIXTURES_SPEC: list[tuple[int, int | None, bool, int, int]] = [
    (1, 1, True, 1, 2),
    (2, 1, True, 1, 3),
    (3, 2, True, 2, 3),
    (4, 3, False, 1, 4),
]
_COMPLETE_LIVE_FIXTURES_SPEC: list[tuple[int, int | None, bool, int, int]] = [
    (1, 1, True, 1, 2),
    (2, 1, True, 3, 4),
    (3, 2, True, 1, 3),
    (4, 2, True, 2, 4),
    (5, 3, False, 1, 4),
]
_TEMPLATES: dict[str, Path] = {}


@pytest.fixture(scope="module", autouse=True)
def _init_fixture_templates(tmp_path_factory: pytest.TempPathFactory) -> None:
    """Build reusable read-only data-root templates once per test worker."""
    valid_root = tmp_path_factory.mktemp("valid_data_root")
    _build_valid_data_root(valid_root)

    live_root = tmp_path_factory.mktemp("live_archive")
    shutil.copytree(valid_root, live_root, dirs_exist_ok=True)
    _build_live_season(live_root, _LIVE_ARCHIVE_FIXTURES_SPEC)

    complete_root = tmp_path_factory.mktemp("complete_live_archive")
    shutil.copytree(valid_root, complete_root, dirs_exist_ok=True)
    _build_live_season(complete_root, _COMPLETE_LIVE_FIXTURES_SPEC)

    _TEMPLATES.clear()
    _TEMPLATES["valid"] = valid_root
    _TEMPLATES["live"] = live_root
    _TEMPLATES["complete"] = complete_root


def _validate_live_season(data_root: Path) -> list[data_health.HealthCheck]:
    """Validate only the 2026-27 live archive and its served snapshot."""
    return data_health.validate_data_root(
        data_root, seasons=("2026-27",), current_season="2026-27"
    )


def _row(
    season: str,
    *,
    round_: int = 1,
    code: int | None = 1,
    expected_goals: float | None = 0.1,
    expected_assists: float | None = 0.1,
    expected_goal_involvements: float | None = 0.2,
    defcon_hit: bool | None = None,
    defcon_threshold: int | None = None,
    defensive_contribution: int | None = None,
) -> dict:
    return {
        "element": 10,
        "code": code,
        "round": round_,
        "minutes": 90,
        "total_points": 2,
        "value": 50,
        "web_name": "Player",
        "position": "MID",
        "team_name": "Team",
        "season": season,
        "defcon_hit": defcon_hit,
        "defcon_threshold": defcon_threshold,
        "defensive_contribution": defensive_contribution,
        "expected_goals": expected_goals,
        "expected_assists": expected_assists,
        "expected_goal_involvements": expected_goal_involvements,
        "expected_goals_conceded": 1.0,
    }


def _write_enriched(data_root: Path, season: str, rows: list[dict]) -> None:
    season_dir = data_root / season
    season_dir.mkdir(parents=True, exist_ok=True)
    pl.DataFrame(
        rows,
        schema_overrides={
            "code": pl.Int64,
            "defcon_hit": pl.Boolean,
            "defcon_threshold": pl.Int64,
            "defensive_contribution": pl.Int64,
            "expected_goals": pl.Float64,
        },
    ).write_parquet(season_dir / "enriched.parquet")


def _build_valid_data_root(data_root: Path) -> None:
    for season in ("2022-23", "2023-24", "2024-25", "2025-26"):
        rows = []
        for gw in range(1, 39):
            if season == "2022-23" and gw == 7:
                continue
            row = _row(season, round_=gw)
            if season == "2022-23" and gw < 16:
                row["expected_goals"] = None
            if season == "2025-26":
                row.update(
                    defcon_hit=True, defcon_threshold=12, defensive_contribution=13
                )
            rows.append(row)
        _write_enriched(data_root, season, rows)


def _write_valid_data_root(data_root: Path) -> None:
    if "valid" in _TEMPLATES:
        shutil.copytree(_TEMPLATES["valid"], data_root, dirs_exist_ok=True)
        return
    _build_valid_data_root(data_root)


def _write_preseason_archive(
    data_root: Path,
    season: str = "2026-27",
    deadline: str = "2026-08-21T17:30:00Z",
) -> None:
    """Write a valid raw archive with no completed gameweek history."""
    season_dir = data_root / season
    season_dir.mkdir(parents=True, exist_ok=True)
    pl.DataFrame({"id": [1], "web_name": ["Player"]}).write_parquet(
        season_dir / "players.parquet"
    )
    pl.DataFrame({"id": [1], "name": ["Team"]}).write_parquet(
        season_dir / "teams.parquet"
    )
    pl.DataFrame({"id": [1], "deadline_time": [deadline]}).write_parquet(
        season_dir / "events.parquet"
    )
    pl.DataFrame({"event": [1], "team_h": [1], "team_a": [2]}).write_parquet(
        season_dir / "fixtures.parquet"
    )
    pl.DataFrame(schema={"element": pl.Int64}).write_parquet(
        season_dir / "player_gw_history.parquet"
    )


def _write_live_archive(data_root: Path) -> Path:
    """Write matching raw and served history, including a double gameweek."""
    return _write_complete_live_archive(
        data_root,
        fixtures_spec=_LIVE_ARCHIVE_FIXTURES_SPEC,
    )


def test_validate_data_root_accepts_canonical_snapshots(tmp_path: Path) -> None:
    _write_valid_data_root(tmp_path)

    checks = data_health.validate_data_root(tmp_path)

    assert checks
    assert all(check.ok for check in checks)


def test_validate_data_root_reports_missing_snapshot(tmp_path: Path) -> None:
    checks = data_health.validate_data_root(tmp_path, seasons=("2025-26",))

    assert not checks[0].ok
    assert "Snapshot is missing" in checks[0].message
    assert "refresh" in checks[0].message


def test_validate_data_root_requires_stable_code(tmp_path: Path) -> None:
    _write_enriched(tmp_path, "2025-26", [_row("2025-26", code=None)])

    checks = data_health.validate_data_root(tmp_path, seasons=("2025-26",))

    assert any("missing stable code" in check.message for check in checks)


def test_validate_data_root_rejects_null_position(tmp_path: Path) -> None:
    _write_enriched(tmp_path, "2024-25", [{**_row("2024-25"), "position": None}])
    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))
    assert any("null position" in check.message for check in checks)


def test_validate_data_root_checks_expected_stats_where_expected(
    tmp_path: Path,
) -> None:
    _write_enriched(
        tmp_path, "2022-23", [_row("2022-23", round_=16, expected_goals=None)]
    )

    checks = data_health.validate_data_root(tmp_path, seasons=("2022-23",))

    assert any("null expected_goals" in check.message for check in checks)


@pytest.mark.parametrize(
    ("season", "gw"), [("2022-23", 1), ("2023-24", 7), ("2024-25", 21), ("2025-26", 38)]
)
def test_validate_data_root_requires_all_played_rounds(
    tmp_path: Path, season: str, gw: int
) -> None:
    _write_valid_data_root(tmp_path)
    path = tmp_path / season / "enriched.parquet"
    pl.read_parquet(path).filter(pl.col("round") != gw).write_parquet(path)
    checks = data_health.validate_data_root(tmp_path, seasons=(season,))
    assert any(f"Missing historical gameweeks: {gw}." in c.message for c in checks)


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("value", None),
        ("value", 0),
        ("value", -1),
        ("value", float("nan")),
        ("expected_goals", float("nan")),
        ("expected_assists", float("inf")),
        ("expected_goals_conceded", float("-inf")),
        ("expected_goal_involvements", float("nan")),
        ("total_points", None),
        ("defcon_threshold", None),
        ("defcon_threshold", 10),
        ("defcon_hit", None),
        ("defcon_hit", False),
    ],
)
def test_validate_data_root_rejects_invalid_served_values(
    tmp_path: Path, column: str, value: object
) -> None:
    _write_valid_data_root(tmp_path)
    path = tmp_path / "2025-26" / "enriched.parquet"
    pl.read_parquet(path).with_columns(pl.lit(value).alias(column)).write_parquet(path)
    checks = data_health.validate_data_root(tmp_path, seasons=("2025-26",))
    assert any(not c.ok and column in c.message for c in checks), checks


def test_validate_data_root_requires_null_goalkeeper_defcon(tmp_path: Path) -> None:
    rows = [
        {**_row("2025-26", round_=gw, defensive_contribution=10), "position": "GK"}
        for gw in range(1, 39)
    ]
    _write_enriched(tmp_path, "2025-26", rows)
    assert all(
        c.ok for c in data_health.validate_data_root(tmp_path, seasons=["2025-26"])
    )
    rows[0].update(defcon_threshold=10, defcon_hit=True)
    _write_enriched(tmp_path, "2025-26", rows)
    checks = data_health.validate_data_root(tmp_path, seasons=["2025-26"])
    for column in ("defcon_threshold", "defcon_hit"):
        assert any(not c.ok and column in c.message for c in checks)


@pytest.mark.parametrize("season", ["2022-23", "2023-24", "2024-25"])
@pytest.mark.parametrize("whole_season", [False, True])
def test_validate_data_root_rejects_zeroed_backfill_points(
    tmp_path: Path, season: str, whole_season: bool
) -> None:
    _write_valid_data_root(tmp_path)
    path = tmp_path / season / "enriched.parquet"
    zeroed = pl.lit(True) if whole_season else pl.col("round") == 10
    pl.read_parquet(path).with_columns(
        total_points=pl.when(zeroed).then(0).otherwise(pl.col("total_points"))
    ).write_parquet(path)

    checks = data_health.validate_data_root(tmp_path, seasons=[season])
    first = 1 if whole_season else 10
    assert any(
        not check.ok and f"All-zero total_points in gameweeks: {first}" in check.message
        for check in checks
    ), checks


@pytest.mark.parametrize("live", [True, False])
def test_validate_data_root_rejects_zeroed_served_points(
    tmp_path: Path, live: bool
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "enriched.parquet"
    pl.read_parquet(path).with_columns(pl.lit(0).alias("total_points")).write_parquet(
        path
    )
    checks = data_health.validate_data_root(
        tmp_path, seasons=None if live else ["2026-27"]
    )
    assert any("total_points differs from raw history" in c.message for c in checks)


def test_validate_data_root_rejects_historical_defcon(tmp_path: Path) -> None:
    _write_enriched(
        tmp_path,
        "2024-25",
        [
            _row(
                "2024-25",
                defcon_hit=True,
                defcon_threshold=10,
                defensive_contribution=12,
            )
        ],
    )

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any("historical defcon_hit" in check.message for check in checks)


def test_validate_data_root_discovers_newer_enriched_seasons(
    tmp_path: Path,
) -> None:
    _write_valid_data_root(tmp_path)
    _write_enriched(
        tmp_path,
        "2027-28",
        [
            _row(
                "2027-28",
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=14,
            )
        ],
    )

    checks = data_health.validate_data_root(tmp_path)

    assert any(c.ok and c.subject == "2027-28/enriched.parquet" for c in checks)
    assert [c.subject for c in checks if not c.ok] == [
        "2027-28/fixture_snapshots.parquet",
        "2027-28/player_snapshots.parquet",
    ]


def test_validate_data_root_accepts_preseason_live_archive(tmp_path: Path) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(tmp_path)

    checks = data_health.validate_data_root(tmp_path, current_season="2026-27")

    assert all(check.ok for check in checks)
    live = next(check for check in checks if check.subject == "2026-27/live archive")
    assert "preseason validated" in live.message


def test_validate_data_root_rejects_unfinished_history(tmp_path: Path) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(tmp_path)
    season_dir = tmp_path / "2026-27"
    pl.DataFrame(
        {
            "id": [1, 2],
            "deadline_time": [
                "2026-08-21T17:30:00Z",
                "2026-08-28T17:30:00Z",
            ],
            "finished": [True, True],
            "data_checked": [True, False],
        }
    ).write_parquet(season_dir / "events.parquet")
    pl.DataFrame(
        {"element": [10, 10], "round": [1, 2], "total_points": [2, 0]}
    ).write_parquet(season_dir / "player_gw_history.parquet")
    _write_enriched(
        tmp_path,
        "2026-27",
        [
            _row(
                "2026-27",
                round_=1,
                defcon_hit=False,
                defcon_threshold=12,
                defensive_contribution=4,
            )
        ],
    )

    checks = data_health.validate_data_root(tmp_path, current_season="2026-27")

    assert any(
        "unfinished or unchecked gameweeks: 2" in check.message for check in checks
    )


def test_validate_data_root_rejects_wrong_live_season_directory(
    tmp_path: Path,
) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(
        tmp_path,
        season="2025-26",
        deadline="2026-08-21T17:30:00Z",
    )

    checks = data_health.validate_data_root(tmp_path, current_season="2025-26")

    assert any(
        "Event deadlines identify 2026-27, not directory 2025-26" in check.message
        for check in checks
    )


def test_validate_data_root_requires_current_raw_archive(tmp_path: Path) -> None:
    _write_valid_data_root(tmp_path)

    checks = data_health.validate_data_root(tmp_path, current_season="2026-27")

    assert any(
        check.subject == "2026-27/live archive" and not check.ok for check in checks
    )


@pytest.mark.parametrize("current_season", [None, "2026-27"])
def test_validate_data_root_accepts_matching_live_history(
    tmp_path: Path, current_season: str | None
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "enriched.parquet"
    pl.read_parquet(path).reverse().write_parquet(path)

    checks = data_health.validate_data_root(tmp_path, current_season=current_season)

    assert all(check.ok for check in checks)


@pytest.mark.parametrize("current_season", [None, "2026-27"])
@pytest.mark.parametrize(
    ("finished", "data_checked"),
    [(False, False), (False, True), (True, False), (None, True), (True, None)],
)
def test_validate_data_root_rejects_unfinished_served_history(
    tmp_path: Path,
    current_season: str | None,
    finished: bool | None,
    data_checked: bool | None,
) -> None:
    season_dir = _write_live_archive(tmp_path)
    events_path = season_dir / "events.parquet"
    pl.read_parquet(events_path).with_columns(
        pl.when(pl.col("id") == 3)
        .then(pl.lit(finished))
        .otherwise(pl.col("finished"))
        .alias("finished"),
        pl.when(pl.col("id") == 3)
        .then(pl.lit(data_checked))
        .otherwise(pl.col("data_checked"))
        .alias("data_checked"),
    ).write_parquet(events_path)
    path = season_dir / "enriched.parquet"
    frame = pl.read_parquet(path)
    invalid = frame.head(1).with_columns(
        pl.lit(3).alias("round"), pl.lit(3).alias("fixture")
    )
    pl.concat([frame, invalid], how="vertical_relaxed").write_parquet(path)

    checks = data_health.validate_data_root(
        tmp_path,
        seasons=("2026-27",) if current_season is not None else None,
        current_season=current_season,
    )

    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and "unfinished or unchecked gameweeks: 3" in check.message
        for check in checks
    )


@pytest.mark.parametrize("snapshot", ["player_gw_history", "enriched"])
@pytest.mark.parametrize("round_", [None, 99])
def test_validate_data_root_rejects_unknown_history_round(
    tmp_path: Path, snapshot: str, round_: int | None
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / f"{snapshot}.parquet"
    pl.read_parquet(path).with_columns(
        pl.lit(round_, dtype=pl.Int64).alias("round")
    ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok and "unfinished or unchecked gameweeks" in check.message
        for check in checks
    )


@pytest.mark.parametrize("change", ["missing", "extra", "element", "fixture", "round"])
def test_validate_data_root_reconciles_served_history_keys(
    tmp_path: Path, change: str
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "enriched.parquet"
    frame = pl.read_parquet(path)
    if change == "missing":
        frame = frame.slice(1)
    elif change == "extra":
        extra = frame.head(1).with_columns(pl.lit(99).alias("element"))
        frame = pl.concat([frame, extra], how="vertical_relaxed")
    else:
        replacement = frame.head(1).with_columns(
            pl.lit(2 if change == "round" else 99).alias(change)
        )
        frame = pl.concat([replacement, frame.slice(1)], how="vertical_relaxed")
    frame.write_parquet(path)

    checks = _validate_live_season(tmp_path)

    expected = {
        "missing": "1 missing, 0 extra",
        "extra": "0 missing, 1 extra",
    }.get(change, "1 missing, 1 extra")
    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and expected in check.message
        and "raw history" in check.message
        for check in checks
    )


@pytest.mark.parametrize("snapshot", ["player_gw_history", "enriched", "both"])
@pytest.mark.parametrize("different_round", [False, True])
def test_validate_data_root_rejects_duplicate_history_keys(
    tmp_path: Path, snapshot: str, different_round: bool
) -> None:
    season_dir = _write_live_archive(tmp_path)
    names = ["player_gw_history", "enriched"] if snapshot == "both" else [snapshot]
    for name in names:
        path = season_dir / f"{name}.parquet"
        frame = pl.read_parquet(path)
        duplicate = frame.head(1)
        if different_round:
            duplicate = duplicate.with_columns(pl.lit(2).alias("round"))
        pl.concat([frame, duplicate], how="vertical_relaxed").write_parquet(path)

    checks = _validate_live_season(tmp_path)

    for name in names:
        assert any(
            not check.ok
            and check.subject == f"2026-27/{name}.parquet"
            and "2 rows have duplicate player/fixture keys" in check.message
            for check in checks
        )


@pytest.mark.parametrize("snapshot", ["player_gw_history", "enriched"])
@pytest.mark.parametrize("column", ["element", "fixture", "round"])
@pytest.mark.parametrize("missing", [False, True])
def test_validate_data_root_requires_live_history_keys(
    tmp_path: Path, snapshot: str, column: str, missing: bool
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / f"{snapshot}.parquet"
    frame = pl.read_parquet(path)
    frame = (
        frame.drop(column)
        if missing
        else frame.with_columns(pl.lit(None, dtype=pl.Int64).alias(column))
    )
    frame.write_parquet(path)

    checks = _validate_live_season(tmp_path)

    expected = "Missing history key columns" if missing else "null history keys"
    assert any(
        not check.ok
        and check.subject == f"2026-27/{snapshot}.parquet"
        and expected in check.message
        for check in checks
    )


@pytest.mark.parametrize("served", [False, True])
def test_validate_data_root_rejects_empty_completed_history(
    tmp_path: Path, served: bool
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "player_gw_history.parquet"
    pl.read_parquet(path).clear().write_parquet(path)
    if not served:
        (season_dir / "enriched.parquet").unlink()

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok and "History is empty despite completed gameweeks" in check.message
        for check in checks
    )
    assert not any("preseason validated" in check.message for check in checks)


@pytest.mark.parametrize(
    ("finished", "data_checked"), [(False, False), (True, False), (True, None)]
)
def test_validate_data_root_accepts_preseason_without_completed_events(
    tmp_path: Path, finished: bool, data_checked: bool | None
) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(tmp_path)
    path = tmp_path / "2026-27" / "events.parquet"
    pl.read_parquet(path).with_columns(
        pl.lit(finished).alias("finished"),
        pl.lit(data_checked, dtype=pl.Boolean).alias("data_checked"),
    ).write_parquet(path)

    checks = data_health.validate_data_root(tmp_path)

    assert all(check.ok for check in checks)


def test_validate_data_root_ignores_noncurrent_raw_history(tmp_path: Path) -> None:
    _write_live_archive(tmp_path)
    _write_preseason_archive(tmp_path, "2025-26", "2025-08-15T17:30:00Z")
    season_dir = tmp_path / "2025-26"
    path = season_dir / "events.parquet"
    pl.read_parquet(path).with_columns(
        pl.lit(False).alias("finished"), pl.lit(False).alias("data_checked")
    ).write_parquet(path)
    pl.DataFrame({"element": [999], "fixture": [999], "round": [1]}).write_parquet(
        season_dir / "player_gw_history.parquet"
    )

    checks = data_health.validate_data_root(tmp_path)

    assert all(check.ok for check in checks)
    assert not any(check.subject == "2025-26/live archive" for check in checks)


@pytest.mark.parametrize("column", ["id", "finished", "data_checked"])
def test_validate_data_root_requires_served_completion_metadata(
    tmp_path: Path, column: str
) -> None:
    season_dir = _write_live_archive(tmp_path)
    history_path = season_dir / "player_gw_history.parquet"
    pl.read_parquet(history_path).clear().write_parquet(history_path)
    events_path = season_dir / "events.parquet"
    pl.read_parquet(events_path).drop(column).write_parquet(events_path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and "Cannot validate history completion without event columns" in check.message
        for check in checks
    )


@pytest.mark.parametrize("seasons", [None, ("2025-26",)])
def test_validate_data_root_requires_served_live_history(
    tmp_path: Path, seasons: tuple[str, ...] | None
) -> None:
    season_dir = _write_live_archive(tmp_path)
    (season_dir / "enriched.parquet").unlink()

    checks = data_health.validate_data_root(
        tmp_path, seasons=seasons, current_season="2026-27"
    )

    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and "Snapshot is missing" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_empty_served_history(tmp_path: Path) -> None:
    season_dir = _write_live_archive(tmp_path)
    raw_rows = pl.read_parquet(season_dir / "player_gw_history.parquet").height
    path = season_dir / "enriched.parquet"
    pl.read_parquet(path).clear().write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok and f"{raw_rows} missing, 0 extra" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_served_preseason_history(tmp_path: Path) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(tmp_path)
    season_dir = tmp_path / "2026-27"
    events_path = season_dir / "events.parquet"
    pl.read_parquet(events_path).with_columns(
        pl.lit(False).alias("finished"), pl.lit(False).alias("data_checked")
    ).write_parquet(events_path)
    _write_enriched(
        tmp_path,
        "2026-27",
        [{**_row("2026-27", defensive_contribution=4), "fixture": 1}],
    )

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and "unfinished or unchecked gameweeks: 1" in check.message
        for check in checks
    )
    assert any("0 missing, 1 extra" in check.message for check in checks)
    assert not any("preseason validated" in check.message for check in checks)


@pytest.mark.parametrize("column", ["id", "finished", "data_checked"])
def test_validate_data_root_reports_invalid_completion_types(
    tmp_path: Path, column: str
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "events.parquet"
    dtype = pl.String if column == "id" else pl.Int64
    pl.read_parquet(path).with_columns(pl.col(column).cast(dtype)).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok and "Invalid event completion types" in check.message
        for check in checks
    )


@pytest.mark.parametrize("snapshot", ["player_gw_history", "enriched"])
def test_validate_data_root_reports_invalid_round_type(
    tmp_path: Path, snapshot: str
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / f"{snapshot}.parquet"
    pl.read_parquet(path).with_columns(pl.col("round").cast(pl.String)).write_parquet(
        path
    )

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok and "History round must have an integer type" in check.message
        for check in checks
    )


@pytest.mark.parametrize("snapshot", ["player_gw_history", "enriched"])
@pytest.mark.parametrize("column", ["element", "fixture", "round"])
@pytest.mark.parametrize("dtype", [pl.String, pl.Float64, pl.List(pl.Int64)])
def test_validate_data_root_reports_invalid_key_types(
    tmp_path: Path,
    snapshot: str,
    column: str,
    dtype: pl.DataType | type[pl.DataType],
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / f"{snapshot}.parquet"
    value = pl.col(column)
    value = value.implode() if isinstance(dtype, pl.List) else value.cast(dtype)
    pl.read_parquet(path).with_columns(value).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == f"2026-27/{snapshot}.parquet"
        and "History keys must have integer types" in check.message
        for check in checks
    )


@pytest.mark.parametrize(
    "snapshot", [*data_health.RAW_SNAPSHOT_FILES, "enriched.parquet"]
)
@pytest.mark.parametrize("corrupt", [False, True])
@pytest.mark.parametrize("older_archive", [False, True])
def test_data_health_cli_reports_unavailable_live_snapshots(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    snapshot: str,
    corrupt: bool,
    older_archive: bool,
) -> None:
    season_dir = _write_live_archive(tmp_path)
    if older_archive:
        _write_preseason_archive(tmp_path, "2025-26", "2025-08-15T17:30:00Z")
    path = season_dir / snapshot
    if corrupt:
        path.write_bytes(b"not a parquet snapshot")
    else:
        path.unlink()

    assert data_health.main(["--data-root", str(tmp_path)]) == 1
    report = capsys.readouterr().out
    assert "[FAIL] 2026-27/" in report
    assert "could not be read" in report if corrupt else "missing" in report.lower()
    assert "[OK] 2025-26/enriched.parquet" in report


def test_validate_data_root_accepts_different_integer_key_widths(
    tmp_path: Path,
) -> None:
    season_dir = _write_live_archive(tmp_path)
    path = season_dir / "enriched.parquet"
    pl.read_parquet(path).with_columns(
        pl.col("element", "fixture", "round").cast(pl.UInt32)
    ).write_parquet(path)

    assert all(check.ok for check in _validate_live_season(tmp_path))


def test_validate_data_root_accepts_untyped_null_preseason_flags(
    tmp_path: Path,
) -> None:
    _write_valid_data_root(tmp_path)
    _write_preseason_archive(tmp_path)
    path = tmp_path / "2026-27" / "events.parquet"
    pl.read_parquet(path).with_columns(
        pl.lit(None).alias("finished"), pl.lit(None).alias("data_checked")
    ).write_parquet(path)

    assert all(check.ok for check in data_health.validate_data_root(tmp_path))


@pytest.mark.parametrize(
    ("expected_goals", "expected_assists", "expected_goal_involvements"),
    [(0.84, 0.63, 0.0), (0.02, 0.0, 0.0), (0.2, 0.1, float("nan"))],
)
def test_validate_data_root_rejects_mismatched_xgi(
    tmp_path: Path,
    expected_goals: float,
    expected_assists: float,
    expected_goal_involvements: float,
) -> None:
    _write_enriched(
        tmp_path,
        "2022-23",
        [
            _row(
                "2022-23",
                round_=29,
                expected_goals=expected_goals,
                expected_assists=expected_assists,
                expected_goal_involvements=expected_goal_involvements,
            )
        ],
    )

    checks = data_health.validate_data_root(tmp_path, seasons=("2022-23",))

    assert any(
        not check.ok
        and "expected_goal_involvements outside +/-0.01 tolerance" in check.message
        for check in checks
    )


@pytest.mark.parametrize(
    ("expected_goals", "expected_assists", "expected_goal_involvements"),
    [(0.14, 0.14, 0.29), (0.02, 0.0, 0.01)],
)
def test_validate_data_root_accepts_xgi_two_decimal_rounding(
    tmp_path: Path,
    expected_goals: float,
    expected_assists: float,
    expected_goal_involvements: float,
) -> None:
    _write_enriched(
        tmp_path,
        "2023-24",
        [
            _row(
                "2023-24",
                round_=gw,
                expected_goals=expected_goals,
                expected_assists=expected_assists,
                expected_goal_involvements=expected_goal_involvements,
            )
            for gw in range(1, 39)
        ],
    )

    checks = data_health.validate_data_root(tmp_path, seasons=("2023-24",))

    assert checks
    assert all(check.ok for check in checks)


def _build_live_season(
    data_root: Path,
    fixtures_spec: list[tuple[int, int | None, bool, int, int]],
) -> Path:
    """Write the 2026-27 live archive snapshots directly under ``data_root``."""
    season_dir = data_root / "2026-27"
    season_dir.mkdir(parents=True, exist_ok=True)

    pl.DataFrame(
        {
            "id": [1, 2, 3],
            "deadline_time": [
                "2026-08-21T17:30:00Z",
                "2026-08-28T17:30:00Z",
                "2026-09-04T17:30:00Z",
            ],
            "finished": [True, True, False],
            "data_checked": [True, True, False],
            "is_next": [False, False, True],
        }
    ).write_parquet(season_dir / "events.parquet")
    pl.DataFrame(
        {
            "id": [1, 2, 3, 4],
            "name": ["Arsenal", "Chelsea", "Liverpool", "Spurs"],
        }
    ).write_parquet(season_dir / "teams.parquet")
    pl.DataFrame(
        {
            "id": [item[0] for item in fixtures_spec],
            "event": [item[1] for item in fixtures_spec],
            "finished": [item[2] for item in fixtures_spec],
            "team_h": [item[3] for item in fixtures_spec],
            "team_a": [item[4] for item in fixtures_spec],
        },
        schema_overrides={"event": pl.Int64},
    ).write_parquet(season_dir / "fixtures.parquet")

    team_names = {1: "Arsenal", 2: "Chelsea", 3: "Liverpool", 4: "Spurs"}
    players_rows = []
    for team_id in (1, 2, 3, 4):
        for slot in range(1, 13):
            element_id = team_id * 100 + slot
            players_rows.append(
                {
                    "id": element_id,
                    "web_name": f"T{team_id}P{slot}",
                    "team": team_id,
                }
            )
    pl.DataFrame(players_rows).write_parquet(season_dir / "players.parquet")

    enriched_rows = []
    history_rows = []
    for fixture_id, event_id, finished, team_h, team_a in fixtures_spec:
        if not finished or event_id is None or event_id > 2:
            continue
        for team_id, was_home in ((team_h, True), (team_a, False)):
            for slot in range(1, 13):
                element_id = team_id * 100 + slot
                is_starter = slot <= 11
                minutes = 90 if is_starter else 0
                starts = 1 if is_starter else 0
                history_rows.append(
                    {
                        "element": element_id,
                        "fixture": fixture_id,
                        "round": event_id,
                        "was_home": was_home,
                        "starts": starts,
                        "minutes": minutes,
                        "total_points": 2,
                        "red_cards": 0,
                    }
                )
                enriched_rows.append(
                    {
                        **_row(
                            "2026-27",
                            round_=event_id,
                            defensive_contribution=4,
                            defcon_threshold=12,
                            defcon_hit=False,
                        ),
                        "element": element_id,
                        "code": element_id,
                        "fixture": fixture_id,
                        "was_home": was_home,
                        "starts": starts,
                        "minutes": minutes,
                        "red_cards": 0,
                        "team": team_id,
                        "opponent_team": team_a if was_home else team_h,
                        "team_h": team_h,
                        "team_a": team_a,
                        "team_name": team_names[team_id],
                    }
                )

    pl.DataFrame(history_rows).write_parquet(season_dir / "player_gw_history.parquet")
    _write_enriched(data_root, "2026-27", enriched_rows)
    fixtures = pl.read_parquet(season_dir / "fixtures.parquet").with_columns(
        pl.lit(2).alias("team_h_difficulty"), pl.lit(4).alias("team_a_difficulty")
    )
    fixtures.join(pl.DataFrame({"as_of_gw": [1, 2]}), how="cross").write_parquet(
        season_dir / "fixture_snapshots.parquet"
    )
    pl.DataFrame(
        [
            {
                "as_of_gw": gw,
                "observed_at": f"2026-08-{7 * gw:02d}T12:00:00+00:00",
                "ep_next_gw": gw + 1,
                "element": player["id"],
                "code": player["id"],
                "team": player["team"],
                "now_cost": 50,
                "selected_by_percent": 1.5,
                "ep_next": 3.5,
            }
            for gw in (1, 2)
            for player in players_rows
        ],
        schema=data.PLAYER_SNAPSHOT_SCHEMA,
    ).write_parquet(season_dir / "player_snapshots.parquet")
    return season_dir


def _write_complete_live_archive(
    data_root: Path,
    *,
    fixtures_spec: list[tuple[int, int | None, bool, int, int]] | None = None,
) -> Path:
    """Write a complete live archive with full 11-starter fixture sides."""
    if fixtures_spec is None and "complete" in _TEMPLATES:
        shutil.copytree(_TEMPLATES["complete"], data_root, dirs_exist_ok=True)
        return data_root / "2026-27"
    if fixtures_spec == _LIVE_ARCHIVE_FIXTURES_SPEC and "live" in _TEMPLATES:
        shutil.copytree(_TEMPLATES["live"], data_root, dirs_exist_ok=True)
        return data_root / "2026-27"

    _write_valid_data_root(data_root)
    return _build_live_season(
        data_root,
        _COMPLETE_LIVE_FIXTURES_SPEC if fixtures_spec is None else fixtures_spec,
    )


def test_validate_data_root_accepts_complete_live_archive(tmp_path: Path) -> None:
    _write_complete_live_archive(tmp_path)

    checks = data_health.validate_data_root(tmp_path)

    assert all(check.ok for check in checks), checks


@pytest.mark.parametrize(
    ("defect", "message"),
    [
        ("legacy", None),
        ("missing", "Missing observation for latest completed gameweek: 2"),
        ("empty", "Missing observation for latest completed gameweek: 2"),
        ("zero", "Invalid as_of_gw: 0"),
        ("future", "Invalid as_of_gw: 3"),
        ("outside", "Invalid as_of_gw: 39"),
        ("truncated", "GW1 must contain each"),
        ("duplicate", "GW2 must contain each"),
        ("null", "non-null integers in team_h_difficulty"),
        ("column", "Missing required columns: team_a"),
        ("timestamp", "single UTC observed_at"),
    ],
)
def test_validate_fixture_snapshot_coverage(
    tmp_path: Path, defect: str, message: str | None
) -> None:
    season = _write_live_archive(tmp_path)
    snapshots = pl.read_parquet(season / "fixture_snapshots.parquet")
    if defect == "missing":
        snapshots = snapshots.filter(pl.col("as_of_gw") == 1)
    elif defect == "empty":
        snapshots = snapshots.clear()
    elif defect in ("zero", "future", "outside"):
        gw = {"zero": 0, "future": 3, "outside": 39}[defect]
        snapshots = snapshots.with_columns(pl.col("as_of_gw").replace(1, gw))
    elif defect == "truncated":
        snapshots = snapshots.filter((pl.col("as_of_gw") != 1) | (pl.col("id") != 4))
    elif defect == "duplicate":
        snapshots = snapshots.with_columns(
            pl.when(pl.col("as_of_gw") == 2).then(1).otherwise(pl.col("id")).alias("id")
        )
    elif defect == "null":
        snapshots = snapshots.with_columns(pl.lit(None).alias("team_h_difficulty"))
    elif defect == "column":
        snapshots = snapshots.drop("team_a")
    elif defect == "timestamp":
        snapshots = snapshots.with_columns(pl.lit("2026-08-01").alias("observed_at"))
    snapshots.write_parquet(season / "fixture_snapshots.parquet")

    failures = [check for check in _validate_live_season(tmp_path) if not check.ok]
    if message is None:
        assert not failures
    else:
        assert any(
            check.subject == "2026-27/fixture_snapshots.parquet"
            and message in check.message
            for check in failures
        ), failures


_EP_NEXT_GW_MESSAGE = "Expected as_of_gw < ep_next_gw <= 38"
_OWNERSHIP_MESSAGE = "finite selected_by_percent in [0, 100]"


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"selected_by_percent": pl.lit(None, pl.Float64)}, None),
        # Late-refresh offsets like GW1 -> ep_next_gw 3 remain legal.
        ({"ep_next_gw": pl.col("as_of_gw") + 2}, None),
        ({"as_of_gw": pl.col("as_of_gw").replace(1, 0)}, "Invalid as_of_gw: 0"),
        ({"as_of_gw": pl.col("as_of_gw").replace(1, 3)}, "Invalid as_of_gw: 3"),
        ({"as_of_gw": pl.lit(2)}, "96 rows share an as_of_gw and element"),
        ({"element": pl.lit(None, pl.Int64)}, "non-null integers in element"),
        ({"element": -pl.col("element")}, "Expected positive element"),
        ({"code": pl.lit(None, pl.Int64)}, "non-null integers in code"),
        ({"code": pl.lit(0)}, "Expected positive code"),
        ({"team": pl.lit(None, pl.Int64)}, "non-null integers in team"),
        ({"team": pl.lit(0)}, "Expected positive team"),
        ({"now_cost": pl.lit(None, pl.Int64)}, "non-null integers in now_cost"),
        ({"now_cost": pl.lit(0)}, "Expected positive now_cost"),
        ({"now_cost": pl.lit(50.0)}, "Unexpected column dtypes: now_cost"),
        ({"ep_next_gw": pl.lit(38)}, None),
        ({"ep_next_gw": pl.lit(0)}, _EP_NEXT_GW_MESSAGE),
        ({"ep_next_gw": pl.col("as_of_gw")}, _EP_NEXT_GW_MESSAGE),
        ({"ep_next_gw": pl.lit(39)}, _EP_NEXT_GW_MESSAGE),
        ({"ep_next_gw": pl.lit(3.0)}, "Unexpected column dtypes: ep_next_gw"),
        (
            {
                "ep_next_gw": pl.when(pl.col("element") == 101)
                .then(pl.lit(4, pl.Int64))
                .otherwise(pl.col("ep_next_gw"))
            },
            "single ep_next_gw value",
        ),
        ({"ep_next": pl.lit("3.5")}, "Unexpected column dtypes: ep_next"),
        ({"ep_next": pl.lit(4)}, "Unexpected column dtypes: ep_next"),
        ({"ep_next": pl.lit(None, pl.Float64)}, "has all-null ep_next"),
        ({"ep_next": pl.lit(float("nan"))}, "Expected finite ep_next"),
        ({"ep_this": pl.lit(3.0)}, None),
        ({"ep_this": pl.lit(float("inf"))}, "Expected finite ep_this"),
        ({"selected_by_percent": pl.lit(-0.1)}, _OWNERSHIP_MESSAGE),
        ({"selected_by_percent": pl.lit(100.1)}, _OWNERSHIP_MESSAGE),
        ({"selected_by_percent": pl.lit(float("nan"))}, _OWNERSHIP_MESSAGE),
        (
            {"selected_by_percent": pl.lit("1.5")},
            "Unexpected column dtypes: selected_by_percent",
        ),
        ({"observed_at": pl.lit(None, pl.String)}, "single UTC observed_at"),
        ({"observed_at": pl.lit("2026-08-07T12:00:00")}, "single UTC observed_at"),
        (
            {"observed_at": pl.lit("2026-08-07T12:00:00+01:00")},
            "single UTC observed_at",
        ),
    ],
)
def test_validate_player_snapshot_values(
    tmp_path: Path, changes: dict[str, pl.Expr], message: str | None
) -> None:
    path = _write_live_archive(tmp_path) / "player_snapshots.parquet"
    pl.read_parquet(path).with_columns(**changes).write_parquet(path)

    _assert_player_snapshot_failure(tmp_path, message)


def test_validate_player_snapshot_allows_later_signings(tmp_path: Path) -> None:
    season = _write_live_archive(tmp_path)

    # A signing after the GW2 capture reaches only players.parquet.
    path = season / "players.parquet"
    players = pl.read_parquet(path)
    signing = players.head(1).with_columns(pl.lit(999, pl.Int64).alias("id"))
    pl.concat([players, signing]).write_parquet(path)

    # A signing between the captures has no GW1 history or GW1 snapshot row.
    for name, gw_column in (
        ("player_gw_history", "round"),
        ("enriched", "round"),
        ("player_snapshots", "as_of_gw"),
    ):
        path = season / f"{name}.parquet"
        pl.read_parquet(path).filter(
            (pl.col(gw_column) != 1) | (pl.col("element") != 312)
        ).write_parquet(path)

    _assert_player_snapshot_failure(tmp_path, None)


@pytest.mark.parametrize("live", [True, False])
@pytest.mark.parametrize("gw", [1, 2])
def test_validate_player_snapshot_rejects_truncated_gameweek(
    tmp_path: Path, gw: int, live: bool
) -> None:
    path = _write_live_archive(tmp_path) / "player_snapshots.parquet"
    pl.read_parquet(path).filter(
        (pl.col("as_of_gw") != gw) | (pl.col("element") != 312)
    ).write_parquet(path)

    checks = data_health.validate_data_root(
        tmp_path, seasons=None if live else ["2026-27"]
    )

    failures = [check for check in checks if not check.ok]
    assert len(failures) == 1, failures
    assert failures[0].subject == "2026-27/player_snapshots.parquet"
    assert f"GW{gw} is missing 1 player(s) with history" in failures[0].message


@pytest.mark.parametrize("gw", [1, 2])
def test_validate_player_snapshot_rejects_unknown_players(
    tmp_path: Path, gw: int
) -> None:
    path = _write_live_archive(tmp_path) / "player_snapshots.parquet"
    snapshots = pl.read_parquet(path)
    unknown = (
        snapshots.filter(pl.col("as_of_gw") == gw)
        .head(1)
        .with_columns(pl.lit(999, pl.Int64).alias("element"))
    )
    pl.concat([snapshots, unknown]).write_parquet(path)

    _assert_player_snapshot_failure(
        tmp_path, f"GW{gw} has 1 player ID(s) absent from players.parquet"
    )


def test_validate_player_snapshot_allows_post_gw38_null_ep_next(
    tmp_path: Path,
) -> None:
    season = _write_live_archive(tmp_path)
    events_path = season / "events.parquet"
    pl.DataFrame(
        {
            "id": [38],
            "deadline_time": ["2027-05-23T13:30:00Z"],
            "finished": [True],
            "data_checked": [True],
            "is_next": [False],
        }
    ).write_parquet(events_path)
    players = pl.read_parquet(season / "players.parquet")
    pl.DataFrame(
        [
            {
                "as_of_gw": 38,
                "observed_at": "2027-05-24T12:00:00+00:00",
                "ep_next_gw": None,
                "element": row["id"],
                "code": row["id"],
                "team": row["team"],
                "now_cost": 50,
                "selected_by_percent": 1.5,
                "ep_next": None,
            }
            for row in players.to_dicts()
        ],
        schema=data.PLAYER_SNAPSHOT_SCHEMA,
    ).write_parquet(season / "player_snapshots.parquet")

    assert data_health._check_player_snapshots(season) == []


@pytest.mark.parametrize(
    ("captured", "message"),
    [
        ([2], None),
        ([1], "Missing observation for latest completed gameweek: 2"),
        ([], "Missing observation for latest completed gameweek: 2"),
    ],
)
def test_validate_player_snapshot_coverage(
    tmp_path: Path, captured: list[int], message: str | None
) -> None:
    path = _write_live_archive(tmp_path) / "player_snapshots.parquet"
    pl.read_parquet(path).filter(pl.col("as_of_gw").is_in(captured)).write_parquet(path)

    _assert_player_snapshot_failure(tmp_path, message)


def test_validate_player_snapshot_requires_every_column(tmp_path: Path) -> None:
    path = _write_live_archive(tmp_path) / "player_snapshots.parquet"
    pl.read_parquet(path).drop("ep_next").write_parquet(path)

    _assert_player_snapshot_failure(tmp_path, "Missing required columns: ep_next")


def _assert_player_snapshot_failure(data_root: Path, message: str | None) -> None:
    """Expect only the given player snapshot failure, or a healthy archive."""
    failures = [check for check in _validate_live_season(data_root) if not check.ok]
    if message is None:
        assert not failures
        return
    assert {check.subject for check in failures} == {"2026-27/player_snapshots.parquet"}
    assert any(message in check.message for check in failures), failures


@pytest.mark.parametrize("name", ["fixture_snapshots", "player_snapshots"])
@pytest.mark.parametrize("live", [True, False])
def test_validate_data_root_requires_context_snapshots_after_season_start(
    tmp_path: Path, live: bool, name: str
) -> None:
    season = _write_live_archive(tmp_path)
    (season / f"{name}.parquet").unlink()
    checks = data_health.validate_data_root(
        tmp_path, seasons=None if live else ["2026-27"]
    )
    assert any(
        not check.ok
        and check.subject == f"2026-27/{name}.parquet"
        and "Snapshot is missing" in check.message
        for check in checks
    ), checks


def test_validate_data_root_rejects_missing_completed_gameweek(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).filter(pl.col("round") != 2).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == "2026-27/live archive"
        and "History is missing completed gameweeks: 2" in check.message
        for check in checks
    )
    assert any(
        not check.ok and "History is missing 2 finished fixture(s)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_finished_fixture(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).filter(pl.col("fixture") != 4).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == "2026-27/live archive"
        and "History is missing 1 finished fixture(s) for completed gameweeks: 4"
        in check.message
        for check in checks
    )


def test_validate_data_root_rejects_fixture_round_mismatch(tmp_path: Path) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).with_columns(
            pl.when(pl.col("fixture") == 4)
            .then(pl.lit(1))
            .otherwise(pl.col("round"))
            .alias("round")
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "History fixture rounds disagree with fixtures snapshot: 4" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_club_from_fixture(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).filter(
            ~((pl.col("fixture") == 4) & (~pl.col("was_home")))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and check.subject == "2026-27/live archive"
        and "History is missing home or away rows for 1 completed fixture(s): 4"
        in check.message
        for check in checks
    )
    assert any(
        not check.ok
        and check.subject == "2026-27/enriched.parquet"
        and "Enriched history is missing home or away club rows for 1 completed "
        "fixture(s): 4"
        in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_starter(tmp_path: Path) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).filter(
            ~((pl.col("fixture") == 4) & (pl.col("element") == 201))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Unexpected starter count (expected 11)" in check.message
        and "fixture 4 (home: 10)" in check.message
        for check in checks
    )
    assert any(
        not check.ok
        and "Implausibly low team minutes (minimum 950)" in check.message
        and "fixture 4 (home: 900m)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_starter_without_starts_column(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).drop("starts").filter(
            ~((pl.col("fixture") == 4) & (pl.col("element") == 201))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Implausibly low team minutes (minimum 950)" in check.message
        and "fixture 4 (home: 900m)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_early_subbed_starter(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        frame = (
            pl.read_parquet(path)
            .with_columns(
                pl.when((pl.col("fixture") == 4) & (pl.col("element") == 212))
                .then(pl.lit(80))
                .otherwise(pl.col("minutes"))
                .alias("minutes")
            )
            .filter(~((pl.col("fixture") == 4) & (pl.col("element") == 201)))
        )
        frame.write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Unexpected starter count (expected 11)" in check.message
        and "fixture 4 (home: 10)" in check.message
        for check in checks
    )


def test_validate_data_root_accepts_legitimate_red_card_match(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).with_columns(
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
            .then(pl.lit(5))
            .otherwise(pl.col("minutes"))
            .alias("minutes"),
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
            .then(pl.lit(1))
            .otherwise(pl.col("red_cards"))
            .alias("red_cards"),
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert all(check.ok for check in checks), checks


def test_validate_data_root_accepts_postponed_and_unfinished_fixtures(
    tmp_path: Path,
) -> None:
    _write_complete_live_archive(
        tmp_path,
        fixtures_spec=[
            (1, 1, True, 1, 2),
            (2, 1, True, 3, 4),
            (3, 2, True, 1, 3),
            (4, 2, False, 2, 4),
            (5, None, False, 1, 4),
            (6, 3, False, 2, 3),
        ],
    )

    checks = _validate_live_season(tmp_path)

    assert all(check.ok for check in checks), checks


def test_validate_data_root_accepts_completed_round_with_all_postponed_fixtures(
    tmp_path: Path,
) -> None:
    season = _write_complete_live_archive(
        tmp_path,
        fixtures_spec=[
            (1, 1, True, 1, 2),
            (2, 1, True, 3, 4),
            (3, None, False, 1, 3),
            (4, None, False, 2, 4),
        ],
    )

    # Only GW2 was observed, even though GW1 has the latest player rows.
    path = season / "fixture_snapshots.parquet"
    pl.read_parquet(path).filter(pl.col("as_of_gw") == 2).write_parquet(path)
    checks = _validate_live_season(tmp_path)

    assert all(check.ok for check in checks), checks


def test_validate_data_root_rejects_stale_fixtures_for_newer_completed_round(
    tmp_path: Path,
) -> None:
    _write_complete_live_archive(
        tmp_path,
        fixtures_spec=[
            (1, 1, True, 1, 2),
            (2, 1, True, 3, 4),
            (3, 2, False, 1, 3),
            (4, 2, False, 2, 4),
        ],
    )

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Fixture snapshot has no finished fixtures for completed gameweek(s): 2"
        in check.message
        for check in checks
    )


def test_validate_data_root_rejects_corrupted_fixture_and_history_columns(
    tmp_path: Path,
) -> None:
    for dropped in ("id", "event", "finished"):
        root = tmp_path / f"drop-fixture-{dropped}"
        season_dir = _write_complete_live_archive(root)
        fixtures_path = season_dir / "fixtures.parquet"
        pl.read_parquet(fixtures_path).drop(dropped).write_parquet(fixtures_path)

        checks = _validate_live_season(root)
        assert any(
            not check.ok
            and f"Fixture snapshot missing required completeness columns: {dropped}"
            in check.message
            for check in checks
        ), (dropped, checks)

    root_wh = tmp_path / "drop-was-home"
    season_dir = _write_complete_live_archive(root_wh)
    history_path = season_dir / "player_gw_history.parquet"
    pl.read_parquet(history_path).drop("was_home").write_parquet(history_path)
    checks = _validate_live_season(root_wh)
    assert any(
        not check.ok and "missing required was_home column" in check.message
        for check in checks
    )

    root_team = tmp_path / "bad-fixture-team-type"
    season_dir = _write_complete_live_archive(root_team)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).with_columns(
        pl.col("team_h").cast(pl.String)
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_team)
    assert any(
        not check.ok
        and "Fixture team_h and team_a must have integer types" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_duplicate_deleted_and_moved_fixtures(
    tmp_path: Path,
) -> None:
    root_dup = tmp_path / "duplicate-fixture-id"
    season_dir = _write_complete_live_archive(root_dup)
    fixtures_path = season_dir / "fixtures.parquet"
    fx = pl.read_parquet(fixtures_path)
    pl.concat([fx, fx.filter(pl.col("id") == 4)]).write_parquet(fixtures_path)
    checks = _validate_live_season(root_dup)
    assert any(
        not check.ok and "duplicate fixture IDs: 4" in check.message for check in checks
    )

    root_del = tmp_path / "deleted-fixture"
    season_dir = _write_complete_live_archive(root_del)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).filter(pl.col("id") != 4).write_parquet(
        fixtures_path
    )
    checks = _validate_live_season(root_del)
    assert any(
        not check.ok
        and "History references 1 fixture(s) absent from fixtures snapshot: 4"
        in check.message
        for check in checks
    )

    root_moved = tmp_path / "moved-fixture"
    season_dir = _write_complete_live_archive(root_moved)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(3))
        .otherwise(pl.col("event"))
        .alias("event"),
        pl.when(pl.col("id") == 4)
        .then(pl.lit(False))
        .otherwise(pl.col("finished"))
        .alias("finished"),
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_moved)
    assert any(
        not check.ok
        and "History fixture rounds disagree with fixtures snapshot: 4" in check.message
        for check in checks
    )
    assert any(
        not check.ok and "History references unfinished fixture(s): 4" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_sub_red_card_masking_missing_starter(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        # Starter 201 is missing; substitute 212 plays 12 minutes and gets a
        # red card. Sub-capped credit must not inflate effective minutes.
        pl.read_parquet(path).with_columns(
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 212))
            .then(pl.lit(12))
            .otherwise(pl.col("minutes"))
            .alias("minutes"),
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 212))
            .then(pl.lit(1))
            .otherwise(pl.col("red_cards"))
            .alias("red_cards"),
        ).filter(
            ~((pl.col("fixture") == 4) & (pl.col("element") == 201))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Implausibly low team minutes (minimum 950)" in check.message
        and "fixture 4 (home: 912m)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_missing_fixture_stat_participant(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    fixtures_path = season_dir / "fixtures.parquet"
    stats_payload = (
        '[{"identifier": "bps", "h": [{"element": 212, "value": 8}], "a": []}]'
    )
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(stats_payload))
        .otherwise(pl.lit("[]"))
        .alias("stats")
    ).write_parquet(fixtures_path)

    # Starter 201 plays 60m and substitute 212 plays 30m, then remove 212;
    # starter count (11) and team minutes (960) pass, so fixture stats catch it.
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).with_columns(
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
            .then(pl.lit(60))
            .when((pl.col("fixture") == 4) & (pl.col("element") == 212))
            .then(pl.lit(30))
            .otherwise(pl.col("minutes"))
            .alias("minutes")
        ).filter(
            ~((pl.col("fixture") == 4) & (pl.col("element") == 212))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "History is missing 1 player(s) recorded in fixture stats: "
        "fixture 4 element 212"
        in check.message
        for check in checks
    )


def test_validate_data_root_rejects_malformed_and_mismatched_fixture_stats(
    tmp_path: Path,
) -> None:
    root_bad = tmp_path / "string-stat-element"
    season_dir = _write_complete_live_archive(root_bad)
    fixtures_path = season_dir / "fixtures.parquet"
    bad_payload = (
        '[{"identifier": "bps", "h": [{"element": "212", "value": 8}], "a": []}]'
    )
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(bad_payload))
        .otherwise(pl.lit("[]"))
        .alias("stats")
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_bad)
    assert any(
        not check.ok and "Malformed fixture stats records" in check.message
        for check in checks
    )

    root_null_side = tmp_path / "null-stat-side-array"
    season_dir = _write_complete_live_archive(root_null_side)
    fixtures_path = season_dir / "fixtures.parquet"
    null_side_payload = '[{"identifier": "bps", "h": null, "a": []}]'
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(null_side_payload))
        .otherwise(pl.lit("[]"))
        .alias("stats")
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_null_side)
    assert any(
        not check.ok and "Malformed fixture stats records" in check.message
        for check in checks
    )

    root_side = tmp_path / "side-mismatch-stat"
    season_dir = _write_complete_live_archive(root_side)
    fixtures_path = season_dir / "fixtures.parquet"
    # Element 201 is home in fixture 4, but fixture stats place them on away.
    wrong_side_payload = (
        '[{"identifier": "bps", "h": [], "a": [{"element": 201, "value": 8}]}]'
    )
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(wrong_side_payload))
        .otherwise(pl.lit("[]"))
        .alias("stats")
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_side)
    assert any(
        not check.ok
        and "History home/away side disagrees with fixture stats" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_null_enriched_team_and_bad_parity_types(
    tmp_path: Path,
) -> None:
    root_team = tmp_path / "null-enriched-team"
    season_dir = _write_complete_live_archive(root_team)
    enriched_path = season_dir / "enriched.parquet"
    pl.read_parquet(enriched_path).with_columns(
        pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
        .then(pl.lit(None, dtype=pl.Int64))
        .otherwise(pl.col("team"))
        .alias("team")
    ).write_parquet(enriched_path)
    checks = _validate_live_season(root_team)
    assert any(
        not check.ok
        and "completed-fixture enriched rows have null team values" in check.message
        for check in checks
    )

    root_float = tmp_path / "float-enriched-minutes"
    season_dir = _write_complete_live_archive(root_float)
    enriched_path = season_dir / "enriched.parquet"
    pl.read_parquet(enriched_path).with_columns(
        pl.col("minutes").cast(pl.Float64)
    ).write_parquet(enriched_path)
    checks = _validate_live_season(root_float)
    assert any(
        not check.ok and "Enriched minutes must have an integer type" in check.message
        for check in checks
    )

    root_drop_starts = tmp_path / "missing-enriched-starts"
    season_dir = _write_complete_live_archive(root_drop_starts)
    enriched_path = season_dir / "enriched.parquet"
    pl.read_parquet(enriched_path).drop("starts").write_parquet(enriched_path)
    checks = _validate_live_season(root_drop_starts)
    assert any(
        not check.ok
        and "Enriched history is missing required starts column" in check.message
        for check in checks
    )


@pytest.mark.parametrize(
    ("column", "value", "default"),
    [
        ("finished_provisional", True, False),
        ("started", True, False),
        ("minutes", 90, 0),
        ("team_h_score", 2, None),
        ("team_a_score", 1, None),
    ],
)
def test_validate_data_root_rejects_partially_stale_completed_round(
    tmp_path: Path,
    column: str,
    value: object,
    default: object,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    fixtures_path = season_dir / "fixtures.parquet"
    # Mark fixture 4 unfinished while retaining one match-played signal, and
    # drop fixture 4's history; fixture 3 remains finished in GW2.
    pl.read_parquet(fixtures_path).with_columns(
        pl.when(pl.col("id") == 4)
        .then(pl.lit(False))
        .otherwise(pl.col("finished"))
        .alias("finished"),
        pl.when(pl.col("id") == 4)
        .then(pl.lit(value))
        .otherwise(pl.lit(default))
        .alias(column),
    ).write_parquet(fixtures_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).filter(pl.col("fixture") != 4).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Completed gameweek fixture(s) have contradictory unfinished status: 4"
        in check.message
        for check in checks
    )


def test_validate_data_root_accepts_genuine_postponed_fixture_with_evidence_cols(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(
        tmp_path,
        fixtures_spec=[
            (1, 1, True, 1, 2),
            (2, 1, True, 3, 4),
            (3, 2, True, 1, 3),
            (4, 2, False, 2, 4),
            (5, 3, False, 1, 4),
        ],
    )
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).with_columns(
        pl.col("finished").alias("finished_provisional"),
        pl.col("finished").alias("started"),
        pl.when(pl.col("finished"))
        .then(pl.lit(90))
        .otherwise(pl.lit(0))
        .alias("minutes"),
        pl.when(pl.col("finished"))
        .then(pl.lit(1))
        .otherwise(pl.lit(None, dtype=pl.Int64))
        .alias("team_h_score"),
        pl.when(pl.col("finished"))
        .then(pl.lit(0))
        .otherwise(pl.lit(None, dtype=pl.Int64))
        .alias("team_a_score"),
    ).write_parquet(fixtures_path)

    checks = _validate_live_season(tmp_path)

    assert all(check.ok for check in checks), checks


def test_validate_data_root_rejects_invalid_evidence_types_and_minimal_fixtures(
    tmp_path: Path,
) -> None:
    root_float = tmp_path / "float-fixture-minutes"
    season_dir = _write_complete_live_archive(root_float)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).with_columns(
        pl.lit(90.0).alias("minutes")
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_float)
    assert any(
        not check.ok and "Invalid fixture completion types: minutes" in check.message
        for check in checks
    )

    root_minimal = tmp_path / "minimal-fixture-no-exemption"
    season_dir = _write_complete_live_archive(root_minimal)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).select("id", "team_h", "team_a").with_columns(
        pl.lit(3).alias("team_h_difficulty"),
        pl.lit(3).alias("team_a_difficulty"),
    ).write_parquet(fixtures_path)
    checks = _validate_live_season(root_minimal)
    assert any(
        not check.ok
        and "Fixture snapshot missing required completeness columns: event, finished"
        in check.message
        for check in checks
    )


def test_validate_data_root_rejects_red_card_credit_without_starts_column(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    for name in ("player_gw_history.parquet", "enriched.parquet"):
        path = season_dir / name
        pl.read_parquet(path).drop("starts").with_columns(
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 212))
            .then(pl.lit(12))
            .otherwise(pl.col("minutes"))
            .alias("minutes"),
            pl.when((pl.col("fixture") == 4) & (pl.col("element") == 212))
            .then(pl.lit(1))
            .otherwise(pl.col("red_cards"))
            .alias("red_cards"),
        ).filter(
            ~((pl.col("fixture") == 4) & (pl.col("element") == 201))
        ).write_parquet(path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Implausibly low team minutes (minimum 950)" in check.message
        and "fixture 4 (home: 912m)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_invalid_participation_and_enriched_drift(
    tmp_path: Path,
) -> None:
    root_bad = tmp_path / "invalid-stats"
    season_dir = _write_complete_live_archive(root_bad)
    history_path = season_dir / "player_gw_history.parquet"
    pl.read_parquet(history_path).with_columns(
        pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
        .then(pl.lit(120))
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    ).write_parquet(history_path)
    checks = _validate_live_season(root_bad)
    assert any(
        not check.ok and "null or out-of-range minutes values" in check.message
        for check in checks
    )

    root_drift = tmp_path / "enriched-minutes-drift"
    season_dir = _write_complete_live_archive(root_drift)
    enriched_path = season_dir / "enriched.parquet"
    pl.read_parquet(enriched_path).with_columns(
        pl.when((pl.col("fixture") == 4) & (pl.col("element") == 201))
        .then(pl.lit(0))
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    ).write_parquet(enriched_path)
    checks = _validate_live_season(root_drift)
    assert any(
        not check.ok
        and "Enriched minutes differs from raw history on 1 row(s)" in check.message
        for check in checks
    )


def test_validate_data_root_rejects_completed_events_without_finished_fixtures(
    tmp_path: Path,
) -> None:
    season_dir = _write_complete_live_archive(tmp_path)
    fixtures_path = season_dir / "fixtures.parquet"
    pl.read_parquet(fixtures_path).with_columns(
        pl.lit(False).alias("finished")
    ).write_parquet(fixtures_path)

    checks = _validate_live_season(tmp_path)

    assert any(
        not check.ok
        and "Fixture snapshot has no finished fixtures for completed gameweeks"
        in check.message
        for check in checks
    )


def test_validate_data_root_accepts_real_2025_26_and_2026_27_snapshots() -> None:
    data_root = Path("data")
    if not (data_root / "2026-27" / "player_gw_history.parquet").exists():
        pytest.skip("Local real snapshots unavailable")

    checks = data_health.validate_data_root(data_root)
    assert all(check.ok for check in checks), checks

    season_25 = data_root / "2025-26"
    if (season_25 / "player_gw_history.parquet").exists():
        history_25 = pl.read_parquet(season_25 / "player_gw_history.parquet")
        fixtures_25 = pl.read_parquet(season_25 / "fixtures.parquet")
        events_25 = pl.read_parquet(season_25 / "events.parquet")
        enriched_25 = pl.read_parquet(season_25 / "enriched.parquet")
        assert (
            data_health._check_history_completeness(
                history_25,
                fixtures_25,
                events_25,
                enriched_25,
                "2025-26/live archive",
                "2025-26/enriched.parquet",
            )
            == []
        )
        all_events_complete = events_25.with_columns(
            pl.lit(True).alias("finished"),
            pl.lit(True).alias("data_checked"),
        )
        assert (
            data_health._check_history_completeness(
                history_25,
                fixtures_25,
                all_events_complete,
                enriched_25,
                "2025-26/live archive",
                "2025-26/enriched.parquet",
            )
            == []
        )


def _match_context_rows(season: str = "2024-25") -> list[dict]:
    rows = []
    for gw in range(1, 39):
        fixture_id = gw
        for element, team, opp, was_home in (
            (10, 1, 2, True),
            (20, 2, 1, False),
        ):
            rows.append(
                {
                    **_row(season, round_=gw),
                    "element": element,
                    "code": element,
                    "fixture": fixture_id,
                    "team": team,
                    "opponent_team": opp,
                    "was_home": was_home,
                    "team_h": 1,
                    "team_a": 2,
                    "team_h_score": 2,
                    "team_a_score": 1,
                    "goals_scored": 1 if was_home else 0,
                    "assists": 0,
                    "clean_sheets": 0,
                    "goals_conceded": 1 if was_home else 2,
                    "saves": 0,
                    "bonus": 2 if was_home else 0,
                }
            )
    return rows


def test_validate_data_root_accepts_valid_historical_match_context(
    tmp_path: Path,
) -> None:
    _write_enriched(tmp_path, "2024-25", _match_context_rows("2024-25"))

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert checks and all(check.ok for check in checks), checks


@pytest.mark.parametrize(
    ("column", "value", "expected"),
    [
        ("team", 2, "team inconsistent with team_h/team_a"),
        ("opponent_team", 1, "opponent_team inconsistent with team_h/team_a"),
        ("goals_scored", None, "Expected non-null integer goals_scored"),
        ("was_home", None, "Expected non-null boolean was_home"),
    ],
)
def test_validate_data_root_rejects_corrupt_match_context(
    tmp_path: Path, column: str, value: object, expected: str
) -> None:
    rows = _match_context_rows("2024-25")
    rows[0][column] = value
    _write_enriched(tmp_path, "2024-25", rows)

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any(not check.ok and expected in check.message for check in checks), checks


def test_validate_data_root_rejects_single_club_fixture_in_match_context(
    tmp_path: Path,
) -> None:
    rows = [row for row in _match_context_rows("2024-25") if row["was_home"]]
    _write_enriched(tmp_path, "2024-25", rows)

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any(
        not check.ok and "Expected exactly two clubs per fixture" in check.message
        for check in checks
    ), checks


def test_validate_data_root_rejects_partial_match_context_and_still_checks_present_cols(
    tmp_path: Path,
) -> None:
    rows = _match_context_rows("2024-25")
    rows[0]["bonus"] = None
    _write_enriched(tmp_path, "2024-25", rows)
    path = tmp_path / "2024-25" / "enriched.parquet"
    pl.read_parquet(path).drop("team_h").write_parquet(path)

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any(
        not check.ok
        and "Incomplete match-context schema; missing core columns: team_h"
        in check.message
        for check in checks
    ), checks
    assert any(
        not check.ok and "Expected non-null integer bonus" in check.message
        for check in checks
    ), checks


def test_validate_data_root_rejects_contradictory_fixture_club_pairs(
    tmp_path: Path,
) -> None:
    rows = _match_context_rows("2024-25")
    # Row 0 (fixture 1, home) says 1 vs 2; row 1 (fixture 1, away) says 3 vs 2.
    # Each row is self-consistent with its own team_h/team_a and two distinct
    # clubs appear in fixture 1, so only the per-fixture pair check catches it.
    rows[1]["team_h"] = 3
    rows[1]["opponent_team"] = 3
    _write_enriched(tmp_path, "2024-25", rows)

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any(
        not check.ok
        and "Inconsistent team_h/team_a club pair for 1 fixture(s): 1." in check.message
        for check in checks
    ), checks


@pytest.mark.parametrize("bad_value", [None, "2"])
def test_validate_data_root_rejects_null_or_non_integer_opponent_team(
    tmp_path: Path, bad_value: object
) -> None:
    rows = _match_context_rows("2024-25")
    if isinstance(bad_value, str):
        for row in rows:
            row["opponent_team"] = str(row["opponent_team"])
    else:
        rows[0]["opponent_team"] = None
    _write_enriched(tmp_path, "2024-25", rows)

    checks = data_health.validate_data_root(tmp_path, seasons=("2024-25",))

    assert any(
        not check.ok and "Expected non-null integer opponent_team" in check.message
        for check in checks
    ), checks
