"""Tests for the season-archival and live-ingestion pipeline."""

from datetime import UTC, datetime
from pathlib import Path

import polars as pl
import pytest

from fpl_analytics_engine import (
    app,
    archive,
    data,
    data_health,
    fixtures,
    player,
    refresh,
)


def _element(id_: int, **overrides: object) -> dict:
    """Build a bootstrap player with string decimals, as FPL sends them."""
    return {
        "id": id_,
        "code": 100 + id_,
        "team": 10,
        "now_cost": 60,
        "selected_by_percent": "12.5",
        "status": "a",
        "chance_of_playing_next_round": None,
        "ep_next": "4.5",
        "ep_this": "3.0",
        "news": "",
        "penalties_order": 1,
        "corners_and_indirect_freekicks_order": None,
        "direct_freekicks_order": 2,
        **overrides,
    }


def _enrichable_bootstrap() -> dict:
    """Build a bootstrap payload rich enough to enrich into the served view."""
    return {
        "elements": [
            _element(1, web_name="Saliba", element_type=2),
            _element(2, web_name="Saka", element_type=3),
        ],
        "teams": [{"id": 10, "name": "Arsenal"}],
        "events": [
            {
                "id": 1,
                "deadline_time": "2025-08-15T17:30:00Z",
                "finished": True,
                "data_checked": True,
                "is_next": False,
            },
            {
                "id": 2,
                "deadline_time": "2025-08-22T17:30:00Z",
                "finished": False,
                "data_checked": False,
                "is_next": True,
            },
        ],
    }


def _history_row(round_: int, defcon: int) -> dict:
    """Build one per-gameweek history row carrying the enrichment inputs."""
    return {
        "fixture": round_,
        "was_home": True,
        "round": round_,
        "minutes": 90,
        "total_points": 6,
        "value": 60,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "expected_goals": "0.20",
        "expected_assists": "0.10",
        "expected_goal_involvements": "0.30",
        "expected_goals_conceded": "0.90",
        "defensive_contribution": defcon,
    }


def _fixtures() -> list[dict]:
    """Build fixture metadata needed for historical club and FDR snapshots."""
    return [
        {
            "id": 1,
            "event": 1,
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 3,
            "team_a_difficulty": 3,
        }
    ]


@pytest.fixture
def refresh_events(monkeypatch: pytest.MonkeyPatch) -> list[dict]:
    """Serve three gameweeks and let tests finalise them between refreshes."""
    elements = [
        _element(1, web_name="Saliba", element_type=2),
        _element(2, web_name="Saka", element_type=3),
        *[
            _element(slot, web_name=f"Arsenal{slot}", element_type=3)
            for slot in range(3, 12)
        ],
        *[
            _element(
                20 + slot,
                code=200 + slot,
                web_name=f"Chelsea{slot}",
                element_type=3,
                team=20,
            )
            for slot in range(1, 12)
        ],
    ]
    bootstrap = {
        "elements": elements,
        "teams": [
            {"id": 10, "name": "Arsenal"},
            {"id": 20, "name": "Chelsea"},
        ],
        "events": [
            {
                "id": gw,
                "deadline_time": f"2026-08-{7 * gw:02d}T17:30:00Z",
                "finished": gw == 1,
                "data_checked": gw == 1,
                "is_next": gw == 2,
            }
            for gw in range(1, 4)
        ],
    }
    events = bootstrap["events"]
    monkeypatch.setattr(app, "get_fpl_data", lambda: bootstrap)
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            {
                **_fixtures()[0],
                "id": event["id"],
                "event": event["id"],
                "finished": event["finished"],
            }
            for event in events
        ],
    )
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda eid: [
            {
                **_history_row(event["id"], 12),
                "was_home": eid < 20,
                "opponent_team": 20 if eid < 20 else 10,
                "starts": 1,
                "red_cards": 0,
            }
            for event in events
            if event["finished"]
        ],
    )

    def unexpected_backfill(*_args: object, **_kwargs: object) -> dict:
        raise AssertionError("Backfill should not run")

    validate = data_health.validate_data_root

    def validate_current(
        data_root: Path, current_season: str | None = None
    ) -> list[data_health.HealthCheck]:
        return validate(data_root, seasons=("2026-27",), current_season=current_season)

    monkeypatch.setattr(refresh.backfill, "backfill", unexpected_backfill)
    monkeypatch.setattr(data_health, "validate_data_root", validate_current)
    return events


