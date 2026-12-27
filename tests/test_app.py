"""Tests for the FPL data-fetching layer."""

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
import requests

from fpl_analytics_engine import app


class _FakeResponse:
    """Minimal stand-in for a requests.Response."""

    def __init__(self, payload: dict | list) -> None:
        self._payload = payload
        self.raise_for_status_called = False

    def raise_for_status(self) -> None:
        self.raise_for_status_called = True

    def json(self) -> dict | list:
        return self._payload


def test_get_fpl_data_returns_decoded_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {"teams": [{"id": 1}], "elements": [{"id": 100}]}
    fake_response = _FakeResponse(payload)

    # Capture the call arguments to assert the URL and timeout are passed.
    def fake_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        assert url == app.BOOTSTRAP_ENDPOINT
        assert timeout == app.REQUEST_TIMEOUT_SECONDS
        return fake_response

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    result = app.get_fpl_data()

    assert result == payload
    # The fetch must surface HTTP errors before returning.
    assert fake_response.raise_for_status_called


def test_get_player_history_returns_history_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    history = [{"round": 1, "total_points": 6}, {"round": 2, "total_points": 2}]
    payload = {"history": history, "fixtures": [], "history_past": []}

    def fake_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        assert "element-summary/100/" in url
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_player_history(100) == history


def test_get_fixtures_returns_fixture_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = [{"event": 1, "team_h": 1, "team_a": 2}, {"event": 1}]

    def fake_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        assert url == app.FIXTURES_ENDPOINT
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_fixtures() == payload


def test_get_entry_event_picks_returns_public_entry_picks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Return a public entry's picks payload for a gameweek."""
    payload = {"picks": [{"element": 100, "position": 1}]}

    def fake_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        assert "entry/123/event/4/picks/" in url
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_entry_event_picks(123, 4) == payload


