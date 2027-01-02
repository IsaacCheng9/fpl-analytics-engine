"""Tests for the FastAPI endpoints."""

import json
import math
import shutil
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, tzinfo
from pathlib import Path
from typing import Self

import polars as pl
import pytest
import requests
from fastapi import Request
from fastapi.testclient import TestClient
from polars.testing import assert_frame_equal

from fpl_analytics_engine import api, data, defcon, fixtures, form

DGW_CONTEXT_FIXTURE = (
    Path(__file__).resolve().parents[1]
    / "frontend"
    / "src"
    / "test"
    / "dgwNullFdrContext.json"
)
# Mark a pick field to delete, as distinct from an explicit null.
_MISSING = object()


def _game(
    element: int,
    round_: int,
    *,
    xgi: float = 0.0,
    xg: float = 0.0,
    xa: float = 0.0,
    goals: int = 0,
    assists: int = 0,
    defcon_hit: bool | None = False,
    position: str = "MID",
    minutes: int = 90,
) -> dict:
    """Build one enriched per-gameweek history row for tests."""
    threshold = 10 if position == "DEF" else 12 if position in {"MID", "FWD"} else None
    defensive_contribution = (
        threshold
        if defcon_hit is True
        else threshold - 1
        if defcon_hit is False and threshold is not None
        else None
    )
    return {
        "element": element,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": minutes,
        "total_points": 0,
        "value": 50,
        "goals_scored": goals,
        "assists": assists,
        "expected_goals": xg,
        "expected_assists": xa,
        "expected_goal_involvements": xgi,
        "expected_goals_conceded": 0.0,
        "web_name": f"P{element}",
        "position": position,
        "team_name": "T",
        "defensive_contribution": defensive_contribution,
        "defcon_threshold": threshold,
        "defcon_hit": defcon_hit,
    }


def _history() -> pl.DataFrame:
    rows = []
    # P1 (MID): improving xGI -> positive delta over a short window.
    rows += [_game(1, r, xgi=0.1 * r) for r in (1, 2, 3, 4)]
    # P2 (MID): declining xGI -> negative delta.
    rows += [_game(2, r, xgi=0.5 - 0.1 * r) for r in (1, 2, 3, 4)]
    # P3 (DEF): hits DefCon in 3 of 4 games.
    hits = [True, True, False, True]
    rows += [_game(3, r, defcon_hit=h, position="DEF") for r, h in enumerate(hits, 1)]
    # P4 (GK): ineligible for DefCon.
    rows += [_game(4, r, defcon_hit=None, position="GK") for r in (1, 2, 3, 4)]
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def _empty_teams() -> pl.DataFrame:
    return pl.DataFrame(schema={"id": pl.Int64, "name": pl.String})


def _empty_events() -> pl.DataFrame:
    return pl.DataFrame(schema={"deadline_time": pl.String, "is_next": pl.Boolean})


def _set_clock(now: datetime) -> None:
    api.app.dependency_overrides[api.get_current_time] = lambda: now


def _event(gw: int, deadline: str, *, current: bool = False, next_: bool = False):
    return {
        "id": gw,
        "deadline_time": deadline,
        "is_current": current,
        "is_next": next_,
    }


def _live_bootstrap(events: object) -> dict:
    element = {"id": 1, "web_name": "Saka", "element_type": 3, "team": 10}
    return {"elements": [{**element, "now_cost": 100}], "events": events}


def _unavailable_entry_data(_entry_id: int) -> object:
    raise requests.ConnectionError("FPL is unavailable")


@pytest.fixture
def client() -> Iterator[TestClient]:
    # Default to empty fixture/overlay context so endpoints never touch disk;
    # individual tests override these where the context is under test.
    api.app.dependency_overrides[api.get_history] = _history
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame()
    api.app.dependency_overrides[api.get_teams] = _empty_teams
    api.app.dependency_overrides[api.get_season_teams_loader] = lambda: (
        lambda _season: _empty_teams()
    )
    api.app.dependency_overrides[api.get_events] = _empty_events
    # Pin the clock before every synthetic deadline and kickoff.
    _set_clock(datetime(2026, 8, 1, tzinfo=UTC))
    api.app.dependency_overrides[api.get_current_season] = lambda: "2025-26"
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()
    api.app.dependency_overrides[api.get_all_seasons] = pl.DataFrame
    # Leave the supplementary entry data unavailable unless a test needs it.
    api.app.dependency_overrides[api.get_entry_transfers_fetcher] = lambda: (
        _unavailable_entry_data
    )
    api.app.dependency_overrides[api.get_entry_history_fetcher] = lambda: (
        _unavailable_entry_data
    )
    yield TestClient(api.app)
    api.app.dependency_overrides.clear()
    api._clear_live_bootstrap_cache()


def test_root_reports_latest_gameweek(client: TestClient) -> None:
    body = client.get("/").json()
    assert body["season"] == "2025-26"
    assert body["latest_gw"] == 4
    assert body["data_status"] == "ready"


def test_root_reports_preseason_status(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_history] = pl.DataFrame
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [1],
            "deadline_time": ["2026-08-21T17:30:00Z"],
            "is_next": [True],
        }
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"

    body = client.get("/").json()

    assert body == {
        "name": "fpl-analytics-engine",
        "season": "2026-27",
        "latest_gw": 0,
        "data_status": "preseason",
        "next_deadline": "2026-08-21T17:30:00Z",
        "next_gw": 1,
    }


def test_root_reports_next_gw_mid_gameweek_and_missing_events(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [4, 5, 6],
            "deadline_time": [
                "2026-09-12T10:00:00Z",
                "2026-09-19T10:00:00Z",
                "2026-09-26T10:00:00Z",
            ],
            "is_current": [False, True, False],
            "is_next": [False, False, True],
            "finished": [True, False, False],
        }
    )
    mid_gw = client.get("/").json()
    assert mid_gw["next_gw"] == 6
    assert mid_gw["next_deadline"] == "2026-09-26T10:00:00Z"

    # Missing id column or post-GW38 events degrade to next_gw = None.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {"deadline_time": ["2026-09-26T10:00:00Z"], "is_next": [True]}
    )
    assert client.get("/").json()["next_gw"] is None

    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {"id": [38], "deadline_time": ["2026-05-24T14:00:00Z"], "is_next": [False]}
    )
    assert client.get("/").json()["next_gw"] is None


def test_analytics_return_conflict_before_gw1(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_history] = pl.DataFrame

    response = client.get("/players/form")

    assert response.status_code == 409
    assert response.json()["detail"] == (
        "Current-season analytics are unavailable until GW1 completes."
    )


def test_fpl_team_endpoint_imports_public_picks(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 3],
            "web_name": ["P1", "P3"],
            "element_type": [3, 2],
            "team": [10, 20],
        }
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )

    def fake_fetch(entry_id: int, event: int) -> dict:
        assert entry_id == 123
        assert event == 4
        return {
            "picks": [
                {
                    "element": 3,
                    "position": 2,
                    "multiplier": 1,
                    "is_captain": False,
                    "is_vice_captain": True,
                },
                {
                    "element": 1,
                    "position": 1,
                    "multiplier": 2,
                    "is_captain": True,
                    "is_vice_captain": False,
                },
            ]
        }

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fake_fetch

    body = client.get("/fpl-team/123").json()

    assert body["entry_id"] == 123
    assert body["as_of_gw"] == 4
    assert body["owned_elements"] == [1, 3]
    assert body["picks"][0]["web_name"] == "P1"
    assert body["picks"][0]["position"] == "MID"
    assert body["picks"][0]["team_name"] == "Arsenal"
    assert body["picks"][0]["is_starting"] is True
    assert body["picks"][0]["is_captain"] is True
    assert body["picks"][1]["web_name"] == "P3"
    assert body["picks"][1]["position"] == "DEF"
    assert body["picks"][1]["is_vice_captain"] is True


def test_fpl_team_endpoint_uses_requested_event(client: TestClient) -> None:
    seen = {}

    def fake_fetch(entry_id: int, event: int) -> dict:
        seen["entry_id"] = entry_id
        seen["event"] = event
        return {"picks": []}

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fake_fetch

    body = client.get("/fpl-team/123", params={"event": 2}).json()

    assert body["as_of_gw"] == 2
    assert body["bank"] is None
    assert body["active_chip"] is None
    assert body["owned_elements"] == []
    assert seen == {"entry_id": 123, "event": 2}


def _http_error(status: int) -> requests.HTTPError:
    response = requests.Response()
    response.status_code = status
    return requests.HTTPError(response=response)


@pytest.mark.parametrize(
    ("failures", "params", "expected_status", "expected_gws"),
    [
        # Prefer the live gameweek over the archived GW4.
        ({}, {}, 200, [5]),
        # Fall back while FPL has not published the live picks.
        ({5: 404}, {}, 200, [5, 4]),
        ({5: 404, 4: 404}, {}, 404, [5, 4]),
        # Invalid payloads are upstream failures rather than unpublished picks.
        ({5: None}, {}, 502, [5]),
        ({5: []}, {}, 502, [5]),
        # Outages and explicit gameweeks must not silently change gameweek.
        ({5: 503}, {}, 502, [5]),
        ({5: 404}, {"event": 5}, 404, [5]),
        ({}, {"event": 2}, 200, [2]),
    ],
)
def test_fpl_team_defaults_to_live_gameweek_with_archived_fallback(
    client: TestClient,
    failures: dict[int, object],
    params: dict[str, int],
    expected_status: int,
    expected_gws: list[int],
) -> None:
    requested: list[int] = []

    def fake_fetch(_entry_id: int, event: int) -> object:
        requested.append(event)
        failure = failures.get(event, {"picks": []})
        if isinstance(failure, int):
            raise _http_error(failure)
        return failure

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fake_fetch
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(5, "2026-07-31T10:00:00Z", current=True),
            _event(6, "2026-08-07T10:00:00Z", next_=True),
        ]
    )

    response = client.get("/fpl-team/123", params=params)

    assert response.status_code == expected_status
    assert requested == expected_gws
    if expected_status == 200:
        assert response.json()["as_of_gw"] == expected_gws[-1]


def test_fpl_team_never_defaults_behind_archived_history(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": []}
    )
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [_event(3, "2026-07-31T10:00:00Z", current=True)]
    )

    assert client.get("/fpl-team/123").json()["as_of_gw"] == 4


def _finalised_picks(captain: int = 1, vice: int = 2) -> list[dict]:
    """Build 15 picks whose element ids equal their final squad positions."""
    return [
        {
            "element": position,
            "position": position,
            "multiplier": 1 if position <= 11 else 0,
            "is_captain": position == captain,
            "is_vice_captain": position == vice,
        }
        for position in range(1, 16)
    ]


@pytest.mark.parametrize(("chip", "captain_multiplier"), [(None, 2), ("3xc", 3)])
def test_fpl_team_reverts_automatic_subs_to_deadline_selection(
    client: TestClient, chip: str | None, captain_multiplier: int
) -> None:
    # The captain (12) and a defender (14) blanked and were auto-subbed for
    # 10 and 4, so the vice-captain (2) inherited the armband.
    picks = _finalised_picks(captain=12)
    picks[1]["multiplier"] = captain_multiplier
    payload = {
        "active_chip": chip,
        "picks": picks,
        "automatic_subs": [
            {"entry": 123, "element_in": 10, "element_out": 12, "event": 4},
            {"entry": 123, "element_in": 4, "element_out": 14, "event": 4},
        ],
    }
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: payload
    )

    body = client.get("/fpl-team/123").json()

    assert body["autosubs_reverted"] == 2
    by_element = {pick["element"]: pick for pick in body["picks"]}
    assert {
        element: by_element[element]["squad_position"] for element in (4, 10, 12, 14)
    } == {4: 14, 10: 12, 12: 10, 14: 4}
    starters = {pick["element"] for pick in body["picks"] if pick["is_starting"]}
    assert starters == {1, 2, 3, 5, 6, 7, 8, 9, 11, 12, 14}
    assert by_element[12]["is_captain"] is True
    assert by_element[12]["multiplier"] == captain_multiplier
    assert by_element[2]["multiplier"] == 1
    assert by_element[10]["multiplier"] == by_element[4]["multiplier"] == 0
    # Picks stay ordered by the restored squad position.
    assert [pick["squad_position"] for pick in body["picks"]] == list(range(1, 16))


@pytest.mark.parametrize(
    ("chip", "captain_multiplier", "bench_multiplier"),
    [(None, 2, 0), ("3xc", 3, 0), ("bboost", 2, 1)],
)
@pytest.mark.parametrize("blanked_multiplier", [0, 1])
def test_fpl_team_restores_inherited_captaincy_without_automatic_subs(
    client: TestClient,
    chip: str | None,
    captain_multiplier: int,
    bench_multiplier: int,
    blanked_multiplier: int,
) -> None:
    # The captain (1) blanked without an eligible bench replacement.
    picks = _finalised_picks()
    picks[0]["multiplier"] = blanked_multiplier
    picks[1]["multiplier"] = captain_multiplier
    for pick in picks[11:]:
        pick["multiplier"] = bench_multiplier
    payload = {"active_chip": chip, "picks": picks, "automatic_subs": []}
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: payload
    )

    body = client.get("/fpl-team/123").json()

    assert body["autosubs_reverted"] == 0
    assert [pick["multiplier"] for pick in body["picks"]] == (
        [captain_multiplier] + [1] * 10 + [bench_multiplier] * 4
    )


def test_fpl_team_restores_captaincy_when_vice_also_blanked(
    client: TestClient,
) -> None:
    # Both the captain (12) and vice-captain (13) were auto-subbed.
    payload = {
        "picks": _finalised_picks(captain=12, vice=13),
        "automatic_subs": [
            {"element_in": 10, "element_out": 12},
            {"element_in": 11, "element_out": 13},
        ],
    }
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: payload
    )

    picks = client.get("/fpl-team/123").json()["picks"]

    multipliers = {pick["element"]: pick["multiplier"] for pick in picks}
    assert multipliers[12] == 2
    assert multipliers[13] == 1
    assert multipliers[10] == multipliers[11] == 0


@pytest.mark.parametrize(
    "automatic_subs",
    [
        None,
        "invalid",
        [],
        ["invalid"],
        [{"element_in": 4}],
        [{"element_in": 4, "element_out": 99}],
        # The positions show these swaps were never applied.
        [{"element_in": 12, "element_out": 4}],
        [{"element_in": 4, "element_out": 5}],
    ],
)
def test_fpl_team_ignores_invalid_automatic_subs(
    client: TestClient, automatic_subs: object
) -> None:
    payload = {"picks": _finalised_picks(), "automatic_subs": automatic_subs}
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: payload
    )

    body = client.get("/fpl-team/123").json()

    assert body["autosubs_reverted"] == 0
    assert all(pick["element"] == pick["squad_position"] for pick in body["picks"])
    assert body["picks"][0]["multiplier"] == 1


@pytest.mark.parametrize("picks", [None, "invalid", {"element": 1}])
def test_fpl_team_rejects_missing_or_non_list_picks(
    client: TestClient, picks: object
) -> None:
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": picks}
    )

    assert client.get("/fpl-team/123").status_code == 502


@pytest.mark.parametrize("pick", [None, "invalid", 1, [], {}])
def test_fpl_team_rejects_malformed_pick_entries(
    client: TestClient, pick: object
) -> None:
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": [*_finalised_picks()[:14], pick]}
    )

    response = client.get("/fpl-team/123")

    assert response.status_code == 502
    assert response.json() == {"detail": "FPL picks payload is invalid"}


@pytest.mark.parametrize(
    ("field", "value"),
    [
        (field, value)
        for field in ("element", "position", "multiplier")
        for value in (_MISSING, None, True, False, "1", 1.0, 1.5, [1], -1, 2**63)
    ]
    + [("element", 0), ("position", 0)]
    + [
        (field, value)
        for field in ("is_captain", "is_vice_captain")
        for value in (_MISSING, None, "false", "true", 0, 1, [])
    ],
)
def test_fpl_team_rejects_malformed_pick_fields(
    client: TestClient, field: str, value: object
) -> None:
    picks = _finalised_picks()
    if value is _MISSING:
        del picks[-1][field]
    else:
        picks[-1][field] = value
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": picks}
    )

    response = client.get("/fpl-team/123")

    assert response.status_code == 502
    assert response.json() == {"detail": "FPL picks payload is invalid"}


def test_fpl_team_rejects_duplicate_elements(client: TestClient) -> None:
    picks = _finalised_picks()
    picks[-1]["element"] = picks[0]["element"]
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": picks}
    )

    assert client.get("/fpl-team/123").status_code == 502


@pytest.mark.parametrize(
    ("payload_extra", "expected_chip"),
    [
        ({"active_chip": "freehit"}, "freehit"),
        ({"active_chip": "  FreeHit  "}, "freehit"),
        ({"active_chip": "wildcard"}, "wildcard"),
        ({"active_chip": "BBOOST"}, "bboost"),
        ({"active_chip": "3xc"}, "3xc"),
        ({"active_chip": "manager"}, "manager"),
        ({}, None),
        ({"active_chip": None}, None),
        ({"active_chip": ""}, None),
        ({"active_chip": "   "}, None),
        ({"active_chip": 123}, None),
        ({"active_chip": True}, None),
        ({"active_chip": ["freehit"]}, None),
    ],
)
def test_fpl_team_endpoint_extracts_active_chip(
    client: TestClient,
    payload_extra: dict,
    expected_chip: str | None,
) -> None:
    def fake_fetch(_entry_id: int, _event: int) -> dict:
        return {"picks": [], **payload_extra}

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fake_fetch

    response = client.get("/fpl-team/123")

    assert response.status_code == 200
    assert response.json()["active_chip"] == expected_chip


@pytest.mark.parametrize(
    ("payload_extra", "expected_bank"),
    [
        ({"entry_history": {"bank": 15}}, 1.5),
        ({"entry_history": {"bank": 0}}, 0.0),
        ({"entry_history": {"bank": 23.0}}, 2.3),
        ({}, None),
        ({"entry_history": None}, None),
        ({"entry_history": "invalid"}, None),
        ({"entry_history": {}}, None),
        ({"entry_history": {"bank": -5}}, None),
        ({"entry_history": {"bank": True}}, None),
        ({"entry_history": {"bank": False}}, None),
        ({"entry_history": {"bank": "15"}}, None),
        ({"entry_history": {"bank": None}}, None),
        ({"entry_history": {"bank": float("nan")}}, None),
        ({"entry_history": {"bank": float("inf")}}, None),
    ],
)
def test_fpl_team_endpoint_extracts_entry_bank(
    client: TestClient,
    payload_extra: dict,
    expected_bank: float | None,
) -> None:
    def fake_fetch(_entry_id: int, _event: int) -> dict:
        return {"picks": [], **payload_extra}

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fake_fetch

    response = client.get("/fpl-team/123")

    assert response.status_code == 200
    assert response.json()["bank"] == expected_bank


def _serve_squad(
    picks: dict[int, object],
    *,
    transfers: object = None,
    history: object = None,
) -> None:
    """Serve picks by gameweek plus supplementary data, raising exceptions."""

    def serve(payload: object) -> object:
        if isinstance(payload, Exception):
            raise payload
        return payload

    overrides = api.app.dependency_overrides
    overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, gw: serve(picks.get(gw, _http_error(404)))
    )
    overrides[api.get_entry_transfers_fetcher] = lambda: (
        lambda _entry_id: serve(transfers)
    )
    overrides[api.get_entry_history_fetcher] = lambda: lambda _entry_id: serve(history)
    overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": list(range(1, 16)),
            "web_name": [f"P{element}" for element in range(1, 16)],
            "element_type": [3] * 15,
            "team": [10] * 15,
            "now_cost": [55] * 15,
            "cost_change_start": [5] * 14 + [None],
        }
    )


def _entry_history(
    gws: int = 4, chips: list[tuple[str, int]] | None = None, transfers: int = 0
) -> dict:
    return {
        "current": [
            {"event": gw, "event_transfers": transfers if gw > 1 else 0}
            for gw in range(1, gws + 1)
        ],
        "chips": [{"name": name, "event": gw} for name, gw in chips or []],
    }


def _bought(element: int, event: int, cost: int) -> dict:
    return {
        "element_in": element,
        "element_in_cost": cost,
        "event": event,
        "time": f"2026-07-{event:02d}T10:00:00Z",
    }


def test_fpl_team_reports_prices_chips_and_free_transfers(client: TestClient) -> None:
    _serve_squad(
        {4: {"picks": _finalised_picks()}},
        transfers=[_bought(3, 5, 40), _bought(2, 4, 57), _bought(1, 3, 52)],
        history=_entry_history(chips=[("3xc", 2)], transfers=1),
    )

    body = client.get("/fpl-team/123").json()

    prices = {
        pick["element"]: (pick["purchase_price"], pick["selling_price"])
        for pick in body["picks"]
    }
    assert prices[1] == (5.2, 5.3)
    assert prices[2] == (5.7, 5.5)
    # The GW5 purchase postdates this squad, so price a GW1 original instead.
    assert prices[3] == (5.0, 5.2)
    # Player 15 has no recorded price change since GW1.
    assert prices[15] == (None, None)
    assert body["chips_used"] == [{"name": "3xc", "event": 2}]
    assert body["chips_remaining"] == [
        {
            "name": name,
            "label": label,
            "expires_gw": 19,
            "available_from_gw": None,
        }
        for name, label in (
            ("wildcard", "Wildcard"),
            ("freehit", "Free Hit"),
            ("bboost", "Bench Boost"),
        )
    ]
    assert body["free_transfers"] == 1
    assert body["permanent_picks"] is None
    assert body["permanent_picks_gw"] is None


def test_fpl_team_prices_wildcard_purchases_and_held_gw1_originals(
    client: TestClient,
) -> None:
    _serve_squad(
        {4: {"picks": _finalised_picks()}},
        transfers=[
            _bought(1, 3, 51),
            _bought(2, 4, 57),
            _bought(3, 2, 60),
        ],
        history=_entry_history(chips=[("freehit", 2), ("wildcard", 3)]),
    )

    body = client.get("/fpl-team/123").json()

    prices = {
        pick["element"]: (pick["purchase_price"], pick["selling_price"])
        for pick in body["picks"]
    }
    # Bought on the GW3 Wildcard at 5.1m, now 5.5m -> 5.3m selling price.
    assert prices[1] == (5.1, 5.3)
    # Bought after the Wildcard at 5.7m, now 5.5m -> takes the full fall.
    assert prices[2] == (5.7, 5.5)
    # GW2 Free Hit transfer is ignored, so GW1 start price 5.0m still applies
    # through the GW3 Wildcard -> 5.2m selling price.
    assert prices[3] == (5.0, 5.2)
    # GW1 original held through the Wildcard with no transfers -> 5.0m / 5.2m.
    assert prices[4] == (5.0, 5.2)
    # Player 15 has no recorded price change since GW1.
    assert prices[15] == (None, None)


def test_fpl_team_recovers_permanent_squad_after_free_hit(client: TestClient) -> None:
    # Element 4 was auto-subbed on for the captain (14) in the permanent squad.
    permanent = _finalised_picks(captain=14)
    permanent[1]["multiplier"] = 2
    free_hit = _finalised_picks()
    free_hit[0]["element"] = 99
    _serve_squad(
        {
            3: {
                "picks": permanent,
                "automatic_subs": [{"element_in": 4, "element_out": 14}],
                "entry_history": {"bank": 7},
            },
            4: {
                "active_chip": "freehit",
                "picks": free_hit,
                "entry_history": {"bank": 31},
            },
        },
        transfers=[_bought(1, 4, 45), _bought(99, 4, 130), _bought(2, 3, 52)],
        history=_entry_history(chips=[("freehit", 4)]),
    )

    body = client.get("/fpl-team/123").json()

    assert body["as_of_gw"] == 4
    assert body["bank"] == 3.1
    assert body["owned_elements"][0] == body["picks"][0]["element"] == 99
    assert all(pick["selling_price"] is None for pick in body["picks"])

    assert body["permanent_picks_gw"] == 3
    assert body["permanent_bank"] == 0.7
    by_element = {pick["element"]: pick for pick in body["permanent_picks"]}
    assert by_element[14]["squad_position"] == 4
    assert by_element[14]["multiplier"] == 2
    assert by_element[4]["is_starting"] is False
    assert by_element[2]["multiplier"] == 1
    assert by_element[1]["purchase_price"] == 5.0
    assert by_element[2]["purchase_price"] == 5.2
    # Three free transfers entered GW4 and the Free Hit left them untouched.
    assert body["free_transfers"] == 3


@pytest.mark.parametrize(
    "previous",
    [
        requests.ConnectionError("offline"),
        _http_error(404),
        ValueError("invalid JSON"),
        {"picks": "invalid"},
        {"picks": []},
        {"picks": _finalised_picks()[:14]},
        {
            "picks": [
                *_finalised_picks()[:14],
                {**_finalised_picks()[14], "position": 1},
            ]
        },
        {"picks": _finalised_picks(), "active_chip": "freehit"},
    ],
)
def test_fpl_team_survives_unrecoverable_permanent_squad(
    client: TestClient, previous: object
) -> None:
    _serve_squad(
        {3: previous, 4: {"active_chip": "freehit", "picks": _finalised_picks()}},
        transfers=[],
        history=_entry_history(chips=[("freehit", 4)]),
    )

    response = client.get("/fpl-team/123")

    assert response.status_code == 200
    body = response.json()
    assert len(body["picks"]) == 15
    assert body["permanent_picks"] is None
    assert body["permanent_picks_gw"] is None
    assert body["permanent_bank"] is None
    # Never price temporary players as though they were held since GW1.
    assert all(pick["purchase_price"] is None for pick in body["picks"])


def test_fpl_team_skips_permanent_squad_for_gw1_free_hit(client: TestClient) -> None:
    _serve_squad({1: {"active_chip": "freehit", "picks": _finalised_picks()}})

    body = client.get("/fpl-team/123", params={"event": 1}).json()

    assert body["permanent_picks"] is None


@pytest.mark.parametrize(
    ("transfers", "history", "has_prices", "has_history"),
    [
        (requests.Timeout("stalled"), _entry_history(), False, True),
        (ValueError("invalid JSON"), _entry_history(), False, True),
        ([{"element_in": 1}], _entry_history(), False, True),
        ([], requests.Timeout("stalled"), False, False),
        ([], {"chips": "invalid", "current": []}, False, False),
        ([], _entry_history(), True, True),
    ],
)
def test_fpl_team_degrades_without_supplementary_data(
    client: TestClient,
    transfers: object,
    history: object,
    has_prices: bool,
    has_history: bool,
) -> None:
    _serve_squad(
        {4: {"picks": _finalised_picks(), "entry_history": {"bank": 15}}},
        transfers=transfers,
        history=history,
    )

    response = client.get("/fpl-team/123")

    assert response.status_code == 200
    body = response.json()
    assert len(body["picks"]) == 15
    assert body["bank"] == 1.5
    assert (body["picks"][0]["selling_price"] is not None) is has_prices
    for field in ("chips_used", "chips_remaining", "free_transfers"):
        assert (body[field] is not None) is has_history


def test_fpl_team_reconciles_stale_history_on_free_hit(client: TestClient) -> None:
    # GW4 picks show a Free Hit, but /history/ lags and omits the GW4 chip.
    _serve_squad(
        {
            3: {"picks": _finalised_picks(), "entry_history": {"bank": 7}},
            4: {
                "active_chip": "freehit",
                "picks": _finalised_picks(),
                "entry_history": {"bank": 31},
            },
        },
        # A GW4 Free Hit buy at 5.4m would raise selling price to 5.4m if leaked.
        transfers=[_bought(1, 4, 54)],
        history=_entry_history(gws=4, chips=[]),
    )

    body = client.get("/fpl-team/123").json()

    by_element = {pick["element"]: pick for pick in body["permanent_picks"]}
    # Player 1 stays priced as a GW1 original (5.0m -> 5.2m), not 5.4m.
    assert by_element[1]["purchase_price"] == 5.0
    assert by_element[1]["selling_price"] == 5.2
    assert body["chips_used"] is None
    assert body["chips_remaining"] is None
    assert body["free_transfers"] is None


@pytest.mark.parametrize(
    ("active_chip", "history_chips"),
    [
        ("wildcard", []),
        ("freehit", [("wildcard", 4)]),
        ("3xc", [("bboost", 4)]),
        (None, [("wildcard", 4)]),
        (None, [("freehit", 4)]),
    ],
)
def test_fpl_team_degrades_when_active_chip_contradicts_history(
    client: TestClient,
    active_chip: str | None,
    history_chips: list[tuple[str, int]],
) -> None:
    _serve_squad(
        {4: {"active_chip": active_chip, "picks": _finalised_picks()}},
        transfers=[_bought(1, 4, 54)],
        history=_entry_history(gws=4, chips=history_chips),
    )

    body = client.get("/fpl-team/123").json()

    assert body["chips_used"] is None
    assert body["chips_remaining"] is None
    assert body["free_transfers"] is None
    if active_chip is None and ("freehit", 4) in history_chips:
        assert all(pick["selling_price"] is None for pick in body["picks"])


def test_fpl_team_plans_past_an_unpublished_gameweek(client: TestClient) -> None:
    # GW5 has locked, but FPL has only published GW4 picks.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(5, "2026-07-31T10:00:00Z", current=True),
            _event(6, "2026-08-07T10:00:00Z", next_=True),
        ]
    )

    # When /history/ already records GW5, do not resurrect a GW5 Wildcard.
    _serve_squad(
        {4: {"picks": _finalised_picks()}},
        transfers=[],
        history=_entry_history(gws=5, chips=[("wildcard", 5)]),
    )
    body = client.get("/fpl-team/123").json()
    assert body["as_of_gw"] == 4
    assert body["free_transfers"] is None
    assert body["chips_used"] == []
    assert [chip["name"] for chip in body["chips_remaining"]] == [
        "freehit",
        "bboost",
        "3xc",
    ]

    # An explicit historical request stays scoped to GW4 and plans for GW5.
    historical = client.get("/fpl-team/123", params={"event": 4}).json()
    assert historical["free_transfers"] == 4
    assert historical["chips_used"] == []
    assert [chip["name"] for chip in historical["chips_remaining"]] == [
        "wildcard",
        "freehit",
        "bboost",
        "3xc",
    ]

    # When /history/ does not yet cover locked GW5, availability is unknown.
    _serve_squad(
        {4: {"picks": _finalised_picks()}},
        transfers=[],
        history=_entry_history(gws=4),
    )
    stale = client.get("/fpl-team/123").json()
    assert stale["as_of_gw"] == 4
    assert stale["free_transfers"] is None
    assert stale["chips_remaining"] is None


def test_fpl_team_has_nothing_left_to_plan_after_gw38(client: TestClient) -> None:
    _serve_squad(
        {38: {"picks": _finalised_picks()}}, transfers=[], history=_entry_history(38)
    )

    body = client.get("/fpl-team/123", params={"event": 38}).json()

    assert body["free_transfers"] is None
    assert body["chips_remaining"] == []