@pytest.mark.usefixtures("refresh_events")
def test_refresh_without_backfill_builds_valid_current_season(tmp_path: Path) -> None:
    results = refresh.run_refresh(
        refresh.RefreshOptions(
            data_root=tmp_path, request_delay=0, skip_backfill=True, skip_smoke=True
        )
    )
    assert all(result.ok for result in results), results
    enriched = data.load_enriched(tmp_path / "2026-27")
    assert enriched["season"].unique().to_list() == ["2026-27"]
    assert not (tmp_path / "2025-26").exists()
    saka = data.load_all_seasons(tmp_path).filter(pl.col("element") == 2)
    summaries = player.season_summaries(saka)
    assert summaries["season"].to_list() == ["2026-27"]
    assert summaries["xgi90"][0] == pytest.approx(0.3)


def test_refresh_preserves_observations_across_a_skipped_gameweek(
    tmp_path: Path, refresh_events: list[dict]
) -> None:
    options = refresh.RefreshOptions(
        data_root=tmp_path, request_delay=0, skip_backfill=True, skip_smoke=True
    )
    season = tmp_path / "2026-27"
    first = refresh.run_refresh(options)
    assert all(step.ok for step in first), first
    original = data.load_fixture_snapshots(season)
    original_players = data.load_player_snapshots(season)

    for event in refresh_events[1:]:
        event.update(finished=True, data_checked=True, is_next=False)
    second = refresh.run_refresh(options)
    assert all(step.ok for step in second), second

    assert set(data.load_enriched(season)["round"]) == {1, 2, 3}
    snapshots = data.load_fixture_snapshots(season)
    assert set(snapshots["as_of_gw"]) == {1, 3}
    assert snapshots.filter(pl.col("as_of_gw") == 1).equals(original)
    assert fixtures.fixtures_as_of(data.load_fixtures(season), snapshots, 2).is_empty()
    players = data.load_player_snapshots(season)
    assert set(players["as_of_gw"]) == {1, 3}
    assert data.player_snapshots_as_of(players, 1).equals(original_players)
    assert data.player_snapshots_as_of(players, 2).is_empty()


def test_detect_season_uses_earliest_deadline_year() -> None:
    events = [
        {"deadline_time": "2026-05-24T13:00:00Z"},
        {"deadline_time": "2025-08-15T17:30:00Z"},
    ]
    assert archive.detect_season(events) == "2025-26"


def test_detect_season_rolls_over_the_century() -> None:
    season = archive.detect_season([{"deadline_time": "2099-08-10T17:30:00Z"}])
    assert season == "2099-00"


def test_completed_gameweek_ids_needs_finished_and_data_checked() -> None:
    events = [
        {"id": 1, "finished": True, "data_checked": True},
        {"id": 2, "finished": True, "data_checked": False},
        {"id": 3, "finished": False, "data_checked": False},
        {"id": 4},
    ]

    assert archive.completed_gameweek_ids(events) == {1}