def test_get_entry_transfers_returns_transfer_list(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = [{"element_in": 5, "element_in_cost": 67, "event": 3}]

    def fake_get(url: str, headers: dict, timeout: float) -> _FakeResponse:
        assert url == f"{app.FPL_BASE_URL}/entry/123/transfers/"
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_entry_transfers(123) == payload


def test_get_entry_history_returns_gameweeks_and_chips(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {"current": [{"event": 1}], "chips": [{"name": "3xc", "event": 1}]}

    def fake_get(url: str, headers: dict, timeout: float) -> _FakeResponse:
        assert url == f"{app.FPL_BASE_URL}/entry/123/history/"
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_entry_history(123) == payload


def test_get_json_retries_on_transient_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {"ok": True}
    calls = {"count": 0}

    def flaky_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        calls["count"] += 1
        if calls["count"] == 1:
            raise requests.ConnectionError("transient")
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", flaky_get)
    # Avoid real backoff sleeps during the test.
    monkeypatch.setattr(app.time, "sleep", lambda _seconds: None)

    result = app._get_json("https://example.test/")

    assert result == payload
    assert calls["count"] == 2


@pytest.mark.parametrize("status_code", [400, 403, 404])
def test_get_json_does_not_retry_client_http_errors(
    monkeypatch: pytest.MonkeyPatch, status_code: int
) -> None:
    calls = {"count": 0}
    sleeps: list[float] = []

    def failing_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        calls["count"] += 1
        response = requests.Response()
        response.status_code = status_code
        raise requests.HTTPError(f"{status_code} error", response=response)

    monkeypatch.setattr(app._get_session(), "get", failing_get)
    monkeypatch.setattr(app.time, "sleep", sleeps.append)

    with pytest.raises(requests.HTTPError):
        app._get_json("https://example.test/")

    assert calls["count"] == 1
    assert sleeps == []


@pytest.mark.parametrize("status_code", [429, 500, 503])
def test_get_json_retries_rate_limit_and_server_http_errors(
    monkeypatch: pytest.MonkeyPatch, status_code: int
) -> None:
    payload = {"ok": True}
    calls = {"count": 0}

    def flaky_get(url: str, headers: dict, timeout: int) -> _FakeResponse:
        calls["count"] += 1
        if calls["count"] == 1:
            response = requests.Response()
            response.status_code = status_code
            raise requests.HTTPError(f"{status_code} error", response=response)
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", flaky_get)
    monkeypatch.setattr(app.time, "sleep", lambda _seconds: None)

    assert app._get_json("https://example.test/") == payload
    assert calls["count"] == 2


def test_get_fpl_bootstrap_live_uses_short_timeout_and_no_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {"elements": [{"id": 1, "now_cost": 76}]}
    seen: list[tuple[str, float]] = []

    def fake_get(url: str, headers: dict, timeout: float) -> _FakeResponse:
        seen.append((url, timeout))
        return _FakeResponse(payload)

    monkeypatch.setattr(app._get_session(), "get", fake_get)

    assert app.get_fpl_bootstrap_live() == payload
    assert app.get_fpl_bootstrap_live(timeout=1.5) == payload
    assert seen == [
        (app.BOOTSTRAP_ENDPOINT, app.LIVE_BOOTSTRAP_TIMEOUT_SECONDS),
        (app.BOOTSTRAP_ENDPOINT, 1.5),
    ]


@pytest.mark.parametrize(
    "exc",
    [
        requests.Timeout("timed out"),
        requests.ConnectionError("unreachable"),
    ],
)
def test_get_fpl_bootstrap_live_fails_fast_without_backoff(
    monkeypatch: pytest.MonkeyPatch, exc: requests.RequestException
) -> None:
    calls = 0
    sleeps: list[float] = []

    def failing_get(url: str, headers: dict, timeout: float) -> _FakeResponse:
        nonlocal calls
        calls += 1
        assert timeout == app.LIVE_BOOTSTRAP_TIMEOUT_SECONDS
        raise exc

    monkeypatch.setattr(app._get_session(), "get", failing_get)
    monkeypatch.setattr(app.time, "sleep", sleeps.append)

    with pytest.raises(type(exc)):
        app.get_fpl_bootstrap_live()

    assert calls == 1
    assert sleeps == []


def test_get_json_rejects_non_positive_max_retries() -> None:
    with pytest.raises(ValueError, match="max_retries"):
        app._get_json("https://example.test/", max_retries=0)


def test_sessions_are_reused_within_a_thread_and_isolated_across_threads() -> None:
    # Hold every worker at the barrier so the pool must use distinct threads.
    barrier = Barrier(3, timeout=5)

    def sessions() -> tuple[requests.Session, requests.Session]:
        barrier.wait()
        return app._get_session(), app._get_session()

    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [pool.submit(sessions) for _ in range(3)]
        pairs = [future.result() for future in futures]

    assert all(first is second for first, second in pairs)
    distinct = {id(first) for first, _ in pairs} | {id(app._get_session())}
    assert len(distinct) == 4


@pytest.mark.parametrize(
    "fetch",
    [
        lambda: app.get_entry_event_picks(123, 4),
        lambda: app.get_entry_transfers(123),
        lambda: app.get_entry_history(123),
    ],
    ids=["picks", "transfers", "history"],
)
@pytest.mark.parametrize(
    "exc",
    [
        requests.Timeout("stalled"),
        requests.HTTPError("503 error", response=None),
    ],
)
def test_entry_fetches_fail_faster_than_bulk_fetches(
    monkeypatch: pytest.MonkeyPatch,
    exc: requests.RequestException,
    fetch: Callable[[], object],
) -> None:
    timeouts: list[float] = []
    sleeps: list[float] = []

    def failing_get(url: str, headers: dict, timeout: float) -> _FakeResponse:
        timeouts.append(timeout)
        raise exc

    monkeypatch.setattr(app._get_session(), "get", failing_get)
    monkeypatch.setattr(app.time, "sleep", sleeps.append)

    with pytest.raises(type(exc)):
        fetch()
    assert timeouts == [app.ENTRY_TIMEOUT_SECONDS] * 2
    assert sleeps == [app.ENTRY_RETRY_BACKOFF_SECONDS]
    # Keep each entry fetch below a typical serverless timeout.
    assert sum(timeouts) + sum(sleeps) < 10

    # Bulk fetches keep the patient retry policy.
    timeouts.clear()
    sleeps.clear()
    with pytest.raises(type(exc)):
        app.get_fixtures()
    assert timeouts == [10, 10, 10]
    assert sleeps == [2.0, 4.0]