def test_fpl_team_defers_consecutive_free_hit_across_gw19_reset(
    client: TestClient,
) -> None:
    # Live GW19 Free Hit: planning for GW20 defers the second-half Free Hit to GW21.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(19, "2026-07-31T10:00:00Z", current=True),
            _event(20, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    _serve_squad(
        {
            18: {"picks": _finalised_picks(), "entry_history": {"bank": 5}},
            19: {
                "active_chip": "freehit",
                "picks": _finalised_picks(),
                "entry_history": {"bank": 10},
            },
        },
        transfers=[],
        history=_entry_history(gws=19, chips=[("freehit", 19)]),
    )

    gw20_plan = client.get("/fpl-team/123").json()
    assert gw20_plan["as_of_gw"] == 19
    assert gw20_plan["chips_remaining"] == [
        {
            "name": "wildcard",
            "label": "Wildcard",
            "expires_gw": None,
            "available_from_gw": None,
        },
        {
            "name": "freehit",
            "label": "Free Hit",
            "expires_gw": None,
            "available_from_gw": 21,
        },
        {
            "name": "bboost",
            "label": "Bench Boost",
            "expires_gw": None,
            "available_from_gw": None,
        },
        {
            "name": "3xc",
            "label": "Triple Captain",
            "expires_gw": None,
            "available_from_gw": None,
        },
    ]

    # Explicit ?event=19 request also plans for GW20 with Free Hit deferred to GW21.
    explicit_gw19 = client.get("/fpl-team/123", params={"event": 19}).json()
    assert explicit_gw19["chips_remaining"] == gw20_plan["chips_remaining"]

    # Once GW20 is active (planning for GW21), the cooldown clears.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(20, "2026-07-31T10:00:00Z", current=True),
            _event(21, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    _serve_squad(
        {20: {"picks": _finalised_picks(), "entry_history": {"bank": 5}}},
        transfers=[],
        history=_entry_history(gws=20, chips=[("freehit", 19)]),
    )
    gw21_plan = client.get("/fpl-team/123").json()
    assert gw21_plan["as_of_gw"] == 20
    free_hit = next(
        chip for chip in gw21_plan["chips_remaining"] if chip["name"] == "freehit"
    )
    assert free_hit == {
        "name": "freehit",
        "label": "Free Hit",
        "expires_gw": None,
        "available_from_gw": None,
    }


def test_fpl_team_defers_free_hit_on_archived_picks_fallback_at_gw19(
    client: TestClient,
) -> None:
    # GW19 is locked (planning for GW20), but FPL only serves archived GW18 picks.
    api.app.dependency_overrides[api.get_history] = lambda: pl.DataFrame(
        [_game(1, r) for r in range(1, 19)],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(19, "2026-07-31T10:00:00Z", current=True),
            _event(20, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    _serve_squad(
        {18: {"picks": _finalised_picks()}},
        transfers=[],
        history=_entry_history(gws=19, chips=[("freehit", 19)]),
    )

    body = client.get("/fpl-team/123").json()
    assert body["as_of_gw"] == 18
    assert body["free_transfers"] is None
    free_hit = next(
        chip for chip in body["chips_remaining"] if chip["name"] == "freehit"
    )
    assert free_hit["available_from_gw"] == 21


def test_fpl_team_excludes_free_hit_in_gw38_after_gw37_free_hit(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(37, "2026-07-31T10:00:00Z", current=True),
            _event(38, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    _serve_squad(
        {
            36: {"picks": _finalised_picks()},
            37: {"active_chip": "freehit", "picks": _finalised_picks()},
        },
        transfers=[],
        history=_entry_history(gws=37, chips=[("freehit", 37)]),
    )

    body = client.get("/fpl-team/123").json()
    assert body["as_of_gw"] == 37
    assert [chip["name"] for chip in body["chips_remaining"]] == [
        "wildcard",
        "bboost",
        "3xc",
    ]
    assert all(chip["available_from_gw"] is None for chip in body["chips_remaining"])


@pytest.fixture
def current_context_client(client: TestClient) -> TestClient:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 99],
            "web_name": ["Transferred", "New Signing"],
            "element_type": [3, 4],
            "team": [20, 20],
            "now_cost": [75, 60],
            "selected_by_percent": ["12.5", "1.0"],
        }
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20, 30], "name": ["T", "New Club", "Opponent"]}
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "event": [5, 5, 5],
            "kickoff_time": [
                "2026-09-12T12:00:00Z",
                "2026-09-12T14:00:00Z",
                "2026-09-15T19:00:00Z",
            ],
            "finished": [True, False, False],
            "started": [True, True, None],
            "team_h": [10, 20, 30],
            "team_a": [20, 30, 20],
            "team_h_difficulty": [2, 2, 3],
            "team_a_difficulty": [5, 4, 4],
        }
    )
    return client


def test_current_context_uses_snapshot_club_and_includes_new_signings(
    current_context_client: TestClient,
) -> None:
    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    rows = response.json()
    assert [row["element"] for row in rows] == [1, 99]
    assert rows[0] == {
        "element": 1,
        "web_name": "Transferred",
        "position": "MID",
        "team_name": "New Club",
        "price": 7.5,
        "current_ownership": 12.5,
        "upcoming_fixtures": 1,
        "avg_fdr": 4.0,
        "next_fixture_gw": 5,
        "next_opponent_name": "Opponent",
        "next_was_home": False,
        "next_fdr": 4,
        "next_fixtures": [
            {
                "gw": 5,
                "opponent_name": "Opponent",
                "opponent_short_name": "OPP",
                "was_home": False,
                "fdr": 4,
            }
        ],
        "status": None,
        "chance_of_playing_next_round": None,
        "news": None,
        "yellow_cards": None,
        "club_matches_played": 1,
        "penalties_order": None,
        "corners_order": None,
        "direct_freekicks_order": None,
        "scheduled_fixture_gws": [5],
    }
    assert rows[1]["next_opponent_name"] == "Opponent"


def test_current_context_does_not_depend_on_history_or_entry_fetching(
    current_context_client: TestClient,
) -> None:
    def forbidden_dependency() -> None:
        pytest.fail("Current context must only read archived snapshots")

    api.app.dependency_overrides[api.get_history] = forbidden_dependency
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = forbidden_dependency

    latest = current_context_client.get("/players/current-context")
    historical = current_context_client.get(
        "/players/current-context", params={"as_of_gw": 1}
    )
    assert latest.status_code == historical.status_code == 200
    assert latest.json() == historical.json()


def test_current_context_preserves_historical_form_fdr(
    current_context_client: TestClient,
) -> None:
    response = current_context_client.get("/players/form", params={"as_of_gw": 2})

    assert response.status_code == 200
    row = next(row for row in response.json() if row["element"] == 1)
    assert row["team_name"] == "T"
    assert row["next_opponent_name"] == "New Club"
    assert row["next_fdr"] == 2
    assert row["price"] == 5.0


@pytest.mark.parametrize("preseason", [False, True])
def test_current_context_handles_preseason_and_completed_season(
    current_context_client: TestClient, preseason: bool
) -> None:
    api.app.dependency_overrides[api.get_history] = pl.DataFrame
    feed = api.app.dependency_overrides[api.get_fixtures_data]()
    feed = feed.with_columns(
        pl.lit(1 if preseason else 38).alias("event"),
        pl.lit(not preseason).alias("finished"),
        pl.lit(not preseason).alias("started"),
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: feed

    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    row = response.json()[0]
    assert row["team_name"] == "New Club"
    assert row["next_fixture_gw"] == (1 if preseason else None)
    assert row["next_opponent_name"] == ("T" if preseason else None)
    if not preseason:
        assert row["next_fdr"] is None
        assert row["avg_fdr"] is None


def test_current_context_handles_empty_snapshots(client: TestClient) -> None:
    response = client.get("/players/current-context")

    assert response.status_code == 200
    assert response.json() == []


def test_current_context_handles_missing_fixtures(
    current_context_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_fixtures_data] = pl.DataFrame

    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    assert len(response.json()) == 2
    assert response.json()[0]["next_opponent_name"] is None


@pytest.mark.parametrize("teams", [pl.DataFrame(), _empty_teams()])
def test_current_context_preserves_players_without_team_metadata(
    current_context_client: TestClient, teams: pl.DataFrame
) -> None:
    api.app.dependency_overrides[api.get_teams] = lambda: teams

    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    rows = response.json()
    assert [row["element"] for row in rows] == [1, 99]
    assert rows[0]["web_name"] == "Transferred"
    assert rows[0]["price"] == 7.5
    assert rows[0]["team_name"] is None
    assert rows[0]["next_opponent_name"] is None
    assert rows[0]["next_fixture_gw"] == 5
    assert rows[0]["next_was_home"] is False


@pytest.mark.parametrize("missing_columns", [False, True])
def test_current_context_preserves_players_with_unknown_metadata(
    current_context_client: TestClient, missing_columns: bool
) -> None:
    players = pl.DataFrame(
        {
            "id": [1],
            "web_name": [None],
            "element_type": [None],
            "team": [None],
            "now_cost": [None],
            "selected_by_percent": [None],
        }
    )
    if missing_columns:
        players = players.select("id")
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: players

    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    row = response.json()[0]
    assert row["element"] == 1
    assert row["next_fixtures"] == []
    assert all(
        value is None
        for key, value in row.items()
        if key not in {"element", "next_fixtures"}
    )


def test_current_context_anchors_window_to_actionable_gw_during_live_round(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "web_name": ["Saka", "Haaland"],
            "element_type": [3, 4],
            "team": [10, 30],
            "now_cost": [100, 150],
            "selected_by_percent": ["35.0", "65.0"],
        }
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [10, 20, 30, 40],
            "name": ["Arsenal", "Chelsea", "Man City", "Everton"],
            "short_name": ["ARS", "CHE", "MCI", "EVE"],
        }
    )
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [5, 6],
            "deadline_time": [
                "2026-09-19T10:00:00Z",
                "2026-09-26T10:00:00Z",
            ],
            "is_current": [True, False],
            "is_next": [False, True],
            "finished": [False, False],
        }
    )
    fixture_rows = [
        # GW5 started for Arsenal/Chelsea; unstarted for Man City/Everton.
        {
            "id": 1,
            "event": 5,
            "kickoff_time": "2026-09-19T12:30:00Z",
            "finished": False,
            "started": True,
            "team_h": 10,
            "team_a": 20,
            "team_h_difficulty": 4,
            "team_a_difficulty": 4,
        },
        {
            "id": 2,
            "event": 5,
            "kickoff_time": "2026-09-20T16:30:00Z",
            "finished": False,
            "started": False,
            "team_h": 30,
            "team_a": 40,
            "team_h_difficulty": 5,
            "team_a_difficulty": 5,
        },
        *[
            {
                "id": 10 + gw,
                "event": gw,
                "kickoff_time": f"2026-10-{gw:02d}T14:00:00Z",
                "finished": False,
                "started": None,
                "team_h": 10,
                "team_a": 30,
                "team_h_difficulty": 2,
                "team_a_difficulty": 2,
            }
            for gw in range(6, 11)
        ],
    ]
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        fixture_rows
    )

    response = client.get("/players/current-context")

    assert response.status_code == 200
    by_name = {row["web_name"]: row for row in response.json()}

    # Both players share the 5-GW actionable window GW6..GW10 and avg_fdr 2.0.
    assert by_name["Saka"]["upcoming_fixtures"] == 5
    assert by_name["Saka"]["avg_fdr"] == pytest.approx(2.0)
    assert [f["gw"] for f in by_name["Saka"]["next_fixtures"]] == [6, 7, 8, 9, 10]
    assert by_name["Haaland"]["upcoming_fixtures"] == 5
    assert by_name["Haaland"]["avg_fdr"] == pytest.approx(2.0)
    assert [f["gw"] for f in by_name["Haaland"]["next_fixtures"]] == [6, 7, 8, 9, 10]

    # Haaland's unstarted GW5 match is locked, so both players start at GW6.
    assert by_name["Saka"]["next_fixture_gw"] == 6
    assert by_name["Saka"]["next_fdr"] == 2
    assert by_name["Saka"]["scheduled_fixture_gws"] == [6, 7, 8, 9, 10]
    assert by_name["Haaland"]["next_fixture_gw"] == 6
    assert by_name["Haaland"]["next_opponent_name"] == "Arsenal"
    assert by_name["Haaland"]["next_fdr"] == 2
    assert by_name["Haaland"]["scheduled_fixture_gws"] == [6, 7, 8, 9, 10]


def test_current_context_marks_scheduled_fixture_gws_even_with_null_fdr(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [10, 20, 30],
            "name": ["Arsenal", "Chelsea", "Man City"],
            "short_name": ["ARS", "CHE", "MCI"],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "web_name": ["Haaland", "Saka"],
            "element_type": [4, 3],
            "team": [30, 10],
            "now_cost": [150, 100],
            "selected_by_percent": [60.0, 40.0],
        }
    )
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [5, 6],
            "deadline_time": ["2026-09-19T10:00:00Z", "2026-09-26T10:00:00Z"],
            "is_next": [False, True],
        }
    )
    # Man City has an unplayed GW5 match, consecutive GW6 and GW7 matches
    # with null FDR (dropped from next_fixtures), and a complete GW8 match.
    # Arsenal blanks in GW6 and GW7 and plays GW8.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        [
            {
                "id": 1,
                "event": 5,
                "kickoff_time": "2026-09-20T16:30:00Z",
                "finished": False,
                "started": False,
                "team_h": 30,
                "team_a": 20,
                "team_h_difficulty": 4,
                "team_a_difficulty": 4,
            },
            {
                "id": 2,
                "event": 6,
                "kickoff_time": "2026-09-27T14:00:00Z",
                "finished": False,
                "started": None,
                "team_h": 30,
                "team_a": 20,
                "team_h_difficulty": None,
                "team_a_difficulty": None,
            },
            {
                "id": 3,
                "event": 7,
                "kickoff_time": "2026-10-04T14:00:00Z",
                "finished": False,
                "started": None,
                "team_h": 30,
                "team_a": 20,
                "team_h_difficulty": None,
                "team_a_difficulty": None,
            },
            {
                "id": 4,
                "event": 8,
                "kickoff_time": "2026-10-11T14:00:00Z",
                "finished": False,
                "started": None,
                "team_h": 30,
                "team_a": 10,
                "team_h_difficulty": 3,
                "team_a_difficulty": 4,
            },
        ]
    )

    response = client.get("/players/current-context")
    assert response.status_code == 200
    by_name = {row["web_name"]: row for row in response.json()}

    assert by_name["Haaland"]["next_fixture_gw"] == 6
    assert [f["gw"] for f in by_name["Haaland"]["next_fixtures"]] == [8]
    assert by_name["Haaland"]["scheduled_fixture_gws"] == [6, 7, 8]
    assert by_name["Saka"]["next_fixture_gw"] == 8
    assert [f["gw"] for f in by_name["Saka"]["next_fixtures"]] == [8]
    assert by_name["Saka"]["scheduled_fixture_gws"] == [8]


def test_current_context_matches_frontend_double_gameweek_fixture(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [10, 20, 30],
            "name": ["Arsenal", "Chelsea", "Man City"],
            "short_name": ["ARS", "CHE", "MCI"],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3, 4],
            "web_name": ["Haaland", "Palmer", "Saka", "Foden"],
            "element_type": [4, 3, 3, 3],
            "team": [30, 20, 10, 30],
            "status": ["a"] * 4,
        }
    )
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {"id": [6], "deadline_time": ["2026-09-26T10:00:00Z"], "is_next": [True]}
    )
    # Man City double in GW6, but the second match has no FDR yet.
    match = {"event": 6, "finished": False, "started": None, "team_h": 30}
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        [
            {
                **match,
                "id": 1,
                "kickoff_time": "2026-09-26T14:00:00Z",
                "team_a": 20,
                "team_h_difficulty": 2,
                "team_a_difficulty": 5,
            },
            {
                **match,
                "id": 2,
                "kickoff_time": "2026-09-29T19:00:00Z",
                "team_a": 10,
                "team_h_difficulty": None,
                "team_a_difficulty": None,
            },
        ]
    )

    rows = client.get("/players/current-context").json()

    assert [len(row["next_fixtures"]) for row in rows] == [1, 1, 0, 1]
    assert [row["scheduled_fixture_gws"] for row in rows] == [[6, 6], [6], [6], [6, 6]]
    # SquadInspection.test.tsx renders this file, so the two tests together
    # cover the path from the fixtures feed to the scaled projections.
    assert rows == json.loads(DGW_CONTEXT_FIXTURE.read_text())


def test_current_context_does_not_leak_disk_events_when_fixtures_overridden(
    current_context_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Remove the get_events override and fail the live fetch so FastAPI reads
    # disk events.parquet (whose is_next GW differs from synthetic GW5).
    api.app.dependency_overrides.pop(api.get_events, None)

    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)

    response = current_context_client.get("/players/current-context")

    assert response.status_code == 200
    row = response.json()[0]
    assert row["upcoming_fixtures"] == 1
    assert row["next_fixture_gw"] == 5
    assert [f["gw"] for f in row["next_fixtures"]] == [5]


def test_root_handles_null_is_next_and_selects_consistent_earliest_deadline(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [6],
            "deadline_time": ["2026-09-26T10:00:00Z"],
            "is_next": [None],
        }
    )
    # A payload without a usable flag falls back to the next open deadline.
    null_resp = client.get("/")
    assert null_resp.status_code == 200
    assert null_resp.json()["next_gw"] == 6
    assert null_resp.json()["next_deadline"] == "2026-09-26T10:00:00Z"

    # Multiple flagged rows in descending order select the same earliest GW
    # for both next_gw and next_deadline.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [7, 6],
            "deadline_time": [
                "2026-10-03T10:00:00Z",
                "2026-09-26T10:00:00Z",
            ],
            "is_next": [True, True],
        }
    )
    multi_resp = client.get("/")
    assert multi_resp.status_code == 200
    assert multi_resp.json()["next_gw"] == 6
    assert multi_resp.json()["next_deadline"] == "2026-09-26T10:00:00Z"

    # When earliest flagged GW has a null deadline, keep next_deadline null
    # rather than pulling GW7's deadline alongside next_gw = 6.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [6, 7],
            "deadline_time": [None, "2026-10-03T10:00:00Z"],
            "is_next": [True, True],
        }
    )
    null_deadline_resp = client.get("/")
    assert null_deadline_resp.status_code == 200
    assert null_deadline_resp.json()["next_gw"] == 6
    assert null_deadline_resp.json()["next_deadline"] is None

    # String-valued is_next degrades to null metadata rather than HTTP 500.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        {
            "id": [6],
            "deadline_time": ["2026-09-26T10:00:00Z"],
            "is_next": ["true"],
        }
    )
    str_flag_resp = client.get("/")
    assert str_flag_resp.status_code == 200
    assert str_flag_resp.json()["next_gw"] is None
    assert str_flag_resp.json()["next_deadline"] is None


def test_root_follows_live_events_and_keeps_latest_gw_archived(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    api.app.dependency_overrides.pop(api.get_events)
    api.app.dependency_overrides.pop(api.get_players_snapshot)
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    disk = pl.DataFrame([_event(5, "2026-09-19T10:00:00Z", next_=True)])
    monkeypatch.setattr(api, "_load_events", lambda: disk)
    calls = 0

    def bootstrap() -> dict:
        nonlocal calls
        calls += 1
        return _live_bootstrap(
            [
                _event(5, "2026-09-19T10:00:00Z", current=True),
                _event(6, "2026-09-26T10:00:00Z", next_=True),
                _event(7, "2026-10-03T10:00:00Z"),
            ]
        )

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: bootstrap
    _set_clock(datetime(2026, 9, 19, 12, tzinfo=UTC))

    body = client.get("/").json()
    assert body["latest_gw"] == 4
    assert body["next_gw"] == 6
    assert body["next_deadline"] == "2026-09-26T10:00:00Z"

    # A cached payload still advances once its own deadline passes.
    _set_clock(datetime(2026, 9, 26, 10, tzinfo=UTC))
    assert client.get("/").json()["next_gw"] == 7

    # Players share the same cached bootstrap fetch as events.
    assert client.get("/players/current-context").json()[0]["price"] == 10.0
    assert calls == 1


@pytest.mark.parametrize(
    ("events", "expected_price"),
    [
        # Events that cannot identify the season reject the whole payload.
        (None, 9.0),
        ([], 9.0),
        ("invalid", 9.0),
        (["invalid"], 9.0),
        ([{"id": None, "is_next": True}], 9.0),
        ([_event(9, "2025-10-18T10:00:00Z", next_=True)], 9.0),
        # Unusable gameweek metadata from the right season keeps live players.
        ([_event(9, "2026-10-17T10:00:00Z")], 10.0),
        ([{**_event(9, "2026-10-17T10:00:00Z", next_=True), "id": None}], 10.0),
    ],
)
def test_root_falls_back_to_time_aware_disk_events(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    events: object,
    expected_price: float,
) -> None:
    api.app.dependency_overrides.pop(api.get_events)
    api.app.dependency_overrides.pop(api.get_players_snapshot)
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    disk_players = pl.DataFrame(
        {
            "id": [1],
            "web_name": ["Saka"],
            "element_type": [3],
            "team": [10],
            "now_cost": [90],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_players)
    disk = pl.DataFrame(
        [
            _event(4, "2026-09-12T10:00:00Z", current=True),
            _event(5, "2026-09-19T10:00:00Z", next_=True),
            _event(6, "2026-09-26T10:00:00Z"),
        ]
    )
    monkeypatch.setattr(api, "_load_events", lambda: disk)
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: _live_bootstrap(events)
    )

    _set_clock(datetime(2026, 9, 19, 9, 59, tzinfo=UTC))
    assert client.get("/").json()["next_gw"] == 5

    # The stale disk is_next flag must not recommend the locked GW5.
    _set_clock(datetime(2026, 9, 19, 10, tzinfo=UTC))
    body = client.get("/").json()
    assert body["next_gw"] == 6
    assert body["next_deadline"] == "2026-09-26T10:00:00Z"

    row = client.get("/players/current-context").json()[0]
    assert row["price"] == expected_price


def test_current_context_skips_locked_fixtures_from_stale_metadata(
    current_context_client: TestClient,
) -> None:
    # Disk flags GW5 as next with an unstarted match, but its deadline passed.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(5, "2026-09-12T10:00:00Z", next_=True),
            _event(6, "2026-09-19T10:00:00Z"),
        ]
    )
    feed = api.app.dependency_overrides[api.get_fixtures_data]()
    gw6 = feed.tail(1).with_columns(
        pl.lit(4, dtype=pl.Int64).alias("id"),
        pl.lit(6, dtype=pl.Int64).alias("event"),
        pl.lit("2026-09-19T14:00:00Z").alias("kickoff_time"),
        pl.lit(2, dtype=pl.Int64).alias("team_a_difficulty"),
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.concat([feed, gw6])
    _set_clock(datetime(2026, 9, 13, tzinfo=UTC))

    row = current_context_client.get("/players/current-context").json()[0]

    assert row["next_fixture_gw"] == 6
    assert row["next_fdr"] == 2
    assert row["scheduled_fixture_gws"] == [6]
    assert [f["gw"] for f in row["next_fixtures"]] == [6]


@pytest.mark.parametrize("flag", ["is_next", "is_current"])
def test_current_context_has_no_fixtures_after_final_deadline(
    current_context_client: TestClient, flag: str
) -> None:
    # FPL keeps GW38 flagged as next until it processes the deadline.
    events = pl.DataFrame(
        [
            _event(37, "2027-05-23T12:30:00Z", current=flag == "is_next"),
            _event(
                38,
                "2027-05-30T13:30:00Z",
                current=flag == "is_current",
                next_=flag == "is_next",
            ),
        ]
    )
    api.app.dependency_overrides[api.get_events] = lambda: events
    feed = api.app.dependency_overrides[api.get_fixtures_data]().with_columns(
        pl.lit(38, dtype=pl.Int64).alias("event"),
        pl.lit("2027-05-30T15:00:00Z").alias("kickoff_time"),
        pl.lit(False).alias("finished"),
        pl.lit(False).alias("started"),
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: feed

    if flag == "is_next":
        _set_clock(datetime(2027, 5, 30, 13, 29, tzinfo=UTC))
        row = current_context_client.get("/players/current-context").json()[0]
        assert row["next_fixture_gw"] == 38

    # The final deadline has passed, but GW38 has not kicked off.
    _set_clock(datetime(2027, 5, 30, 13, 30, tzinfo=UTC))
    meta = current_context_client.get("/").json()
    assert meta["next_gw"] is None
    assert meta["next_deadline"] is None
    rows = current_context_client.get("/players/current-context").json()
    assert rows
    for row in rows:
        assert row["next_fixtures"] == []
        assert row["next_fixture_gw"] is None
        assert row["next_opponent_name"] is None
        assert row["next_fdr"] is None
        assert row["avg_fdr"] is None


def test_form_endpoint_ranks_every_player_by_projection(client: TestClient) -> None:
    body = client.get("/players/form", params={"window": 2}).json()
    names = [row["web_name"] for row in body]
    # The declining player is kept, because the delta filter is opt-in.
    assert "P2" in names
    assert next(row for row in body if row["web_name"] == "P2")["delta_xgi90"] < 0
    # Ranked by projected xGI, which P1's higher season rate leads.
    assert body[0]["web_name"] == "P1"
    assert body[0]["projected_xgi"] == pytest.approx(
        body[0]["est_xgi90"] * body[0]["projected_minutes"] / 90
    )


def test_form_endpoint_reports_actual_versus_expected_stats(
    client: TestClient,
) -> None:
    records = [
        _game(1, 1, xg=0.4, xa=0.1, goals=1),
        _game(1, 2, xg=1.1, xa=0.2, goals=2, assists=1),
        _game(1, 3, xg=0.5, xa=0.3),
        # GW4 stays hidden behind as_of_gw=3.
        _game(1, 4, xg=1.5, xa=0.4, goals=3, assists=2),
    ]
    history = pl.DataFrame(records).with_columns(
        pl.lit("2025-26").alias("season"),
        pl.lit(500).alias("code"),
    )
    api.app.dependency_overrides[api.get_history] = lambda: history
    row = client.get("/players/form", params={"as_of_gw": 3, "window": 2}).json()[0]
    # Window = GW2-3: 2 goals from 1.6 xG, 1 assist from 0.5 xA across 180 mins.
    assert row["window_goals"] == 2
    assert row["window_assists"] == 1
    assert row["window_goals_minus_xg"] == pytest.approx(0.4)
    assert row["window_assists_minus_xa"] == pytest.approx(0.5)
    assert row["window_goals90"] == pytest.approx(1.0)
    assert row["window_assists90"] == pytest.approx(0.5)
    assert row["window_goals_minus_xg90"] == pytest.approx(0.2)
    assert row["window_assists_minus_xa90"] == pytest.approx(0.25)
    # Season to date = GW1-3: 3 goals from 2.0 xG, 1 assist from 0.6 xA across 270 mins.
    assert row["season_goals"] == 3
    assert row["season_assists"] == 1
    assert row["season_goals_minus_xg"] == pytest.approx(1.0)
    assert row["season_assists_minus_xa"] == pytest.approx(0.4)
    assert row["season_goals90"] == pytest.approx(1.0)
    assert row["season_assists90"] == pytest.approx(1 / 3)
    assert row["season_goals_minus_xg90"] == pytest.approx(1 / 3)
    assert row["season_assists_minus_xa90"] == pytest.approx(0.4 / 3)


def test_form_endpoint_filters_by_delta_when_asked(client: TestClient) -> None:
    body = client.get("/players/form", params={"window": 2, "min_delta": 0}).json()
    names = [row["web_name"] for row in body]
    assert "P1" in names
    assert "P2" not in names


def test_form_endpoint_shrinks_towards_the_previous_season(client: TestClient) -> None:
    def seasons() -> pl.DataFrame:
        previous = _with_season(_history(), "2024-25").with_columns(
            pl.col("expected_goal_involvements") * 0,
            pl.col("round") + 10,
            pl.col("element").alias("code"),
        )
        live = _with_season(_history(), "2025-26").with_columns(
            pl.col("element").alias("code")
        )
        return pl.concat([previous] * 3 + [live])

    api.app.dependency_overrides[api.get_history] = lambda: seasons().filter(
        pl.col("season") == "2025-26"
    )
    api.app.dependency_overrides[api.get_all_seasons] = seasons

    body = client.get("/players/form", params={"window": 2}).json()
    p1 = next(row for row in body if row["web_name"] == "P1")

    # Three copies of a zero-xGI season give P1 1,080 prior minutes.
    assert p1["est_xgi90"] == pytest.approx(1.0 / (360 + 900) * 90)
    assert p1["est_xgi90"] < p1["season_xgi90"]


def test_form_validation_scores_an_archived_season(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Eight gameweeks, so outfield players reach 450 season minutes by GW5.
    eight_gameweeks = pl.concat(
        [_history(), _history().with_columns(pl.col("round") + 4)]
    ).with_columns(pl.col("element").alias("code"))
    # Last season had no xGI, so its prior is recognisable as all zeros.
    previous = _with_season(eight_gameweeks, "2024-25").with_columns(
        pl.col("expected_goal_involvements") * 0
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_all_seasons] = lambda: pl.concat(
        [previous] * 3 + [_with_season(eight_gameweeks, "2025-26")]
    )
    priors = []
    backtest = form.backtest_form_signals

    def record_prior(
        history: pl.DataFrame, prior: pl.DataFrame | None = None, *args: int
    ) -> pl.DataFrame:
        priors.append(prior)
        return backtest(history, prior, *args)

    monkeypatch.setattr(form, "backtest_form_signals", record_prior)

    body = client.get(
        "/players/form-validation",
        params={"season": "2025-26", "window": 1, "horizon": 1},
    ).json()

    assert (body["window"], body["horizon"], body["top_k"]) == (1, 1, 20)
    # As-of GW5-7 each score the three outfield players, not the keeper.
    assert (body["n_gameweeks"], body["n_predictions"]) == (3, 9)
    assert [row["signal"] for row in body["signals"]][0] == "projected_xgi"
    assert [row["forecast"] for row in body["minutes_forecast"]] == [
        "season_mpg",
        "projected_minutes",
        "window_mpg",
    ]
    # The prior is the season before the archived one, not before the live one.
    prior = priors[0]
    assert prior is not None
    assert prior["prior_xgi90"].max() == 0


def test_form_endpoint_filters_by_position(client: TestClient) -> None:
    body = client.get("/players/form", params={"window": 2, "position": "MID"}).json()
    assert {row["position"] for row in body} == {"MID"}


def test_form_endpoint_validates_window(client: TestClient) -> None:
    assert client.get("/players/form", params={"window": 0}).status_code == 422


@pytest.mark.parametrize(
    "path",
    [
        "/players/form",
        "/players/defcon",
        "/players/defcon-probability",
        "/clubs/form",
    ],
)
def test_analytical_endpoints_reject_future_gameweeks(
    client: TestClient, path: str
) -> None:
    response = client.get(path, params={"as_of_gw": 5})

    assert response.status_code == 422
    assert response.json()["detail"] == (
        "as_of_gw 5 is beyond the latest available gameweek (4)."
    )


def test_form_includes_point_in_time_value_efficiency(client: TestClient) -> None:
    body = client.get("/players/form", params={"window": 2}).json()
    p1 = next(row for row in body if row["web_name"] == "P1")
    # Price is the window's closing value (50 -> 5.0m), so the ratio is exact.
    assert p1["price"] == pytest.approx(5.0)
    assert p1["window_xgi90_per_million"] == pytest.approx(p1["window_xgi90"] / 5.0)
    assert p1["season_points_per_million"] is not None


def test_form_attaches_upcoming_fixture_difficulty(client: TestClient) -> None:
    # Team 1 maps to the players' team name "T"; two upcoming fixtures past GW4.
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [1, 9], "name": ["T", "Opp"]}
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "event": [5, 6],
            "team_h": [1, 9],
            "team_a": [9, 1],
            "team_h_difficulty": [2, 5],
            "team_a_difficulty": [5, 3],
        }
    )

    body = client.get("/players/form", params={"window": 2}).json()
    p1 = next(row for row in body if row["web_name"] == "P1")
    # Home difficulty 2 (GW5) and away difficulty 3 (GW6) average to 2.5.
    assert p1["upcoming_fixtures"] == 2
    assert p1["avg_fdr"] == pytest.approx(2.5)
    assert p1["next_fixture_gw"] == 5
    assert p1["next_opponent_name"] == "Opp"
    assert p1["next_was_home"] is True
    assert p1["next_fdr"] == 2


def test_ownership_is_always_current_regardless_of_gameweek(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [1], "selected_by_percent": ["15.5"]}
    )

    # The latest view and a historical view both show the same current snapshot.
    latest = client.get("/players/form", params={"window": 2}).json()
    p1 = next(row for row in latest if row["web_name"] == "P1")
    assert p1["current_ownership"] == pytest.approx(15.5)

    historical = client.get("/players/form", params={"window": 2, "as_of_gw": 2}).json()
    p1_past = next(row for row in historical if row["web_name"] == "P1")
    assert p1_past["current_ownership"] == pytest.approx(15.5)


def test_defcon_endpoint_ranks_eligible_and_excludes_keepers(
    client: TestClient,
) -> None:
    body = client.get("/players/defcon", params={"min_hit_rate": 0.5}).json()
    assert len(body) == 1
    row = body[0]
    assert row["web_name"] == "P3"
    assert row["window_defcon_hit_rate"] == pytest.approx(0.75)

    # Keepers are ineligible and never appear, even with no hit-rate floor.
    everyone = client.get("/players/defcon").json()
    assert "P4" not in [r["web_name"] for r in everyone]


def test_defcon_probability_endpoint_ranks_and_excludes_keepers(
    client: TestClient,
) -> None:
    body = client.get("/players/defcon-probability").json()
    names = [row["web_name"] for row in body]
    assert "P4" not in names  # keepers are ineligible
    # P3 hits most often, so leads the probability ranking.
    assert body[0]["web_name"] == "P3"
    assert body[0]["raw_rate"] == pytest.approx(0.75)
    assert 0.0 <= body[0]["prob"] <= 1.0
    # The calibrated count model has no posterior spread to report.
    assert "prob_std" not in body[0]

    # Everyone has four games, so a higher floor returns nothing.
    too_few = client.get("/players/defcon-probability", params={"min_games": 5})
    assert too_few.json() == []