def test_archive_season_writes_parquet_files(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = {
        "elements": [_element(1, web_name="A"), _element(2, web_name="B")],
        "teams": [{"id": 10, "name": "Team"}],
        "events": [{"id": 1, "finished": True, "data_checked": True}],
    }
    histories = {
        1: [{"round": 1, "total_points": 5}],
        2: [{"round": 1, "total_points": 2}, {"round": 2, "total_points": 9}],
    }

    monkeypatch.setattr(app, "get_fpl_data", lambda: bootstrap)
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(
        app, "get_player_history", lambda element_id: histories[element_id]
    )
    # Skip the real politeness delay between requests.
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    paths = archive.archive_season(tmp_path, enrich=False)

    for path in paths.values():
        assert path.exists()

    players = pl.read_parquet(paths["players"])
    assert players.height == 2

    history = pl.read_parquet(paths["player_gw_history"])
    # The unfinished GW2 row is excluded from the served point-in-time history.
    assert history.height == 2
    assert set(history["round"].to_list()) == {1}
    # Every row must carry the player id for downstream joins.
    assert set(history["element"].to_list()) == {1, 2}


def test_archive_season_respects_limit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = {
        "elements": [_element(1), _element(2), _element(3)],
        "teams": [{"id": 10}],
        "events": [{"id": 1, "finished": True, "data_checked": True}],
    }
    fetched: list[int] = []

    def fake_history(element_id: int) -> list[dict]:
        fetched.append(element_id)
        return [{"round": 1, "total_points": 1}]

    monkeypatch.setattr(app, "get_fpl_data", lambda: bootstrap)
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(app, "get_player_history", fake_history)
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    archive.archive_season(tmp_path, limit=2, enrich=False)

    assert fetched == [1, 2]


def test_archive_season_builds_enriched_snapshot(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    histories = {
        1: [_history_row(1, defcon=12)],
        2: [_history_row(1, defcon=5)],
    }
    monkeypatch.setattr(app, "get_fpl_data", lambda: bootstrap)
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(
        app, "get_player_history", lambda element_id: histories[element_id]
    )
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    paths = archive.archive_season(tmp_path)

    assert "enriched" in paths
    enriched = pl.read_parquet(paths["enriched"])
    by_element = {row["element"]: row for row in enriched.to_dicts()}
    # Defender clearing the 10-CBIT threshold registers a hit; the other does not.
    assert by_element[1]["position"] == "DEF"
    assert by_element[1]["defcon_hit"] is True
    assert by_element[2]["defcon_hit"] is False
    # Derive the season from events, not the caller's arbitrary directory name.
    assert enriched["season"].unique().to_list() == ["2025-26"]


def test_archive_season_excludes_current_gameweek_placeholders(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    bootstrap["events"][1]["finished"] = True
    histories = {
        1: [_history_row(1, defcon=12), _history_row(2, defcon=0)],
        2: [_history_row(1, defcon=5), _history_row(2, defcon=0)],
    }
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(
        app, "get_player_history", lambda element_id: histories[element_id]
    )
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    paths = archive.archive_season(tmp_path, bootstrap=bootstrap)

    history = pl.read_parquet(paths["player_gw_history"])
    enriched = pl.read_parquet(paths["enriched"])
    assert set(history["round"].to_list()) == {1}
    assert set(enriched["round"].to_list()) == {1}


def test_archive_season_skips_enriched_on_early_season_cold_start(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    bootstrap["events"] = [
        {**event, "finished": False} for event in bootstrap["events"]
    ]
    fetched: list[int] = []

    def fake_history(element_id: int) -> list[dict]:
        fetched.append(element_id)
        return []

    # Preseason: bootstrap exists but no gameweeks have been played yet.
    monkeypatch.setattr(app, "get_fpl_data", lambda: bootstrap)
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(app, "get_player_history", fake_history)
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    paths = archive.archive_season(tmp_path)

    # Raw files are still written, but there is nothing to enrich.
    assert paths["players"].exists()
    assert "enriched" not in paths
    assert not (tmp_path / "enriched.parquet").exists()
    assert fetched == []
    assert pl.read_parquet(paths["player_gw_history"]).is_empty()


def test_ingest_current_season_targets_detected_season_dir(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    histories = {
        1: [_history_row(1, defcon=12)],
        2: [_history_row(1, defcon=5)],
    }
    fetched_bootstrap = {"count": 0}

    def fake_bootstrap() -> dict:
        fetched_bootstrap["count"] += 1
        return bootstrap

    monkeypatch.setattr(app, "get_fpl_data", fake_bootstrap)
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(
        app, "get_player_history", lambda element_id: histories[element_id]
    )
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    season, paths = archive.ingest_current_season(data_root=tmp_path)

    assert season == "2025-26"
    assert paths["players"] == tmp_path / "2025-26" / "players.parquet"
    assert paths["players"].exists()
    # The bootstrap is fetched once and reused, not re-requested per season dir.
    assert fetched_bootstrap["count"] == 1


@pytest.mark.parametrize("failure", ["empty", "partial", "enrichment", "preseason"])
def test_archive_keeps_previous_snapshot_on_failed_refresh(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, failure: str
) -> None:
    bootstrap = _enrichable_bootstrap()
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(app, "get_player_history", lambda _id: [_history_row(1, 12)])
    archive.archive_season(tmp_path, request_delay=0, bootstrap=bootstrap)
    original = {path.name: path.read_bytes() for path in tmp_path.iterdir()}

    if failure == "empty":
        monkeypatch.setattr(app, "get_player_history", lambda _id: [])
    elif failure == "partial":
        monkeypatch.setattr(
            app,
            "get_player_history",
            lambda id_: [_history_row(1, 12)] if id_ == 1 else [],
        )
    elif failure == "preseason":
        for event in bootstrap["events"]:
            event["finished"] = False
    else:
        monkeypatch.setattr(
            archive,
            "_build_enriched",
            lambda _dir: (_ for _ in ()).throw(ValueError("Bad enrichment")),
        )

    with pytest.raises(ValueError):
        archive.archive_season(tmp_path, request_delay=0, bootstrap=bootstrap)
    assert {path.name: path.read_bytes() for path in tmp_path.iterdir()} == original


def test_archive_rejects_empty_history_after_completed_gameweek(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(app, "get_player_history", lambda _id: [])
    with pytest.raises(ValueError, match="no player history"):
        archive.archive_season(
            tmp_path, request_delay=0, bootstrap=_enrichable_bootstrap()
        )
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("enrich", [True, False])
def test_preseason_archive_removes_stale_served_history(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, enrich: bool
) -> None:
    bootstrap = _enrichable_bootstrap()
    for event in bootstrap["events"]:
        event["finished"] = False
    (tmp_path / "enriched.parquet").write_bytes(b"stale served history")
    monkeypatch.setattr(app, "get_fixtures", _fixtures)

    paths = archive.archive_season(tmp_path, bootstrap=bootstrap, enrich=enrich)

    assert "enriched" not in paths
    assert "fixture_snapshots" not in paths
    assert not (tmp_path / "enriched.parquet").exists()
    assert not (tmp_path / "fixture_snapshots.parquet").exists()
    assert "player_snapshots" not in paths
    assert not (tmp_path / "player_snapshots.parquet").exists()
    assert pl.read_parquet(paths["player_gw_history"]).is_empty()


def test_archive_season_records_immutable_per_gw_fixture_snapshots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    gw1_fixtures = [
        {
            "id": 1,
            "event": 1,
            "kickoff_time": "2025-08-15T19:00:00Z",
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 2,
            "team_a_difficulty": 4,
            "finished": True,
            "started": True,
        },
        {
            "id": 2,
            "event": 2,
            "kickoff_time": "2025-08-22T14:00:00Z",
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 2,
            "team_a_difficulty": 4,
            "finished": False,
            "started": False,
        },
    ]
    revised_gw1_fixtures = [
        gw1_fixtures[0],
        {**gw1_fixtures[1], "team_h_difficulty": 5, "team_a_difficulty": 5},
    ]
    gw2_fixtures = [
        gw1_fixtures[0],
        {
            **gw1_fixtures[1],
            "team_h_difficulty": 4,
            "team_a_difficulty": 3,
            "finished": True,
            "started": True,
        },
    ]

    monkeypatch.setattr(app, "get_fixtures", lambda: gw1_fixtures)
    monkeypatch.setattr(app, "get_player_history", lambda _id: [_history_row(1, 12)])
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)

    paths_gw1 = archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert "fixture_snapshots" in paths_gw1
    snap_after_gw1 = data.load_fixture_snapshots(tmp_path)
    assert snap_after_gw1["as_of_gw"].unique().to_list() == [1]
    observed = snap_after_gw1["observed_at"].unique().item()
    assert datetime.fromisoformat(observed).tzinfo == UTC
    gw1_f2 = snap_after_gw1.filter((pl.col("as_of_gw") == 1) & (pl.col("id") == 2)).row(
        0, named=True
    )
    assert gw1_f2["team_h_difficulty"] == 2

    # Re-running the refresh while GW1 is still the latest completed GW must
    # update fixtures.parquet without overwriting the captured GW1 snapshot.
    monkeypatch.setattr(app, "get_fixtures", lambda: revised_gw1_fixtures)
    paths_midweek = archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert "fixture_snapshots" in paths_midweek
    current_fixtures = data.load_fixtures(tmp_path)
    assert current_fixtures.filter(pl.col("id") == 2)[
        "team_h_difficulty"
    ].to_list() == [5]
    snap_after_midweek = data.load_fixture_snapshots(tmp_path)
    assert snap_after_midweek.equals(snap_after_gw1)

    # Simulate GW1 captured before observation timestamps were recorded.
    snap_after_gw1.drop("observed_at").write_parquet(paths_gw1["fixture_snapshots"])
    bootstrap_gw2 = {
        **bootstrap,
        "events": [
            bootstrap["events"][0],
            {**bootstrap["events"][1], "finished": True, "data_checked": True},
        ],
    }
    monkeypatch.setattr(app, "get_fixtures", lambda: gw2_fixtures)
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda _id: [_history_row(1, 12), _history_row(2, 10)],
    )
    archive.archive_season(tmp_path, bootstrap=bootstrap_gw2)

    snap_after_gw2 = data.load_fixture_snapshots(tmp_path)
    assert snap_after_gw2["as_of_gw"].unique().sort().to_list() == [1, 2]
    gw1_preserved = snap_after_gw2.filter(
        (pl.col("as_of_gw") == 1) & (pl.col("id") == 2)
    ).row(0, named=True)
    gw2_added = snap_after_gw2.filter(
        (pl.col("as_of_gw") == 2) & (pl.col("id") == 2)
    ).row(0, named=True)
    assert gw1_preserved["observed_at"] is None
    assert datetime.fromisoformat(gw2_added["observed_at"]).tzinfo == UTC
    assert gw1_preserved["team_h_difficulty"] == 2
    assert gw2_added["team_h_difficulty"] == 4


def test_preseason_archive_preserves_existing_fixture_snapshots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    existing = pl.DataFrame(
        {
            "as_of_gw": [1],
            "id": [1],
            "event": [2],
            "kickoff_time": ["2025-08-22T14:00:00Z"],
            "team_h": [10],
            "team_a": [20],
            "team_h_difficulty": [2],
            "team_a_difficulty": [4],
            "finished": [False],
            "started": [False],
        }
    )
    existing.write_parquet(tmp_path / "fixture_snapshots.parquet")

    bootstrap = _enrichable_bootstrap()
    for event in bootstrap["events"]:
        event["finished"] = False
    monkeypatch.setattr(app, "get_fixtures", _fixtures)

    paths = archive.archive_season(tmp_path, bootstrap=bootstrap)

    assert paths["fixture_snapshots"] == tmp_path / "fixture_snapshots.parquet"
    assert pl.read_parquet(paths["fixture_snapshots"]).equals(existing)


def test_archive_rejects_incomplete_or_duplicate_fixture_snapshots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    monkeypatch.setattr(app, "get_player_history", lambda _eid: [_history_row(1, 12)])

    # Missing required difficulty or event column must fail before writing.
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [{"id": 1, "event": 1, "team_h": 10, "team_a": 20}],
    )
    with pytest.raises(ValueError, match="missing required columns"):
        archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert not (tmp_path / "fixture_snapshots.parquet").exists()

    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            {
                "id": 1,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": 2,
                "team_a_difficulty": 3,
            }
        ],
    )
    with pytest.raises(ValueError, match="missing required columns: event"):
        archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert not (tmp_path / "fixture_snapshots.parquet").exists()

    # All-null event schedules must fail, while single postponed rows pass.
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            {
                "id": 1,
                "event": None,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": 2,
                "team_a_difficulty": 3,
            }
        ],
    )
    with pytest.raises(ValueError, match="no scheduled gameweek events"):
        archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert not (tmp_path / "fixture_snapshots.parquet").exists()

    # Null required difficulty must fail.
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            {
                "id": 1,
                "event": 1,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": None,
                "team_a_difficulty": 3,
            }
        ],
    )
    with pytest.raises(ValueError, match="nulls in required columns"):
        archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert not (tmp_path / "fixture_snapshots.parquet").exists()

    # Duplicate fixture ids must fail.
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            {
                "id": 1,
                "event": 1,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": 2,
                "team_a_difficulty": 3,
            },
            {
                "id": 1,
                "event": 2,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": 4,
                "team_a_difficulty": 4,
            },
        ],
    )
    with pytest.raises(ValueError, match="duplicate fixture id rows"):
        archive.archive_season(tmp_path, bootstrap=bootstrap)
    assert not (tmp_path / "fixture_snapshots.parquet").exists()


