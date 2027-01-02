"""Tests for loading and enriching archived season data."""

from pathlib import Path

import polars as pl

from fpl_analytics_engine import data


def test_load_fixtures_returns_empty_frame_when_absent(tmp_path: Path) -> None:
    fixtures = data.load_fixtures(tmp_path)
    assert fixtures.height == 0
    # The empty frame keeps the schema the FDR transform expects.
    assert {"event", "team_h", "team_a"} <= set(fixtures.columns)


def test_load_fixtures_reads_archived_file(tmp_path: Path) -> None:
    written = pl.DataFrame({"event": [1], "team_h": [10], "team_a": [20]})
    written.write_parquet(tmp_path / "fixtures.parquet")
    assert data.load_fixtures(tmp_path).equals(written)


def test_load_fixture_snapshots_returns_empty_frame_when_absent(
    tmp_path: Path,
) -> None:
    snapshots = data.load_fixture_snapshots(tmp_path)
    assert snapshots.height == 0
    assert snapshots.schema == data.FIXTURE_SNAPSHOT_SCHEMA


def test_load_fixture_snapshots_reads_archived_file(tmp_path: Path) -> None:
    written = pl.DataFrame(
        {
            "as_of_gw": [1],
            "id": [101],
            "event": [2],
            "kickoff_time": ["2026-08-29T14:00:00Z"],
            "team_h": [10],
            "team_a": [20],
            "team_h_difficulty": [2],
            "team_a_difficulty": [4],
            "finished": [False],
            "started": [False],
        }
    )
    written.write_parquet(tmp_path / "fixture_snapshots.parquet")
    loaded = data.load_fixture_snapshots(tmp_path)
    assert loaded.schema == data.FIXTURE_SNAPSHOT_SCHEMA
    assert loaded["observed_at"].to_list() == [None]
    assert loaded.drop("observed_at").equals(written)


def test_load_player_snapshots_returns_empty_typed_frame_when_absent(
    tmp_path: Path,
) -> None:
    snapshots = data.load_player_snapshots(tmp_path)
    assert snapshots.is_empty()
    assert snapshots.schema == data.PLAYER_SNAPSHOT_SCHEMA


def test_player_snapshots_as_of_matches_only_the_exact_gameweek(
    tmp_path: Path,
) -> None:
    written = pl.DataFrame(
        [
            {"as_of_gw": 1, "ep_next_gw": 2, "element": 7, "now_cost": 50},
            {"as_of_gw": 3, "ep_next_gw": 4, "element": 7, "now_cost": 52},
        ],
        schema=data.PLAYER_SNAPSHOT_SCHEMA,
    )
    season = tmp_path / "2026-27"
    season.mkdir()
    written.write_parquet(season / "player_snapshots.parquet")
    # A live snapshot must never fill the uncaptured GW2.
    pl.DataFrame({"id": [7], "now_cost": [99]}).write_parquet(
        season / "players.parquet"
    )

    loaded = data.load_player_snapshots(season)
    assert loaded.equals(written)
    assert data.player_snapshots_as_of(loaded, 3)["now_cost"].to_list() == [52]
    for snapshots, gw in [(loaded, 2), (loaded, 4), (pl.DataFrame(), 1)]:
        missing = data.player_snapshots_as_of(snapshots, gw)
        assert missing.is_empty()
        assert missing.schema == data.PLAYER_SNAPSHOT_SCHEMA


def test_enrich_history_casts_stats_and_labels_positions() -> None:
    history = pl.DataFrame(
        {
            "element": [1, 1, 2, 2, 3],
            "fixture": [1, 1, 1, 1, 1],
            "was_home": [True, True, True, True, True],
            "defensive_contribution": [12, 8, 12, 11, 30],
            "expected_goals": ["0.50", "0.00", "0.00", "0.00", "0.00"],
            "expected_assists": ["0.10", "0.00", "0.00", "0.00", "0.00"],
            "expected_goal_involvements": ["0.60", "0.00", "0.00", "0.00", "0.00"],
            "expected_goals_conceded": ["1.20", "0.00", "0.00", "0.00", "0.00"],
        }
    )
    players = pl.DataFrame(
        {
            "id": [1, 2, 3],
            "code": [101, 102, 103],
            "web_name": ["Def", "Mid", "Gk"],
            "element_type": [2, 3, 1],
            "team": [10, 10, 10],
        }
    )
    teams = pl.DataFrame({"id": [10, 20], "name": ["Team", "Opponent"]})
    fixtures = pl.DataFrame({"id": [1], "team_h": [10], "team_a": [20]})

    enriched = data.enrich_history(history, players, teams, fixtures)

    # Expected-stat strings are parsed into floats.
    assert enriched.schema["expected_goals"] == pl.Float64

    rows = (
        enriched.select("element", "position", "defensive_contribution", "defcon_hit")
        .sort("element", "defensive_contribution")
        .to_dicts()
    )
    # Defenders hit at 10+, mids at 12+, and keepers are ineligible (null).
    assert rows == [
        {
            "element": 1,
            "position": "DEF",
            "defensive_contribution": 8,
            "defcon_hit": False,
        },
        {
            "element": 1,
            "position": "DEF",
            "defensive_contribution": 12,
            "defcon_hit": True,
        },
        {
            "element": 2,
            "position": "MID",
            "defensive_contribution": 11,
            "defcon_hit": False,
        },
        {
            "element": 2,
            "position": "MID",
            "defensive_contribution": 12,
            "defcon_hit": True,
        },
        {
            "element": 3,
            "position": "GK",
            "defensive_contribution": 30,
            "defcon_hit": None,
        },
    ]