def test_defcon_probability_carries_fixture_and_overlay_context(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [1, 9], "name": ["T", "Opp"]}
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "event": [5, 6],
            "team_h": [1, 9],
            "team_a": [9, 1],
            "team_h_difficulty": [2, 4],
            "team_a_difficulty": [4, 3],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [3], "selected_by_percent": ["12.0"]}
    )

    body = client.get("/players/defcon-probability").json()
    p3 = next(row for row in body if row["web_name"] == "P3")
    # Team T plays GW5 (home, 2) and GW6 (away, 3) -> two fixtures averaging 2.5.
    assert p3["upcoming_fixtures"] == 2
    assert p3["avg_fdr"] == pytest.approx(2.5)
    assert p3["next_fixture_gw"] == 5
    assert p3["next_opponent_name"] == "Opp"
    assert p3["next_was_home"] is True
    assert p3["next_fdr"] == 2
    assert p3["current_ownership"] == pytest.approx(12.0)


def test_defcon_probability_validation_endpoint_returns_backtest_summary(
    client: TestClient,
) -> None:
    body = client.get(
        "/players/defcon-probability-validation",
        params={"bins": 4},
    ).json()

    assert body["n_predictions"] == 9
    assert body["model_brier"] is not None
    assert body["binary_model_brier"] is not None
    assert body["count_model_brier"] is not None
    assert body["raw_rate_brier"] is not None
    assert body["constant_brier"] is not None
    assert body["model_ece"] is not None
    assert body["binary_model_ece"] is not None
    assert body["count_model_ece"] is not None
    assert body["raw_rate_ece"] is not None
    assert body["model_improvement_vs_raw"] is not None
    assert body["model_improvement_vs_binary"] is not None
    assert body["model_improvement_vs_count"] is not None
    assert body["calibration"]
    assert {"bin", "n", "mean_predicted", "observed_rate", "abs_error"} <= set(
        body["calibration"][0]
    )


@pytest.mark.parametrize("bins", [2, 20])
def test_defcon_validation_bins_only_change_reported_calibration(
    client: TestClient, bins: int
) -> None:
    scored = defcon.backtest_defcon_count_probabilities(_history(), min_minutes=60)
    expected = defcon.calibration_table(scored, bins=bins)

    body = client.get(
        "/players/defcon-probability-validation", params={"bins": bins}
    ).json()

    assert body["model_brier"] == pytest.approx(defcon.brier_score(scored))
    assert body["model_ece"] == pytest.approx(
        defcon.expected_calibration_error(expected)
    )
    assert [row["bin"] for row in body["calibration"]] == expected["bin"].to_list()
    assert [row["n"] for row in body["calibration"]] == expected["n"].to_list()


@pytest.mark.parametrize(("min_minutes", "excluded_minutes"), [(0, 0), (60, 59)])
def test_defcon_validation_benchmark_uses_all_eligible_appearances_to_date(
    client: TestClient, min_minutes: int, excluded_minutes: int
) -> None:
    history = pl.DataFrame(
        [
            _game(1, 1, defcon_hit=True),
            _game(2, 1),
            _game(3, 1, defcon_hit=True, minutes=excluded_minutes),
            _game(4, 1, defcon_hit=None, position="GK"),
            _game(1, 2),
            _game(1, 2),
            _game(5, 2, defcon_hit=True),
            _game(1, 4, defcon_hit=True),
        ]
    )
    api.app.dependency_overrides[api.get_history] = lambda: history

    body = client.get(
        "/players/defcon-probability-validation", params={"min_minutes": min_minutes}
    ).json()

    # Forecast both GW2 misses at 1/2. Include the unscored debut in the
    # 2/5 rate carried across blank GW3 to forecast the GW4 hit.
    expected = (2 * (1 / 2) ** 2 + (1 - 2 / 5) ** 2) / 3
    assert body["n_predictions"] == 3
    assert body["constant_brier"] == pytest.approx(expected)
    assert body["model_improvement_vs_constant"] == pytest.approx(
        1 - body["model_brier"] / expected
    )


def test_defcon_probability_validation_defaults_to_display_minutes_threshold(
    client: TestClient,
) -> None:
    low_minute_history = pl.concat(
        [
            _history(),
            pl.DataFrame(
                [
                    _game(
                        5,
                        round_,
                        defcon_hit=True,
                        position="MID",
                        minutes=1,
                    )
                    for round_ in (1, 2, 3, 4)
                ],
                schema_overrides={"defcon_hit": pl.Boolean},
            ),
        ],
        how="vertical",
    )
    api.app.dependency_overrides[api.get_history] = lambda: low_minute_history

    default_body = client.get("/players/defcon-probability-validation").json()
    low_minute_body = client.get(
        "/players/defcon-probability-validation",
        params={"min_minutes": 1},
    ).json()

    assert default_body["n_predictions"] == 9
    assert low_minute_body["n_predictions"] > default_body["n_predictions"]


def _with_season(history: pl.DataFrame, season: str) -> pl.DataFrame:
    return history.with_columns(pl.lit(season).alias("season"))


def test_defcon_probability_validation_can_score_an_archived_season(
    client: TestClient,
) -> None:
    # The live season has only one gameweek, so nothing can be scored yet.
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: _history().filter(
        pl.col("round") == 1
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: _with_season(
        _history(), "2025-26"
    )

    live = client.get("/players/defcon-probability-validation").json()
    archived = client.get(
        "/players/defcon-probability-validation", params={"season": "2025-26"}
    ).json()

    assert live["n_predictions"] == 0
    assert archived["n_predictions"] == 9
    assert archived["calibration"]


def test_club_form_validation_can_score_an_archived_season(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = _club_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: _with_season(
        _club_validation_history(), "2025-26"
    )
    params = {"window": 1, "horizon": 1, "min_train_rows": 4}

    live = client.get("/clubs/form-validation", params=params).json()
    archived = client.get(
        "/clubs/form-validation", params={**params, "season": "2025-26"}
    ).json()

    assert live == []
    assert {row["n_predictions"] for row in archived} == {6}


@pytest.mark.parametrize(
    "path",
    [
        "/players/defcon-probability-validation",
        "/players/expected-points-validation",
        "/clubs/form-validation",
        "/players/form-validation",
    ],
)
def test_validation_season_is_checked_and_independent_of_live_history(
    client: TestClient, path: str
) -> None:
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = pl.DataFrame
    api.app.dependency_overrides[api.get_all_seasons] = lambda: _with_season(
        _history(), "2025-26"
    )

    # An archived season stays available before the live season's GW1.
    assert client.get(path).status_code == 409
    assert client.get(path, params={"season": "2025-26"}).status_code == 200
    assert client.get(path, params={"season": "2027-28"}).status_code == 404
    # Form, expected points, and club form reach back to 2023-24; only DefCon
    # starts at 2025-26.
    is_defcon = path == "/players/defcon-probability-validation"
    too_early = "2024-25" if is_defcon else "2022-23"
    assert client.get(path, params={"season": too_early}).status_code == 422
    assert client.get(path, params={"season": "2022-23"}).status_code == 422
    # 2023-24 and 2024-25 pass the floor check for non-DefCon endpoints but
    # are absent from this synthetic snapshot.
    for historical in ("2023-24", "2024-25"):
        assert client.get(path, params={"season": historical}).status_code == (
            422 if is_defcon else 404
        )
    assert client.get(path, params={"season": "latest"}).status_code == 422


def _club_history() -> pl.DataFrame:
    rows = []
    for round_, arsenal_xg, chelsea_xg, home_score, away_score in [
        (1, 1.0, 1.2, 2, 1),
        (2, 2.0, 0.5, 3, 0),
    ]:
        for team, name, xg, was_home in [
            (1, "Arsenal", arsenal_xg, True),
            (2, "Chelsea", chelsea_xg, False),
        ]:
            for player in [1, 2]:
                rows.append(
                    {
                        "element": round_ * 100 + team * 10 + player,
                        "fixture": round_,
                        "team": team,
                        "team_name": name,
                        "round": round_,
                        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
                        "was_home": was_home,
                        "team_h_score": home_score,
                        "team_a_score": away_score,
                        "minutes": 90,
                        "expected_goals": xg / 2,
                    }
                )
    return pl.DataFrame(rows)


def _club_validation_history() -> pl.DataFrame:
    rows = []
    for round_, arsenal_xg, chelsea_xg in [
        (1, 1.0, 1.8),
        (2, 1.5, 1.4),
        (3, 2.0, 1.1),
        (4, 2.4, 0.9),
        (5, 2.8, 0.8),
        (6, 3.0, 0.7),
    ]:
        for team, name, xg, was_home in [
            (1, "Arsenal", arsenal_xg, True),
            (2, "Chelsea", chelsea_xg, False),
        ]:
            for player in [1, 2]:
                rows.append(
                    {
                        "element": round_ * 100 + team * 10 + player,
                        "fixture": round_,
                        "team": team,
                        "team_name": name,
                        "round": round_,
                        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
                        "was_home": was_home,
                        "team_h_score": 2,
                        "team_a_score": 1,
                        "minutes": 90,
                        "expected_goals": xg / 2,
                    }
                )
    return pl.DataFrame(rows)


def test_clubs_form_endpoint_returns_club_context(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_history] = _club_history
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "event": [3, 3],
            "team_h": [1, 2],
            "team_a": [9, 8],
            "team_h_difficulty": [2, 4],
            "team_a_difficulty": [5, 2],
        }
    )

    body = client.get("/clubs/form", params={"window": 1}).json()
    arsenal = next(row for row in body if row["team_name"] == "Arsenal")

    assert arsenal["window_matches"] == 1
    assert arsenal["season_matches"] == 2
    assert arsenal["window_xg_per_match"] == pytest.approx(2.0)
    assert arsenal["season_xg_per_match"] == pytest.approx(1.5)
    assert arsenal["attack_form"] == pytest.approx(0.5)
    assert arsenal["window_xgc_per_match"] == pytest.approx(0.5)
    assert arsenal["defence_form"] == pytest.approx(0.35)
    assert arsenal["window_xgd_per_match"] == pytest.approx(1.5)
    assert arsenal["window_finishing_delta_total"] == pytest.approx(1.0)
    assert arsenal["season_finishing_delta_total"] == pytest.approx(2.0)
    assert arsenal["season_finishing_delta"] == pytest.approx(1.0)
    assert arsenal["window_concession_delta_total"] == pytest.approx(-0.5)
    assert arsenal["season_concession_delta_total"] == pytest.approx(-0.7)
    assert arsenal["season_concession_delta"] == pytest.approx(-0.35)
    assert arsenal["window_goal_difference_delta_total"] == pytest.approx(1.5)
    assert arsenal["season_goal_difference_delta_total"] == pytest.approx(2.7)
    assert arsenal["season_goal_difference_delta"] == pytest.approx(1.35)
    assert arsenal["upcoming_fixtures"] == 1
    assert arsenal["avg_fdr"] == pytest.approx(2.0)


def test_clubs_form_validation_endpoint_returns_backtest_summary(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_history] = _club_validation_history

    body = client.get(
        "/clubs/form-validation",
        params={"window": 1, "horizon": 1, "min_train_rows": 4},
    ).json()

    assert {row["target"] for row in body} == {
        "future_xg_per_match",
        "future_xgc_per_match",
    }
    attack = next(row for row in body if row["target"] == "future_xg_per_match")
    assert attack["n_predictions"] == 6
    assert attack["baseline_mae"] is not None
    assert attack["baseline_plus_form_mae"] is not None


def _detail_rows() -> pl.DataFrame:
    def r(season: str, element: int, code: int, round_: int, xgi: float, hit) -> dict:
        return {
            "season": season,
            "element": element,
            "code": code,
            "round": round_,
            "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
            "minutes": 90,
            "total_points": 5,
            "value": 60,
            "expected_goals": xgi / 2,
            "expected_assists": xgi / 2,
            "expected_goal_involvements": xgi,
            "defensive_contribution": 12 if hit else 8 if hit is False else None,
            "web_name": "Saka",
            "position": "MID",
            "team_name": "Arsenal",
            "defcon_hit": hit,
        }

    rows = [
        r("2025-26", 7, 500, 1, 0.4, True),
        r("2025-26", 7, 500, 2, 0.6, False),
        # Same player, prior season, different element id - tracked by code.
        r("2024-25", 3, 500, 1, 0.5, None),
        # A different player, must be excluded.
        r("2025-26", 9, 501, 1, 0.1, True),
    ]
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


@pytest.mark.parametrize("rounds", [(26, 27, 28, 29, 30, 30), (26, 28, 30)])
def test_form_and_detail_share_the_comparison_gameweek_window(
    client: TestClient, rounds: tuple[int, ...]
) -> None:
    records = [_game(1, 25, xgi=10.0)]
    records += [_game(1, gw, xgi=0.6) for gw in rounds]
    records += [_game(1, 31, xgi=100.0)]
    history = pl.DataFrame(records).with_columns(
        pl.lit("2025-26").alias("season"),
        pl.lit(500).alias("code"),
    )
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    params = {"as_of_gw": 30, "window": 5}

    form_response = client.get("/players/form", params=params)
    detail_response = client.get("/players/1", params=params)

    assert form_response.status_code == detail_response.status_code == 200
    form_row = form_response.json()[0]
    gameweeks = detail_response.json()["gameweeks"]
    assert all(row["round"] <= 30 for row in gameweeks)
    selected = [row for row in gameweeks if 26 <= row["round"] <= 30]
    comparison_xgi90 = (
        sum(row["expected_goal_involvements"] for row in selected)
        / sum(row["minutes"] for row in selected)
        * 90
    )
    assert len(selected) == form_row["window_games"] == len(rounds)
    assert comparison_xgi90 == pytest.approx(0.6)
    assert form_row["window_xgi90"] == pytest.approx(comparison_xgi90)
    assert form_row["delta_xgi90"] == pytest.approx(
        comparison_xgi90 - form_row["season_xgi90"]
    )
    for row in selected:
        if row["round"] == 30:
            assert row["rolling_xgi90"] == pytest.approx(comparison_xgi90)