def test_archive_rejects_truncated_fixture_feed_against_prior_snapshot(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    bootstrap = _enrichable_bootstrap()
    bootstrap["events"].append(
        {
            "id": 2,
            "finished": False,
            "data_checked": False,
            "deadline_time": "2025-08-22T17:30:00Z",
        }
    )
    full_fixtures = [
        {
            "id": 1,
            "event": 1,
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 2,
            "team_a_difficulty": 3,
        },
        {
            "id": 2,
            "event": 2,
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 3,
            "team_a_difficulty": 4,
        },
        # Postponed fixture with null event is allowed alongside scheduled ones.
        {
            "id": 3,
            "event": None,
            "team_h": 20,
            "team_a": 10,
            "team_h_difficulty": 3,
            "team_a_difficulty": 3,
        },
    ]
    monkeypatch.setattr(app, "get_fixtures", lambda: full_fixtures)
    monkeypatch.setattr(app, "get_player_history", lambda _eid: [_history_row(1, 12)])
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)
    archive.archive_season(tmp_path, bootstrap=bootstrap)
    before = data.load_fixture_snapshots(tmp_path)
    assert before["id"].sort().to_list() == [1, 2, 3]

    # GW2 feed dropping fixture 2 must fail and leave GW1 snapshot intact.
    bootstrap_gw2 = {
        **bootstrap,
        "events": [
            bootstrap["events"][0],
            {**bootstrap["events"][1], "finished": True, "data_checked": True},
        ],
    }
    monkeypatch.setattr(
        app, "get_fixtures", lambda: [full_fixtures[0], full_fixtures[2]]
    )
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda _eid: [_history_row(1, 12), _history_row(2, 10)],
    )
    with pytest.raises(ValueError, match="missing 1 previously archived fixture"):
        archive.archive_season(tmp_path, bootstrap=bootstrap_gw2)
    assert data.load_fixture_snapshots(tmp_path).equals(before)