def test_enrich_history_uses_fixture_time_team_after_transfer() -> None:
    history = pl.DataFrame(
        {
            "element": [1, 1],
            "fixture": [1, 2],
            "was_home": [True, False],
            "defensive_contribution": [5, 5],
            "expected_goals": ["0.10", "0.20"],
            "expected_assists": ["0.00", "0.00"],
            "expected_goal_involvements": ["0.10", "0.20"],
            "expected_goals_conceded": ["1.00", "1.00"],
        }
    )
    players = pl.DataFrame(
        {
            "id": [1],
            "code": [101],
            "web_name": ["Transfer"],
            "element_type": [3],
            # The final bootstrap metadata contains only the new club.
            "team": [20],
        }
    )
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30, 40],
            "name": ["Old Club", "New Club", "Opponent A", "Opponent B"],
        }
    )
    fixtures = pl.DataFrame(
        {
            "id": [1, 2],
            "team_h": [10, 40],
            "team_a": [30, 20],
        }
    )

    enriched = data.enrich_history(history, players, teams, fixtures)

    assert enriched.select("fixture", "team", "team_name").sort(
        "fixture"
    ).to_dicts() == [
        {"fixture": 1, "team": 10, "team_name": "Old Club"},
        {"fixture": 2, "team": 20, "team_name": "New Club"},
    ]


def test_load_all_seasons_stamps_missing_season_from_folder(
    tmp_path: Path,
) -> None:
    season_dir = tmp_path / "2025-26"
    season_dir.mkdir()
    pl.DataFrame({"element": [1], "web_name": ["Saka"]}).write_parquet(
        season_dir / "enriched.parquet"
    )

    out = data.load_all_seasons(tmp_path)

    assert out.to_dicts() == [{"element": 1, "web_name": "Saka", "season": "2025-26"}]


def test_latest_archived_season_uses_raw_live_archive(tmp_path: Path) -> None:
    (tmp_path / "2025-26").mkdir()
    (tmp_path / "2026-27").mkdir()
    pl.DataFrame({"round": [1]}).write_parquet(
        tmp_path / "2025-26" / "player_gw_history.parquet"
    )
    pl.DataFrame({"round": [1]}).write_parquet(
        tmp_path / "2026-27" / "player_gw_history.parquet"
    )

    assert data.latest_archived_season(tmp_path) == "2026-27"


def test_latest_archived_season_uses_empty_preseason_archive(
    tmp_path: Path,
) -> None:
    (tmp_path / "2025-26").mkdir()
    (tmp_path / "2026-27").mkdir()
    pl.DataFrame({"round": [1]}).write_parquet(
        tmp_path / "2025-26" / "player_gw_history.parquet"
    )
    pl.DataFrame(schema={"round": pl.Int64}).write_parquet(
        tmp_path / "2026-27" / "player_gw_history.parquet"
    )

    assert data.latest_archived_season(tmp_path) == "2026-27"


def test_latest_archived_season_falls_back_to_enriched_snapshots(
    tmp_path: Path,
) -> None:
    (tmp_path / "2024-25").mkdir()
    (tmp_path / "2025-26").mkdir()
    pl.DataFrame({"round": [1]}).write_parquet(
        tmp_path / "2024-25" / "enriched.parquet"
    )
    pl.DataFrame({"round": [1]}).write_parquet(
        tmp_path / "2025-26" / "enriched.parquet"
    )

    assert data.latest_archived_season(tmp_path) == "2025-26"


def test_load_enriched_deduplicates_projected_columns_preserving_order(
    tmp_path: Path,
) -> None:
    pl.DataFrame(
        {
            "element": [1],
            "web_name": ["Saka"],
            "minutes": [90],
            "bps": [32],
        }
    ).write_parquet(tmp_path / "enriched.parquet")

    loaded = data.load_enriched(
        tmp_path,
        columns=("minutes", "element", "minutes", "missing", "web_name", "element"),
    )

    assert loaded.columns == ["minutes", "element", "web_name"]
    assert loaded.to_dicts() == [{"minutes": 90, "element": 1, "web_name": "Saka"}]