def test_player_detail_returns_gameweeks_and_cross_season(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows

    body = client.get("/players/7", params={"window": 3}).json()
    assert body["web_name"] == "Saka"
    assert body["code"] == 500
    assert body["as_of_gw"] == 4
    assert body["rolling_window"] == 3
    assert body["selected_season"] == "2025-26"
    assert body["available_seasons"] == ["2024-25", "2025-26"]
    # Current-season gameweeks only (element 7), with rolling fields present.
    assert len(body["gameweeks"]) == 2
    assert body["gameweeks"][-1]["rolling_xgi90"] is not None
    assert body["gameweeks"][0]["defensive_contribution"] == 12
    # Cross-season summary tracks the player by code across both seasons.
    assert {s["season"] for s in body["seasons"]} == {"2024-25", "2025-26"}


def test_player_detail_scopes_rows_metadata_and_summary_to_gameweek(
    client: TestClient,
) -> None:
    def rows() -> pl.DataFrame:
        records = _detail_rows().to_dicts()
        records[0]["web_name"] = "Early Saka"
        records[0]["team_name"] = "Arsenal"
        records[1]["web_name"] = "Late Saka"
        records[1]["team_name"] = "Chelsea"
        return pl.DataFrame(records, schema_overrides={"defcon_hit": pl.Boolean})

    api.app.dependency_overrides[api.get_all_seasons] = rows

    body = client.get("/players/7", params={"as_of_gw": 1}).json()

    assert body["as_of_gw"] == 1
    assert body["web_name"] == "Early Saka"
    assert body["team_name"] == "Arsenal"
    assert [row["round"] for row in body["gameweeks"]] == [1]
    current_summary = next(
        summary for summary in body["seasons"] if summary["season"] == "2025-26"
    )
    assert current_summary["games"] == 1
    assert current_summary["points"] == 5


def test_player_detail_rejects_future_gameweek(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows

    response = client.get("/players/7", params={"as_of_gw": 5})

    assert response.status_code == 422
    assert response.json()["detail"] == (
        "as_of_gw 5 is beyond the latest available gameweek (4)."
    )


def test_player_detail_can_return_prior_season_gameweeks(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows

    body = client.get("/players/7", params={"window": 3, "season": "2024-25"}).json()

    assert body["selected_season"] == "2024-25"
    assert len(body["gameweeks"]) == 1
    assert body["gameweeks"][0]["round"] == 1
    assert body["available_seasons"] == ["2024-25", "2025-26"]
    assert [summary["season"] for summary in body["seasons"]] == ["2024-25"]


@pytest.fixture
def historical_client(client: TestClient) -> TestClient:
    current = (
        _detail_rows()
        .filter(pl.col("season") == "2025-26")
        .with_columns(pl.lit("2026-27").alias("season"))
    )
    template = _detail_rows().row(0, named=True)
    previous = pl.DataFrame(
        [
            {
                **template,
                "element": 3,
                "round": gw,
                "kickoff_time": "2026-05-24T15:00:00Z" if gw == 38 else None,
                "web_name": "Late Saka" if gw == 38 else "Early Saka",
                "team_name": "Chelsea" if gw == 38 else "Arsenal",
                "expected_goal_involvements": 10.0 if gw == 38 else 0.4,
            }
            for gw in range(1, 39)
        ]
    )
    older = _detail_rows().filter(pl.col("season") == "2024-25")
    archived = pl.concat([older, previous, current], how="vertical_relaxed")
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: current
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    return client


@pytest.mark.parametrize("cutoff", [None, 38])
def test_historical_player_detail_reaches_gw38(
    historical_client: TestClient, cutoff: int | None
) -> None:
    params: dict[str, str | int] = {"season": "2025-26"}
    if cutoff is not None:
        params["as_of_gw"] = cutoff

    response = historical_client.get("/players/7", params=params)

    assert response.status_code == 200
    body = response.json()
    assert body["as_of_gw"] == 38
    assert body["selected_season"] == "2025-26"
    assert [row["round"] for row in body["gameweeks"]] == list(range(1, 39))
    assert body["web_name"] == "Late Saka"
    assert body["team_name"] == "Chelsea"
    assert [summary["season"] for summary in body["seasons"]] == ["2024-25", "2025-26"]
    assert body["seasons"][-1]["games"] == 38
    assert body["seasons"][-1]["appearances"] == 38
    assert body["seasons"][-1]["points"] == 190


def test_historical_player_detail_honours_explicit_selected_cutoff(
    historical_client: TestClient,
) -> None:
    response = historical_client.get(
        "/players/7", params={"season": "2025-26", "as_of_gw": 20}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["as_of_gw"] == 20
    assert [row["round"] for row in body["gameweeks"]] == list(range(1, 21))
    assert body["gameweeks"][-1]["rolling_xgi90"] == pytest.approx(0.4)
    assert body["web_name"] == "Early Saka"
    assert body["team_name"] == "Arsenal"
    assert [summary["season"] for summary in body["seasons"]] == ["2024-25", "2025-26"]
    assert body["seasons"][-1]["games"] == 20
    assert body["seasons"][-1]["points"] == 100
    assert body["seasons"][-1]["xgi90"] == pytest.approx(0.4)
    assert body["seasons"][0]["games"] == 1


@pytest.mark.parametrize("season", [None, "2026-27"])
def test_current_player_detail_keeps_live_cutoff(
    historical_client: TestClient, season: str | None
) -> None:
    params = {"season": season} if season else {}

    response = historical_client.get("/players/7", params=params)

    assert response.status_code == 200
    body = response.json()
    assert body["as_of_gw"] == 2
    assert [row["round"] for row in body["gameweeks"]] == [1, 2]
    response = historical_client.get("/players/7", params={**params, "as_of_gw": 3})
    assert response.status_code == 422
    assert response.json()["detail"] == (
        "as_of_gw 3 is beyond the latest available gameweek (2)."
    )


def test_historical_player_detail_rejects_cutoff_beyond_selected_season(
    historical_client: TestClient,
) -> None:
    response = historical_client.get(
        "/players/7", params={"season": "2025-26", "as_of_gw": 39}
    )

    assert response.status_code == 422
    assert response.json()["detail"] == (
        "as_of_gw 39 is beyond the latest available gameweek (38)."
    )


def test_historical_cutoff_uses_season_latest_not_players_last_appearance(
    historical_client: TestClient,
) -> None:
    archived = api.app.dependency_overrides[api.get_all_seasons]()
    archived = archived.with_columns(
        pl.when((pl.col("season") == "2025-26") & (pl.col("round") == 38))
        .then(501)
        .otherwise(pl.col("code"))
        .alias("code")
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived

    response = historical_client.get(
        "/players/7", params={"season": "2025-26", "as_of_gw": 38}
    )

    assert response.status_code == 200
    assert response.json()["as_of_gw"] == 38
    assert response.json()["gameweeks"][-1]["round"] == 37


@pytest.mark.parametrize("code", [500, None])
def test_historical_detail_uses_preseason_identity_snapshot(
    historical_client: TestClient, code: int | None
) -> None:
    archived = api.app.dependency_overrides[api.get_all_seasons]().filter(
        pl.col("season") != "2026-27"
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    api.app.dependency_overrides[api.get_history] = pl.DataFrame
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [70], "code": [code]}
    )

    response = historical_client.get("/players/70", params={"season": "2025-26"})

    if code is None:
        assert response.status_code == 404
    else:
        assert response.status_code == 200
        assert response.json()["code"] == code
        assert response.json()["element"] == 70
        assert response.json()["as_of_gw"] == 38
    assert historical_client.get("/players/70").status_code == 409
    assert (
        historical_client.get("/players/7", params={"season": "2025-26"}).status_code
        == 404
    )


def test_player_detail_404_for_unknown_season(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows
    assert client.get("/players/7", params={"season": "2023-24"}).status_code == 404


@pytest.mark.parametrize("snapshot_code", [500, None])
def test_player_detail_falls_back_to_snapshot_for_missing_history_code(
    historical_client: TestClient, snapshot_code: int | None
) -> None:
    archived = api.app.dependency_overrides[api.get_all_seasons]().with_columns(
        pl.when(pl.col("season") == "2026-27")
        .then(None)
        .otherwise(pl.col("code"))
        .alias("code")
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [7], "code": [snapshot_code]}
    )

    current = historical_client.get("/players/7")
    assert current.status_code == 200
    assert current.json()["code"] == snapshot_code
    assert [row["round"] for row in current.json()["gameweeks"]] == [1, 2]
    assert current.json()["seasons"][-1]["games"] == 2

    previous = historical_client.get("/players/7", params={"season": "2025-26"})
    assert previous.status_code == (200 if snapshot_code is not None else 404)
    if snapshot_code is not None:
        assert previous.json()["seasons"][-1]["games"] == 38
    else:
        assert current.json()["available_seasons"] == ["2026-27"]


def test_historical_detail_resolves_new_player_before_first_live_history_row(
    historical_client: TestClient,
) -> None:
    archived = api.app.dependency_overrides[api.get_all_seasons]().filter(
        ~((pl.col("season") == "2026-27") & (pl.col("element") == 7))
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [70], "code": [500]}
    )

    response = historical_client.get("/players/70", params={"season": "2025-26"})

    assert response.status_code == 200
    assert response.json()["element"] == 70
    assert response.json()["as_of_gw"] == 38
    assert historical_client.get("/players/70").status_code == 404


def test_player_detail_404_for_unknown_element(client: TestClient) -> None:
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows
    assert client.get("/players/999").status_code == 404


def test_player_detail_uses_live_season_as_current(client: TestClient) -> None:
    def rows() -> pl.DataFrame:
        base = _detail_rows()
        newer = pl.DataFrame(
            [
                {
                    **base.row(0, named=True),
                    "season": "2026-27",
                    "element": 11,
                    "round": 1,
                }
            ],
            schema_overrides={"defcon_hit": pl.Boolean},
        )
        return pl.concat([base, newer], how="vertical_relaxed")

    api.app.dependency_overrides[api.get_all_seasons] = rows
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"

    body = client.get("/players/11").json()

    assert body["selected_season"] == "2026-27"
    assert body["element"] == 11
    assert client.get("/players/7").status_code == 404


def test_defcon_probability_endpoints_return_empty_when_no_rows_qualify(
    client: TestClient,
) -> None:
    prob = client.get("/players/defcon-probability", params={"min_minutes": 200})
    validation = client.get(
        "/players/defcon-probability-validation", params={"min_minutes": 200}
    )

    assert prob.status_code == 200
    assert prob.json() == []
    assert validation.status_code == 200
    assert validation.json()["n_predictions"] == 0
    assert validation.json()["calibration"] == []


@pytest.mark.parametrize(
    "path", ["/fpl-team/0", "/fpl-team/-1", "/players/0", "/players/-1"]
)
def test_non_positive_path_ids_are_rejected_before_fetching(
    client: TestClient, path: str
) -> None:
    called = False

    def fail_if_called(entry_id: int, event: int) -> dict:
        nonlocal called
        called = True
        return {}

    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: fail_if_called

    response = client.get(path)

    assert response.status_code == 422
    assert not called


def _mid_season_clock(
    events: pl.DataFrame, *, latest_gw: int | None = None
) -> datetime:
    """Return a UTC timestamp aligned with the snapshot's next planning deadline."""
    ordered = events.filter(pl.col("deadline_time").is_not_null()).sort("id")
    if latest_gw is not None:
        upcoming = ordered.filter(pl.col("id") > latest_gw)
        completed = ordered.filter(pl.col("id") <= latest_gw)
    else:
        completed = ordered.filter(pl.col("finished").fill_null(False))
        upcoming = (
            ordered.filter(
                ~pl.col("finished").fill_null(False)
                & (pl.col("id") > completed["id"][-1])
            )
            if not completed.is_empty()
            else ordered.filter(~pl.col("finished").fill_null(False))
        )
    if not upcoming.is_empty():
        next_deadline = datetime.fromisoformat(upcoming["deadline_time"][0]).astimezone(
            UTC
        )
        if not completed.is_empty():
            last_completed = datetime.fromisoformat(
                completed["deadline_time"][-1]
            ).astimezone(UTC)
            if last_completed < next_deadline:
                return last_completed + (next_deadline - last_completed) / 2
        return next_deadline - timedelta(hours=1)
    return datetime.fromisoformat(ordered["deadline_time"][-1]).astimezone(
        UTC
    ) - timedelta(hours=1)


def _pin_api_clock(monkeypatch: pytest.MonkeyPatch, pinned: datetime) -> None:
    """Pin ``api.datetime.now`` without populating FastAPI dependency overrides."""

    class _FixedDatetime(datetime):
        @classmethod
        def now(cls, tz: tzinfo | None = None) -> Self:
            if tz is not None:
                return cls.fromtimestamp(pinned.timestamp(), tz=tz)
            return cls.fromtimestamp(pinned.timestamp(), tz=UTC).replace(tzinfo=None)

    monkeypatch.setattr(api, "datetime", _FixedDatetime)


@pytest.fixture
def pinned_archive_season(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Serve 2026-27 with a snapshot-aligned clock and empty overrides."""
    monkeypatch.setattr(api, "_current_season", lambda: "2026-27")
    api.clear_all_caches()
    _pin_api_clock(
        monkeypatch,
        _mid_season_clock(
            api._load_events(),
            latest_gw=api._latest_gw(api._load_history()),
        ),
    )
    yield
    api.clear_all_caches()


@pytest.mark.usefixtures("pinned_archive_season")
def test_pinned_archive_season_pins_clock_without_overrides() -> None:
    assert not api.app.dependency_overrides
    events = api._load_events()
    latest = api._latest_gw(api._load_history())
    expected_now = _mid_season_clock(events, latest_gw=latest)
    assert api.get_current_time() == expected_now
    planning_gw = fixtures.planning_start_gw(events, api.get_current_time())
    if events.filter(pl.col("id") > latest).is_empty():
        assert planning_gw == latest
    else:
        assert planning_gw == latest + 1


def test_mid_season_clock_aligns_with_latest_gw_across_event_states() -> None:
    events = pl.DataFrame(
        [
            {
                "id": 18,
                "deadline_time": "2026-12-29T18:00:00Z",
                "finished": True,
                "is_current": True,
                "is_next": False,
            },
            {
                "id": 19,
                "deadline_time": "2027-01-01T18:30:00Z",
                "finished": False,
                "is_current": False,
                "is_next": True,
            },
            {
                "id": 20,
                "deadline_time": "2027-01-05T18:00:00Z",
                "finished": False,
                "is_current": False,
                "is_next": False,
            },
        ]
    )
    mid = _mid_season_clock(events, latest_gw=18)
    assert mid == datetime(2026, 12, 31, 6, 15, tzinfo=UTC)
    assert fixtures.planning_start_gw(events, mid) == 19

    # Pre-GW1 pins before the first deadline; end-of-season pins before final.
    assert _mid_season_clock(events, latest_gw=0) == datetime(
        2026, 12, 29, 17, 0, tzinfo=UTC
    )
    assert _mid_season_clock(events, latest_gw=20) == datetime(
        2027, 1, 5, 17, 0, tzinfo=UTC
    )


@pytest.mark.usefixtures("pinned_archive_season")
def test_default_snapshot_caches_validation_and_prior_rates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    api.clear_all_caches()

    prior_calls = 0
    original_prior = api._prior_rates

    def count_prior(all_seasons: pl.DataFrame, season: str) -> pl.DataFrame | None:
        nonlocal prior_calls
        prior_calls += 1
        return original_prior(all_seasons, season)

    defcon_prior_calls = 0
    original_defcon_prior = api._prior_defcon

    def count_defcon_prior(
        all_seasons: pl.DataFrame, season: str, min_minutes: int
    ) -> pl.DataFrame | None:
        nonlocal defcon_prior_calls
        defcon_prior_calls += 1
        return original_defcon_prior(all_seasons, season, min_minutes)

    monkeypatch.setattr(api, "_prior_rates", count_prior)
    monkeypatch.setattr(api, "_prior_defcon", count_defcon_prior)

    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api._clear_live_bootstrap_cache()

    with TestClient(api.app) as default_client:
        assert default_client.get("/players/form").status_code == 200
        assert default_client.get("/players/form").status_code == 200
        assert prior_calls == 1

        assert default_client.get("/players/defcon-probability").status_code == 200
        assert default_client.get("/players/defcon-probability").status_code == 200
        assert defcon_prior_calls == 1

        first = default_client.get(
            "/clubs/form-validation", params={"season": "2025-26"}
        )
        second = default_client.get(
            "/clubs/form-validation", params={"season": "2025-26"}
        )
        assert first.status_code == 200
        assert second.json() == first.json()
        assert api._cached_club_form_validation.cache_info().hits == 1

        ep_first = default_client.get(
            "/players/expected-points-validation", params={"horizon": 1}
        )
        ep_second = default_client.get(
            "/players/expected-points-validation", params={"horizon": 1}
        )
        assert ep_first.status_code == 200
        assert ep_second.json() == ep_first.json()
        assert api._cached_expected_points_validation.cache_info().hits == 1


@pytest.mark.usefixtures("pinned_archive_season")
def test_default_snapshot_caches_defcon_probabilities_without_changing_them(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api._cached_defcon_probabilities.cache_clear()
    fits: list[tuple[int, int]] = []
    captured: dict[tuple[int, int], pl.DataFrame] = {}
    original = defcon.calibrated_defcon_count_probabilities

    season = api._current_season()
    history = api._load_history()
    all_seasons = api._load_all_seasons()
    latest = api._latest_gw(history)
    expected_venues = (
        history.select("element")
        .unique()
        .join(pl.DataFrame({"was_home": [True, False, None]}), how="cross")
    )

    def record_fit(hist, as_of_gw, *, min_minutes, **kwargs):
        assert hist is history
        assert kwargs.get("include_binary") is False
        expected_prior = api._prior_defcon(all_seasons, season, min_minutes)
        if expected_prior is None:
            assert kwargs.get("prior") is None
        else:
            assert_frame_equal(
                kwargs["prior"],
                expected_prior,
                check_row_order=False,
                check_exact=False,
                rel_tol=1e-12,
                abs_tol=1e-12,
            )
        assert_frame_equal(
            kwargs["venues"],
            expected_venues,
            check_row_order=False,
        )
        fits.append((as_of_gw, min_minutes))
        fitted = original(hist, as_of_gw, min_minutes=min_minutes, **kwargs)
        captured[(as_of_gw, min_minutes)] = fitted
        return fitted

    def reject_binary(*args, **kwargs):
        raise AssertionError("The live endpoint must not fit the binary model")

    monkeypatch.setattr(defcon, "calibrated_defcon_count_probabilities", record_fit)
    monkeypatch.setattr(defcon, "defcon_probabilities", reject_binary)

    url = "/players/defcon-probability"
    with TestClient(api.app) as default_client:
        first = default_client.get(url)
        assert first.status_code == 200
        # Post-processing, live overlays, and the resolved default gameweek
        # all share one fit.
        filtered = default_client.get(url, params={"position": "DEF", "top_k": 3})
        assert (
            filtered.json()
            == [row for row in first.json() if row["position"] == "DEF"][:3]
        )
        explicit = default_client.get(url, params={"as_of_gw": latest})
        assert explicit.status_code == 200
        assert default_client.get(url).json() == first.json()
        assert fits == [(latest, 60)]
        assert api._cached_defcon_probabilities.cache_info().hits == 3

        # Each gameweek and minutes threshold is a separate entry.
        previous = default_client.get(url, params={"as_of_gw": latest - 1})
        any_minutes = default_client.get(url, params={"min_minutes": 0})
        assert fits == [(latest, 60), (latest - 1, 60), (latest, 0)]

    for (gw, minutes), response in zip(
        ((latest, 60), (latest - 1, 60), (latest, 0)),
        (first, previous, any_minutes),
        strict=True,
    ):
        full = captured[(gw, minutes)]
        assert "binary_prob" not in full.columns
        assert api._cached_defcon_probabilities(season, gw, minutes) is full
        rows = response.json()
        assert {row["element"] for row in rows} == set(full["element"])
        assert len(rows) == full["element"].n_unique()
        # Each player is served at the venue of their displayed next fixture.
        by_venue = {
            (element, was_home): prob
            for element, was_home, prob in full.select(
                "element", "was_home", "prob"
            ).iter_rows()
        }
        assert [row["prob"] for row in rows] == pytest.approx(
            [by_venue[row["element"], row["next_was_home"]] for row in rows],
            rel=1e-12,
            abs=1e-12,
        )


def test_overridden_history_bypasses_the_defcon_probability_cache(
    client: TestClient,
) -> None:
    api._cached_defcon_probabilities.cache_clear()

    assert client.get("/players/defcon-probability").status_code == 200

    assert api._cached_defcon_probabilities.cache_info().currsize == 0


def test_clubs_form_and_player_endpoints_expose_next_fixtures(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_history] = _club_history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 8, 9],
            "name": ["Arsenal", "Chelsea", "Fulham", "Bournemouth"],
            "short_name": ["ARS", "CHE", "FUL", "BOU"],
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [10, 11, 12],
            "event": [3, 4, 4],
            "kickoff_time": [
                "2025-08-23T14:00:00Z",
                "2025-08-30T14:00:00Z",
                "2025-09-02T19:45:00Z",
            ],
            "team_h": [1, 8, 1],
            "team_a": [9, 1, 2],
            "team_h_difficulty": [2, 4, 3],
            "team_a_difficulty": [5, 2, 4],
        }
    )

    body = client.get("/clubs/form", params={"window": 1}).json()
    arsenal = next(row for row in body if row["team_name"] == "Arsenal")

    assert arsenal["next_fixtures"] == [
        {
            "gw": 3,
            "opponent_name": "Bournemouth",
            "opponent_short_name": "BOU",
            "was_home": True,
            "fdr": 2,
        },
        {
            "gw": 4,
            "opponent_name": "Fulham",
            "opponent_short_name": "FUL",
            "was_home": False,
            "fdr": 2,
        },
        {
            "gw": 4,
            "opponent_name": "Chelsea",
            "opponent_short_name": "CHE",
            "was_home": True,
            "fdr": 3,
        },
    ]

    api.app.dependency_overrides[api.get_history] = _history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [10, 20],
            "name": ["T", "Opponent"],
            "short_name": ["TTT", "OPP"],
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "event": [5, 6],
            "kickoff_time": [
                "2025-09-10T15:00:00Z",
                "2025-09-17T15:00:00Z",
            ],
            "team_h": [10, 20],
            "team_a": [20, 10],
            "team_h_difficulty": [2, 3],
            "team_a_difficulty": [4, 4],
        }
    )
    expected_strip = [
        {
            "gw": 5,
            "opponent_name": "Opponent",
            "opponent_short_name": "OPP",
            "was_home": True,
            "fdr": 2,
        },
        {
            "gw": 6,
            "opponent_name": "Opponent",
            "opponent_short_name": "OPP",
            "was_home": False,
            "fdr": 4,
        },
    ]
    for path in (
        "/players/form",
        "/players/defcon",
        "/players/defcon-probability",
    ):
        rows = client.get(path).json()
        assert rows
        assert rows[0]["next_fixtures"] == expected_strip


def test_player_detail_shifts_next_fixtures_by_as_of_gw_and_team_name_fallback(
    client: TestClient,
) -> None:
    # _detail_rows has team_name="Arsenal" without a numeric team column.
    api.app.dependency_overrides[api.get_all_seasons] = _detail_rows
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "name": ["Arsenal", "Chelsea", "Fulham"],
            "short_name": ["ARS", "CHE", "FUL"],
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "event": [2, 3, 7],
            "kickoff_time": [
                "2025-08-18T15:00:00Z",
                "2025-08-25T15:00:00Z",
                "2025-09-22T15:00:00Z",
            ],
            "team_h": [1, 2, 1],
            "team_a": [2, 1, 3],
            "team_h_difficulty": [3, 4, 2],
            "team_a_difficulty": [4, 5, 5],
        }
    )

    early = client.get("/players/7", params={"as_of_gw": 1}).json()
    assert [f["gw"] for f in early["next_fixtures"]] == [2, 3]
    assert early["next_fixtures"][0]["opponent_short_name"] == "CHE"

    later = client.get("/players/7", params={"as_of_gw": 2}).json()
    assert [f["gw"] for f in later["next_fixtures"]] == [3, 7]
    assert later["next_fixtures"][1]["opponent_short_name"] == "FUL"


def test_player_detail_uses_season_specific_teams_and_live_next_fixtures(
    client: TestClient,
) -> None:
    live_rows = pl.DataFrame(
        [
            {
                "season": "2026-27",
                "element": 7,
                "code": 500,
                "round": 1,
                "kickoff_time": "2026-08-15T15:00:00Z",
                "minutes": 90,
                "total_points": 12,
                "value": 100,
                "expected_goals": 0.6,
                "expected_assists": 0.3,
                "expected_goal_involvements": 0.9,
                "defensive_contribution": 7,
                "web_name": "Saka",
                "position": "MID",
                "team": 1,
                "team_name": "Arsenal",
                "defcon_hit": False,
                "opponent_team": 3,
                "was_home": True,
                "goals_scored": 1,
                "assists": 1,
                "bonus": 3,
            }
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    prev_rows = pl.DataFrame(
        [
            {
                "season": "2025-26",
                "element": 19,
                "code": 500,
                "round": 1,
                "kickoff_time": "2025-08-16T15:00:00Z",
                "minutes": 90,
                "total_points": 6,
                "value": 95,
                "expected_goals": 0.4,
                "expected_assists": 0.2,
                "expected_goal_involvements": 0.6,
                "defensive_contribution": 5,
                "web_name": "Saka",
                "position": "MID",
                "team": 1,
                "team_name": "Arsenal",
                "defcon_hit": False,
                "opponent_team": 3,
                "was_home": False,
                "goals_scored": 1,
                "assists": 0,
                "bonus": 1,
            }
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    older_rows = pl.DataFrame(
        [
            {
                "season": "2023-24",
                "element": 19,
                "code": 500,
                "round": 1,
                "kickoff_time": "2023-08-12T15:00:00Z",
                "minutes": 90,
                "total_points": 10,
                "value": 85,
                "expected_goals": 0.5,
                "expected_assists": 0.1,
                "expected_goal_involvements": 0.6,
                "defensive_contribution": None,
                "web_name": "Saka",
                "position": "MID",
                "team_name": "Arsenal",
                "defcon_hit": None,
            }
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    all_seasons = pl.concat([older_rows, prev_rows, live_rows], how="diagonal_relaxed")
    live_teams = pl.DataFrame(
        {
            "id": [1, 3],
            "name": ["Arsenal", "Bournemouth"],
            "short_name": ["ARS", "BOU"],
        }
    )
    prev_teams = pl.DataFrame(
        {
            "id": [1, 3],
            "name": ["Arsenal", "Burnley"],
            "short_name": ["ARS", "BUR"],
        }
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live_rows
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons
    api.app.dependency_overrides[api.get_teams] = lambda: live_teams
    api.app.dependency_overrides[api.get_season_teams_loader] = lambda: (
        lambda season: prev_teams if season == "2025-26" else _empty_teams()
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [20],
            "event": [2],
            "kickoff_time": ["2026-08-22T15:00:00Z"],
            "team_h": [3],
            "team_a": [1],
            "team_h_difficulty": [4],
            "team_a_difficulty": [2],
        }
    )

    live_body = client.get("/players/7").json()
    assert live_body["next_fixtures"] == [
        {
            "gw": 2,
            "opponent_name": "Bournemouth",
            "opponent_short_name": "BOU",
            "was_home": False,
            "fdr": 2,
        }
    ]
    assert live_body["gameweeks"][0]["opponent_name"] == "Bournemouth"
    assert live_body["gameweeks"][0]["opponent_short_name"] == "BOU"
    assert live_body["gameweeks"][0]["was_home"] is True
    assert live_body["gameweeks"][0]["goals_scored"] == 1
    assert live_body["gameweeks"][0]["assists"] == 1
    assert live_body["gameweeks"][0]["bonus"] == 3

    prev_body = client.get("/players/7", params={"season": "2025-26"}).json()
    assert prev_body["next_fixtures"] == []
    # Same opponent_team id (3) maps to Burnley in 2025-26, not Bournemouth.
    assert prev_body["gameweeks"][0]["opponent_name"] == "Burnley"
    assert prev_body["gameweeks"][0]["opponent_short_name"] == "BUR"
    assert prev_body["gameweeks"][0]["was_home"] is False
    assert prev_body["gameweeks"][0]["goals_scored"] == 1
    assert prev_body["gameweeks"][0]["assists"] == 0
    assert prev_body["gameweeks"][0]["bonus"] == 1

    older_body = client.get("/players/7", params={"season": "2023-24"}).json()
    assert older_body["next_fixtures"] == []
    for field in (
        "opponent_name",
        "opponent_short_name",
        "was_home",
        "goals_scored",
        "assists",
        "bonus",
    ):
        assert older_body["gameweeks"][0][field] is None


@pytest.mark.usefixtures("pinned_archive_season")
def test_default_snapshot_player_detail_season_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api._clear_live_bootstrap_cache()

    with TestClient(api.app) as default_client:
        form_rows = default_client.get("/players/form").json()
        saka = next(row for row in form_rows if row["web_name"] == "Saka")
        assert len(saka["next_fixtures"]) > 0

        live = default_client.get(f"/players/{saka['element']}").json()
        assert len(live["next_fixtures"]) > 0
        assert live["gameweeks"][0]["opponent_short_name"] is not None
        assert live["gameweeks"][0]["was_home"] is not None
        assert live["gameweeks"][0]["goals_scored"] is not None

        prev = default_client.get(
            f"/players/{saka['element']}", params={"season": "2025-26"}
        ).json()
        assert prev["next_fixtures"] == []
        assert any(row["opponent_name"] == "Burnley" for row in prev["gameweeks"])

        older = default_client.get(
            f"/players/{saka['element']}", params={"season": "2023-24"}
        ).json()
        assert older["next_fixtures"] == []
        assert older["gameweeks"][0]["opponent_name"] is None
        assert older["gameweeks"][0]["was_home"] is not None
        assert older["gameweeks"][0]["goals_scored"] is not None
        assert older["gameweeks"][0]["assists"] is not None
        assert older["gameweeks"][0]["bonus"] is not None

        legacy = default_client.get(
            f"/players/{saka['element']}", params={"season": "2022-23"}
        ).json()
        assert legacy["next_fixtures"] == []
        assert legacy["gameweeks"][0]["opponent_name"] is None
        assert legacy["gameweeks"][0]["goals_scored"] is None


def test_live_player_context_overlay_attaches_across_all_player_endpoints(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "web_name": ["P1", "P2", "P3"],
            "element_type": [3, 3, 2],
            "team": [10, 10, 20],
            "now_cost": [80, 65, 50],
            "selected_by_percent": ["24.5", "8.0", "11.2"],
            "status": ["i", "d", "a"],
            "chance_of_playing_next_round": [0, 75, None],
            "news": ["  Hamstring injury  ", "   ", ""],
            "yellow_cards": [4, 9, 1],
            "penalties_order": [1, None, 2],
            "corners_and_indirect_freekicks_order": [2, 1, None],
            "direct_freekicks_order": [1, None, 3],
        }
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )
    all_seasons = _history().with_columns(
        pl.lit("2025-26").alias("season"),
        pl.col("element").alias("code"),
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons

    expected_p1 = {
        "status": "i",
        "chance_of_playing_next_round": 0,
        "news": "Hamstring injury",
        "yellow_cards": 4,
        "penalties_order": 1,
        "corners_order": 2,
        "direct_freekicks_order": 1,
    }
    expected_p2 = {
        "status": "d",
        "chance_of_playing_next_round": 75,
        "news": None,
        "yellow_cards": 9,
        "penalties_order": None,
        "corners_order": 1,
        "direct_freekicks_order": None,
    }
    expected_p3 = {
        "status": "a",
        "chance_of_playing_next_round": None,
        "news": None,
        "yellow_cards": 1,
        "penalties_order": 2,
        "corners_order": None,
        "direct_freekicks_order": 3,
    }

    for path, params in [
        ("/players/current-context", {}),
        ("/players/form", {"window": 2}),
        ("/players/defcon", {"window": 2}),
        ("/players/defcon-probability", {}),
    ]:
        response = client.get(path, params=params)
        assert response.status_code == 200
        by_element = {row["element"]: row for row in response.json()}
        for element, expected in [(1, expected_p1), (2, expected_p2), (3, expected_p3)]:
            if element not in by_element:
                continue
            for key, value in expected.items():
                assert by_element[element][key] == value, (path, element, key)
        assert 1 in by_element and 2 in by_element and 3 in by_element

    detail_p1 = client.get("/players/1").json()
    for key, value in expected_p1.items():
        assert detail_p1[key] == value

    detail_p2 = client.get("/players/2").json()
    for key, value in expected_p2.items():
        assert detail_p2[key] == value

    # Players missing from the live snapshot cleanly fall back to nulls.
    detail_p4 = client.get("/players/4").json()
    for key in api.LIVE_STATUS_COLUMNS:
        assert detail_p4[key] is None


def test_live_player_context_handles_minimal_snapshot_missing_columns(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [1, 2], "selected_by_percent": [15.0, 5.0]}
    )
    all_seasons = _history().with_columns(
        pl.lit("2025-26").alias("season"),
        pl.col("element").alias("code"),
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons

    for path in [
        "/players/current-context",
        "/players/form",
        "/players/defcon",
        "/players/defcon-probability",
    ]:
        response = client.get(path)
        assert response.status_code == 200
        rows = response.json()
        assert len(rows) > 0
        for row in rows:
            for key in api.LIVE_STATUS_COLUMNS:
                assert row[key] is None

    detail = client.get("/players/1")
    assert detail.status_code == 200
    for key in api.LIVE_STATUS_COLUMNS:
        assert detail.json()[key] is None


def test_live_player_context_stays_present_day_when_as_of_gw_changes(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "selected_by_percent": [30.0],
            "status": ["s"],
            "chance_of_playing_next_round": [0],
            "news": ["Suspended until GW6"],
            "yellow_cards": [5],
            "penalties_order": [1],
            "corners_and_indirect_freekicks_order": [1],
            "direct_freekicks_order": [2],
        }
    )

    early = client.get("/players/form", params={"as_of_gw": 2, "window": 2}).json()
    latest = client.get("/players/form", params={"window": 2}).json()
    early_p1 = next(row for row in early if row["element"] == 1)
    latest_p1 = next(row for row in latest if row["element"] == 1)

    for key in api.LIVE_STATUS_COLUMNS:
        assert early_p1[key] == latest_p1[key]
    assert early_p1["status"] == "s"
    assert early_p1["news"] == "Suspended until GW6"
    assert early_p1["penalties_order"] == 1
    assert early_p1["corners_order"] == 1


def test_player_detail_omits_live_snapshot_on_archived_seasons(
    historical_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [7],
            "code": [500],
            "status": ["i"],
            "chance_of_playing_next_round": [0],
            "news": ["Thigh injury"],
            "yellow_cards": [4],
            "penalties_order": [1],
            "corners_and_indirect_freekicks_order": [1],
            "direct_freekicks_order": [2],
        }
    )

    live = historical_client.get("/players/7")
    assert live.status_code == 200
    live_body = live.json()
    assert live_body["selected_season"] == "2026-27"
    assert live_body["status"] == "i"
    assert live_body["chance_of_playing_next_round"] == 0
    assert live_body["news"] == "Thigh injury"
    assert live_body["yellow_cards"] == 4
    assert live_body["penalties_order"] == 1
    assert live_body["corners_order"] == 1
    assert live_body["direct_freekicks_order"] == 2

    archived = historical_client.get("/players/7", params={"season": "2025-26"})
    assert archived.status_code == 200
    archived_body = archived.json()
    assert archived_body["selected_season"] == "2025-26"
    for key in api.LIVE_STATUS_COLUMNS:
        assert archived_body[key] is None
    assert archived_body["club_matches_played"] is None


def test_club_matches_played_attached_across_endpoints_and_independent_of_as_of_gw(
    client: TestClient,
) -> None:
    # Club 10 (Arsenal) has 19 finished league matches; Club 20 (Chelsea) has
    # 18 finished matches plus one postponed (unfinished) match.
    fixture_rows: list[dict] = []
    for gw in range(1, 19):
        fixture_rows.append(
            {
                "id": gw,
                "event": gw,
                "kickoff_time": f"2025-09-{gw:02d}T15:00:00Z",
                "finished": True,
                "started": True,
                "team_h": 10 if gw % 2 == 1 else 20,
                "team_a": 20 if gw % 2 == 1 else 10,
                "team_h_difficulty": 3,
                "team_a_difficulty": 3,
            }
        )
    # Club 10 finishes match 19 against Club 30; Club 20's match 19 is postponed.
    fixture_rows.extend(
        [
            {
                "id": 100,
                "event": 19,
                "kickoff_time": "2025-12-29T15:00:00Z",
                "finished": True,
                "started": True,
                "team_h": 10,
                "team_a": 30,
                "team_h_difficulty": 2,
                "team_a_difficulty": 4,
            },
            {
                "id": 101,
                "event": None,
                "kickoff_time": None,
                "finished": False,
                "started": False,
                "team_h": 20,
                "team_a": 30,
                "team_h_difficulty": 2,
                "team_a_difficulty": 4,
            },
        ]
    )
    current_fixtures = pl.DataFrame(fixture_rows)
    # Point-in-time snapshot at GW2 only shows 2 finished matches - live
    # disciplinary club_matches_played must ignore it and use current_fixtures.
    gw2_snapshot = current_fixtures.head(2).with_columns(pl.lit(2).alias("as_of_gw"))

    api.app.dependency_overrides[api.get_fixtures_data] = lambda: current_fixtures
    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: gw2_snapshot
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20, 30], "name": ["Arsenal", "Chelsea", "Wolves"]}
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "web_name": ["P1", "P2", "P3"],
            "element_type": [3, 3, 2],
            "team": [10, 20, 20],
            "now_cost": [80, 65, 50],
            "selected_by_percent": ["24.5", "8.0", "11.2"],
            "yellow_cards": [4, 4, 9],
        }
    )
    all_seasons = _history().with_columns(
        pl.lit("2025-26").alias("season"),
        pl.col("element").alias("code"),
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons

    expected = {1: 19, 2: 18, 3: 18}
    for path, params in [
        ("/players/current-context", {}),
        ("/players/form", {"window": 2}),
        ("/players/form", {"window": 2, "as_of_gw": 2}),
        ("/players/defcon", {"window": 2}),
        ("/players/defcon-probability", {}),
    ]:
        response = client.get(path, params=params)
        assert response.status_code == 200
        by_element = {row["element"]: row for row in response.json()}
        for element, expected_matches in expected.items():
            assert by_element[element]["club_matches_played"] == expected_matches, (
                path,
                params,
                element,
            )

    for element, expected_matches in expected.items():
        detail = client.get(f"/players/{element}", params={"as_of_gw": 2})
        assert detail.status_code == 200
        assert detail.json()["club_matches_played"] == expected_matches


@pytest.fixture
def mismatched_club_client(client: TestClient) -> TestClient:
    """Serve an unreconciled snapshot whose element 1 is a different player."""
    # Arsenal (10) have completed two matches, Chelsea (20) one, Wolves (30) one.
    fixtures_data = pl.DataFrame(
        {
            "id": [1, 2],
            "event": [1, 2],
            "kickoff_time": ["2025-08-16T15:00:00Z", "2025-08-23T15:00:00Z"],
            "finished": [True, True],
            "started": [True, True],
            "team_h": [10, 30],
            "team_a": [20, 10],
            "team_h_difficulty": [3, 3],
            "team_a_difficulty": [3, 3],
        }
    )
    history = _priced_history().with_columns(
        pl.lit("2025-26").alias("season"),
        pl.lit("Arsenal").alias("team_name"),
    )
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: fixtures_data
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20, 30], "name": ["Arsenal", "Chelsea", "Wolves"]}
    )
    # Every live row says Chelsea: element 1's code disagrees with history,
    # element 2's agrees, and element 3 has no usable code.
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [1, 2, 3], "code": [9999, 1002, 0], "team": [20, 20, 20]}
    )
    return client


@pytest.mark.parametrize(
    "path", ["/players/form", "/players/defcon", "/players/defcon-probability"]
)
def test_table_club_matches_fall_back_to_named_club_on_code_mismatch(
    mismatched_club_client: TestClient, path: str
) -> None:
    response = mismatched_club_client.get(path)

    assert response.status_code == 200
    matches = {row["element"]: row["club_matches_played"] for row in response.json()}
    assert matches == {1: 2, 2: 1, 3: 1}


def test_player_detail_club_matches_fall_back_to_history_club_on_code_mismatch(
    mismatched_club_client: TestClient,
) -> None:
    for element, expected in {1: 2, 2: 1, 3: 1}.items():
        response = mismatched_club_client.get(f"/players/{element}")
        assert response.status_code == 200
        assert response.json()["club_matches_played"] == expected, element


def test_club_matches_played_is_none_on_archived_seasons_and_without_finished(
    historical_client: TestClient,
) -> None:
    fixtures_with_finished = pl.DataFrame(
        [
            {
                "id": 1,
                "event": 1,
                "kickoff_time": "2026-08-15T15:00:00Z",
                "finished": True,
                "started": True,
                "team_h": 10,
                "team_a": 20,
                "team_h_difficulty": 2,
                "team_a_difficulty": 4,
            }
        ]
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: fixtures_with_finished
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [7], "code": [500], "team": [10], "yellow_cards": [4]}
    )

    live = historical_client.get("/players/7")
    assert live.status_code == 200
    assert live.json()["club_matches_played"] == 1

    archived = historical_client.get("/players/7", params={"season": "2025-26"})
    assert archived.status_code == 200
    assert archived.json()["club_matches_played"] is None

    # Fixtures lacking the finished column degrade cleanly to None.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "event": [1],
            "team_h": [10],
            "team_a": [20],
            "team_h_difficulty": [2],
            "team_a_difficulty": [4],
        }
    )
    no_finished = historical_client.get("/players/7")
    assert no_finished.status_code == 200
    assert no_finished.json()["club_matches_played"] is None


def _defcon_cross_season_rows() -> tuple[pl.DataFrame, pl.DataFrame]:
    def row(
        season: str,
        element: int,
        code: int,
        round_: int,
        count: int,
        minutes: int = 90,
    ) -> dict:
        return {
            **_game(element, round_, defcon_hit=count >= 10, position="DEF"),
            "season": season,
            "code": code,
            "minutes": minutes,
            "defensive_contribution": count,
        }

    previous = pl.DataFrame(
        [row("2025-26", 11, 1001, r, 18) for r in range(1, 7)]
        + [row("2025-26", 12, 1002, r, 4) for r in range(1, 7)]
        # Low-minute games for code 1003 only count when min_minutes <= 30.
        + [row("2025-26", 13, 1003, r, 18, minutes=30) for r in range(1, 7)],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    # Identical current-season counts for all three defenders.
    live = pl.DataFrame(
        [row("2026-27", 1, 1001, r, 10) for r in range(1, 4)]
        + [row("2026-27", 2, 1002, r, 10) for r in range(1, 4)]
        + [row("2026-27", 3, 1003, r, 10) for r in range(1, 4)],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    return live, pl.concat([previous, live])


def test_defcon_probability_incorporates_prior_season_counts(
    client: TestClient,
) -> None:
    live, all_seasons = _defcon_cross_season_rows()
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons

    default_body = client.get("/players/defcon-probability").json()
    by_el = {row["element"]: row["prob"] for row in default_body}
    # Code 1001 (high prior) > code 1003 (no 60+ min prior) > 1002 (low).
    assert by_el[1] > by_el[3] > by_el[2]

    # Lowering min_minutes to 30 activates code 1003's prior appearances.
    low_min_body = client.get(
        "/players/defcon-probability", params={"min_minutes": 30}
    ).json()
    low_by_el = {row["element"]: row["prob"] for row in low_min_body}
    assert low_by_el[3] == pytest.approx(low_by_el[1])


def test_defcon_probability_validation_uses_preceding_season_prior(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    live, two_seasons = _defcon_cross_season_rows()
    # Add a 2027-28 live season so 2026-27 is validated as an archived season
    # with 2025-26 as its prior.
    future_live = live.with_columns(
        pl.lit("2027-28").alias("season"),
        pl.lit(1, dtype=pl.Int64).alias("defensive_contribution"),
        pl.lit(False).alias("defcon_hit"),
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2027-28"
    api.app.dependency_overrides[api.get_history] = lambda: future_live
    api.app.dependency_overrides[api.get_all_seasons] = lambda: pl.concat(
        [two_seasons, future_live]
    )

    seen_priors: list[pl.DataFrame | None] = []
    original_backtest = defcon.backtest_defcon_count_probabilities

    def record_backtest(*args, **kwargs):
        seen_priors.append(kwargs.get("prior"))
        return original_backtest(*args, **kwargs)

    monkeypatch.setattr(defcon, "backtest_defcon_count_probabilities", record_backtest)

    body = client.get(
        "/players/defcon-probability-validation",
        params={"season": "2026-27", "bins": 4},
    ).json()

    assert body["n_predictions"] == 6
    assert len(seen_priors) == 1
    prior = seen_priors[0]
    assert prior is not None
    # Prior reflects 2025-26 (6 games each for 1001 and 1002 at 60+ mins),
    # not 2027-28.
    by_code = {row["code"]: row for row in prior.to_dicts()}
    assert set(by_code) == {1001, 1002}
    assert by_code[1001]["prior_count"] == pytest.approx(108.0)
    assert by_code[1002]["prior_count"] == pytest.approx(24.0)


def test_defcon_probability_isolates_synthetic_history_override() -> None:
    # Pick a real 2025-26 code so any accidental disk leak would alter prob.
    real_prior = defcon.prior_season_defcon(
        api._load_all_seasons().filter(pl.col("season") == "2025-26"),
        min_minutes=60,
    ).filter(pl.col("prior_games") >= defcon.PRIOR_MIN_GAMES)
    real_code = int(real_prior.sort("prior_count", descending=True)["code"][0])

    synthetic = pl.DataFrame(
        [
            {
                **_game(1, r, defcon_hit=False, position="DEF"),
                "code": real_code,
                "defensive_contribution": 5,
            }
            for r in (1, 2, 3)
        ]
        + [
            {
                **_game(2, r, defcon_hit=False, position="DEF"),
                "code": 999_999_999,
                "defensive_contribution": 5,
            }
            for r in (1, 2, 3)
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )

    try:
        api.app.dependency_overrides[api.get_history] = lambda: synthetic
        api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame()
        api.app.dependency_overrides[api.get_teams] = _empty_teams
        api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()
        api.app.dependency_overrides[api.get_events] = _empty_events
        api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
        with TestClient(api.app) as isolated_client:
            probs = isolated_client.get("/players/defcon-probability").json()
            validation = isolated_client.get(
                "/players/defcon-probability-validation"
            ).json()

        by_el = {row["element"]: row["prob"] for row in probs}
        # Disk prior for real_code was not applied; synthetic players match.
        assert by_el[1] == pytest.approx(by_el[2])
        assert validation["n_predictions"] == 4
    finally:
        api.app.dependency_overrides.clear()


def _priced_history() -> pl.DataFrame:
    """Build history with distinct xG, xA, points, and changing GW prices."""
    rows = []
    # P1 (MID): historical price 7.0 in GW1-2, 7.3 in GW3-4; xG=0.5, xA=0.25.
    for round_ in (1, 2, 3, 4):
        rows.append(
            {
                **_game(1, round_, xgi=0.75, defcon_hit=True, position="MID"),
                "value": 70 if round_ <= 2 else 73,
                "total_points": 8,
                "expected_goals": 0.5,
                "expected_assists": 0.25,
                "expected_goal_involvements": 0.75,
                "code": 1001,
            }
        )
    # P2 (DEF): historical price 5.0; hits DefCon every game.
    for round_ in (1, 2, 3, 4):
        rows.append(
            {
                **_game(2, round_, xgi=0.2, defcon_hit=True, position="DEF"),
                "value": 50,
                "total_points": 6,
                "expected_goals": 0.1,
                "expected_assists": 0.1,
                "expected_goal_involvements": 0.2,
                "code": 1002,
            }
        )
    # P3 (DEF): historical price 4.5; tests null/zero/missing now_cost.
    for round_ in (1, 2, 3, 4):
        rows.append(
            {
                **_game(3, round_, xgi=0.1, defcon_hit=True, position="DEF"),
                "value": 45,
                "total_points": 4,
                "expected_goals": 0.05,
                "expected_assists": 0.05,
                "expected_goal_involvements": 0.1,
                "code": 1003,
            }
        )
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def test_live_bootstrap_cache_ttl_refresh_and_backoff_retains_last_good(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    api.app.dependency_overrides[api.get_history] = _priced_history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Liverpool"]}
    )

    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])

    calls = 0
    state = {"mode": "v1"}

    def fake_bootstrap() -> dict:
        nonlocal calls
        calls += 1
        if state["mode"] == "v1":
            return {
                "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
                "elements": [
                    {
                        "id": 1,
                        "web_name": "Wirtz",
                        "element_type": 3,
                        "team": 10,
                        "now_cost": 76,
                        "selected_by_percent": "21.4",
                        "status": "a",
                    }
                ],
            }
        if state["mode"] == "fail":
            raise requests.Timeout("upstream timeout")
        return {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "web_name": "Wirtz",
                    "element_type": 3,
                    "team": 10,
                    "now_cost": 78,
                    "selected_by_percent": "25.0",
                    "status": "d",
                }
            ],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: fake_bootstrap

    # First call populates the cache.
    first = client.get("/players/current-context").json()
    assert first[0]["price"] == pytest.approx(7.6)
    assert calls == 1

    # Second call within TTL hits cache without calling the fetcher.
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS - 1
    second = client.get("/players/current-context").json()
    assert second[0]["price"] == pytest.approx(7.6)
    assert calls == 1

    # Once TTL expires, a failing refresh keeps serving the last good snapshot
    # and enters error backoff.
    state["mode"] = "fail"
    clock["now"] += 2
    stale_ok = client.get("/players/current-context").json()
    assert stale_ok[0]["price"] == pytest.approx(7.6)
    assert calls == 2

    # Requests during error backoff do not hammer the upstream API.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS - 1
    backed_off = client.get("/players/current-context").json()
    assert backed_off[0]["price"] == pytest.approx(7.6)
    assert calls == 2

    # After backoff expires, a healthy refresh updates the cached snapshot.
    state["mode"] = "v2"
    clock["now"] += 2
    refreshed = client.get("/players/current-context").json()
    assert refreshed[0]["price"] == pytest.approx(7.8)
    assert refreshed[0]["status"] == "d"
    assert calls == 3


def test_live_bootstrap_initial_failure_falls_back_to_disk_with_backoff(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    api.app.dependency_overrides[api.get_history] = _priced_history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Liverpool"]}
    )

    disk_snapshot = pl.DataFrame(
        {
            "id": [1],
            "web_name": ["Wirtz"],
            "element_type": [3],
            "team": [10],
            "now_cost": [74],
            "selected_by_percent": ["18.0"],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_snapshot)

    clock = {"now": 500.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])

    calls = 0

    def failing_bootstrap() -> dict:
        nonlocal calls
        calls += 1
        raise requests.ConnectionError("dns failure")

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: failing_bootstrap

    first = client.get("/players/current-context").json()
    assert first[0]["price"] == pytest.approx(7.4)
    assert calls == 1

    # Stays on disk fallback during backoff window without re-fetching.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS - 5
    second = client.get("/players/current-context").json()
    assert second[0]["price"] == pytest.approx(7.4)
    assert calls == 1

    # Retries once backoff window elapses.
    clock["now"] += 10
    third = client.get("/players/current-context").json()
    assert third[0]["price"] == pytest.approx(7.4)
    assert calls == 2


@pytest.mark.parametrize(
    "bad_payload",
    [
        None,
        [],
        {},
        {"elements": None},
        {"elements": []},
        {"elements": "not-a-list"},
        {"elements": ["not-a-dict"]},
        {"elements": [{"web_name": "NoId"}]},
        {"elements": [{"id": None}]},
        {"elements": [{"id": True}]},
        {"elements": [{"id": 0}]},
        {"elements": [{"id": "1"}]},
    ],
)
def test_live_bootstrap_malformed_payload_falls_back_to_disk(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    bad_payload: object,
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    disk_snapshot = pl.DataFrame(
        {
            "id": [1],
            "web_name": ["DiskPlayer"],
            "element_type": [3],
            "team": [10],
            "now_cost": [74],
            "selected_by_percent": ["10.0"],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_snapshot)
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Liverpool"]}
    )
    # Supply matching-season events for dict payloads so season validation
    # passes and the malformed-elements guards in _parse_bootstrap_players run.
    valid_events = [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}]
    payload: object = (
        {"events": valid_events, **bad_payload}
        if isinstance(bad_payload, dict) and "events" not in bad_payload
        else bad_payload
    )
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: lambda: payload

    response = client.get("/players/current-context")
    assert response.status_code == 200
    rows = response.json()
    assert len(rows) == 1
    assert rows[0]["web_name"] == "DiskPlayer"
    assert rows[0]["price"] == pytest.approx(7.4)


def test_live_bootstrap_handles_mixed_and_null_fpl_field_types(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Arsenal"]}
    )

    def mixed_bootstrap() -> dict:
        return {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "code": 1001,
                    "web_name": "P1",
                    "element_type": 3,
                    "team": 10,
                    "now_cost": 76,
                    "selected_by_percent": "24.5",
                    "status": "d",
                    "chance_of_playing_next_round": 75,
                    "news": "  Knock - 75% chance  ",
                    "yellow_cards": 4,
                    "penalties_order": 1,
                    "corners_and_indirect_freekicks_order": None,
                    "direct_freekicks_order": 2,
                    "scout_risks": [{"nested": "ignored"}],
                },
                {
                    "id": 2,
                    "web_name": "P2",
                    "element_type": 2,
                    "team": 10,
                    "now_cost": None,
                    "selected_by_percent": "",
                    "status": "a",
                    "chance_of_playing_next_round": None,
                    "news": "",
                    "penalties_order": None,
                },
                {
                    "id": 3,
                    "selected_by_percent": "bad",
                    "news": None,
                },
            ],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: mixed_bootstrap

    rows = client.get("/players/current-context").json()
    by_el = {row["element"]: row for row in rows}
    assert by_el[1]["price"] == pytest.approx(7.6)
    assert by_el[1]["current_ownership"] == pytest.approx(24.5)
    assert by_el[1]["chance_of_playing_next_round"] == 75
    assert by_el[1]["news"] == "Knock - 75% chance"
    assert by_el[1]["penalties_order"] == 1
    assert by_el[1]["corners_order"] is None
    assert by_el[1]["direct_freekicks_order"] == 2
    assert by_el[2]["price"] is None
    assert by_el[2]["current_ownership"] is None
    assert by_el[2]["news"] is None
    assert by_el[3]["current_ownership"] is None


def test_live_bootstrap_cache_isolates_distinct_fetchers(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)

    def fetcher_a() -> dict:
        return {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [{"id": 1, "now_cost": 76}],
        }

    def fetcher_b() -> dict:
        return {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [{"id": 1, "now_cost": 82}],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: fetcher_a
    assert client.get("/players/current-context").json()[0]["price"] == pytest.approx(
        7.6
    )

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: fetcher_b
    assert client.get("/players/current-context").json()[0]["price"] == pytest.approx(
        8.2
    )


def test_live_price_overlay_recomputes_value_ratios_when_as_of_gw_omitted(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_history] = _priced_history
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            # P1 rose from 7.3 -> 7.6; P2 fell from 5.0 -> 4.8; P3 has 0/null
            # now_cost so it must fall back to historical price 4.5.
            "id": [1, 2, 3],
            "web_name": ["P1", "P2", "P3"],
            "element_type": [3, 2, 2],
            "team": [10, 10, 10],
            "now_cost": [76, 48, 0],
            "selected_by_percent": ["20.0", "15.0", "5.0"],
        }
    )

    # /players/form: all four *_per_million columns use live prices.
    form_rows = {
        row["element"]: row
        for row in client.get("/players/form", params={"window": 2}).json()
    }
    p1_form = form_rows[1]
    assert p1_form["price"] == pytest.approx(7.6)
    assert p1_form["window_xg90_per_million"] == pytest.approx(0.5 / 7.6)
    assert p1_form["window_xa90_per_million"] == pytest.approx(0.25 / 7.6)
    assert p1_form["window_xgi90_per_million"] == pytest.approx(0.75 / 7.6)
    assert p1_form["season_points_per_million"] == pytest.approx(32 / 7.6)

    p2_form = form_rows[2]
    assert p2_form["price"] == pytest.approx(4.8)
    assert p2_form["window_xgi90_per_million"] == pytest.approx(0.2 / 4.8)
    assert p2_form["season_points_per_million"] == pytest.approx(24 / 4.8)

    # P3 had now_cost=0 -> falls back to history price 4.5.
    p3_form = form_rows[3]
    assert p3_form["price"] == pytest.approx(4.5)
    assert p3_form["window_xgi90_per_million"] == pytest.approx(0.1 / 4.5)
    assert p3_form["season_points_per_million"] == pytest.approx(16 / 4.5)

    # /players/defcon: live prices + recomputed ratios.
    defcon_rows = {
        row["element"]: row
        for row in client.get("/players/defcon", params={"window": 2}).json()
    }
    assert defcon_rows[1]["price"] == pytest.approx(7.6)
    assert defcon_rows[1]["window_xgi90_per_million"] == pytest.approx(0.75 / 7.6)
    assert defcon_rows[1]["season_points_per_million"] == pytest.approx(32 / 7.6)
    assert defcon_rows[2]["price"] == pytest.approx(4.8)
    assert defcon_rows[3]["price"] == pytest.approx(4.5)

    # /players/defcon-probability: live prices + recomputed ratios.
    prob_rows = {
        row["element"]: row for row in client.get("/players/defcon-probability").json()
    }
    assert prob_rows[1]["price"] == pytest.approx(7.6)
    assert prob_rows[1]["window_xgi90_per_million"] == pytest.approx(0.75 / 7.6)
    assert prob_rows[1]["season_points_per_million"] == pytest.approx(32 / 7.6)
    assert prob_rows[2]["price"] == pytest.approx(4.8)
    assert prob_rows[2]["season_points_per_million"] == pytest.approx(24 / 4.8)
    assert prob_rows[3]["price"] == pytest.approx(4.5)

    # /players/current-context: reflects live now_cost directly.
    ctx_rows = {
        row["element"]: row for row in client.get("/players/current-context").json()
    }
    assert ctx_rows[1]["price"] == pytest.approx(7.6)
    assert ctx_rows[2]["price"] == pytest.approx(4.8)


def test_live_price_overlay_falls_back_when_player_missing_or_now_cost_null(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_history] = _priced_history
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            # P1 has null now_cost; P2 has negative now_cost; P3 is absent.
            "id": [1, 2],
            "now_cost": [None, -10],
        },
        schema={"id": pl.Int64, "now_cost": pl.Int64},
    )

    form_rows = {
        row["element"]: row
        for row in client.get("/players/form", params={"window": 2}).json()
    }
    assert form_rows[1]["price"] == pytest.approx(7.3)
    assert form_rows[1]["window_xgi90_per_million"] == pytest.approx(0.75 / 7.3)
    assert form_rows[2]["price"] == pytest.approx(5.0)
    assert form_rows[3]["price"] == pytest.approx(4.5)


@pytest.mark.parametrize("as_of_gw", [2, 4])
def test_explicit_as_of_gw_preserves_point_in_time_prices_and_ratios(
    client: TestClient, as_of_gw: int
) -> None:
    api.app.dependency_overrides[api.get_history] = _priced_history
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "now_cost": [99, 88],
            "selected_by_percent": ["30.0", "12.0"],
            "status": ["d", "a"],
        }
    )

    expected_p1_price = 7.0 if as_of_gw == 2 else 7.3
    expected_p1_points = 8 * as_of_gw

    # /players/form keeps point-in-time price and ratios even at the latest GW.
    form_rows = {
        row["element"]: row
        for row in client.get(
            "/players/form", params={"window": 2, "as_of_gw": as_of_gw}
        ).json()
    }
    p1 = form_rows[1]
    assert p1["price"] == pytest.approx(expected_p1_price)
    assert p1["window_xg90_per_million"] == pytest.approx(0.5 / expected_p1_price)
    assert p1["window_xa90_per_million"] == pytest.approx(0.25 / expected_p1_price)
    assert p1["window_xgi90_per_million"] == pytest.approx(0.75 / expected_p1_price)
    assert p1["season_points_per_million"] == pytest.approx(
        expected_p1_points / expected_p1_price
    )
    # Present-day overlay fields still attach regardless of as_of_gw.
    assert p1["current_ownership"] == pytest.approx(30.0)
    assert p1["status"] == "d"

    # /players/defcon keeps point-in-time price and ratios.
    defcon_rows = {
        row["element"]: row
        for row in client.get(
            "/players/defcon", params={"window": 2, "as_of_gw": as_of_gw}
        ).json()
    }
    assert defcon_rows[1]["price"] == pytest.approx(expected_p1_price)
    assert defcon_rows[1]["window_xgi90_per_million"] == pytest.approx(
        0.75 / expected_p1_price
    )
    assert defcon_rows[1]["season_points_per_million"] == pytest.approx(
        expected_p1_points / expected_p1_price
    )

    # /players/defcon-probability keeps point-in-time price and ratios.
    prob_rows = {
        row["element"]: row
        for row in client.get(
            "/players/defcon-probability", params={"as_of_gw": as_of_gw}
        ).json()
    }
    assert prob_rows[1]["price"] == pytest.approx(expected_p1_price)
    assert prob_rows[1]["window_xgi90_per_million"] == pytest.approx(
        0.75 / expected_p1_price
    )
    assert prob_rows[1]["season_points_per_million"] == pytest.approx(
        expected_p1_points / expected_p1_price
    )


def test_player_detail_keeps_historical_gameweek_prices_with_live_bootstrap(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    history = _priced_history().with_columns(pl.lit("2025-26").alias("season"))
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "code": 1001,
                    "now_cost": 80,
                    "status": "d",
                    "chance_of_playing_next_round": 75,
                    "news": "Minor knock",
                }
            ],
        }
    )

    detail = client.get("/players/1").json()
    assert [gw["price"] for gw in detail["gameweeks"]] == pytest.approx(
        [7.0, 7.0, 7.3, 7.3]
    )
    assert detail["status"] == "d"
    assert detail["chance_of_playing_next_round"] == 75
    assert detail["news"] == "Minor knock"


def test_live_bootstrap_deduplicates_duplicate_ids_and_normalises_bad_values(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    history = _priced_history().with_columns(pl.lit("2025-26").alias("season"))
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Liverpool"]}
    )
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda entry_id, event: {
            "picks": [
                {
                    "element": 1,
                    "position": 1,
                    "multiplier": 2,
                    "is_captain": True,
                    "is_vice_captain": False,
                }
            ]
        }
    )
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "code": 1001,
                    "web_name": "OldWirtz",
                    "element_type": 3,
                    "team": 10,
                    "now_cost": 74,
                    "status": "i",
                    "news": "Old injury",
                },
                {
                    "id": 1,
                    "code": 1001,
                    "web_name": "Wirtz",
                    "element_type": 3,
                    "team": 10,
                    "now_cost": 76,
                    "status": "a",
                    "news": ["not-a-string"],
                    "yellow_cards": 2**128,
                },
                {
                    "id": 2,
                    "code": 1002,
                    "web_name": "ZeroCost",
                    "element_type": 2,
                    "team": 10,
                    "now_cost": 0,
                    "status": False,
                },
            ],
        }
    )

    ctx = client.get("/players/current-context").json()
    assert [row["element"] for row in ctx] == [1, 2]
    assert ctx[0]["web_name"] == "Wirtz"
    assert ctx[0]["price"] == pytest.approx(7.6)
    assert ctx[0]["news"] is None
    assert ctx[0]["yellow_cards"] is None
    assert ctx[1]["price"] is None
    assert ctx[1]["status"] is None

    form_rows = client.get("/players/form", params={"window": 2}).json()
    p1_form = [row for row in form_rows if row["element"] == 1]
    assert len(p1_form) == 1
    assert p1_form[0]["price"] == pytest.approx(7.6)
    assert p1_form[0]["status"] == "a"

    defcon_rows = client.get("/players/defcon", params={"window": 2}).json()
    assert len([row for row in defcon_rows if row["element"] == 1]) == 1

    prob_rows = client.get("/players/defcon-probability").json()
    assert len([row for row in prob_rows if row["element"] == 1]) == 1

    detail = client.get("/players/1").json()
    assert detail["status"] == "a"
    assert detail["news"] is None

    team = client.get("/fpl-team/123").json()
    assert team["owned_elements"] == [1]
    assert len(team["picks"]) == 1
    assert team["picks"][0]["web_name"] == "Wirtz"


def test_live_bootstrap_overflow_id_falls_back_to_disk(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    disk_snapshot = pl.DataFrame(
        {
            "id": [1],
            "web_name": ["DiskPlayer"],
            "element_type": [3],
            "team": [10],
            "now_cost": [74],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_snapshot)
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: {"elements": [{"id": 2**128, "now_cost": 76}]}
    )

    rows = client.get("/players/current-context").json()
    assert len(rows) == 1
    assert rows[0]["web_name"] == "DiskPlayer"
    assert rows[0]["price"] == pytest.approx(7.4)


def test_live_bootstrap_coalesces_cold_fetches_and_serves_stale_while_refreshing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    expected_season = api._current_season()
    start_year = int(expected_season.split("-")[0])
    season_events = [{"id": 1, "deadline_time": f"{start_year}-08-15T17:30:00Z"}]

    calls = 0
    cold_started = threading.Event()
    cold_release = threading.Event()
    warm_started = threading.Event()
    warm_release = threading.Event()

    def slow_bootstrap() -> dict:
        nonlocal calls
        calls += 1
        call_num = calls
        if call_num == 1:
            cold_started.set()
            assert cold_release.wait(timeout=5)
            return {"events": season_events, "elements": [{"id": 1, "now_cost": 76}]}
        warm_started.set()
        assert warm_release.wait(timeout=5)
        return {"events": season_events, "elements": [{"id": 1, "now_cost": 79}]}

    # Cold start: two concurrent callers coalesce into one upstream fetch.
    cold_results: list[pl.DataFrame] = []

    def load_players(*, expected_failed: bool = False) -> pl.DataFrame:
        live = api._load_live_bootstrap(slow_bootstrap)
        assert live.players is not None
        assert live.failed is expected_failed
        return live.players

    waiter_entered = threading.Event()
    orig_wait = api._LIVE_BOOTSTRAP_CONDITION.wait

    def traced_wait(timeout: float | None = None) -> bool:
        waiter_entered.set()
        return orig_wait(timeout=timeout)

    monkeypatch.setattr(api._LIVE_BOOTSTRAP_CONDITION, "wait", traced_wait)

    def run_cold() -> None:
        cold_results.append(load_players())

    t1 = threading.Thread(target=run_cold)
    t2 = threading.Thread(target=run_cold)
    t1.start()
    assert cold_started.wait(timeout=5)
    t2.start()
    assert waiter_entered.wait(timeout=5)
    cold_release.set()
    t1.join(timeout=5)
    t2.join(timeout=5)
    assert calls == 1
    assert len(cold_results) == 2
    assert all(frame["now_cost"].to_list() == [76] for frame in cold_results)

    # Warm refresh: while one thread refreshes after TTL expiry, a concurrent
    # caller returns the stale snapshot immediately without blocking on I/O.
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    warm_result: list[pl.DataFrame] = []

    def run_warm_refresh() -> None:
        warm_result.append(load_players())

    refresher = threading.Thread(target=run_warm_refresh)
    refresher.start()
    assert warm_started.wait(timeout=5)

    non_blocking = load_players(expected_failed=True)
    assert non_blocking["now_cost"].to_list() == [76]
    assert calls == 2

    warm_release.set()
    refresher.join(timeout=5)
    assert warm_result[0]["now_cost"].to_list() == [79]
    assert load_players()["now_cost"].to_list() == [79]
    assert calls == 2


def test_live_dependencies_flag_stale_data_during_inflight_refresh(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    calls = 0
    refresh_started = threading.Event()
    refresh_release = threading.Event()

    def bootstrap() -> dict:
        nonlocal calls
        calls += 1
        if calls == 1:
            return {
                "elements": [{"id": 1, "now_cost": 76}],
                "events": [_event(2, "2026-08-21T17:30:00Z", next_=True)],
            }
        refresh_started.set()
        assert refresh_release.wait(timeout=5)
        return {
            "elements": [{"id": 1, "now_cost": 79}],
            "events": [_event(3, "2026-08-28T17:30:00Z", next_=True)],
        }

    initial_req = Request({"type": "http"})
    initial_players = api.get_players_snapshot(initial_req, bootstrap, "2026-27")
    assert initial_players["now_cost"].to_list() == [76]
    assert getattr(initial_req.state, "live_data_degraded", False) is False

    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    refresher_outcome: list[tuple[int, bool]] = []

    def run_refresh() -> None:
        req = Request({"type": "http"})
        players = api.get_players_snapshot(req, bootstrap, "2026-27")
        refresher_outcome.append(
            (
                int(players["now_cost"][0]),
                getattr(req.state, "live_data_degraded", False),
            )
        )

    refresher = threading.Thread(target=run_refresh)
    refresher.start()
    try:
        assert refresh_started.wait(timeout=5)

        players_req = Request({"type": "http"})
        events_req = Request({"type": "http"})
        stale_players = api.get_players_snapshot(players_req, bootstrap, "2026-27")
        stale_events = api.get_events(events_req, bootstrap, "2026-27")

        assert stale_players["now_cost"].to_list() == [76]
        assert getattr(players_req.state, "live_data_degraded", False) is True
        assert stale_events["id"].to_list() == [2]
        assert getattr(events_req.state, "live_data_degraded", False) is True
    finally:
        refresh_release.set()
        refresher.join(timeout=5)

    assert refresher_outcome == [(79, False)]

    recovered_req = Request({"type": "http"})
    recovered_players = api.get_players_snapshot(recovered_req, bootstrap, "2026-27")
    assert recovered_players["now_cost"].to_list() == [79]
    assert getattr(recovered_req.state, "live_data_degraded", False) is False


def test_live_dependencies_flag_only_degraded_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    disk_players = pl.DataFrame({"id": [1], "now_cost": [70]})
    disk_events = pl.DataFrame([_event(1, "2026-08-14T17:30:00Z", next_=True)])
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_players)
    monkeypatch.setattr(api, "_load_events", lambda: disk_events)
    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])
    live_events: list[dict] = [_event(2, "2026-08-21T17:30:00Z", next_=True)]
    state: dict[str, dict | None] = {"payload": None}

    def bootstrap() -> dict:
        payload = state["payload"]
        if payload is None:
            raise requests.ConnectionError("offline")
        return payload

    def load() -> tuple[int, bool, int, bool]:
        """Return each dependency's value with whether it flagged the request."""
        players_request = Request({"type": "http"})
        events_request = Request({"type": "http"})
        players = api.get_players_snapshot(players_request, bootstrap, "2026-27")
        events = api.get_events(events_request, bootstrap, "2026-27")
        return (
            players["now_cost"][0],
            getattr(players_request.state, "live_data_degraded", False),
            events["id"][0],
            getattr(events_request.state, "live_data_degraded", False),
        )

    # A cold outage serves disk data, including during the error backoff.
    assert load() == (70, True, 1, True)
    assert load() == (70, True, 1, True)

    # Recovery clears the flag, and it stays clear on cache hits.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS + 1
    state["payload"] = _live_bootstrap(live_events)
    assert load() == (100, False, 2, False)
    assert load() == (100, False, 2, False)

    # A failed refresh serves the last good live data but flags it as stale.
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    state["payload"] = None
    assert load() == (100, True, 2, True)
    assert load() == (100, True, 2, True)

    # Unusable events only degrade the views that read them.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS + 1
    state["payload"] = _live_bootstrap([_event(2, "2026-08-21T17:30:00Z")])
    assert load() == (100, False, 1, True)

    # Another season's payload discards cached live players and events alike,
    # and stays degraded on disk data through the error backoff.
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    state["payload"] = _live_bootstrap(live_events)
    assert load() == (100, False, 2, False)
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    state["payload"] = _live_bootstrap([_event(3, "2027-08-20T17:30:00Z", next_=True)])
    assert load() == (70, True, 1, True)
    assert load() == (70, True, 1, True)

    # A later outage must not resurrect the discarded frames.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS + 1
    state["payload"] = None
    assert load() == (70, True, 1, True)


def test_historical_endpoints_never_fill_snapshot_gaps_with_current_fixtures(
    client: TestClient,
) -> None:
    history = pl.DataFrame(
        [
            row
            for r in (1, 2)
            for row in (
                {
                    **_game(1, r, xgi=0.3, defcon_hit=True, position="DEF"),
                    "season": "2026-27",
                    "code": 1001,
                    "team": 10,
                    "team_name": "Chelsea",
                    "fixture": r,
                    "opponent_team": 20,
                    "was_home": True,
                    "team_h_score": 2,
                    "team_a_score": 1,
                },
                {
                    **_game(2, r, xgi=0.2, defcon_hit=False, position="DEF"),
                    "season": "2026-27",
                    "code": 1002,
                    "team": 20,
                    "team_name": "Opponent",
                    "fixture": r,
                    "opponent_team": 10,
                    "was_home": False,
                    "team_h_score": 2,
                    "team_a_score": 1,
                },
            )
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    teams = pl.DataFrame(
        {
            "id": [10, 20],
            "name": ["Chelsea", "Opponent"],
            "short_name": ["CHE", "OPP"],
        }
    )
    # Current fixtures carry revised FDR (5) for GW2 and GW3.
    current_fixtures = pl.DataFrame(
        {
            "id": [101, 102],
            "event": [2, 3],
            "kickoff_time": [
                "2026-08-29T14:00:00Z",
                "2026-09-12T14:00:00Z",
            ],
            "team_h": [10, 10],
            "team_a": [20, 20],
            "team_h_difficulty": [5, 5],
            "team_a_difficulty": [4, 4],
            "finished": [True, False],
            "started": [True, False],
        }
    )
    # Only GW1 has an archived snapshot (with original FDR 2 for GW2 and GW3).
    fixture_snapshots = pl.DataFrame(
        {
            "as_of_gw": [1, 1],
            "id": [101, 102],
            "event": [2, 3],
            "kickoff_time": [
                "2026-08-29T14:00:00Z",
                "2026-09-12T14:00:00Z",
            ],
            "team_h": [10, 10],
            "team_a": [20, 20],
            "team_h_difficulty": [2, 2],
            "team_a_difficulty": [4, 4],
            "finished": [False, False],
            "started": [False, False],
        }
    )

    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides[api.get_teams] = lambda: teams
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: current_fixtures
    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: fixture_snapshots

    # At as_of_gw=1, every historical endpoint uses the GW1 snapshot (FDR 2).
    for path in (
        "/players/form",
        "/players/defcon",
        "/players/defcon-probability",
    ):
        rows = client.get(path, params={"as_of_gw": 1}).json()
        row = next(item for item in rows if item["element"] == 1)
        assert row["avg_fdr"] == pytest.approx(2.0), path
        assert row["next_fdr"] == 2, path
        assert [item["fdr"] for item in row["next_fixtures"]] == [2, 2], path

    clubs_gw1 = client.get("/clubs/form", params={"as_of_gw": 1}).json()
    club_gw1 = next(item for item in clubs_gw1 if item["team_name"] == "Chelsea")
    assert club_gw1["avg_fdr"] == pytest.approx(2.0)
    assert [item["fdr"] for item in club_gw1["next_fixtures"]] == [2, 2]

    detail_gw1 = client.get("/players/1", params={"as_of_gw": 1}).json()
    assert [item["fdr"] for item in detail_gw1["next_fixtures"]] == [2, 2]

    # Never use revised FDR for a missing observation in a captured season.
    for path in (
        "/players/form",
        "/players/defcon",
        "/players/defcon-probability",
    ):
        rows = client.get(path, params={"as_of_gw": 2}).json()
        row = next(item for item in rows if item["element"] == 1)
        assert row["avg_fdr"] is None, path
        assert row["next_fdr"] is None, path
        assert row["next_fixtures"] == [], path

    clubs_gw2 = client.get("/clubs/form", params={"as_of_gw": 2}).json()
    club_gw2 = next(item for item in clubs_gw2 if item["team_name"] == "Chelsea")
    assert club_gw2["avg_fdr"] is None
    assert club_gw2["next_fixtures"] == []

    detail_gw2 = client.get("/players/1", params={"as_of_gw": 2}).json()
    assert detail_gw2["next_fixtures"] == []


def test_overriding_fixtures_data_alone_ignores_disk_fixture_snapshots(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [6, 5], "name": ["T", "Opponent"], "short_name": ["TTT", "OPP"]}
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [1],
            "event": [2],
            "team_h": [6],
            "team_a": [5],
            "team_h_difficulty": [5],
            "team_a_difficulty": [2],
        }
    )

    row = client.get("/players/form", params={"as_of_gw": 1}).json()[0]

    assert row["avg_fdr"] == pytest.approx(5.0)
    assert row["next_fdr"] == 5


def test_real_2026_27_historical_fdr_uses_point_in_time_snapshots() -> None:
    data_dir = Path("data/2026-27")
    players_on_disk = data.load_players(data_dir)
    teams_on_disk = data.load_teams(data_dir)
    fixtures_on_disk = data.load_fixtures(data_dir)
    snapshots_on_disk = data.load_fixture_snapshots(data_dir)
    history = data.load_enriched(data_dir)
    gw1_chelsea = set(
        history.filter((pl.col("team_name") == "Chelsea") & (pl.col("round") == 1))[
            "element"
        ].to_list()
    )
    gw15_chelsea = set(
        history.filter((pl.col("team_name") == "Chelsea") & (pl.col("round") == 15))[
            "element"
        ].to_list()
    )
    chelsea_element = min(gw1_chelsea & gw15_chelsea)

    api.app.dependency_overrides.clear()
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides[api.get_teams] = lambda: teams_on_disk
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: fixtures_on_disk
    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: snapshots_on_disk
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: players_on_disk
    api.app.dependency_overrides[api.get_events] = _empty_events
    try:
        with TestClient(api.app) as real_client:
            clubs_gw1 = real_client.get("/clubs/form", params={"as_of_gw": 1}).json()
            chelsea_gw1 = next(
                row for row in clubs_gw1 if row["team_name"] == "Chelsea"
            )
            assert chelsea_gw1["avg_fdr"] == pytest.approx(3.0)
            assert chelsea_gw1["next_fixtures"][0]["gw"] == 2
            assert chelsea_gw1["next_fixtures"][0]["fdr"] == 2

            clubs_gw15 = real_client.get("/clubs/form", params={"as_of_gw": 15}).json()
            chelsea_gw15 = next(
                row for row in clubs_gw15 if row["team_name"] == "Chelsea"
            )
            assert chelsea_gw15["avg_fdr"] == pytest.approx(2.4)
            assert chelsea_gw15["next_fixtures"][0]["gw"] == 16
            assert chelsea_gw15["next_fixtures"][0]["fdr"] == 3

            for path in (
                "/players/form",
                "/players/defcon",
                "/players/defcon-probability",
            ):
                rows = real_client.get(path, params={"as_of_gw": 1}).json()
                chelsea_player = next(
                    row for row in rows if row["team_name"] == "Chelsea"
                )
                assert chelsea_player["avg_fdr"] == pytest.approx(3.0), path
                assert chelsea_player["next_fdr"] == 2, path

            detail_gw1 = real_client.get(
                f"/players/{chelsea_element}", params={"as_of_gw": 1}
            ).json()
            assert detail_gw1["next_fixtures"][0]["gw"] == 2
            assert detail_gw1["next_fixtures"][0]["fdr"] == 2

            detail_gw15 = real_client.get(
                f"/players/{chelsea_element}", params={"as_of_gw": 15}
            ).json()
            assert detail_gw15["next_fixtures"][0]["gw"] == 16
            assert detail_gw15["next_fixtures"][0]["fdr"] == 3
    finally:
        api.app.dependency_overrides.clear()
        api._clear_live_bootstrap_cache()


def test_player_detail_returns_metadata_only_for_snapshot_player_without_history(
    historical_client: TestClient,
) -> None:
    archived = api.app.dependency_overrides[api.get_all_seasons]().filter(
        ~((pl.col("season") == "2026-27") & (pl.col("element") == 7))
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "name": ["Arsenal", "Chelsea"],
            "short_name": ["ARS", "CHE"],
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [10, 11],
            "event": [2, 3],
            "kickoff_time": [
                "2026-08-22T15:00:00Z",
                "2026-08-29T15:00:00Z",
            ],
            "team_h": [1, 2],
            "team_a": [2, 1],
            "team_h_difficulty": [4, 3],
            "team_a_difficulty": [4, 3],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [70, 99],
            "code": [500, 9900],
            "web_name": ["ReturningSaka", "BrandNew"],
            "element_type": [3, 2],
            "team": [1, 2],
            "status": ["d", "a"],
            "chance_of_playing_next_round": [75, None],
            "news": ["Knock", ""],
            "yellow_cards": [1, 0],
            "penalties_order": [1, None],
            "corners_and_indirect_freekicks_order": [2, None],
            "direct_freekicks_order": [None, 1],
        }
    )

    # Returning player with prior archived seasons (matched by code) and no
    # current-season rows yet. Omitting as_of_gw overlays the live club.
    returning = historical_client.get("/players/70")
    assert returning.status_code == 200
    returning_body = returning.json()
    assert returning_body["element"] == 70
    assert returning_body["code"] == 500
    assert returning_body["as_of_gw"] == 2
    assert returning_body["web_name"] == "ReturningSaka"
    assert returning_body["position"] == "MID"
    assert returning_body["team_name"] == "Arsenal"
    assert returning_body["selected_season"] == "2026-27"
    assert returning_body["available_seasons"] == ["2024-25", "2025-26", "2026-27"]
    assert returning_body["gameweeks"] == []
    assert [s["season"] for s in returning_body["seasons"]] == ["2024-25", "2025-26"]
    assert [f["gw"] for f in returning_body["next_fixtures"]] == [3]
    assert returning_body["next_fixtures"][0]["opponent_short_name"] == "CHE"
    assert returning_body["status"] == "d"
    assert returning_body["chance_of_playing_next_round"] == 75
    assert returning_body["news"] == "Knock"
    assert returning_body["yellow_cards"] == 1
    assert returning_body["penalties_order"] == 1
    assert returning_body["corners_order"] == 2
    assert returning_body["direct_freekicks_order"] is None

    # Brand-new signing with zero rows across every season.
    brand_new = historical_client.get("/players/99")
    assert brand_new.status_code == 200
    brand_new_body = brand_new.json()
    assert brand_new_body["element"] == 99
    assert brand_new_body["web_name"] == "BrandNew"
    assert brand_new_body["position"] == "DEF"
    assert brand_new_body["team_name"] == "Chelsea"
    assert brand_new_body["available_seasons"] == ["2026-27"]
    assert brand_new_body["gameweeks"] == []
    assert brand_new_body["seasons"] == []
    assert [f["gw"] for f in brand_new_body["next_fixtures"]] == [3]
    assert brand_new_body["next_fixtures"][0]["opponent_short_name"] == "ARS"
    assert brand_new_body["direct_freekicks_order"] == 1

    # An explicit cutoff, even the latest gameweek, must not reveal the club
    # or fixtures that only the present-day snapshot knows.
    for element, live_body in ((70, returning_body), (99, brand_new_body)):
        for as_of_gw in (1, 2):
            response = historical_client.get(
                f"/players/{element}", params={"as_of_gw": as_of_gw}
            )
            assert response.status_code == 200
            assert response.json() == {
                **live_body,
                "as_of_gw": as_of_gw,
                "team_name": None,
                "next_fixtures": [],
            }

    # Future cutoff validation and archived/unknown 404s remain enforced.
    assert (
        historical_client.get("/players/99", params={"as_of_gw": 9}).status_code == 422
    )
    assert (
        historical_client.get("/players/99", params={"season": "2025-26"}).status_code
        == 404
    )
    assert historical_client.get("/players/999").status_code == 404


def test_player_detail_returns_metadata_only_before_players_first_gw_row(
    historical_client: TestClient,
) -> None:
    # Remove GW1 row for element 7 in 2026-27 so their first row is GW2.
    archived = api.app.dependency_overrides[api.get_all_seasons]().filter(
        ~(
            (pl.col("season") == "2026-27")
            & (pl.col("element") == 7)
            & (pl.col("round") == 1)
        )
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "name": ["Arsenal", "Chelsea"],
            "short_name": ["ARS", "CHE"],
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [10],
            "event": [2],
            "kickoff_time": ["2026-08-22T15:00:00Z"],
            "team_h": [1],
            "team_a": [2],
            "team_h_difficulty": [4],
            "team_a_difficulty": [3],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [7],
            "code": [500],
            "web_name": ["Saka"],
            "element_type": [3],
            "team": [1],
            "status": ["a"],
        }
    )

    gw1 = historical_client.get("/players/7", params={"as_of_gw": 1})
    assert gw1.status_code == 200
    body = gw1.json()
    assert body["as_of_gw"] == 1
    assert body["web_name"] == "Saka"
    assert body["position"] == "MID"
    assert body["gameweeks"] == []
    assert [s["season"] for s in body["seasons"]] == ["2024-25", "2025-26"]
    # The club is only known from the later GW2 row and the live snapshot.
    assert body["team_name"] is None
    assert body["next_fixtures"] == []

    # GW2 returns the actual gameweek row and its club as normal.
    gw2 = historical_client.get("/players/7", params={"as_of_gw": 2})
    assert gw2.status_code == 200
    assert [row["round"] for row in gw2.json()["gameweeks"]] == [2]
    assert gw2.json()["team_name"] is not None

    # Without a snapshot row, the later history only labels the player.
    api.app.dependency_overrides[api.get_players_snapshot] = pl.DataFrame
    unlisted = historical_client.get("/players/7", params={"as_of_gw": 1})
    assert unlisted.status_code == 200
    assert unlisted.json()["web_name"] == gw2.json()["web_name"]
    assert unlisted.json()["position"] == gw2.json()["position"]
    assert unlisted.json()["team_name"] is None
    assert unlisted.json()["next_fixtures"] == []

    # A later transfer in the live snapshot must not change earlier cutoffs.
    transferred_players = pl.DataFrame(
        {
            "id": [7],
            "code": [700],
            "web_name": ["Saka"],
            "element_type": [3],
            "team": [2],
        }
    )
    transferred_fixtures = pl.DataFrame(
        {
            "event": [1, 2, 2],
            "team_h": [1, 1, 2],
            "team_a": [2, 3, 3],
            "team_h_difficulty": [3, 2, 4],
            "team_a_difficulty": [4, 5, 2],
            "finished": [True, False, False],
        }
    )
    transferred_teams = pl.DataFrame(
        {
            "id": [1, 2, 3],
            "name": ["Arsenal", "Chelsea", "Leeds"],
            "short_name": ["ARS", "CHE", "LEE"],
        }
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: transferred_players
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: transferred_fixtures
    api.app.dependency_overrides[api.get_teams] = lambda: transferred_teams
    gw1_transferred = historical_client.get("/players/7", params={"as_of_gw": 1})
    assert gw1_transferred.status_code == 200
    transferred_body = gw1_transferred.json()
    assert transferred_body["team_name"] is None
    assert transferred_body["next_fixtures"] == []

    # Archived season without rows at the requested cutoff still returns 404.
    archived_no_gw1 = archived.filter(
        ~((pl.col("season") == "2025-26") & (pl.col("round") == 1))
    )
    api.app.dependency_overrides[api.get_all_seasons] = lambda: archived_no_gw1
    assert (
        historical_client.get(
            "/players/7", params={"season": "2025-26", "as_of_gw": 1}
        ).status_code
        == 404
    )


@pytest.mark.usefixtures("pinned_archive_season")
def test_default_snapshot_player_detail_before_first_appearance_returns_metadata(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api._clear_live_bootstrap_cache()

    history = api._load_history()
    late_arrivals = (
        history.group_by("element")
        .agg(
            pl.col("round").min().alias("first_round"),
            pl.col("web_name").first().alias("web_name"),
        )
        .filter(pl.col("first_round") > 1)
        .sort("element")
    )
    assert not late_arrivals.is_empty()
    late_element = int(late_arrivals["element"][0])
    late_name = str(late_arrivals["web_name"][0])

    with TestClient(api.app) as default_client:
        response = default_client.get(
            f"/players/{late_element}", params={"as_of_gw": 1}
        )
        assert response.status_code == 200
        body = response.json()
        assert body["element"] == late_element
        assert body["as_of_gw"] == 1
        assert body["web_name"] == late_name
        assert body["position"] is not None
        assert body["team_name"] is None
        assert body["gameweeks"] == []
        assert body["next_fixtures"] == []
        assert body["selected_season"] not in {s["season"] for s in body["seasons"]}
        assert body["selected_season"] in body["available_seasons"]

        assert (
            default_client.get("/players/999999", params={"as_of_gw": 1}).status_code
            == 404
        )


def _expected_points_history() -> pl.DataFrame:
    """Build four gameweeks of club 10 hosting club 20."""
    rows = [
        {
            **_game(element, round_, xgi=0.5),
            "expected_goals": 0.5,
            "team": team,
            "team_name": name,
            "fixture": round_,
            "was_home": team == 10,
        }
        for round_ in (1, 2, 3, 4)
        for element, team, name in ((1, 10, "Arsenal"), (2, 20, "Chelsea"))
    ]
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def _expected_points_fixtures(*events: int) -> pl.DataFrame:
    return pl.DataFrame(
        {
            "id": list(range(1, len(events) + 1)),
            "event": list(events),
            "kickoff_time": ["2026-09-01T14:00:00Z"] * len(events),
            "team_h": [10] * len(events),
            "team_a": [20] * len(events),
            "team_h_difficulty": [3] * len(events),
            "team_a_difficulty": [3] * len(events),
        }
    )


@pytest.fixture
def points_client(client: TestClient) -> TestClient:
    overrides = api.app.dependency_overrides
    overrides[api.get_history] = _expected_points_history
    overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )
    overrides[api.get_fixtures_data] = lambda: _expected_points_fixtures(3, 5, 6, 6)
    return client


def _expected_points(client: TestClient, **params: int) -> dict[int, tuple]:
    rows = client.get("/players/form", params={"window": 2, **params}).json()
    return {
        row["element"]: (row["expected_points_gw"], row["expected_points"])
        for row in rows
    }


def test_form_expected_points_follow_the_planning_gameweek(
    points_client: TestClient,
) -> None:
    next_gw = _expected_points(points_client)
    # GW5 has locked but is not archived yet, so managers plan for GW6.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(5, "2026-07-31T10:00:00Z", current=True),
            _event(6, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    planning = _expected_points(points_client)
    historical = _expected_points(points_client, as_of_gw=4)

    assert next_gw[1][0] == 5
    assert next_gw[1][1] > 0
    # GW6 is a double at the same venue.
    assert planning[1] == (6, pytest.approx(2 * next_gw[1][1]))
    assert historical == next_gw


def test_form_expected_points_zero_unavailable_players_only_when_live(
    points_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "team": [10, 20],
            "status": ["i", "d"],
            "chance_of_playing_next_round": [None, 0],
        }
    )

    live = _expected_points(points_client)
    historical = _expected_points(points_client, as_of_gw=4)

    assert live == {1: (5, 0.0), 2: (5, 0.0)}
    assert all(points > 0 for _, points in historical.values())


def test_form_expected_points_use_the_live_club(points_client: TestClient) -> None:
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [1], "team": [30], "status": ["a"]}
    )

    # Player 1 has joined a club without a GW5 fixture.
    assert _expected_points(points_client)[1] == (5, 0.0)
    assert _expected_points(points_client, as_of_gw=4)[1][1] > 0


def test_form_expected_points_use_the_archived_schedule_for_past_gameweeks(
    points_client: TestClient,
) -> None:
    # GW3 was scheduled as a double when GW2 finished.
    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: (
        _expected_points_fixtures(3, 3).with_columns(pl.lit(2).alias("as_of_gw"))
    )

    past = _expected_points(points_client, as_of_gw=2)
    assert past[1][0] == 3
    api.app.dependency_overrides[api.get_fixture_snapshots] = pl.DataFrame
    single = _expected_points(points_client, as_of_gw=2)
    assert past[1][1] == pytest.approx(2 * single[1][1])


def test_form_expected_points_are_null_without_known_fixtures(
    points_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_fixtures_data] = pl.DataFrame

    rows = points_client.get("/players/form", params={"window": 2}).json()
    assert set(_expected_points(points_client).values()) == {(None, None)}
    for row in rows:
        assert row["expected_points_breakdown"] is None
        assert row["expected_points_per_million"] is None
        assert row["expected_points_3gw"] is None
        assert row["expected_points_5gw"] is None


def test_form_expected_points_include_breakdown_value_and_horizons(
    points_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    rows = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }
    p1 = rows[1]
    assert p1["expected_points_gw"] == 5
    assert p1["expected_points"] > 0
    assert p1["expected_points_per_million"] == pytest.approx(
        p1["expected_points"] / p1["price"]
    )
    breakdown = p1["expected_points_breakdown"]
    assert breakdown is not None
    assert set(breakdown.keys()) == {
        "goals",
        "assists",
        "appearance",
        "clean_sheet",
        "conceded",
        "defcon",
        "bonus",
        "saves",
    }
    assert sum(breakdown.values()) == pytest.approx(p1["expected_points"])
    # Identical venue/opponent each GW, so 3-GW = 3x and 5-GW = 5x.
    assert p1["expected_points_3gw"] == pytest.approx(3 * p1["expected_points"])
    assert p1["expected_points_5gw"] == pytest.approx(5 * p1["expected_points"])

    # Unavailable player on live view zeroes every xPts field; historical keeps
    # them intact.
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "team": [10],
            "status": ["i"],
            "chance_of_playing_next_round": [0],
        }
    )
    live_p1 = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    assert live_p1["expected_points"] == 0.0
    assert live_p1["expected_points_per_million"] == 0.0
    assert live_p1["expected_points_3gw"] == 0.0
    assert live_p1["expected_points_5gw"] == 0.0
    assert all(val == 0.0 for val in live_p1["expected_points_breakdown"].values())

    hist_p1 = {
        row["element"]: row
        for row in points_client.get(
            "/players/form", params={"window": 2, "as_of_gw": 4}
        ).json()
    }[1]
    assert hist_p1["expected_points"] > 0
    assert hist_p1["expected_points_3gw"] > hist_p1["expected_points"]
    assert hist_p1["expected_points_5gw"] > hist_p1["expected_points_3gw"]
    assert hist_p1["expected_points_per_million"] == pytest.approx(
        hist_p1["expected_points"] / hist_p1["price"]
    )


