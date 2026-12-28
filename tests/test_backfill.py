"""Tests for the historical-season backfill adapter."""

from pathlib import Path

import polars as pl
import pytest

from fpl_analytics_engine import backfill, data


def _raw_row(position: str) -> dict:
    return {
        "name": "William Saliba",  # vaastav full name; replaced by web_name.
        "position": position,
        "team": "Arsenal",
        "element": 1,
        "expected_assists": 0.1,
        "expected_goal_involvements": 0.3,
        "expected_goals": 0.2,
        "expected_goals_conceded": 0.9,
        "kickoff_time": "2024-08-17T14:00:00Z",
        "minutes": 90,
        "round": 1,
        "total_points": 6,
        "value": 60,
        "GW": 1,
    }


def _raw_row_with_match_context(
    position: str = "DEF",
    *,
    element: int = 1,
    team: str = "Arsenal",
    fixture: int = 10,
    opponent_team: int = 2,
    was_home: bool | str = True,
    team_h_score: int = 2,
    team_a_score: int = 0,
    goals_scored: int = 1,
    assists: int = 0,
    clean_sheets: int = 1,
    goals_conceded: int = 0,
    saves: int = 0,
    bonus: int = 3,
    round_: int = 1,
) -> dict:
    return {
        **_raw_row(position),
        "element": element,
        "team": team,
        "round": round_,
        "fixture": fixture,
        "opponent_team": opponent_team,
        "was_home": was_home,
        "team_h_score": team_h_score,
        "team_a_score": team_a_score,
        "goals_scored": goals_scored,
        "assists": assists,
        "clean_sheets": clean_sheets,
        "goals_conceded": goals_conceded,
        "saves": saves,
        "bonus": bonus,
    }


def _players_raw() -> pl.DataFrame:
    return pl.DataFrame({"id": [1], "code": [223340], "web_name": ["Saliba"]})


def _teams_raw() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "id": [1, 2, 3],
            "name": ["Arsenal", "Wolves", "Chelsea"],
        }
    )


def _fixtures_raw() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "id": [10, 20],
            "team_h": [1, 3],
            "team_a": [2, 1],
            "team_h_score": [2, 1],
            "team_a_score": [0, 3],
        }
    )


def test_adapt_vaastav_season_maps_to_enriched_schema() -> None:
    raw = pl.DataFrame([_raw_row("DEF")])

    out = backfill.adapt_vaastav_season(raw, _players_raw(), "2024-25")

    assert out.columns == backfill.CANONICAL_COLUMNS
    row = out.to_dicts()[0]
    # web_name and code come from players_raw, not merged_gw's full name.
    assert row["web_name"] == "Saliba"
    assert row["code"] == 223340
    assert row["position"] == "DEF"
    assert row["team_name"] == "Arsenal"
    assert row["season"] == "2024-25"
    # DefCon data does not exist for historical seasons.
    assert row["defcon_hit"] is None
    assert row["defensive_contribution"] is None
    assert out.schema["expected_goals"] == pl.Float64


def test_adapt_vaastav_season_maps_keepers() -> None:
    out = backfill.adapt_vaastav_season(
        pl.DataFrame([_raw_row("GKP")]), _players_raw(), "2024-25"
    )
    assert out.to_dicts()[0]["position"] == "GK"


@pytest.mark.parametrize("position", ["AM", "MNG"])
def test_adapt_vaastav_season_maps_assistant_managers(position: str) -> None:
    raw = pl.DataFrame([{**_raw_row(position), "minutes": 0}])
    out = backfill.adapt_vaastav_season(raw, _players_raw(), "2024-25")
    assert out["position"].item() == "MNG"