@pytest.fixture
def player_archive(monkeypatch: pytest.MonkeyPatch) -> dict:
    """Serve a GW1 bootstrap whose players tests can revise."""
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(app, "get_player_history", lambda _id: [_history_row(1, 12)])
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)
    return _enrichable_bootstrap()


def test_archive_season_records_immutable_per_gw_player_snapshots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, player_archive: dict
) -> None:
    player_archive["events"].append(
        {
            "id": 3,
            "deadline_time": "2025-08-29T17:30:00Z",
            "finished": False,
            "data_checked": False,
            "is_next": False,
        }
    )
    paths = archive.archive_season(tmp_path, bootstrap=player_archive)

    assert paths["player_snapshots"] == tmp_path / "player_snapshots.parquet"
    first = data.load_player_snapshots(tmp_path)
    assert first.schema == data.PLAYER_SNAPSHOT_SCHEMA
    observed_at = first["observed_at"].unique().item()
    assert datetime.fromisoformat(observed_at).tzinfo == UTC
    assert first.drop("observed_at").row(0, named=True) == {
        "as_of_gw": 1,
        "ep_next_gw": 2,
        "element": 1,
        "code": 101,
        "team": 10,
        "now_cost": 60,
        "selected_by_percent": 12.5,
        "status": "a",
        "chance_of_playing_next_round": None,
        "ep_next": 4.5,
        "ep_this": 3.0,
        "news": "",
        "penalties_order": 1,
        "corners_and_indirect_freekicks_order": None,
        "direct_freekicks_order": 2,
    }

    # Crossing the GW2 deadline while GW1 is still the latest completed GW must
    # update players.parquet without overwriting the pre-deadline GW1 snapshot.
    player_archive["elements"][0]["now_cost"] = 61
    player_archive["elements"][0]["ep_next"] = "6.2"
    player_archive["elements"][0]["news"] = "Knock"
    player_archive["events"][1]["is_next"] = False
    player_archive["events"][2]["is_next"] = True
    archive.archive_season(tmp_path, bootstrap=player_archive)

    current_players = data.load_players(tmp_path)
    assert current_players.filter(pl.col("id") == 1)["now_cost"].to_list() == [61]
    after_midweek = data.load_player_snapshots(tmp_path)
    assert after_midweek.equals(first)

    # Completing GW2 appends a new observation with ep_next_gw == 3 while
    # preserving GW1 unchanged.
    player_archive["events"][1].update(finished=True, data_checked=True)
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            *_fixtures(),
            {**_fixtures()[0], "id": 2, "event": 2},
        ],
    )
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda _id: [_history_row(1, 12), _history_row(2, 10)],
    )
    archive.archive_season(tmp_path, bootstrap=player_archive)

    after_gw2 = data.load_player_snapshots(tmp_path)
    assert after_gw2["as_of_gw"].unique().sort().to_list() == [1, 2]
    assert data.player_snapshots_as_of(after_gw2, 1).equals(first)
    gw2 = data.player_snapshots_as_of(after_gw2, 2)
    assert gw2["ep_next_gw"].unique().to_list() == [3]
    assert gw2["now_cost"].to_list() == [61, 60]
    assert gw2["ep_next"].to_list() == [6.2, 4.5]

    # When no event is flagged is_next (e.g. after GW38), ep_next_gw is null.
    player_archive["events"][2].update(finished=True, data_checked=True, is_next=False)
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [
            *_fixtures(),
            {**_fixtures()[0], "id": 2, "event": 2},
            {**_fixtures()[0], "id": 3, "event": 3},
        ],
    )
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda _id: [_history_row(1, 12), _history_row(2, 10), _history_row(3, 8)],
    )
    archive.archive_season(tmp_path, bootstrap=player_archive)
    gw3 = data.player_snapshots_as_of(data.load_player_snapshots(tmp_path), 3)
    assert gw3["ep_next_gw"].to_list() == [None, None]