def test_form_expected_points_allows_null_1gw_with_populated_multi_gw(
    points_client: TestClient,
) -> None:
    # No GW5 fixture, but GW6 and GW8 are scheduled.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(6, 8)
    )
    rows = points_client.get("/players/form", params={"window": 2}).json()
    for row in rows:
        assert row["expected_points"] is None
        assert row["expected_points_gw"] is None
        assert row["expected_points_breakdown"] is None
        assert row["expected_points_per_million"] is None
        assert row["expected_points_3gw"] > 0
        assert row["expected_points_5gw"] > row["expected_points_3gw"]


def _validation_expected_points_history(rounds: int = 11) -> pl.DataFrame:
    rows = []
    for round_ in range(1, rounds + 1):
        for team in (10, 20):
            for idx, position in enumerate(("GK", "DEF", "MID", "FWD")):
                attacks = position in ("MID", "FWD")
                rows.append(
                    {
                        **_game(
                            team * 10 + idx,
                            round_,
                            xgi=0.5 if attacks else 0.0,
                            defcon_hit=None if position == "GK" else (round_ % 2 == 0),
                            position=position,
                        ),
                        "expected_goals": 0.5 if attacks else 0.0,
                        "expected_goals_conceded": 1.0,
                        "total_points": idx + (2 if team == 10 else 1),
                        "team": team,
                        "team_name": "Arsenal" if team == 10 else "Chelsea",
                        "team_h": 10,
                        "team_a": 20,
                        "fixture": round_,
                        "was_home": team == 10,
                        "bonus": 0,
                        "saves": 3 if position == "GK" else 0,
                    }
                )
    return pl.DataFrame(rows, schema_overrides={"defcon_hit": pl.Boolean})