def test_adapt_vaastav_season_repairs_corrupt_xgi_and_preserves_rounding() -> None:
    raw = pl.DataFrame(
        [
            # Zeroed round like 2022-23 GW29: large and 0.01 rows both repair.
            {
                **_raw_row("MID"),
                "element": 1,
                "round": 29,
                "expected_goals": 0.84,
                "expected_assists": 0.63,
                "expected_goal_involvements": 0.0,
            },
            {
                **_raw_row("DEF"),
                "element": 2,
                "round": 29,
                "expected_goals": 0.01,
                "expected_assists": 0.0,
                "expected_goal_involvements": 0.0,
            },
            {
                **_raw_row("GK"),
                "element": 3,
                "round": 29,
                "expected_goals": 0.0,
                "expected_assists": 0.0,
                "expected_goal_involvements": 0.0,
            },
            # Normal gameweek: valid +/-0.01 rounding stays untouched; corrupt
            # and null rows are reconstructed.
            {
                **_raw_row("MID"),
                "element": 1,
                "round": 30,
                "expected_goals": 0.14,
                "expected_assists": 0.14,
                "expected_goal_involvements": 0.29,
            },
            {
                **_raw_row("DEF"),
                "element": 2,
                "round": 30,
                "expected_goals": 0.02,
                "expected_assists": 0.0,
                "expected_goal_involvements": 0.01,
            },
            {
                **_raw_row("FWD"),
                "element": 3,
                "round": 30,
                "expected_goals": 0.5,
                "expected_assists": 0.2,
                "expected_goal_involvements": 0.0,
            },
            {
                **_raw_row("FWD"),
                "element": 4,
                "round": 30,
                "expected_goals": 0.2,
                "expected_assists": 0.1,
                "expected_goal_involvements": None,
            },
        ],
        schema_overrides={"expected_goal_involvements": pl.Float64},
    )
    players = pl.DataFrame(
        {
            "id": [1, 2, 3, 4],
            "code": [101, 102, 103, 104],
            "web_name": ["De Bruyne", "Saliba", "Haaland", "Saka"],
        }
    )

    out = backfill.adapt_vaastav_season(raw, players, "2022-23")
    by_key = {
        (row["round"], row["element"]): row["expected_goal_involvements"]
        for row in out.to_dicts()
    }

    assert by_key[(29, 1)] == pytest.approx(1.47)
    assert by_key[(29, 2)] == pytest.approx(0.01)
    assert by_key[(29, 3)] == pytest.approx(0.0)
    assert by_key[(30, 1)] == pytest.approx(0.29)
    assert by_key[(30, 2)] == pytest.approx(0.01)
    assert by_key[(30, 3)] == pytest.approx(0.7)
    assert by_key[(30, 4)] == pytest.approx(0.3)


def test_repair_corrupt_xgi_handles_high_precision_and_edge_rounds() -> None:
    frame = pl.DataFrame(
        [
            # Unrounded sum 0.01285: 0.000 fails 0.01 tolerance -> 0.01;
            # 0.021 is within 0.01 of 0.01285 -> preserved untouched.
            {
                "element": 1,
                "round": 16,
                "expected_goals": 0.0,
                "expected_assists": 0.01285,
                "expected_goal_involvements": 0.0,
            },
            {
                "element": 2,
                "round": 16,
                "expected_goals": 0.0,
                "expected_assists": 0.01285,
                "expected_goal_involvements": 0.021,
            },
            # Single-row round with xG=0.01 and xGI=0.0 has no out-of-tolerance
            # row, so the zeroed-round heuristic must not rewrite it.
            {
                "element": 3,
                "round": 17,
                "expected_goals": 0.01,
                "expected_assists": 0.0,
                "expected_goal_involvements": 0.0,
            },
            # Pre-expected-stat round (all zeroes) stays untouched.
            {
                "element": 4,
                "round": 1,
                "expected_goals": 0.0,
                "expected_assists": 0.0,
                "expected_goal_involvements": 0.0,
            },
            # Non-finite component must not overwrite a valid xGI with NaN.
            {
                "element": 5,
                "round": 18,
                "expected_goals": float("nan"),
                "expected_assists": 0.2,
                "expected_goal_involvements": 0.5,
            },
        ]
    )

    repaired = backfill.repair_corrupt_xgi(frame)
    by_el = {
        row["element"]: row["expected_goal_involvements"] for row in repaired.to_dicts()
    }

    assert by_el[1] == pytest.approx(0.01)
    assert by_el[2] == pytest.approx(0.021)
    assert by_el[3] == pytest.approx(0.0)
    assert by_el[4] == pytest.approx(0.0)
    assert by_el[5] == pytest.approx(0.5)