def test_forced_refresh_with_new_signing_keeps_player_snapshot_healthy(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, player_archive: dict
) -> None:
    archive.archive_season(tmp_path, bootstrap=player_archive)
    first = data.load_player_snapshots(tmp_path)

    # Add a signing without GW1 history before a second refresh at GW1.
    player_archive["elements"].append(_element(3, web_name="C", element_type=4))
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda player_id: [] if player_id == 3 else [_history_row(1, 12)],
    )
    paths = archive.archive_season(tmp_path, bootstrap=player_archive)

    assert data.load_players(tmp_path)["id"].to_list() == [1, 2, 3]
    assert data.load_player_snapshots(tmp_path).equals(first)
    assert data_health._check_player_snapshots(tmp_path) == []

    # Dropping a player who already had GW1 history must still fail.
    first.filter(pl.col("element") != 2).write_parquet(paths["player_snapshots"])
    failures = data_health._check_player_snapshots(tmp_path)
    assert len(failures) == 1, failures
    assert "GW1 is missing 1 player(s) with history" in failures[0].message


def test_archive_season_aligns_narrower_existing_player_snapshots(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, player_archive: dict
) -> None:
    archive.archive_season(tmp_path, bootstrap=player_archive)
    path = tmp_path / "player_snapshots.parquet"
    # Simulate an older archive written before ep_next_gw and free-kick columns.
    narrower = data.load_player_snapshots(tmp_path).drop(
        "ep_next_gw", "direct_freekicks_order"
    )
    narrower.write_parquet(path)

    player_archive["events"][1].update(finished=True, data_checked=True, is_next=False)
    player_archive["events"].append(
        {
            "id": 3,
            "deadline_time": "2025-08-29T17:30:00Z",
            "finished": False,
            "data_checked": False,
            "is_next": True,
        }
    )
    monkeypatch.setattr(
        app,
        "get_fixtures",
        lambda: [*_fixtures(), {**_fixtures()[0], "id": 2, "event": 2}],
    )
    monkeypatch.setattr(
        app,
        "get_player_history",
        lambda _id: [_history_row(1, 12), _history_row(2, 10)],
    )

    archive.archive_season(tmp_path, bootstrap=player_archive)

    combined = data.load_player_snapshots(tmp_path)
    assert combined.schema == data.PLAYER_SNAPSHOT_SCHEMA
    gw1 = data.player_snapshots_as_of(combined, 1)
    gw2 = data.player_snapshots_as_of(combined, 2)
    assert gw1["ep_next_gw"].to_list() == [None, None]
    assert gw1["direct_freekicks_order"].to_list() == [None, None]
    assert gw2["ep_next_gw"].to_list() == [3, 3]
    assert gw2["direct_freekicks_order"].to_list() == [2, 2]