def test_expected_points_validation_supports_horizons_and_ep_next(
    client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_history] = _validation_expected_points_history
    api.app.dependency_overrides[api.get_player_snapshots] = lambda: pl.DataFrame(
        {
            "as_of_gw": [6, 6, 6, 6],
            "ep_next_gw": [7, 7, 7, 7],
            "element": [101, 102, 103, 201],
            "ep_next": [4.0, 5.0, 6.0, 3.0],
            "status": ["a", "a", "i", "a"],
            "chance_of_playing_next_round": [None, None, 0, None],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )

    one_gw = client.get("/players/expected-points-validation").json()
    assert one_gw["horizon"] == 1
    assert one_gw["top_k"] == 11
    assert one_gw["n_gameweeks"] == 5
    assert one_gw["n_predictions"] == 40
    assert [row["signal"] for row in one_gw["signals"]] == [
        "expected_points",
        "projected_xgi",
        "est_xgi90",
    ]
    assert one_gw["ep_next_n_gameweeks"] == 1
    assert one_gw["ep_next_n_predictions"] == 4
    assert [row["signal"] for row in one_gw["ep_next_signals"]] == [
        "available_expected_points",
        "expected_points",
        "ep_next",
        "projected_xgi",
    ]

    three_gw = client.get(
        "/players/expected-points-validation", params={"horizon": 3}
    ).json()
    assert three_gw["horizon"] == 3
    assert three_gw["n_gameweeks"] == 3
    assert three_gw["ep_next_n_predictions"] == 0
    assert three_gw["ep_next_n_gameweeks"] == 0
    assert three_gw["ep_next_signals"] == []

    five_gw = client.get(
        "/players/expected-points-validation", params={"horizon": 5}
    ).json()
    assert five_gw["horizon"] == 5
    assert five_gw["n_gameweeks"] == 1
    assert five_gw["ep_next_signals"] == []

    assert (
        client.get(
            "/players/expected-points-validation", params={"horizon": 0}
        ).status_code
        == 422
    )
    assert (
        client.get(
            "/players/expected-points-validation", params={"horizon": 6}
        ).status_code
        == 422
    )


def test_expected_points_validation_loads_archived_season_snapshots(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    base_history = _validation_expected_points_history().with_columns(
        pl.col("element").alias("code")
    )
    for season in ("2025-26", "2026-27", "2027-28"):
        season_dir = tmp_path / season
        season_dir.mkdir(parents=True)
        base_history.with_columns(pl.lit(season).alias("season")).write_parquet(
            season_dir / "enriched.parquet"
        )

    # Archive point-in-time fixture and player snapshots for 2026-27 only;
    # 2025-26 stays without snapshots while 2027-28 acts as the live season.
    archived_dir = tmp_path / "2026-27"
    pl.DataFrame(
        {
            "as_of_gw": [6, 7],
            "id": [7, 8],
            "event": [7, 8],
            "kickoff_time": [
                "2026-08-07T15:00:00Z",
                "2026-08-08T15:00:00Z",
            ],
            "team_h": [10, 10],
            "team_a": [20, 20],
            "team_h_difficulty": [2, 2],
            "team_a_difficulty": [3, 3],
            "finished": [False, False],
            "started": [False, False],
            "observed_at": [
                "2026-08-06T20:00:00Z",
                "2026-08-07T20:00:00Z",
            ],
        },
        schema=data.FIXTURE_SNAPSHOT_SCHEMA,
    ).write_parquet(archived_dir / "fixture_snapshots.parquet")
    pl.DataFrame(
        {
            "as_of_gw": [6, 6, 6, 6],
            "observed_at": ["2026-08-06T20:00:00Z"] * 4,
            "ep_next_gw": [7, 7, 7, 7],
            "element": [101, 102, 103, 201],
            "code": [101, 102, 103, 201],
            "team": [10, 10, 10, 20],
            "now_cost": [50, 50, 50, 50],
            "selected_by_percent": [10.0, 15.0, 20.0, 5.0],
            "status": ["a", "a", "i", "a"],
            "chance_of_playing_next_round": [None, None, 0, None],
            "ep_next": [4.0, 5.0, 6.0, 3.0],
            "ep_this": [4.0, 5.0, 6.0, 3.0],
            "news": ["", "", "Injured", ""],
            "penalties_order": [None, None, None, None],
            "corners_and_indirect_freekicks_order": [None, None, None, None],
            "direct_freekicks_order": [None, None, None, None],
        },
        schema=data.PLAYER_SNAPSHOT_SCHEMA,
    ).write_parquet(archived_dir / "player_snapshots.parquet")

    monkeypatch.setattr(api, "DATA_ROOT", tmp_path)
    api.app.dependency_overrides.clear()
    api.clear_all_caches()
    try:
        with TestClient(api.app) as default_client:
            without_snapshots = default_client.get(
                "/players/expected-points-validation",
                params={"season": "2025-26", "horizon": 1},
            )
            assert without_snapshots.status_code == 200
            without_body = without_snapshots.json()
            assert without_body["n_gameweeks"] == 5
            assert without_body["n_predictions"] == 40
            assert without_body["ep_next_n_gameweeks"] == 0
            assert without_body["ep_next_n_predictions"] == 0
            assert without_body["ep_next_signals"] == []

            with_snapshots = default_client.get(
                "/players/expected-points-validation",
                params={"season": "2026-27", "horizon": 1},
            )
            assert with_snapshots.status_code == 200
            with_body = with_snapshots.json()
            # Fixture snapshots only cover GW6 and GW7, proving the archived
            # fixture_snapshots.parquet was loaded instead of played rounds.
            assert with_body["n_gameweeks"] == 2
            assert with_body["n_predictions"] == 16
            assert with_body["ep_next_n_gameweeks"] == 1
            assert with_body["ep_next_n_predictions"] == 4
            assert [row["signal"] for row in with_body["ep_next_signals"]] == [
                "available_expected_points",
                "expected_points",
                "ep_next",
                "projected_xgi",
            ]

            cached = default_client.get(
                "/players/expected-points-validation",
                params={"season": "2026-27", "horizon": 1},
            )
            assert cached.status_code == 200
            assert cached.json() == with_body
            assert api._cached_expected_points_validation.cache_info().hits == 1

            # Requesting another horizon misses the endpoint cache but reuses
            # the cached per-season fixture and player snapshot loaders.
            multi_gw = default_client.get(
                "/players/expected-points-validation",
                params={"season": "2026-27", "horizon": 3},
            )
            assert multi_gw.status_code == 200
            assert multi_gw.json()["ep_next_signals"] == []
            assert api._load_season_fixture_snapshots.cache_info().hits == 1
            assert api._load_season_player_snapshots.cache_info().hits == 1

            assert api._load_season_fixture_snapshots("../2026-27").is_empty()
            assert api._load_season_player_snapshots("../2026-27").is_empty()
    finally:
        monkeypatch.undo()
        api.app.dependency_overrides.clear()
        api.clear_all_caches()


@pytest.mark.parametrize("season", ["2023-24", "2024-25"])
def test_historical_xpts_and_club_validation_work_without_defcon(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, season: str
) -> None:
    def _pre_defcon_history(label: str) -> pl.DataFrame:
        return _validation_expected_points_history().with_columns(
            pl.col("element").alias("code"),
            pl.lit(label).alias("season"),
            pl.lit(None, dtype=pl.Boolean).alias("defcon_hit"),
            pl.lit(None, dtype=pl.Int64).alias("defensive_contribution"),
            pl.lit(2).alias("team_h_score"),
            pl.lit(1).alias("team_a_score"),
        )

    prior_season = "2022-23" if season == "2023-24" else "2023-24"
    seen_prior_seasons: list[str] = []
    original_prior_rates = form.prior_season_rates

    def record_prior_rates(previous: pl.DataFrame) -> pl.DataFrame:
        seen_prior_seasons.extend(previous["season"].unique().to_list())
        return original_prior_rates(previous)

    monkeypatch.setattr(form, "prior_season_rates", record_prior_rates)

    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = pl.DataFrame
    api.app.dependency_overrides[api.get_all_seasons] = lambda: pl.concat(
        [_pre_defcon_history(prior_season), _pre_defcon_history(season)]
    )

    xpts = client.get(
        "/players/expected-points-validation",
        params={"season": season, "horizon": 1},
    )
    assert xpts.status_code == 200
    assert seen_prior_seasons == [prior_season]
    xpts_body = xpts.json()
    assert xpts_body["horizon"] == 1
    assert xpts_body["n_gameweeks"] == 5
    assert xpts_body["n_predictions"] == 40
    assert [row["signal"] for row in xpts_body["signals"]] == [
        "expected_points",
        "projected_xgi",
        "est_xgi90",
    ]
    assert xpts_body["ep_next_n_gameweeks"] == 0
    assert xpts_body["ep_next_n_predictions"] == 0
    assert xpts_body["ep_next_signals"] == []

    club_resp = client.get(
        "/clubs/form-validation",
        params={"season": season, "window": 1, "horizon": 1, "min_train_rows": 4},
    )
    assert club_resp.status_code == 200
    club_body = club_resp.json()
    assert {row["target"] for row in club_body} == {
        "future_xg_per_match",
        "future_xgc_per_match",
    }
    assert all(row["n_predictions"] > 0 for row in club_body)

    # DefCon scoring starts in 2025-26, so pre-2025-26 seasons stay rejected.
    defcon_resp = client.get(
        "/players/defcon-probability-validation", params={"season": season}
    )
    assert defcon_resp.status_code == 422
    assert "2025-26" in defcon_resp.json()["detail"]


@pytest.mark.usefixtures("pinned_archive_season")
def test_committed_2023_24_and_2024_25_archives_support_xpts_and_club_validation() -> (
    None
):
    api.clear_all_caches()

    with TestClient(api.app) as default_client:
        for expected_hits, season in enumerate(("2023-24", "2024-25"), start=1):
            xpts_first = default_client.get(
                "/players/expected-points-validation",
                params={"season": season, "horizon": 1},
            )
            xpts_second = default_client.get(
                "/players/expected-points-validation",
                params={"season": season, "horizon": 1},
            )
            assert xpts_first.status_code == 200
            xpts_body = xpts_first.json()
            assert xpts_second.json() == xpts_body
            assert xpts_body["n_gameweeks"] == 32
            assert xpts_body["n_predictions"] > 0
            assert [row["signal"] for row in xpts_body["signals"]] == [
                "expected_points",
                "projected_xgi",
                "est_xgi90",
            ]
            assert xpts_body["ep_next_signals"] == []
            assert xpts_body["ep_next_n_predictions"] == 0
            assert (
                api._cached_expected_points_validation.cache_info().hits
                == expected_hits
            )

            club_first = default_client.get(
                "/clubs/form-validation", params={"season": season}
            )
            club_second = default_client.get(
                "/clubs/form-validation", params={"season": season}
            )
            assert club_first.status_code == 200
            club_body = club_first.json()
            assert club_second.json() == club_body
            assert {row["target"] for row in club_body} == {
                "future_xg_per_match",
                "future_xgc_per_match",
            }
            assert {row["n_predictions"] for row in club_body} == {460}
            assert api._cached_club_form_validation.cache_info().hits == expected_hits

            defcon_resp = default_client.get(
                "/players/defcon-probability-validation", params={"season": season}
            )
            assert defcon_resp.status_code == 422

        for path in ("/players/expected-points-validation", "/clubs/form-validation"):
            rejected = default_client.get(path, params={"season": "2022-23"})
            assert rejected.status_code == 422
            assert "2023-24" in rejected.json()["detail"]


def test_defcon_probability_uses_the_next_fixture_venue(client: TestClient) -> None:
    # Ten clubs' defenders record 14 counts away and 6 at home.
    api.app.dependency_overrides[api.get_history] = lambda: pl.DataFrame(
        [
            {
                **_game(element, round_, position="DEF", defcon_hit=away),
                "defensive_contribution": 14 if away else 6,
                "was_home": not away,
                "team_name": "Arsenal" if element % 2 else "Chelsea",
            }
            for element in range(1, 21)
            for round_ in range(1, 11)
            for away in ((element // 2 + round_) % 2 == 0,)
        ]
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )
    neutral = client.get("/players/defcon-probability").json()
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(11)
    )
    rows = client.get("/players/defcon-probability").json()

    base = {row["element"]: row["prob"] for row in neutral}
    assert len(rows) == len(neutral) == 20
    for row in rows:
        if row["next_was_home"]:
            assert row["prob"] < base[row["element"]]
        else:
            assert row["prob"] > base[row["element"]]


def test_defcon_probability_live_venue_follows_planning_gameweek(
    client: TestClient,
) -> None:
    # Away defenders record 14 counts and home defenders record 6.
    api.app.dependency_overrides[api.get_history] = lambda: pl.DataFrame(
        [
            {
                **_game(element, round_, position="DEF", defcon_hit=away),
                "defensive_contribution": 14 if away else 6,
                "was_home": not away,
                "team_name": "Arsenal" if element % 2 else "Chelsea",
            }
            for element in range(1, 21)
            for round_ in range(1, 11)
            for away in ((element // 2 + round_) % 2 == 0,)
        ]
    )
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10, 20], "name": ["Arsenal", "Chelsea"]}
    )
    # GW11 has Arsenal at home; GW12 flips the venue so Arsenal is away.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "event": [11, 12],
            "kickoff_time": ["2026-08-01T14:00:00Z", "2026-08-08T14:00:00Z"],
            "team_h": [10, 20],
            "team_a": [20, 10],
            "team_h_difficulty": [3, 3],
            "team_a_difficulty": [3, 3],
        }
    )
    # GW11 has locked before it is archived, so managers plan for GW12.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(11, "2026-07-31T10:00:00Z", current=True),
            _event(12, "2026-08-07T10:00:00Z", next_=True),
        ]
    )

    live = {
        row["element"]: row for row in client.get("/players/defcon-probability").json()
    }
    historical = {
        row["element"]: row
        for row in client.get(
            "/players/defcon-probability", params={"as_of_gw": 10}
        ).json()
    }

    for element, live_row in live.items():
        hist_row = historical[element]
        if live_row["team_name"] == "Arsenal":
            assert live_row["prob"] > hist_row["prob"]
        else:
            assert live_row["prob"] < hist_row["prob"]


def test_live_bootstrap_season_mismatch_falls_back_to_archived_snapshot(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Archived 2025-26 data where element 1 is Setford (4.0m) and element 2 is
    # Saka (10.0m historical, 10.1m on-disk players.parquet).
    history = pl.DataFrame(
        [
            {
                **_game(1, r, xgi=0.0, defcon_hit=None, position="GK"),
                "web_name": "Setford",
                "team_name": "Arsenal",
                "value": 40,
                "total_points": 2,
                "code": 5001,
                "season": "2025-26",
            }
            for r in (1, 2, 3, 4)
        ]
        + [
            {
                **_game(2, r, xgi=0.6, defcon_hit=True, position="MID"),
                "web_name": "Saka",
                "team_name": "Arsenal",
                "value": 100,
                "total_points": 8,
                "code": 5002,
                "season": "2025-26",
            }
            for r in (1, 2, 3, 4)
        ],
        schema_overrides={"defcon_hit": pl.Boolean},
    )
    disk_2025_players = pl.DataFrame(
        {
            "id": [1, 2],
            "code": [5001, 5002],
            "web_name": ["Setford", "Saka"],
            "element_type": [1, 3],
            "team": [10, 10],
            "now_cost": [40, 101],
            "selected_by_percent": ["0.3", "34.0"],
            "status": ["a", "a"],
            "news": ["", ""],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_2025_players)
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    api.app.dependency_overrides[api.get_current_season] = lambda: "2025-26"
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Arsenal"]}
    )
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {
            "picks": [
                {
                    "element": 1,
                    "position": 1,
                    "multiplier": 1,
                    "is_captain": False,
                    "is_vice_captain": False,
                }
            ]
        }
    )

    # Live bootstrap has rolled over to 2026-27 where element 1 is now Gabriel.
    def live_2026_bootstrap() -> dict:
        return {
            "events": [
                {"id": 1, "deadline_time": "2026-08-14T18:30:00Z"},
                {"id": 2, "deadline_time": "2026-08-21T18:30:00Z"},
            ],
            "elements": [
                {
                    "id": 1,
                    "code": 9001,
                    "web_name": "Gabriel",
                    "element_type": 2,
                    "team": 10,
                    "now_cost": 83,
                    "selected_by_percent": "42.0",
                    "status": "i",
                    "news": "Knee injury",
                },
                {
                    "id": 2,
                    "code": 9002,
                    "web_name": "Haaland",
                    "element_type": 4,
                    "team": 10,
                    "now_cost": 150,
                    "selected_by_percent": "65.0",
                    "status": "d",
                },
            ],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        live_2026_bootstrap
    )

    form_by_el = {
        row["element"]: row
        for row in client.get("/players/form", params={"window": 2}).json()
    }
    assert form_by_el[1]["web_name"] == "Setford"
    assert form_by_el[1]["price"] == pytest.approx(4.0)
    assert form_by_el[1]["current_ownership"] == pytest.approx(0.3)
    assert form_by_el[1]["status"] == "a"
    assert form_by_el[1]["news"] is None
    assert form_by_el[2]["price"] == pytest.approx(10.1)
    assert form_by_el[2]["current_ownership"] == pytest.approx(34.0)

    defcon_by_el = {
        row["element"]: row
        for row in client.get("/players/defcon", params={"window": 2}).json()
    }
    assert defcon_by_el[2]["price"] == pytest.approx(10.1)
    assert defcon_by_el[2]["status"] == "a"
    assert defcon_by_el[2]["current_ownership"] == pytest.approx(34.0)

    prob_by_el = {
        row["element"]: row for row in client.get("/players/defcon-probability").json()
    }
    assert prob_by_el[2]["price"] == pytest.approx(10.1)
    assert prob_by_el[2]["status"] == "a"

    detail = client.get("/players/1").json()
    assert detail["web_name"] == "Setford"
    assert detail["status"] == "a"
    assert detail["news"] is None

    ctx_by_el = {
        row["element"]: row for row in client.get("/players/current-context").json()
    }
    assert ctx_by_el[1]["web_name"] == "Setford"
    assert ctx_by_el[1]["price"] == pytest.approx(4.0)

    team = client.get("/fpl-team/123").json()
    assert team["picks"][0]["web_name"] == "Setford"

    # When live bootstrap matches the archived season (2025-26), apply it.
    def live_2025_bootstrap() -> dict:
        return {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "code": 5001,
                    "web_name": "Setford",
                    "element_type": 1,
                    "team": 10,
                    "now_cost": 41,
                    "selected_by_percent": "0.5",
                    "status": "d",
                }
            ],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        live_2025_bootstrap
    )
    matched_form = {
        row["element"]: row
        for row in client.get("/players/form", params={"window": 2}).json()
    }
    assert matched_form[1]["price"] == pytest.approx(4.1)
    assert matched_form[1]["status"] == "d"


@pytest.mark.parametrize(
    "bad_events",
    [
        None,
        [],
        "not-a-list",
        ["not-a-dict"],
        [{"id": 1, "deadline_time": None}],
        [{"id": 1, "deadline_time": "not-a-date"}],
        [{"id": 1, "deadline_time": "202"}],
        [{"id": 1, "deadline_time": 20250815}],
        [{"id": 1, "deadline_time": {"a": 1}}],
    ],
)
def test_live_bootstrap_malformed_events_falls_back_to_disk(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    bad_events: object,
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    disk_snapshot = pl.DataFrame(
        {
            "id": [1],
            "code": [5001],
            "web_name": ["DiskPlayer"],
            "element_type": [3],
            "team": [10],
            "now_cost": [74],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_snapshot)
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Arsenal"]}
    )
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: {"events": bad_events, "elements": [{"id": 1, "now_cost": 99}]}
    )

    rows = client.get("/players/current-context").json()
    assert len(rows) == 1
    assert rows[0]["web_name"] == "DiskPlayer"
    assert rows[0]["price"] == pytest.approx(7.4)