def test_backfill_preserves_full_current_season_snapshot(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    season_dir = tmp_path / "2026-27"
    season_dir.mkdir()
    pl.DataFrame(
        [
            {
                "element": 1,
                "fixture": 1,
                "was_home": True,
                "round": 1,
                "kickoff_time": "2026-08-15T14:00:00Z",
                "minutes": 90,
                "total_points": 6,
                "value": 85,
                "expected_goals": "0.20",
                "expected_assists": "0.10",
                "expected_goal_involvements": "0.30",
                "expected_goals_conceded": "1.00",
                "defensive_contribution": 12,
            }
        ]
    ).write_parquet(season_dir / "player_gw_history.parquet")
    pl.DataFrame(
        [{"id": 1, "code": 223340, "web_name": "Saka", "element_type": 3, "team": 10}]
    ).write_parquet(season_dir / "players.parquet")
    pl.DataFrame([{"id": 10, "name": "Arsenal"}]).write_parquet(
        season_dir / "teams.parquet"
    )
    pl.DataFrame([{"id": 1, "team_h": 10, "team_a": 20}]).write_parquet(
        season_dir / "fixtures.parquet"
    )
    monkeypatch.setattr(backfill, "SEASONS", [])

    paths = backfill.backfill(tmp_path, current_season="2026-27")

    assert paths == {"2026-27": season_dir / "enriched.parquet"}
    row = pl.read_parquet(paths["2026-27"]).to_dicts()[0]
    assert row["season"] == "2026-27"
    assert row["web_name"] == "Saka"
    assert row["fixture"] == 1


def test_backfill_skips_empty_preseason_current_archive(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    season_dir = tmp_path / "2026-27"
    season_dir.mkdir()
    pl.DataFrame(schema={"round": pl.Int64}).write_parquet(
        season_dir / "player_gw_history.parquet"
    )
    monkeypatch.setattr(backfill, "SEASONS", [])

    paths = backfill.backfill(tmp_path, current_season="2026-27")

    assert paths == {}
    assert not (season_dir / "enriched.parquet").exists()


def test_adapt_vaastav_season_preserves_match_context_columns_and_dtypes() -> None:
    raw = pl.DataFrame([_raw_row_with_match_context(was_home=True)])

    out = backfill.adapt_vaastav_season(
        raw, _players_raw(), "2024-25", _teams_raw(), _fixtures_raw()
    )

    assert out.columns == backfill.CANONICAL_COLUMNS
    for column, dtype in backfill.MATCH_CONTEXT_SCHEMA.items():
        assert out.schema[column] == dtype

    row = out.to_dicts()[0]
    assert row["fixture"] == 10
    assert row["team"] == 1
    assert row["team_name"] == "Arsenal"
    assert row["opponent_team"] == 2
    assert row["was_home"] is True
    assert row["team_h"] == 1
    assert row["team_a"] == 2
    assert row["team_h_score"] == 2
    assert row["team_a_score"] == 0
    assert row["goals_scored"] == 1
    assert row["assists"] == 0
    assert row["clean_sheets"] == 1
    assert row["goals_conceded"] == 0
    assert row["saves"] == 0
    assert row["bonus"] == 3


def test_adapt_vaastav_season_derives_fixture_team_on_mid_season_transfer() -> None:
    # Simulate a player whose GW1 row carries a stale end-of-season team label
    # ('Chelsea') after a winter move from Arsenal (id 1) to Chelsea (id 3).
    raw = pl.DataFrame(
        [
            _raw_row_with_match_context(
                round_=1,
                team="Chelsea",
                fixture=10,
                opponent_team=2,
                was_home=True,
                team_h_score=2,
                team_a_score=0,
            ),
            _raw_row_with_match_context(
                round_=25,
                team="Chelsea",
                fixture=20,
                opponent_team=1,
                was_home=True,
                team_h_score=1,
                team_a_score=3,
            ),
        ]
    )

    out = backfill.adapt_vaastav_season(
        raw, _players_raw(), "2024-25", _teams_raw(), _fixtures_raw()
    ).sort("round")
    gw1, gw25 = out.to_dicts()

    assert gw1["team"] == 1
    assert gw1["team_name"] == "Arsenal"
    assert gw1["team_h"] == 1
    assert gw1["team_a"] == 2
    assert gw1["opponent_team"] == 2

    assert gw25["team"] == 3
    assert gw25["team_name"] == "Chelsea"
    assert gw25["team_h"] == 3
    assert gw25["team_a"] == 1
    assert gw25["opponent_team"] == 1


def test_adapt_vaastav_season_handles_missing_fixtures_and_string_booleans() -> None:
    raw = pl.DataFrame(
        [
            _raw_row_with_match_context(
                team="Wolves",
                fixture=10,
                opponent_team=1,
                was_home="False",
                team_h_score=2,
                team_a_score=0,
            )
        ]
    )

    out = backfill.adapt_vaastav_season(raw, _players_raw(), "2024-25", _teams_raw())
    row = out.to_dicts()[0]

    assert out.schema["was_home"] == pl.Boolean
    assert row["was_home"] is False
    assert row["team"] == 2
    assert row["team_name"] == "Wolves"
    assert row["team_h"] == 1
    assert row["team_a"] == 2


def test_adapt_vaastav_season_is_resilient_when_optional_columns_are_absent() -> None:
    out = backfill.adapt_vaastav_season(
        pl.DataFrame([_raw_row("DEF")]), _players_raw(), "2022-23"
    )
    row = out.to_dicts()[0]

    for column, dtype in backfill.MATCH_CONTEXT_SCHEMA.items():
        assert out.schema[column] == dtype
        assert row[column] is None


def test_backfill_fetches_teams_and_fixtures_for_requested_seasons(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    fetched: list[tuple[str, str]] = []

    def fake_season(season: str) -> pl.DataFrame:
        fetched.append(("merged_gw", season))
        return pl.DataFrame([_raw_row_with_match_context()])

    def fake_players(season: str) -> pl.DataFrame:
        fetched.append(("players", season))
        return _players_raw()

    def fake_teams(season: str) -> pl.DataFrame:
        fetched.append(("teams", season))
        return _teams_raw()

    def fake_fixtures(season: str) -> pl.DataFrame:
        fetched.append(("fixtures", season))
        return _fixtures_raw()

    monkeypatch.setattr(backfill, "fetch_vaastav_season", fake_season)
    monkeypatch.setattr(backfill, "fetch_vaastav_players", fake_players)
    monkeypatch.setattr(backfill, "fetch_vaastav_teams", fake_teams)
    monkeypatch.setattr(backfill, "fetch_vaastav_fixtures", fake_fixtures)

    paths = backfill.backfill(
        tmp_path, current_season="2026-27", seasons=("2023-24", "2024-25")
    )

    assert set(paths) == {"2023-24", "2024-25"}
    assert fetched == [
        ("merged_gw", "2023-24"),
        ("players", "2023-24"),
        ("teams", "2023-24"),
        ("fixtures", "2023-24"),
        ("merged_gw", "2024-25"),
        ("players", "2024-25"),
        ("teams", "2024-25"),
        ("fixtures", "2024-25"),
    ]
    for season in ("2023-24", "2024-25"):
        frame = pl.read_parquet(paths[season])
        assert frame["team"].item() == 1
        assert frame["team_h"].item() == 1
        assert frame["team_a"].item() == 2


def test_load_all_seasons_concatenates_backfilled_and_live_schemas_strictly(
    tmp_path: Path,
) -> None:
    # Legacy 18-column archive (2022-23 style without match context).
    legacy_dir = tmp_path / "2022-23"
    legacy_dir.mkdir()
    backfill.adapt_vaastav_season(
        pl.DataFrame([_raw_row("DEF")]), _players_raw(), "2022-23"
    ).drop(list(backfill.MATCH_CONTEXT_SCHEMA)).write_parquet(
        legacy_dir / "enriched.parquet"
    )

    # Expanded historical archive (2023-24 / 2024-25 style).
    hist_dir = tmp_path / "2024-25"
    hist_dir.mkdir()
    adapted = backfill.adapt_vaastav_season(
        pl.DataFrame([_raw_row_with_match_context()]),
        _players_raw(),
        "2024-25",
        _teams_raw(),
        _fixtures_raw(),
    )
    adapted.write_parquet(hist_dir / "enriched.parquet")

    # Live archive built via data.enrich_history.
    live_dir = tmp_path / "2025-26"
    live_dir.mkdir()
    live_history = pl.DataFrame(
        [
            {
                "element": 1,
                "fixture": 10,
                "opponent_team": 2,
                "was_home": True,
                "round": 1,
                "kickoff_time": "2025-08-16T14:00:00Z",
                "team_h_score": 2,
                "team_a_score": 0,
                "minutes": 90,
                "goals_scored": 0,
                "assists": 0,
                "clean_sheets": 1,
                "goals_conceded": 0,
                "saves": 0,
                "bonus": 2,
                "total_points": 8,
                "value": 60,
                "expected_goals": "0.10",
                "expected_assists": "0.05",
                "expected_goal_involvements": "0.15",
                "expected_goals_conceded": "0.80",
                "defensive_contribution": 11,
            }
        ]
    )
    live = backfill._stamp_current_season(
        data.enrich_history(
            live_history,
            pl.DataFrame(
                [{"id": 1, "code": 223340, "web_name": "Saliba", "element_type": 2}]
            ),
            _teams_raw(),
            _fixtures_raw(),
        ),
        "2025-26",
    )
    live.write_parquet(live_dir / "enriched.parquet")

    for column in backfill.CANONICAL_COLUMNS:
        assert adapted.schema[column] == live.schema[column]

    # Strict diagonal concat confirms zero dtype coercions across seasons.
    strict = pl.concat(
        [pl.read_parquet(p) for p in sorted(tmp_path.glob("*/enriched.parquet"))],
        how="diagonal",
    )
    combined = data.load_all_seasons(tmp_path)
    assert strict.height == combined.height == 3
    assert set(combined["season"].to_list()) == {"2022-23", "2024-25", "2025-26"}


def test_fetch_vaastav_teams_and_fixtures_request_expected_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requested: list[str] = []
    expected_frame = pl.DataFrame({"id": [1]})

    def fake_fetch_csv(url: str) -> pl.DataFrame:
        requested.append(url)
        return expected_frame

    monkeypatch.setattr(backfill, "_fetch_csv", fake_fetch_csv)

    teams = backfill.fetch_vaastav_teams("2023-24")
    fixtures = backfill.fetch_vaastav_fixtures("2024-25")

    assert teams.equals(expected_frame)
    assert fixtures.equals(expected_frame)
    assert requested == [
        "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
        "master/data/2023-24/teams.csv",
        "https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/"
        "master/data/2024-25/fixtures.csv",
    ]