def test_archive_season_nulls_malformed_player_decimals(
    tmp_path: Path, player_archive: dict
) -> None:
    player_archive["elements"] = [
        _element(1, web_name="A", element_type=2, ep_next="", ep_this=None),
        _element(2, web_name="B", element_type=3, selected_by_percent="n/a"),
    ]

    archive.archive_season(tmp_path, bootstrap=player_archive)

    snapshots = data.load_player_snapshots(tmp_path)
    assert snapshots["ep_next"].to_list() == [None, 4.5]
    assert snapshots["ep_this"].to_list() == [None, 3.0]
    assert snapshots["selected_by_percent"].to_list() == [12.5, None]


def test_preseason_archive_preserves_existing_player_snapshots(
    tmp_path: Path, player_archive: dict
) -> None:
    existing = pl.DataFrame(
        [{"as_of_gw": 1, "element": 1, "now_cost": 55}],
        schema=data.PLAYER_SNAPSHOT_SCHEMA,
    )
    existing.write_parquet(tmp_path / "player_snapshots.parquet")
    player_archive["events"][0]["finished"] = False

    paths = archive.archive_season(tmp_path, bootstrap=player_archive)

    assert pl.read_parquet(paths["player_snapshots"]).equals(existing)


@pytest.mark.parametrize(
    ("elements", "message"),
    [
        ([_element(1), _element(1)], "2 duplicate player id rows"),
        ([_element(1, now_cost=None)], "nulls in required columns: now_cost"),
        ([{"id": 1, "code": 101, "team": 10}], "missing required columns: now_cost"),
    ],
)
def test_archive_rejects_invalid_player_snapshots(
    tmp_path: Path, player_archive: dict, elements: list[dict], message: str
) -> None:
    player_archive["elements"] = elements

    with pytest.raises(ValueError, match=message):
        archive.archive_season(tmp_path, bootstrap=player_archive, enrich=False)
    assert not list(tmp_path.iterdir())