def test_live_bootstrap_cache_isolates_seasons_and_clears_stale_on_rollover(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    api.app.dependency_overrides[api.get_teams] = lambda: pl.DataFrame(
        {"id": [10], "name": ["Arsenal"]}
    )
    disk_snapshot = pl.DataFrame(
        {
            "id": [1],
            "code": [5001],
            "web_name": ["DiskSetford"],
            "element_type": [1],
            "team": [10],
            "now_cost": [40],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_snapshot)

    clock = {"now": 1000.0}
    monkeypatch.setattr(api.time, "monotonic", lambda: clock["now"])

    calls = 0
    state = {"season": "2025-26"}

    def rollover_bootstrap() -> dict:
        nonlocal calls
        calls += 1
        if state["season"] == "2025-26":
            return {
                "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
                "elements": [
                    {
                        "id": 1,
                        "code": 5001,
                        "web_name": "LiveSetford",
                        "element_type": 1,
                        "team": 10,
                        "now_cost": 42,
                    }
                ],
            }
        return {
            "events": [{"id": 1, "deadline_time": "2026-08-14T18:30:00Z"}],
            "elements": [
                {
                    "id": 1,
                    "code": 9001,
                    "web_name": "LiveGabriel",
                    "element_type": 2,
                    "team": 10,
                    "now_cost": 83,
                }
            ],
        }

    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: rollover_bootstrap
    api.app.dependency_overrides[api.get_current_season] = lambda: "2025-26"

    # Initial 2025-26 fetch populates cache.
    first = client.get("/players/current-context").json()
    assert first[0]["web_name"] == "LiveSetford"
    assert first[0]["price"] == pytest.approx(4.2)
    assert calls == 1

    # After TTL expires, upstream rolls over to 2026-27 while archive is still
    # 2025-26: reject the new-season payload, clear cached snapshot, and fall
    # back to on-disk 2025-26 players.parquet.
    state["season"] = "2026-27"
    clock["now"] += api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    rolled = client.get("/players/current-context").json()
    assert rolled[0]["web_name"] == "DiskSetford"
    assert rolled[0]["price"] == pytest.approx(4.0)
    assert calls == 2

    # During backoff, keep returning disk fallback without re-fetching.
    clock["now"] += api.LIVE_BOOTSTRAP_ERROR_BACKOFF_SECONDS - 5
    backed_off = client.get("/players/current-context").json()
    assert backed_off[0]["web_name"] == "DiskSetford"
    assert calls == 2

    # Once the archived season switches to 2026-27 (with matching 2026-27 disk
    # players.parquet), cache invalidates for the new expected season and
    # accepts the 2026-27 live bootstrap immediately.
    disk_2026 = pl.DataFrame(
        {
            "id": [1],
            "code": [9001],
            "web_name": ["DiskGabriel"],
            "element_type": [2],
            "team": [10],
            "now_cost": [80],
        }
    )
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk_2026)
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    upgraded = client.get("/players/current-context").json()
    assert upgraded[0]["web_name"] == "LiveGabriel"
    assert upgraded[0]["price"] == pytest.approx(8.3)
    assert calls == 3


def test_live_overlay_skips_mismatched_player_code_and_applies_matching_code(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    history = _priced_history().with_columns(pl.lit("2025-26").alias("season"))
    api.app.dependency_overrides[api.get_history] = lambda: history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history
    api.app.dependency_overrides.pop(api.get_players_snapshot, None)
    monkeypatch.setattr(api, "_load_players_snapshot", pl.DataFrame)
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                # Element 1 has mismatched code (9999 vs history 1001): skip.
                {
                    "id": 1,
                    "code": 9999,
                    "now_cost": 83,
                    "selected_by_percent": "42.0",
                    "status": "i",
                    "chance_of_playing_next_round": 0,
                    "news": "Wrong player news",
                    "yellow_cards": 5,
                    "penalties_order": 1,
                    "corners_and_indirect_freekicks_order": 1,
                    "direct_freekicks_order": 1,
                },
                # Element 2 has matching code (1002 == 1002): apply overlay.
                {
                    "id": 2,
                    "code": 1002,
                    "now_cost": 55,
                    "selected_by_percent": "22.0",
                    "status": "d",
                    "chance_of_playing_next_round": 75,
                    "news": "Minor knock",
                    "yellow_cards": 2,
                    "penalties_order": 2,
                },
                # Element 3 omits code (0 coerced to null): keep element match.
                {
                    "id": 3,
                    "code": 0,
                    "now_cost": 47,
                    "selected_by_percent": "8.0",
                    "status": "a",
                },
            ],
        }
    )

    # /players/form: element 1 keeps historical price and null live overlay;
    # element 2 and element 3 get their live overlays.
    form_rows = {
        row["element"]: row
        for row in client.get("/players/form", params={"window": 2}).json()
    }
    p1 = form_rows[1]
    assert p1["price"] == pytest.approx(7.3)
    assert p1["window_xgi90_per_million"] == pytest.approx(0.75 / 7.3)
    assert p1["season_points_per_million"] == pytest.approx(32 / 7.3)
    assert p1["current_ownership"] is None
    assert p1["status"] is None
    assert p1["chance_of_playing_next_round"] is None
    assert p1["news"] is None
    assert p1["yellow_cards"] is None
    assert p1["penalties_order"] is None
    assert p1["corners_order"] is None
    assert p1["direct_freekicks_order"] is None

    p2 = form_rows[2]
    assert p2["price"] == pytest.approx(5.5)
    assert p2["window_xgi90_per_million"] == pytest.approx(0.2 / 5.5)
    assert p2["season_points_per_million"] == pytest.approx(24 / 5.5)
    assert p2["current_ownership"] == pytest.approx(22.0)
    assert p2["status"] == "d"
    assert p2["chance_of_playing_next_round"] == 75
    assert p2["news"] == "Minor knock"
    assert p2["yellow_cards"] == 2
    assert p2["penalties_order"] == 2

    p3 = form_rows[3]
    assert p3["price"] == pytest.approx(4.7)
    assert p3["current_ownership"] == pytest.approx(8.0)
    assert p3["status"] == "a"

    # /players/defcon: same code-validation behaviour.
    defcon_rows = {
        row["element"]: row
        for row in client.get("/players/defcon", params={"window": 2}).json()
    }
    assert defcon_rows[1]["price"] == pytest.approx(7.3)
    assert defcon_rows[1]["status"] is None
    assert defcon_rows[1]["current_ownership"] is None
    assert defcon_rows[2]["price"] == pytest.approx(5.5)
    assert defcon_rows[2]["status"] == "d"
    assert defcon_rows[2]["current_ownership"] == pytest.approx(22.0)

    # /players/defcon-probability: same code-validation behaviour.
    prob_rows = {
        row["element"]: row for row in client.get("/players/defcon-probability").json()
    }
    assert prob_rows[1]["price"] == pytest.approx(7.3)
    assert prob_rows[1]["status"] is None
    assert prob_rows[1]["current_ownership"] is None
    assert prob_rows[2]["price"] == pytest.approx(5.5)
    assert prob_rows[2]["status"] == "d"
    assert prob_rows[2]["current_ownership"] == pytest.approx(22.0)

    # /players/{element}: skips mismatched status, applies matching status.
    detail_1 = client.get("/players/1").json()
    assert detail_1["status"] is None
    assert detail_1["chance_of_playing_next_round"] is None
    assert detail_1["news"] is None
    assert detail_1["yellow_cards"] is None
    assert detail_1["penalties_order"] is None
    assert detail_1["corners_order"] is None
    assert detail_1["direct_freekicks_order"] is None

    detail_2 = client.get("/players/2").json()
    assert detail_2["status"] == "d"
    assert detail_2["chance_of_playing_next_round"] == 75
    assert detail_2["news"] == "Minor knock"
    assert detail_2["yellow_cards"] == 2
    assert detail_2["penalties_order"] == 2


def test_parse_bootstrap_players_coerces_non_positive_code_to_null() -> None:
    parsed = api._parse_bootstrap_players(
        {
            "events": [{"id": 1, "deadline_time": "2025-08-15T17:30:00Z"}],
            "elements": [
                {"id": 1, "code": 12345},
                {"id": 2, "code": 0},
                {"id": 3, "code": -7},
                {"id": 4},
            ],
        }
    )
    assert parsed.schema["code"] == pl.Int64
    assert parsed["code"].to_list() == [12345, None, None, None]


def test_real_2025_26_archive_rejects_2026_27_live_bootstrap_rollover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dir_2025 = Path("data/2025-26")
    dir_2026 = Path("data/2026-27")
    history_2025 = data.load_enriched(dir_2025)
    players_2025 = data.load_players(dir_2025)
    teams_2025 = data.load_teams(dir_2025)
    fixtures_2025 = data.load_fixtures(dir_2025)
    events_2025 = data.load_events(dir_2025)

    players_2026 = data.load_players(dir_2026)
    events_2026 = data.load_events(dir_2026)

    # Find an element id present in 2025-26 history whose 2026-27 occupant is
    # a different player (different code and different price).
    history_elements = set(history_2025["element"].unique().to_list())
    overlap = (
        players_2025.select(
            "id",
            pl.col("code").alias("code_25"),
            pl.col("web_name").alias("name_25"),
            pl.col("now_cost").alias("cost_25"),
            pl.col("status").alias("status_25"),
        )
        .join(
            players_2026.select(
                "id",
                pl.col("code").alias("code_26"),
                pl.col("web_name").alias("name_26"),
                pl.col("now_cost").alias("cost_26"),
            ),
            on="id",
            how="inner",
        )
        .filter(
            pl.col("id").is_in(history_elements)
            & (pl.col("code_25") != pl.col("code_26"))
            & (pl.col("cost_25") != pl.col("cost_26"))
        )
        .sort("id")
    )
    assert not overlap.is_empty()
    sample = overlap.row(0, named=True)
    colliding_id = int(sample["id"])
    expected_2025_price = sample["cost_25"] / 10
    expected_2025_name = sample["name_25"]
    wrong_2026_price = sample["cost_26"] / 10

    live_2026_payload = {
        "events": events_2026.to_dicts(),
        "elements": players_2026.to_dicts(),
    }
    stripped_2026_payload = {"elements": players_2026.to_dicts()}

    api.app.dependency_overrides.clear()
    api._clear_live_bootstrap_cache()
    monkeypatch.setattr(api, "_load_players_snapshot", lambda: players_2025)
    api.app.dependency_overrides[api.get_current_season] = lambda: "2025-26"
    api.app.dependency_overrides[api.get_history] = lambda: history_2025
    api.app.dependency_overrides[api.get_all_seasons] = lambda: history_2025
    api.app.dependency_overrides[api.get_teams] = lambda: teams_2025
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: fixtures_2025
    api.app.dependency_overrides[api.get_events] = lambda: events_2025
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: live_2026_payload
    )
    try:
        with TestClient(api.app) as rollover_client:
            # Season guard rejects 2026-27 bootstrap and uses 2025-26 disk data.
            form_rows = rollover_client.get("/players/form").json()
            row = next(item for item in form_rows if item["element"] == colliding_id)
            assert row["web_name"] == expected_2025_name
            assert row["price"] == pytest.approx(expected_2025_price)
            assert row["price"] != pytest.approx(wrong_2026_price)
            assert row["status"] == sample["status_25"]

            ctx_rows = rollover_client.get("/players/current-context").json()
            ctx = next(item for item in ctx_rows if item["element"] == colliding_id)
            assert ctx["web_name"] == expected_2025_name
            assert ctx["price"] == pytest.approx(expected_2025_price)

            # Missing events is rejected as malformed, falling back to 2025-26
            # disk data across every endpoint including current-context and
            # fpl-team.
            api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
                lambda entry_id, event: {
                    "picks": [
                        {
                            "element": colliding_id,
                            "position": 1,
                            "multiplier": 1,
                            "is_captain": False,
                            "is_vice_captain": False,
                        }
                    ]
                }
            )
            api.app.dependency_overrides[api.get_entry_transfers_fetcher] = lambda: (
                _unavailable_entry_data
            )
            api.app.dependency_overrides[api.get_entry_history_fetcher] = lambda: (
                _unavailable_entry_data
            )
            api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
                lambda: stripped_2026_payload
            )
            guarded_form = rollover_client.get("/players/form").json()
            guarded_row = next(
                item for item in guarded_form if item["element"] == colliding_id
            )
            assert guarded_row["price"] == pytest.approx(expected_2025_price)
            assert guarded_row["status"] == sample["status_25"]

            guarded_ctx = rollover_client.get("/players/current-context").json()
            guarded_ctx_row = next(
                item for item in guarded_ctx if item["element"] == colliding_id
            )
            assert guarded_ctx_row["web_name"] == expected_2025_name
            assert guarded_ctx_row["price"] == pytest.approx(expected_2025_price)

            guarded_team = rollover_client.get("/fpl-team/123").json()
            assert guarded_team["picks"][0]["web_name"] == expected_2025_name

            # Even with valid 2025-26 events, a live row whose positive code
            # disagrees with players.parquet is replaced by the disk row across
            # current-context and fpl-team while keeping genuine live-only ids.
            impostor_elements = [
                {
                    **elem,
                    "code": 99999999,
                    "web_name": "ImpostorPlayer",
                    "now_cost": 150,
                }
                if elem["id"] == colliding_id
                else elem
                for elem in players_2025.to_dicts()
            ]
            impostor_elements.append(
                {
                    "id": 99999,
                    "code": 88888888,
                    "web_name": "WinterSigning",
                    "element_type": 3,
                    "team": int(teams_2025["id"][0]),
                    "now_cost": 65,
                    "status": "a",
                }
            )
            api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
                lambda: {
                    "events": events_2025.to_dicts(),
                    "elements": impostor_elements,
                }
            )
            reconciled_ctx = rollover_client.get("/players/current-context").json()
            reconciled_by_el = {row["element"]: row for row in reconciled_ctx}
            assert reconciled_by_el[colliding_id]["web_name"] == expected_2025_name
            assert reconciled_by_el[colliding_id]["price"] == pytest.approx(
                expected_2025_price
            )
            assert reconciled_by_el[99999]["web_name"] == "WinterSigning"
            assert reconciled_by_el[99999]["price"] == pytest.approx(6.5)

            reconciled_team = rollover_client.get("/fpl-team/123").json()
            assert reconciled_team["picks"][0]["web_name"] == expected_2025_name
    finally:
        api.app.dependency_overrides.clear()
        api._clear_live_bootstrap_cache()


def test_default_app_serves_preseason_archive_with_empty_history(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    preseason_dir = tmp_path / "2027-28"
    preseason_dir.mkdir(parents=True)
    pl.DataFrame(
        {
            "id": [1],
            "code": [1001],
            "web_name": ["Saka"],
            "element_type": [3],
            "team": [1],
            "now_cost": [100],
        }
    ).write_parquet(preseason_dir / "players.parquet")
    pl.DataFrame({"id": [1], "name": ["Arsenal"], "short_name": ["ARS"]}).write_parquet(
        preseason_dir / "teams.parquet"
    )
    pl.DataFrame(
        {
            "id": [1],
            "event": [1],
            "team_h": [1],
            "team_a": [1],
            "team_h_difficulty": [2],
            "team_a_difficulty": [2],
            "finished": [False],
        }
    ).write_parquet(preseason_dir / "fixtures.parquet")
    pl.DataFrame(
        {
            "id": [1],
            "deadline_time": ["2027-08-14T17:30:00Z"],
            "finished": [False],
            "data_checked": [False],
            "is_next": [True],
        }
    ).write_parquet(preseason_dir / "events.parquet")
    pl.DataFrame().write_parquet(preseason_dir / "player_gw_history.parquet")

    monkeypatch.setattr(api, "DATA_ROOT", tmp_path)
    monkeypatch.setattr(
        api.fpl_client,
        "get_fpl_bootstrap_live",
        lambda: (_ for _ in ()).throw(requests.ConnectionError("offline")),
    )
    api.app.dependency_overrides.clear()
    api.clear_all_caches()
    try:
        with TestClient(api.app) as preseason_client:
            root = preseason_client.get("/")
            assert root.status_code == 200
            body = root.json()
            assert body["season"] == "2027-28"
            assert body["data_status"] == "preseason"
            assert body["latest_gw"] == 0
            assert preseason_client.get("/players/form").status_code == 409
    finally:
        monkeypatch.undo()
        api.clear_all_caches()


def test_form_expected_points_ignores_live_club_on_code_mismatch(
    points_client: TestClient,
) -> None:
    history = _expected_points_history().with_columns(
        pl.when(pl.col("element") == 1).then(1001).otherwise(1002).alias("code")
    )
    api.app.dependency_overrides[api.get_history] = lambda: history
    baseline = _expected_points(points_client)[1]
    assert baseline[0] == 5
    assert baseline[1] > 0

    # A colliding live row for element 1 (different code, club 30 with no GW5
    # fixture, and injured status) must not override the player's club or xPts.
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "code": [9999],
            "team": [30],
            "status": ["i"],
            "chance_of_playing_next_round": [0],
        }
    )
    assert _expected_points(points_client)[1] == (5, pytest.approx(baseline[1]))

    # Matching code still moves the player to the new club and zeroes blank GW5.
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {"id": [1], "code": [1001], "team": [30], "status": ["a"]}
    )
    assert _expected_points(points_client)[1] == (5, 0.0)


def test_reconcile_live_snapshot_preserves_cost_change_start_for_selling_prices(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    disk = pl.DataFrame(
        {
            "id": [1, 2],
            "code": [1001, 1002],
            "web_name": ["Riser", "Faller"],
            "element_type": [3, 3],
            "team": [10, 20],
            "now_cost": [82, 58],
            "cost_change_start": [2, -2],
        }
    )
    # Element 1 matches disk code and updates price/cost_change_start (+4 from
    # GW1 8.0m -> 8.4m, so GW1 selling price is 8.2m). Element 2 has a
    # colliding code so reconciliation restores disk now_cost=58 and
    # cost_change_start=-2 (GW1 6.0m -> 5.8m, selling price 5.8m).
    live_payload = {
        "events": [
            {
                "id": 1,
                "deadline_time": "2025-08-15T17:30:00Z",
                "is_current": True,
                "is_next": False,
            }
        ],
        "elements": [
            {
                "id": 1,
                "code": 1001,
                "web_name": "Riser",
                "element_type": 3,
                "team": 10,
                "now_cost": 84,
                "cost_change_start": 4,
            },
            {
                "id": 2,
                "code": 9999,
                "web_name": "Impostor",
                "element_type": 3,
                "team": 20,
                "now_cost": 120,
                "cost_change_start": 20,
            },
        ],
    }

    parsed = api._parse_bootstrap_players(live_payload, expected_season="2025-26")
    assert parsed.sort("id")["cost_change_start"].to_list() == [4, 20]
    reconciled = api._reconcile_live_snapshot_with_disk(parsed, disk).sort("id")
    assert reconciled["cost_change_start"].to_list() == [4, -2]

    monkeypatch.setattr(api, "_load_players_snapshot", lambda: disk)
    del api.app.dependency_overrides[api.get_players_snapshot]
    api.app.dependency_overrides[api.get_bootstrap_fetcher] = lambda: (
        lambda: live_payload
    )
    api.app.dependency_overrides[api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _gw: {
            "picks": [
                {
                    "element": 1,
                    "position": 1,
                    "multiplier": 1,
                    "is_captain": False,
                    "is_vice_captain": False,
                },
                {
                    "element": 2,
                    "position": 2,
                    "multiplier": 1,
                    "is_captain": False,
                    "is_vice_captain": False,
                },
            ]
        }
    )
    api.app.dependency_overrides[api.get_entry_transfers_fetcher] = lambda: (
        lambda _entry_id: []
    )
    api.app.dependency_overrides[api.get_entry_history_fetcher] = lambda: (
        lambda _entry_id: {
            "current": [{"event": 1, "event_transfers": 0}],
            "chips": [],
        }
    )

    body = client.get("/fpl-team/123", params={"event": 1}).json()
    by_el = {pick["element"]: pick for pick in body["picks"]}
    assert by_el[1]["purchase_price"] == pytest.approx(8.0)
    assert by_el[1]["selling_price"] == pytest.approx(8.2)
    assert by_el[2]["web_name"] == "Faller"
    assert by_el[2]["purchase_price"] == pytest.approx(6.0)
    assert by_el[2]["selling_price"] == pytest.approx(5.8)


def test_form_expected_points_scales_doubtful_players_and_discounts_only_gw1(
    points_client: TestClient,
) -> None:
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    baseline = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }

    # Element 1 is doubtful at 75%; element 2 is doubtful with null chance (50%).
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "team": [10, 20],
            "status": ["d", "d"],
            "chance_of_playing_next_round": [75, None],
        },
        schema={
            "id": pl.Int64,
            "team": pl.Int64,
            "status": pl.String,
            "chance_of_playing_next_round": pl.Int64,
        },
    )

    live = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }
    for element, factor in ((1, 0.75), (2, 0.5)):
        base = baseline[element]
        scaled = live[element]
        assert scaled["expected_points"] == pytest.approx(
            base["expected_points"] * factor
        )
        assert scaled["expected_points_per_million"] == pytest.approx(
            scaled["expected_points"] / scaled["price"]
        )
        for comp, val in base["expected_points_breakdown"].items():
            assert scaled["expected_points_breakdown"][comp] == pytest.approx(
                val * factor
            )
        assert sum(scaled["expected_points_breakdown"].values()) == pytest.approx(
            scaled["expected_points"]
        )
        # Multi-GW horizons discount only GW1, leaving GWs 2-5 intact.
        assert scaled["expected_points_3gw"] == pytest.approx(
            base["expected_points_3gw"]
            - base["expected_points"]
            + base["expected_points"] * factor
        )
        assert scaled["expected_points_5gw"] == pytest.approx(
            base["expected_points_5gw"]
            - base["expected_points"]
            + base["expected_points"] * factor
        )

    # Explicit historical as_of_gw must ignore live doubtful scaling.
    historical = {
        row["element"]: row
        for row in points_client.get(
            "/players/form", params={"window": 2, "as_of_gw": 4}
        ).json()
    }
    for element in (1, 2):
        assert historical[element]["expected_points"] == pytest.approx(
            baseline[element]["expected_points"]
        )
        assert historical[element]["expected_points_3gw"] == pytest.approx(
            baseline[element]["expected_points_3gw"]
        )
        assert historical[element]["expected_points_5gw"] == pytest.approx(
            baseline[element]["expected_points_5gw"]
        )

    # When 1-GW has no fixtures (null), multi-GW projections stay untouched.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(6, 8)
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()
    no_gw1_base = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "team": [10],
            "status": ["d"],
            "chance_of_playing_next_round": [50],
        }
    )
    no_gw1_doubt = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    assert no_gw1_doubt["expected_points"] is None
    assert no_gw1_doubt["expected_points_3gw"] == pytest.approx(
        no_gw1_base[1]["expected_points_3gw"]
    )
    assert no_gw1_doubt["expected_points_5gw"] == pytest.approx(
        no_gw1_base[1]["expected_points_5gw"]
    )

    # When only club 10 blanks in GW5 while club 20 plays, club 10's doubtful
    # player has 0.0 GW1 and untouched 3-GW/5-GW totals from GW6-9.
    mixed_fixtures = pl.DataFrame(
        {
            "id": [1, 2, 3, 4, 5],
            "event": [5, 6, 7, 8, 9],
            "kickoff_time": ["2026-09-01T14:00:00Z"] * 5,
            "team_h": [20, 10, 10, 10, 10],
            "team_a": [30, 20, 20, 20, 20],
            "team_h_difficulty": [3] * 5,
            "team_a_difficulty": [3] * 5,
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: mixed_fixtures
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()
    blank_base = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "team": [10],
            "status": ["d"],
            "chance_of_playing_next_round": [50],
        }
    )
    blank_doubt = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    assert blank_doubt["expected_points"] == 0.0
    assert blank_doubt["expected_points_3gw"] == pytest.approx(
        blank_base["expected_points_3gw"]
    )
    assert blank_doubt["expected_points_5gw"] == pytest.approx(
        blank_base["expected_points_5gw"]
    )

    # Defenders have negative conceded penalties; doubtful scaling must scale
    # conceded proportionally so breakdown components still sum to xPts.
    api.app.dependency_overrides[api.get_history] = lambda: (
        _expected_points_history().with_columns(pl.lit("DEF").alias("position"))
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()
    def_base = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    assert def_base["expected_points_breakdown"]["conceded"] < 0
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1],
            "team": [10],
            "status": ["d"],
            "chance_of_playing_next_round": [75],
        }
    )
    def_scaled = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }[1]
    assert def_scaled["expected_points_breakdown"]["conceded"] == pytest.approx(
        def_base["expected_points_breakdown"]["conceded"] * 0.75
    )
    assert sum(def_scaled["expected_points_breakdown"].values()) == pytest.approx(
        def_scaled["expected_points"]
    )


def _build_mid_season_archive(tmp_path: Path, *, max_gw: int = 12) -> Path:
    """Copy a deterministic GW1..``max_gw`` archive under ``tmp_path``."""
    shutil.copytree(Path("data/2025-26"), tmp_path / "2025-26")
    season_dir = tmp_path / "2026-27"
    shutil.copytree(Path("data/2026-27"), season_dir)

    enriched_path = season_dir / "enriched.parquet"
    pl.read_parquet(enriched_path).filter(pl.col("round") <= max_gw).write_parquet(
        enriched_path
    )

    events_path = season_dir / "events.parquet"
    pl.read_parquet(events_path).with_columns(
        (pl.col("id") <= max_gw).alias("finished"),
        (pl.col("id") == max_gw - 1).alias("is_previous"),
        (pl.col("id") == max_gw).alias("is_current"),
        (pl.col("id") == max_gw + 1).alias("is_next"),
    ).write_parquet(events_path)

    fixtures_path = season_dir / "fixtures.parquet"
    completed_fixture = pl.col("event").is_not_null() & (pl.col("event") <= max_gw)
    pl.read_parquet(fixtures_path).with_columns(
        completed_fixture.alias("finished"),
        completed_fixture.alias("finished_provisional"),
        completed_fixture.alias("started"),
    ).write_parquet(fixtures_path)

    for snapshot_name in ("fixture_snapshots.parquet", "player_snapshots.parquet"):
        snapshot_path = season_dir / snapshot_name
        if snapshot_path.exists():
            pl.read_parquet(snapshot_path).filter(
                pl.col("as_of_gw") <= max_gw
            ).write_parquet(snapshot_path)

    return tmp_path