def test_needs_season_refresh_detects_new_preseason_and_missing_raw_files(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    preseason_events = [
        {
            "id": 1,
            "deadline_time": "2027-08-14T17:30:00Z",
            "finished": False,
            "data_checked": False,
        },
        {
            "id": 2,
            "deadline_time": "2027-08-21T17:30:00Z",
            "finished": False,
            "data_checked": False,
        },
    ]

    # Newly launched preseason: directory does not exist yet -> stale=True.
    assert archive.needs_season_refresh(tmp_path, preseason_events) == (
        "2027-28",
        0,
        0,
        True,
    )

    # Archive the preseason snapshot (all 5 raw files, empty history).
    bootstrap = {
        **_enrichable_bootstrap(),
        "events": preseason_events,
    }
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    archive.archive_season(tmp_path / "2027-28", bootstrap=bootstrap)

    # Already-archived preseason with all raw files -> stale=False.
    assert archive.needs_season_refresh(tmp_path, preseason_events) == (
        "2027-28",
        0,
        0,
        False,
    )

    # Removing any required raw snapshot marks the season stale again.
    (tmp_path / "2027-28" / "players.parquet").unlink()
    assert archive.needs_season_refresh(tmp_path, preseason_events) == (
        "2027-28",
        0,
        0,
        True,
    )


def test_needs_season_refresh_detects_new_finalised_gameweek(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    preseason_events = [
        {
            "id": 1,
            "deadline_time": "2027-08-14T17:30:00Z",
            "finished": False,
            "data_checked": False,
        },
        {
            "id": 2,
            "deadline_time": "2027-08-21T17:30:00Z",
            "finished": False,
            "data_checked": False,
        },
    ]
    bootstrap = {
        **_enrichable_bootstrap(),
        "events": preseason_events,
    }
    monkeypatch.setattr(app, "get_fixtures", _fixtures)
    monkeypatch.setattr(archive.time, "sleep", lambda _seconds: None)
    archive.archive_season(tmp_path / "2027-28", bootstrap=bootstrap)

    # GW1 finishes and is data-checked -> stale=True.
    gw1_events = [
        {**preseason_events[0], "finished": True, "data_checked": True},
        preseason_events[1],
    ]
    assert archive.needs_season_refresh(tmp_path, gw1_events) == (
        "2027-28",
        0,
        1,
        True,
    )

    # Archive GW1 -> up to date (stale=False).
    monkeypatch.setattr(app, "get_player_history", lambda _eid: [_history_row(1, 12)])
    archive.archive_season(
        tmp_path / "2027-28",
        bootstrap={**bootstrap, "events": gw1_events},
    )
    assert archive.needs_season_refresh(tmp_path, gw1_events) == (
        "2027-28",
        1,
        1,
        False,
    )

    # Finished but unchecked GW2 stays non-stale until data_checked is True.
    gw2_unchecked = [
        gw1_events[0],
        {**preseason_events[1], "finished": True, "data_checked": False},
    ]
    assert archive.needs_season_refresh(tmp_path, gw2_unchecked) == (
        "2027-28",
        1,
        1,
        False,
    )

    gw2_checked = [
        gw1_events[0],
        {**preseason_events[1], "finished": True, "data_checked": True},
    ]
    assert archive.needs_season_refresh(tmp_path, gw2_checked) == (
        "2027-28",
        1,
        2,
        True,
    )

    # Missing enriched.parquet after GW1 is archived also triggers a refresh.
    (tmp_path / "2027-28" / "enriched.parquet").unlink()
    assert archive.needs_season_refresh(tmp_path, gw1_events) == (
        "2027-28",
        1,
        1,
        True,
    )