@pytest.fixture(scope="module")
def mid_season_gw12_archive(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Build one shared read-only GW1..12 archive for cache tests."""
    return _build_mid_season_archive(
        tmp_path_factory.mktemp("mid_season_gw12"), max_gw=12
    )


def test_default_snapshot_caches_expected_points_horizons_with_exact_detail_parity(
    monkeypatch: pytest.MonkeyPatch,
    mid_season_gw12_archive: Path,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api, "DATA_ROOT", mid_season_gw12_archive)
    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api.clear_all_caches()

    try:
        events = api._load_events()
        _pin_api_clock(monkeypatch, _mid_season_clock(events))
        assert not api.app.dependency_overrides

        with TestClient(api.app) as default_client:
            form_response = default_client.get("/players/form")
            assert form_response.status_code == 200
            form_rows = form_response.json()
            assert api._cached_expected_points_horizons.cache_info().misses == 1
            assert api._cached_expected_points_horizons.cache_info().hits == 0

            sample = [row for row in form_rows if row["expected_points"] is not None][
                :3
            ]
            assert sample
            assert sample[0]["expected_points_gw"] == 13
            for idx, form_row in enumerate(sample, start=1):
                detail_response = default_client.get(f"/players/{form_row['element']}")
                assert detail_response.status_code == 200
                detail = detail_response.json()
                assert detail["expected_points_gw"] == form_row["expected_points_gw"]
                assert detail["expected_points"] == form_row["expected_points"]
                assert detail["expected_points_3gw"] == form_row["expected_points_3gw"]
                assert detail["expected_points_5gw"] == form_row["expected_points_5gw"]
                assert (
                    detail["expected_points_breakdown"]
                    == form_row["expected_points_breakdown"]
                )
                assert api._cached_expected_points_horizons.cache_info().hits == idx
                assert api._cached_expected_points_horizons.cache_info().misses == 1

            # Explicit historical as_of_gw=10 also shares the cache cleanly.
            hist_form = default_client.get(
                "/players/form", params={"as_of_gw": 10}
            ).json()
            hist_row = next(
                row for row in hist_form if row["expected_points"] is not None
            )
            assert hist_row["expected_points_gw"] == 11
            misses_after_hist_form = (
                api._cached_expected_points_horizons.cache_info().misses
            )
            hits_before_hist_detail = (
                api._cached_expected_points_horizons.cache_info().hits
            )
            hist_detail = default_client.get(
                f"/players/{hist_row['element']}", params={"as_of_gw": 10}
            ).json()
            assert hist_detail["expected_points_gw"] == hist_row["expected_points_gw"]
            assert hist_detail["expected_points"] == hist_row["expected_points"]
            assert hist_detail["expected_points_3gw"] == hist_row["expected_points_3gw"]
            assert hist_detail["expected_points_5gw"] == hist_row["expected_points_5gw"]
            assert (
                hist_detail["expected_points_breakdown"]
                == hist_row["expected_points_breakdown"]
            )
            assert (
                api._cached_expected_points_horizons.cache_info().misses
                == misses_after_hist_form
            )
            assert (
                api._cached_expected_points_horizons.cache_info().hits
                == hits_before_hist_detail + 1
            )
    finally:
        api.clear_all_caches()


def test_overridden_expected_points_requests_never_touch_data_root(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(api, "DATA_ROOT", tmp_path)
    api.clear_all_caches()

    synthetic_history = _expected_points_history().with_columns(
        pl.lit("2026-27").alias("season"),
        pl.when(pl.col("element") == 1).then(101).otherwise(102).alias("code"),
    )
    api.app.dependency_overrides[api.get_history] = lambda: synthetic_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: synthetic_history
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: pl.DataFrame(
        schema=data.FIXTURE_SNAPSHOT_SCHEMA
    )
    api.app.dependency_overrides[api.get_teams] = _empty_teams
    api.app.dependency_overrides[api.get_season_teams_loader] = lambda: (
        lambda _season: _empty_teams()
    )
    api.app.dependency_overrides[api.get_events] = _empty_events
    _set_clock(datetime(2026, 8, 1, tzinfo=UTC))
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame()

    try:
        with TestClient(api.app) as overridden_client:
            for params in ({"window": 2}, {"window": 2, "as_of_gw": 4}):
                form_resp = overridden_client.get("/players/form", params=params)
                assert form_resp.status_code == 200
                form_row = next(row for row in form_resp.json() if row["element"] == 1)
                assert form_row["expected_points"] is not None

                detail_resp = overridden_client.get("/players/1", params=params)
                assert detail_resp.status_code == 200
                detail = detail_resp.json()
                assert detail["expected_points"] == form_row["expected_points"]
                assert detail["expected_points_3gw"] == form_row["expected_points_3gw"]
                assert detail["expected_points_5gw"] == form_row["expected_points_5gw"]
                assert (
                    detail["expected_points_breakdown"]
                    == form_row["expected_points_breakdown"]
                )

        assert api._cached_expected_points_horizons.cache_info().currsize == 0
    finally:
        api.app.dependency_overrides.clear()
        api.clear_all_caches()


def test_concurrent_default_snapshot_requests_coalesce_expected_points_cache(
    monkeypatch: pytest.MonkeyPatch,
    mid_season_gw12_archive: Path,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api, "DATA_ROOT", mid_season_gw12_archive)
    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api.clear_all_caches()

    try:
        events = api._load_events()
        _pin_api_clock(monkeypatch, _mid_season_clock(events))
        assert not api.app.dependency_overrides

        history = api._load_history()
        element = int(history.filter(pl.col("minutes") > 0)["element"][0])
        api.clear_all_caches()

        paths = [
            "/players/form",
            f"/players/{element}",
            "/players/form",
            f"/players/{element}",
            "/players/form",
            f"/players/{element}",
        ]
        barrier = threading.Barrier(len(paths))

        def fetch(path: str) -> dict:
            with TestClient(api.app) as thread_client:
                barrier.wait(timeout=10)
                response = thread_client.get(path)
                assert response.status_code == 200
                payload = response.json()
                if path == "/players/form":
                    return next(row for row in payload if row["element"] == element)
                return payload

        with ThreadPoolExecutor(max_workers=len(paths)) as pool:
            results = list(pool.map(fetch, paths))

        cache_info = api._cached_expected_points_horizons.cache_info()
        assert cache_info.misses == 1
        assert cache_info.hits >= 5

        baseline = results[0]
        assert baseline["expected_points_gw"] == 13
        assert baseline["expected_points"] is not None
        for row in results[1:]:
            assert row["expected_points_gw"] == baseline["expected_points_gw"]
            assert row["expected_points"] == baseline["expected_points"]
            assert row["expected_points_3gw"] == baseline["expected_points_3gw"]
            assert row["expected_points_5gw"] == baseline["expected_points_5gw"]
            assert (
                row["expected_points_breakdown"]
                == baseline["expected_points_breakdown"]
            )
    finally:
        api.clear_all_caches()


def test_single_flight_lru_cache_wakes_waiters_on_leader_exception(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    leader_entered = threading.Event()
    waiter_blocked = threading.Event()
    release_leader = threading.Event()
    calls = 0

    @api._single_flight_lru_cache(maxsize=4)
    def loader(key: str) -> str:
        nonlocal calls
        calls += 1
        if calls == 1:
            leader_entered.set()
            assert release_leader.wait(timeout=5)
            raise RuntimeError("transient loader failure")
        return f"value:{key}"

    real_wait = loader._condition.wait

    def tracked_wait(timeout: float | None = None) -> bool:
        waiter_blocked.set()
        return real_wait(timeout=timeout)

    monkeypatch.setattr(loader._condition, "wait", tracked_wait)

    with ThreadPoolExecutor(max_workers=2) as pool:
        leader_future = pool.submit(loader, "alpha")
        assert leader_entered.wait(timeout=5)
        waiter_future = pool.submit(loader, "alpha")
        assert waiter_blocked.wait(timeout=5)
        release_leader.set()

        with pytest.raises(RuntimeError, match="transient loader failure"):
            leader_future.result(timeout=5)
        assert waiter_future.result(timeout=5) == "value:alpha"

    assert calls == 2
    assert loader("alpha") == "value:alpha"
    assert calls == 2
    info = loader.cache_info()
    assert info.hits == 1
    assert info.misses == 2
    assert info.currsize == 1


def test_single_flight_lru_cache_clear_during_in_flight_drops_stale_result() -> None:
    leader_entered = threading.Event()
    release_leader = threading.Event()
    calls = 0

    @api._single_flight_lru_cache(maxsize=4)
    def loader(key: str) -> str:
        nonlocal calls
        calls += 1
        attempt = calls
        if attempt == 1:
            leader_entered.set()
            assert release_leader.wait(timeout=5)
        return f"{key}:{attempt}"

    with ThreadPoolExecutor(max_workers=1) as pool:
        leader_future = pool.submit(loader, "beta")
        assert leader_entered.wait(timeout=5)
        loader.cache_clear()
        release_leader.set()
        assert leader_future.result(timeout=5) == "beta:1"

    cleared_info = loader.cache_info()
    assert cleared_info.currsize == 0
    assert cleared_info.hits == 0
    assert cleared_info.misses == 0

    assert loader("beta") == "beta:2"
    assert loader("beta") == "beta:2"
    final_info = loader.cache_info()
    assert final_info.currsize == 1
    assert final_info.misses == 1
    assert final_info.hits == 1
    assert calls == 2


def test_single_flight_lru_cache_evicts_least_recently_used_entry() -> None:
    calls: list[str] = []

    @api._single_flight_lru_cache(maxsize=2)
    def loader(key: str) -> str:
        calls.append(key)
        return f"{key}:{len(calls)}"

    assert loader("A") == "A:1"
    assert loader("B") == "B:2"
    # Promote A so B becomes the least recently used entry.
    assert loader("A") == "A:1"
    assert loader("C") == "C:3"
    # A and C stay cached; B was evicted and must be recomputed.
    assert loader("A") == "A:1"
    assert loader("C") == "C:3"
    assert loader("B") == "B:4"
    assert calls == ["A", "B", "C", "B"]
    info = loader.cache_info()
    assert info.currsize == 2
    assert info.misses == 4
    assert info.hits == 3


def test_player_detail_attaches_expected_points_for_live_historical_and_archived(
    points_client: TestClient,
) -> None:
    live_history = _expected_points_history().with_columns(
        pl.lit("2026-27").alias("season"),
        pl.when(pl.col("element") == 1).then(101).otherwise(102).alias("code"),
    )
    archived_history = live_history.with_columns(pl.lit("2025-26").alias("season"))
    all_seasons = pl.concat([archived_history, live_history])

    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(3, 5, 6, 7, 8, 9)
    )
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2, 3],
            "code": [101, 102, 103],
            "web_name": ["P1", "P2", "NewSigning"],
            "element_type": [3, 3, 3],
            "team": [10, 20, 10],
            "status": ["d", "i", "a"],
            "chance_of_playing_next_round": [75, 0, 100],
        },
        schema={
            "id": pl.Int64,
            "code": pl.Int64,
            "web_name": pl.String,
            "element_type": pl.Int64,
            "team": pl.Int64,
            "status": pl.String,
            "chance_of_playing_next_round": pl.Int64,
        },
    )

    form_rows = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }
    detail_p1 = points_client.get("/players/1", params={"window": 2}).json()
    assert detail_p1["expected_points_gw"] == 5
    assert detail_p1["expected_points"] == pytest.approx(
        form_rows[1]["expected_points"]
    )
    assert detail_p1["expected_points_3gw"] == pytest.approx(
        form_rows[1]["expected_points_3gw"]
    )
    assert detail_p1["expected_points_5gw"] == pytest.approx(
        form_rows[1]["expected_points_5gw"]
    )
    assert detail_p1["expected_points_breakdown"] == pytest.approx(
        form_rows[1]["expected_points_breakdown"]
    )

    # Ruled-out player on live view gets 0.0 across all xPts fields.
    detail_p2 = points_client.get("/players/2", params={"window": 2}).json()
    assert detail_p2["expected_points_gw"] == 5
    assert detail_p2["expected_points"] == 0.0
    assert detail_p2["expected_points_3gw"] == 0.0
    assert detail_p2["expected_points_5gw"] == 0.0
    assert all(val == 0.0 for val in detail_p2["expected_points_breakdown"].values())

    # Live view shifts expected_points_gw to planning_gw when GW5 is locked.
    api.app.dependency_overrides[api.get_events] = lambda: pl.DataFrame(
        [
            _event(5, "2026-07-31T10:00:00Z", current=True),
            _event(6, "2026-08-07T10:00:00Z", next_=True),
        ]
    )
    planning_p1 = points_client.get("/players/1", params={"window": 2}).json()
    assert planning_p1["expected_points_gw"] == 6

    # Explicit historical as_of_gw ignores planning_gw and live availability,
    # and respects archived fixture snapshots.
    hist_p1 = points_client.get(
        "/players/1", params={"window": 2, "as_of_gw": 4}
    ).json()
    hist_p2 = points_client.get(
        "/players/2", params={"window": 2, "as_of_gw": 4}
    ).json()
    assert hist_p1["expected_points_gw"] == 5
    assert hist_p1["expected_points"] > detail_p1["expected_points"]
    assert hist_p1["expected_points"] == pytest.approx(
        detail_p1["expected_points"] / 0.75
    )
    assert hist_p2["expected_points"] > 0.0
    assert hist_p2["expected_points_3gw"] > hist_p2["expected_points"]
    assert hist_p2["expected_points_5gw"] > hist_p2["expected_points_3gw"]

    api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: (
        _expected_points_fixtures(3, 3).with_columns(pl.lit(2).alias("as_of_gw"))
    )
    past_double = points_client.get(
        "/players/1", params={"window": 2, "as_of_gw": 2}
    ).json()
    api.app.dependency_overrides[api.get_fixture_snapshots] = pl.DataFrame
    past_single = points_client.get(
        "/players/1", params={"window": 2, "as_of_gw": 2}
    ).json()
    assert past_double["expected_points_gw"] == 3
    assert past_double["expected_points"] == pytest.approx(
        2 * past_single["expected_points"]
    )

    # Archived season leaves all five xPts fields null.
    archived = points_client.get(
        "/players/1", params={"window": 2, "season": "2025-26"}
    ).json()
    for field in (
        "expected_points",
        "expected_points_gw",
        "expected_points_3gw",
        "expected_points_5gw",
        "expected_points_breakdown",
    ):
        assert archived[field] is None

    # Current-season player with no history rows leaves all five xPts fields null.
    no_history = points_client.get("/players/3", params={"window": 2}).json()
    for field in (
        "expected_points",
        "expected_points_gw",
        "expected_points_3gw",
        "expected_points_5gw",
        "expected_points_breakdown",
    ):
        assert no_history[field] is None


def test_player_detail_expected_points_parity_blank_and_doubtful_edge_cases(
    points_client: TestClient,
) -> None:
    live_history = _expected_points_history().with_columns(
        pl.lit("2026-27").alias("season"),
        pl.when(pl.col("element") == 1).then(101).otherwise(102).alias("code"),
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: live_history

    def set_snapshot(
        statuses: tuple[str, str], chances: tuple[int | None, int | None]
    ) -> None:
        api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
            {
                "id": [1, 2],
                "code": [101, 102],
                "web_name": ["P1", "P2"],
                "element_type": [3, 3],
                "team": [10, 20],
                "status": list(statuses),
                "chance_of_playing_next_round": list(chances),
            },
            schema={
                "id": pl.Int64,
                "code": pl.Int64,
                "web_name": pl.String,
                "element_type": pl.Int64,
                "team": pl.Int64,
                "status": pl.String,
                "chance_of_playing_next_round": pl.Int64,
            },
        )

    def assert_detail_matches_form() -> dict[int, dict]:
        form_rows = {
            row["element"]: row
            for row in points_client.get("/players/form", params={"window": 2}).json()
        }
        details: dict[int, dict] = {}
        for element in (1, 2):
            detail = points_client.get(
                f"/players/{element}", params={"window": 2}
            ).json()
            form_row = form_rows[element]
            assert detail["expected_points_gw"] == form_row["expected_points_gw"]
            for field in (
                "expected_points",
                "expected_points_3gw",
                "expected_points_5gw",
            ):
                if form_row[field] is None:
                    assert detail[field] is None
                else:
                    assert detail[field] == pytest.approx(form_row[field])
            if form_row["expected_points_breakdown"] is None:
                assert detail["expected_points_breakdown"] is None
            else:
                assert detail["expected_points_breakdown"] == pytest.approx(
                    form_row["expected_points_breakdown"]
                )
            details[element] = detail
        return details

    # League-wide blank GW1 (GW6 and GW8 only) for available and doubtful
    # players.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(6, 8)
    )
    set_snapshot(("a", "a"), (100, 100))
    blank_gw1_base = assert_detail_matches_form()
    set_snapshot(("a", "d"), (100, 75))
    blank_gw1_live = assert_detail_matches_form()
    for element in (1, 2):
        assert blank_gw1_live[element]["expected_points"] is None
        assert blank_gw1_live[element]["expected_points_gw"] is None
        assert blank_gw1_live[element]["expected_points_breakdown"] is None
        assert blank_gw1_live[element]["expected_points_3gw"] == pytest.approx(
            blank_gw1_base[element]["expected_points_3gw"]
        )
        assert blank_gw1_live[element]["expected_points_5gw"] == pytest.approx(
            blank_gw1_base[element]["expected_points_5gw"]
        )
        assert blank_gw1_live[element]["expected_points_3gw"] > 0.0
        assert (
            blank_gw1_live[element]["expected_points_5gw"]
            > blank_gw1_live[element]["expected_points_3gw"]
        )

    # All-blank 3-GW horizon (only GW8 scheduled) hits raw_total is None in
    # _scale_multi.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(8)
    )
    set_snapshot(("a", "d"), (100, 75))
    blank_3gw = assert_detail_matches_form()
    for element in (1, 2):
        assert blank_3gw[element]["expected_points"] is None
        assert blank_3gw[element]["expected_points_gw"] is None
        assert blank_3gw[element]["expected_points_breakdown"] is None
        assert blank_3gw[element]["expected_points_3gw"] is None
        assert blank_3gw[element]["expected_points_5gw"] > 0.0

    # All-blank 5-GW horizon (no fixtures in GW5..9) leaves every xPts field
    # null.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(12)
    )
    blank_all = assert_detail_matches_form()
    for element in (1, 2):
        for field in (
            "expected_points",
            "expected_points_gw",
            "expected_points_3gw",
            "expected_points_5gw",
            "expected_points_breakdown",
        ):
            assert blank_all[element][field] is None

    # Club-only blank GW1: club 10 blanks in GW5 while club 20 plays, then
    # both play GW6-9.
    mixed_fixtures = pl.DataFrame(
        {
            "id": [1, 2, 3, 4, 5],
            "event": [5, 6, 7, 8, 9],
            "kickoff_time": ["2026-09-01T14:00:00Z"] * 5,
            "team_h": [20, 10, 10, 10, 10],
            "team_a": [30, 20, 20, 20, 20],
            "team_h_difficulty": [3] * 5,
            "team_a_difficulty": [3] * 5,
        }
    )
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: mixed_fixtures
    set_snapshot(("a", "a"), (100, 100))
    club_blank_base = assert_detail_matches_form()
    set_snapshot(("d", "a"), (50, 100))
    club_blank_doubt = assert_detail_matches_form()
    assert club_blank_doubt[1]["expected_points"] == 0.0
    assert club_blank_doubt[1]["expected_points_gw"] == 5
    assert all(
        val == 0.0 for val in club_blank_doubt[1]["expected_points_breakdown"].values()
    )
    assert club_blank_doubt[1]["expected_points_3gw"] == pytest.approx(
        club_blank_base[1]["expected_points_3gw"]
    )
    assert club_blank_doubt[1]["expected_points_5gw"] == pytest.approx(
        club_blank_base[1]["expected_points_5gw"]
    )
    assert club_blank_doubt[1]["expected_points_3gw"] > 0.0
    assert (
        club_blank_doubt[1]["expected_points_5gw"]
        > club_blank_doubt[1]["expected_points_3gw"]
    )
    assert club_blank_doubt[2]["expected_points"] > 0.0

    # Doubtful player with null chance defaults to 50% on GW1 and discounts
    # only GW1.
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    set_snapshot(("a", "a"), (100, 100))
    full_base = assert_detail_matches_form()
    set_snapshot(("d", "d"), (None, 75))
    doubtful_null = assert_detail_matches_form()
    assert doubtful_null[1]["expected_points"] == pytest.approx(
        full_base[1]["expected_points"] * 0.5
    )
    assert doubtful_null[1]["expected_points_3gw"] == pytest.approx(
        full_base[1]["expected_points_3gw"]
        - full_base[1]["expected_points"]
        + full_base[1]["expected_points"] * 0.5
    )
    assert doubtful_null[1]["expected_points_5gw"] == pytest.approx(
        full_base[1]["expected_points_5gw"]
        - full_base[1]["expected_points"]
        + full_base[1]["expected_points"] * 0.5
    )
    for comp, val in full_base[1]["expected_points_breakdown"].items():
        assert doubtful_null[1]["expected_points_breakdown"][comp] == pytest.approx(
            val * 0.5
        )


def test_live_api_applies_injury_filter_with_detail_parity_and_skips_historical(
    points_client: TestClient,
) -> None:
    # P1 starts GW1-3 (90 mins) and misses GW4 injured (0 mins), then returns fit.
    live_history = _expected_points_history().with_columns(
        pl.lit("2026-27").alias("season"),
        pl.when(pl.col("element") == 1).then(101).otherwise(102).alias("code"),
        pl.when((pl.col("element") == 1) & (pl.col("round") == 4))
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes"),
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [3],
            "ep_next_gw": [4],
            "element": [1],
            "status": ["i"],
            "chance_of_playing_next_round": [0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )
    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: live_history
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    api.app.dependency_overrides[api.get_player_snapshots] = lambda: snapshots
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: pl.DataFrame(
        {
            "id": [1, 2],
            "code": [101, 102],
            "web_name": ["P1", "P2"],
            "element_type": [3, 3],
            "team": [10, 20],
            "status": ["a", "a"],
            "chance_of_playing_next_round": [100, 100],
        },
        schema={
            "id": pl.Int64,
            "code": pl.Int64,
            "web_name": pl.String,
            "element_type": pl.Int64,
            "team": pl.Int64,
            "status": pl.String,
            "chance_of_playing_next_round": pl.Int64,
        },
    )

    live_form = next(
        row
        for row in points_client.get("/players/form", params={"window": 2}).json()
        if row["element"] == 1
    )
    live_detail = points_client.get("/players/1", params={"window": 2}).json()
    hist_form = next(
        row
        for row in points_client.get(
            "/players/form", params={"window": 2, "as_of_gw": 4}
        ).json()
        if row["element"] == 1
    )
    hist_detail = points_client.get(
        "/players/1", params={"window": 2, "as_of_gw": 4}
    ).json()

    # Exact parity between /players/form and /players/{element} in both modes.
    for field in (
        "expected_points_gw",
        "expected_points",
        "expected_points_3gw",
        "expected_points_5gw",
        "expected_points_breakdown",
    ):
        assert live_detail[field] == live_form[field]
        assert hist_detail[field] == hist_form[field]

    # Live xPts strips GW4 injured 0-min absence; historical as_of_gw=4 does not.
    assert live_form["expected_points"] > hist_form["expected_points"]
    assert live_form["expected_points_3gw"] > hist_form["expected_points_3gw"]
    assert live_form["expected_points_5gw"] > hist_form["expected_points_5gw"]
    # Form table's projected_minutes stays purely history-based across both modes.
    assert live_form["projected_minutes"] == hist_form["projected_minutes"]


def test_default_snapshot_cache_separates_live_and_explicit_same_gw(
    monkeypatch: pytest.MonkeyPatch,
    mid_season_gw12_archive: Path,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api, "DATA_ROOT", mid_season_gw12_archive)
    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api.clear_all_caches()

    try:
        events = api._load_events()
        _pin_api_clock(monkeypatch, _mid_season_clock(events))
        assert not api.app.dependency_overrides

        with TestClient(api.app) as default_client:
            live_form = default_client.get("/players/form").json()
            assert api._cached_expected_points_horizons.cache_info().misses == 1
            hist_form = default_client.get(
                "/players/form", params={"as_of_gw": 12}
            ).json()
            assert api._cached_expected_points_horizons.cache_info().misses == 2

            live_by_el = {row["element"]: row for row in live_form}
            hist_by_el = {row["element"]: row for row in hist_form}
            # Both live and explicit as_of_gw=12 project GW13, with exact detail parity.
            sample = next(
                row for row in live_form if row["expected_points"] is not None
            )
            element = sample["element"]
            assert live_by_el[element]["expected_points_gw"] == 13
            assert hist_by_el[element]["expected_points_gw"] == 13

            live_detail = default_client.get(f"/players/{element}").json()
            hist_detail = default_client.get(
                f"/players/{element}", params={"as_of_gw": 12}
            ).json()
            for field in (
                "expected_points_gw",
                "expected_points",
                "expected_points_3gw",
                "expected_points_5gw",
                "expected_points_breakdown",
            ):
                assert live_detail[field] == live_by_el[element][field]
                assert hist_detail[field] == hist_by_el[element][field]
            assert api._cached_expected_points_horizons.cache_info().misses == 2
            assert api._cached_expected_points_horizons.cache_info().hits == 2
    finally:
        api.clear_all_caches()


@pytest.mark.parametrize("missing_mode", ["absent", "null_fields"])
def test_live_api_retains_unfiltered_xpts_without_current_availability_uncached(
    points_client: TestClient,
    missing_mode: str,
) -> None:
    # Both P1 and P2 start GW1-3 (90 mins) and miss GW4 injured (0 mins).
    live_history = _expected_points_history().with_columns(
        pl.lit("2026-27").alias("season"),
        pl.when(pl.col("element") == 1).then(101).otherwise(102).alias("code"),
        pl.when(pl.col("round") == 4)
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes"),
    )
    snapshots = pl.DataFrame(
        {
            "as_of_gw": [3, 3],
            "ep_next_gw": [4, 4],
            "element": [1, 2],
            "status": ["i", "i"],
            "chance_of_playing_next_round": [0, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )
    if missing_mode == "absent":
        # Partial live bootstrap: P1 is omitted while P2 is available.
        live_players = pl.DataFrame(
            {
                "id": [2],
                "code": [102],
                "web_name": ["P2"],
                "element_type": [3],
                "team": [20],
                "status": ["a"],
                "chance_of_playing_next_round": [100],
            },
            schema={
                "id": pl.Int64,
                "code": pl.Int64,
                "web_name": pl.String,
                "element_type": pl.Int64,
                "team": pl.Int64,
                "status": pl.String,
                "chance_of_playing_next_round": pl.Int64,
            },
        )
    else:
        # P1 is present in bootstrap but has null status and null chance.
        live_players = pl.DataFrame(
            {
                "id": [1, 2],
                "code": [101, 102],
                "web_name": ["P1", "P2"],
                "element_type": [3, 3],
                "team": [10, 20],
                "status": [None, "a"],
                "chance_of_playing_next_round": [None, 100],
            },
            schema={
                "id": pl.Int64,
                "code": pl.Int64,
                "web_name": pl.String,
                "element_type": pl.Int64,
                "team": pl.Int64,
                "status": pl.String,
                "chance_of_playing_next_round": pl.Int64,
            },
        )

    api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
    api.app.dependency_overrides[api.get_history] = lambda: live_history
    api.app.dependency_overrides[api.get_all_seasons] = lambda: live_history
    api.app.dependency_overrides[api.get_fixtures_data] = lambda: (
        _expected_points_fixtures(5, 6, 7, 8, 9)
    )
    api.app.dependency_overrides[api.get_player_snapshots] = lambda: snapshots
    api.app.dependency_overrides[api.get_players_snapshot] = lambda: live_players

    live_form = {
        row["element"]: row
        for row in points_client.get("/players/form", params={"window": 2}).json()
    }
    hist_form = {
        row["element"]: row
        for row in points_client.get(
            "/players/form", params={"window": 2, "as_of_gw": 4}
        ).json()
    }
    live_detail_1 = points_client.get("/players/1", params={"window": 2}).json()
    live_detail_2 = points_client.get("/players/2", params={"window": 2}).json()

    fields = (
        "expected_points_gw",
        "expected_points",
        "expected_points_3gw",
        "expected_points_5gw",
        "expected_points_breakdown",
    )
    for field in fields:
        # Exact parity between /players/form and /players/{element}.
        assert live_detail_1[field] == live_form[1][field]
        assert live_detail_2[field] == live_form[2][field]
        # P1 has no current availability and retains unfiltered projections.
        assert live_form[1][field] == hist_form[1][field]

    # P2 has live availability and still benefits from prior-absence filtering.
    assert live_form[2]["expected_points"] > hist_form[2]["expected_points"]
    assert live_form[2]["expected_points_3gw"] > hist_form[2]["expected_points_3gw"]
    assert live_form[2]["expected_points_5gw"] > hist_form[2]["expected_points_5gw"]


def test_default_snapshot_cache_retains_unfiltered_xpts_on_partial_bootstrap(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    archive_root = _build_mid_season_archive(tmp_path, max_gw=12)
    season_dir = archive_root / "2026-27"

    # Pick three players who played 60+ minutes in GW12, remained at the same
    # club in the live snapshot, and can be given a synthetic pre-deadline
    # unavailable 0-minute GW12 absence.
    enriched_path = season_dir / "enriched.parquet"
    players_path = season_dir / "players.parquet"
    enriched = pl.read_parquet(enriched_path)
    players = pl.read_parquet(players_path)
    candidates = (
        enriched.filter((pl.col("round") == 12) & (pl.col("minutes") >= 60))
        .join(
            players.select(
                pl.col("id").cast(pl.Int64).alias("element"),
                pl.col("team").cast(pl.Int64).alias("_live_team"),
            ),
            on="element",
            how="inner",
        )
        .filter(pl.col("team") == pl.col("_live_team"))
        .sort("element")
        .head(3)["element"]
        .to_list()
    )
    assert len(candidates) == 3
    missing_el, null_el, avail_el = candidates

    enriched.with_columns(
        pl.when(pl.col("element").is_in(candidates) & (pl.col("round") == 12))
        .then(0)
        .otherwise(pl.col("minutes"))
        .alias("minutes")
    ).write_parquet(enriched_path)

    # Clear fixture snapshots so explicit as_of_gw=12 uses the exact same GW13+
    # schedule as live fixtures for a clean unfiltered baseline comparison.
    (season_dir / "fixture_snapshots.parquet").unlink(missing_ok=True)

    snapshots_path = season_dir / "player_snapshots.parquet"
    existing_snaps = pl.read_parquet(snapshots_path).filter(
        ~(pl.col("element").is_in(candidates) & (pl.col("ep_next_gw") == 12))
    )
    extra_snaps = pl.DataFrame(
        {
            "as_of_gw": [11, 11, 11],
            "observed_at": ["2026-11-20T12:00:00Z"] * 3,
            "ep_next_gw": [12, 12, 12],
            "element": candidates,
            "ep_next": [0.0, 0.0, 0.0],
            "status": ["i", "i", "i"],
            "chance_of_playing_next_round": [0, 0, 0],
        },
        schema_overrides={"chance_of_playing_next_round": pl.Int64},
    )
    pl.concat([existing_snaps, extra_snaps], how="diagonal_relaxed").write_parquet(
        snapshots_path
    )

    # Build a partial live snapshot: remove missing_el, null status+chance on
    # null_el, and mark avail_el available.
    players.filter(pl.col("id") != missing_el).with_columns(
        pl.when(pl.col("id") == null_el)
        .then(None)
        .when(pl.col("id") == avail_el)
        .then(pl.lit("a"))
        .otherwise(pl.col("status"))
        .alias("status"),
        pl.when(pl.col("id") == null_el)
        .then(None)
        .when(pl.col("id") == avail_el)
        .then(pl.lit(100, dtype=pl.Int64))
        .otherwise(pl.col("chance_of_playing_next_round"))
        .alias("chance_of_playing_next_round"),
    ).write_parquet(players_path)

    monkeypatch.setattr(api, "DATA_ROOT", archive_root)
    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api.clear_all_caches()

    try:
        events = api._load_events()
        _pin_api_clock(monkeypatch, _mid_season_clock(events))
        assert not api.app.dependency_overrides

        with TestClient(api.app) as default_client:
            live_form = {
                row["element"]: row
                for row in default_client.get("/players/form").json()
            }
            # Partial live snapshot populates both filtered and unfiltered
            # cache entries.
            assert api._cached_expected_points_horizons.cache_info().misses == 2
            assert api._cached_expected_points_horizons.cache_info().hits == 0

            live_details = {
                el: default_client.get(f"/players/{el}").json() for el in candidates
            }
            # Single-player requests reuse cached entries with 0 extra misses.
            assert api._cached_expected_points_horizons.cache_info().misses == 2
            assert api._cached_expected_points_horizons.cache_info().hits == 3

            hist_form = {
                row["element"]: row
                for row in default_client.get(
                    "/players/form", params={"as_of_gw": 12}
                ).json()
            }

            fields = (
                "expected_points_gw",
                "expected_points",
                "expected_points_3gw",
                "expected_points_5gw",
                "expected_points_breakdown",
            )
            for el in candidates:
                for field in fields:
                    assert live_details[el][field] == live_form[el][field]

            # Missing and null-availability players keep exact unfiltered xPts.
            for el in (missing_el, null_el):
                for field in fields:
                    assert live_form[el][field] == hist_form[el][field]

            # Available player still gets filtered (higher) xPts.
            assert (
                live_form[avail_el]["expected_points"]
                > hist_form[avail_el]["expected_points"]
            )
            assert (
                live_form[avail_el]["expected_points_3gw"]
                > hist_form[avail_el]["expected_points_3gw"]
            )
            assert (
                live_form[avail_el]["expected_points_5gw"]
                > hist_form[avail_el]["expected_points_5gw"]
            )
    finally:
        api.clear_all_caches()


def _assert_json_close(
    actual: object,
    expected: object,
    *,
    rel_tol: float = 1e-12,
    abs_tol: float = 1e-12,
) -> None:
    """Assert two JSON payloads match, tolerating tiny float noise."""
    if isinstance(expected, dict):
        assert isinstance(actual, dict)
        assert actual.keys() == expected.keys()
        for key in expected:
            _assert_json_close(
                actual[key], expected[key], rel_tol=rel_tol, abs_tol=abs_tol
            )
    elif isinstance(expected, list):
        assert isinstance(actual, list)
        assert len(actual) == len(expected)
        for act_item, exp_item in zip(actual, expected, strict=True):
            _assert_json_close(act_item, exp_item, rel_tol=rel_tol, abs_tol=abs_tol)
    elif isinstance(expected, float):
        assert isinstance(actual, float)
        assert math.isclose(actual, expected, rel_tol=rel_tol, abs_tol=abs_tol)
    else:
        assert type(actual) is type(expected)
        assert actual == expected


def test_tier_a_snapshot_caches_hit_match_uncached_and_bypass_overrides(
    monkeypatch: pytest.MonkeyPatch,
    mid_season_gw12_archive: Path,
) -> None:
    def offline_bootstrap() -> dict:
        raise requests.ConnectionError("offline")

    monkeypatch.setattr(api, "DATA_ROOT", mid_season_gw12_archive)
    monkeypatch.setattr(api.fpl_client, "get_fpl_bootstrap_live", offline_bootstrap)
    api.clear_all_caches()

    try:
        events = api._load_events()
        pinned = _mid_season_clock(events)
        _pin_api_clock(monkeypatch, pinned)
        history = api._load_history()
        all_seasons = api._load_all_seasons()
        fixtures_data = api._load_fixtures()
        fixture_snapshots = api._load_fixture_snapshots()
        player_snapshots = api._load_player_snapshots()
        teams = api._load_teams()
        players = api._load_players_snapshot()
        element = int(history.filter(pl.col("minutes") > 0)["element"][0])

        endpoints = (
            "/players/form",
            "/players/defcon",
            "/players/defcon-probability",
            "/players/current-context",
            f"/players/{element}",
            "/clubs/form",
        )
        api.clear_all_caches()
        cached_payloads: dict[str, object] = {}
        with TestClient(api.app) as default_client:
            for path in endpoints:
                first = default_client.get(path)
                second = default_client.get(path)
                assert first.status_code == 200
                assert second.status_code == 200
                assert second.json() == first.json()
                cached_payloads[path] = first.json()

        assert api._cached_form_table.cache_info().misses == 2
        assert api._cached_form_table.cache_info().hits >= 4
        assert api._cached_element_codes.cache_info().misses == 1
        assert api._cached_element_codes.cache_info().hits >= 7
        assert api._cached_club_form_table.cache_info().misses == 1
        assert api._cached_club_form_table.cache_info().hits == 1

        api.clear_all_caches()
        assert api._cached_form_table.cache_info().currsize == 0
        assert api._cached_element_codes.cache_info().currsize == 0
        assert api._cached_club_form_table.cache_info().currsize == 0

        # Overriding dependencies must bypass every Tier-A cache while
        # matching cached JSON payloads (tolerating 1-ULP float aggregation
        # noise from multi-threaded Polars group_by in /clubs/form).
        api.app.dependency_overrides[api.get_history] = lambda: history
        api.app.dependency_overrides[api.get_all_seasons] = lambda: all_seasons
        api.app.dependency_overrides[api.get_current_season] = lambda: "2026-27"
        api.app.dependency_overrides[api.get_fixtures_data] = lambda: fixtures_data
        api.app.dependency_overrides[api.get_fixture_snapshots] = lambda: (
            fixture_snapshots
        )
        api.app.dependency_overrides[api.get_player_snapshots] = lambda: (
            player_snapshots
        )
        api.app.dependency_overrides[api.get_teams] = lambda: teams
        api.app.dependency_overrides[api.get_players_snapshot] = lambda: players
        api.app.dependency_overrides[api.get_events] = lambda: events
        api.app.dependency_overrides[api.get_current_time] = lambda: pinned

        with TestClient(api.app) as overridden_client:
            for path in endpoints:
                response = overridden_client.get(path)
                assert response.status_code == 200
                _assert_json_close(response.json(), cached_payloads[path])

        assert api._cached_form_table.cache_info().currsize == 0
        assert api._cached_element_codes.cache_info().currsize == 0
        assert api._cached_club_form_table.cache_info().currsize == 0
        assert api._cached_expected_points_horizons.cache_info().currsize == 0
        assert api._cached_defcon_probabilities.cache_info().currsize == 0
    finally:
        api.app.dependency_overrides.clear()
        api.clear_all_caches()


def test_enriched_column_projection_prunes_unused_and_handles_minimal_parquets(
    tmp_path: Path,
) -> None:
    legacy_dir = tmp_path / "2022-23"
    legacy_dir.mkdir()
    pl.DataFrame(
        {
            "element": [1],
            "web_name": ["Saka"],
            "minutes": [90],
        }
    ).write_parquet(legacy_dir / "enriched.parquet")

    modern_dir = tmp_path / "2026-27"
    modern_dir.mkdir()
    pl.DataFrame(
        {
            "season": ["2026-27"],
            "element": [1],
            "web_name": ["Saka"],
            "minutes": [90],
            "bps": [32],
            "ict_index": ["9.4"],
            "transfers_in": [12000],
        }
    ).write_parquet(modern_dir / "enriched.parquet")

    projected_single = data.load_enriched(modern_dir)
    assert set(projected_single.columns) == {"season", "element", "web_name", "minutes"}
    assert "bps" not in projected_single.columns

    full_single = data.load_enriched(modern_dir, columns=None)
    assert {"bps", "ict_index", "transfers_in"} <= set(full_single.columns)

    projected_all = data.load_all_seasons(tmp_path).sort("season")
    assert set(projected_all.columns) == {"season", "element", "web_name", "minutes"}
    assert projected_all["season"].to_list() == ["2022-23", "2026-27"]
