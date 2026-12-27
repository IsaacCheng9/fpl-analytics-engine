"""Tests for the Vercel deployment entrypoint."""

import importlib
import subprocess
import sys
import threading
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import quote

import polars as pl
import pytest
import requests
from fastapi.testclient import TestClient

from fpl_analytics_engine import api as backend_api
from fpl_analytics_engine import vercel as vercel_entrypoint


def _history() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "season": ["2025-26", "2025-26"],
            "element": [1, 2],
            "code": [101, 102],
            "round": [1, 1],
            "kickoff_time": ["2025-08-01T15:00:00Z", "2025-08-01T15:00:00Z"],
            "minutes": [90, 90],
            "total_points": [5, 4],
            "value": [50, 55],
            "expected_goals": [0.1, 0.2],
            "expected_assists": [0.2, 0.1],
            "expected_goal_involvements": [0.3, 0.3],
            "expected_goals_conceded": [1.0, 1.0],
            "web_name": ["Saka", "Palmer"],
            "position": ["MID", "MID"],
            "team": [1, 2],
            "team_name": ["Arsenal", "Chelsea"],
            "fixture": [1, 1],
            "opponent_team": [2, 1],
            "was_home": [True, False],
            "team_h_score": [2, 2],
            "team_a_score": [1, 1],
            "defensive_contribution": [12, 10],
            "defcon_threshold": [12, 12],
            "defcon_hit": [True, False],
        },
        schema_overrides={"defcon_hit": pl.Boolean},
    )


def _players_snapshot() -> pl.DataFrame:
    return pl.DataFrame(
        {
            "id": [1],
            "code": [101],
            "web_name": ["Saka"],
            "element_type": [3],
            "team": [1],
            "now_cost": [52],
            "selected_by_percent": [25.0],
        }
    )


@pytest.fixture
def client() -> Iterator[TestClient]:
    overrides = backend_api.app.dependency_overrides
    overrides[backend_api.get_history] = _history
    overrides[backend_api.get_all_seasons] = _history
    overrides[backend_api.get_current_season] = lambda: "2025-26"
    overrides[backend_api.get_players_snapshot] = _players_snapshot
    overrides[backend_api.get_fixtures_data] = lambda: pl.DataFrame()
    overrides[backend_api.get_teams] = lambda: pl.DataFrame(
        {"id": [1, 2], "name": ["Arsenal", "Chelsea"], "short_name": ["ARS", "CHE"]}
    )
    overrides[backend_api.get_events] = lambda: pl.DataFrame(
        schema={"deadline_time": pl.String, "is_next": pl.Boolean}
    )
    overrides[backend_api.get_entry_transfers_fetcher] = lambda: lambda _entry_id: []
    overrides[backend_api.get_entry_history_fetcher] = lambda: lambda _entry_id: {}
    yield TestClient(vercel_entrypoint.app)
    overrides.clear()
    backend_api._clear_live_bootstrap_cache()


def test_vercel_entrypoint_mounts_api_prefix(client: TestClient) -> None:
    response = client.get("/api/")

    assert response.status_code == 200
    assert response.json()["latest_gw"] == 1


def test_vercel_entrypoint_imports_from_vercel_module_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.syspath_prepend(str(Path.cwd()))

    entrypoint = importlib.import_module("src.fpl_analytics_engine.vercel")

    assert entrypoint.app is not None


def test_vercel_entrypoint_imports_with_src_pythonpath() -> None:
    command = (
        "import importlib; importlib.import_module('src.fpl_analytics_engine.vercel')"
    )
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            command,
        ],
        check=False,
        cwd=Path.cwd(),
        env={"PYTHONPATH": "src"},
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr


def test_vercel_entrypoint_serves_frontend_dist(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("<div id='root'></div>", encoding="utf-8")
    (assets / "app.js").write_text("console.log('ok')", encoding="utf-8")
    (dist / "robots.txt").write_text("User-agent: *", encoding="utf-8")

    app = vercel_entrypoint.create_app(dist)
    static_client = TestClient(app)

    root = static_client.get("/")
    nested = static_client.get("/players/1")
    asset = static_client.get("/assets/app.js")
    public_file = static_client.get("/robots.txt")

    assert root.status_code == 200
    assert "<div id='root'></div>" in root.text
    assert nested.status_code == 200
    assert "<div id='root'></div>" in nested.text
    assert asset.status_code == 200
    assert asset.text == "console.log('ok')"
    assert public_file.status_code == 200
    assert public_file.text == "User-agent: *"


@pytest.mark.parametrize(
    "path",
    ["/..%2Fprivate.txt", "/%2E%2E/private.txt", "/nested/..%2F..%2Fprivate.txt"],
)
def test_vercel_frontend_rejects_directory_traversal(tmp_path: Path, path: str) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    (tmp_path / "private.txt").write_text("Private data", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get(path)

    assert response.status_code == 404
    assert "Private data" not in response.text


@pytest.mark.parametrize("directory", [False, True])
def test_vercel_frontend_rejects_symlink_escapes(
    tmp_path: Path, directory: bool
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    private = tmp_path / "private.txt"
    private.write_text("Private data", encoding="utf-8")
    (dist / "escape").symlink_to(tmp_path if directory else private)
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get("/escape/private.txt" if directory else "/escape")

    assert response.status_code == 404
    assert "Private data" not in response.text


def test_vercel_frontend_rejects_index_symlink_escape(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    private = tmp_path / "private.txt"
    private.write_text("Private data", encoding="utf-8")
    (dist / "index.html").symlink_to(private)
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get("/players/1")

    assert response.status_code == 404
    assert "Private data" not in response.text


def test_vercel_frontend_rejects_assets_directory_escape(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    (tmp_path / "private.txt").write_text("Private data", encoding="utf-8")
    (dist / "assets").symlink_to(tmp_path)
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get("/assets/private.txt")

    assert response.status_code == 404
    assert "Private data" not in response.text


def test_vercel_frontend_rejects_absolute_and_sibling_paths(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    sibling = tmp_path / "dist-private"
    sibling.mkdir()
    private = sibling / "private.txt"
    private.write_text("Private data", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))

    for path in [f"/{quote(str(private), safe='')}", "/..%2Fdist-private/private.txt"]:
        response = client.get(path)

        assert response.status_code == 404
        assert "Private data" not in response.text


def test_vercel_frontend_allows_internal_symlinks(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    public = dist / "public.txt"
    public.write_text("Public data", encoding="utf-8")
    (dist / "alias.txt").symlink_to(public)
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get("/alias.txt")

    assert response.status_code == 200
    assert response.text == "Public data"


def test_vercel_frontend_rejects_invalid_paths(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))

    response = client.get("/%00")

    assert response.status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "/api/clubs/form",
        "/api/clubs/form-validation",
        "/api/players/form-validation",
        "/api/players/defcon-probability-validation",
        "/api/players/expected-points-validation",
    ],
)
def test_vercel_snapshot_api_reads_use_long_cdn_cache(
    client: TestClient, path: str
) -> None:
    response = client.get(path)

    assert response.status_code == 200
    assert response.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
        vercel_entrypoint.CDN_CACHE_CONTROL
    )


@pytest.mark.parametrize(
    "path",
    [
        "/api",
        "/api/",
        "/api/players/form",
        "/api/players/defcon",
        "/api/players/defcon-probability",
        "/api/players/current-context",
        "/api/players/1",
    ],
)
def test_vercel_live_overlay_routes_use_short_cdn_cache(
    client: TestClient, path: str
) -> None:
    response = client.get(path)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
        vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL
    )


def _live_bootstrap(deadline_time: str = "2025-08-22T17:30:00Z") -> dict:
    return {
        "elements": _players_snapshot().to_dicts(),
        "events": [
            {
                "id": 2,
                "deadline_time": deadline_time,
                "is_current": False,
                "is_next": True,
            }
        ],
    }


@pytest.fixture
def bootstrap_client(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> tuple[TestClient, dict]:
    """Serve a fake bootstrap whose outage and season tests can toggle."""
    state = {"offline": False, "rolled_over": False}

    def bootstrap() -> dict:
        if state["offline"]:
            raise requests.ConnectionError("offline")
        if state["rolled_over"]:
            return _live_bootstrap("2026-08-21T17:30:00Z")
        return _live_bootstrap()

    overrides = backend_api.app.dependency_overrides
    del overrides[backend_api.get_players_snapshot]
    del overrides[backend_api.get_events]
    overrides[backend_api.get_bootstrap_fetcher] = lambda: bootstrap
    monkeypatch.setattr(backend_api, "_load_players_snapshot", _players_snapshot)
    monkeypatch.setattr(
        backend_api, "_load_events", lambda: pl.DataFrame(_live_bootstrap()["events"])
    )
    return client, state


@pytest.mark.parametrize(
    "path",
    [
        "/api",
        "/api/",
        "/api/players/form",
        "/api/players/defcon",
        "/api/players/defcon-probability",
        "/api/players/current-context",
        "/api/players/1",
        "/api/players/1?as_of_gw=1",
    ],
)
def test_vercel_shortens_cdn_cache_only_during_live_outages(
    bootstrap_client: tuple[TestClient, dict], path: str
) -> None:
    client, state = bootstrap_client
    header = vercel_entrypoint.CDN_CACHE_HEADER

    healthy = client.get(path)
    assert healthy.status_code == 200
    assert healthy.headers[header] == (
        "public, max-age=900, stale-while-revalidate=3600"
    )

    state["offline"] = True
    backend_api._clear_live_bootstrap_cache()
    degraded = client.get(path)
    assert degraded.status_code == 200
    assert degraded.headers[header] == "public, max-age=60, stale-while-revalidate=60"
    # Only the edge policy differs, so the fallback leaks no extra headers.
    assert degraded.json() == healthy.json()
    assert degraded.headers.keys() == healthy.headers.keys()

    state["offline"] = False
    backend_api._clear_live_bootstrap_cache()
    assert client.get(path).headers == healthy.headers


@pytest.mark.parametrize("path", ["/api", "/api/players/form"])
def test_vercel_shortens_cdn_cache_when_live_season_mismatches_archive(
    bootstrap_client: tuple[TestClient, dict], path: str
) -> None:
    client, state = bootstrap_client
    state["rolled_over"] = True

    response = client.get(path)

    assert response.status_code == 200
    assert response.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
        vercel_entrypoint.DEGRADED_CDN_CACHE_CONTROL
    )


def test_vercel_built_frontend_redirects_bare_api_without_caching_redirect(
    tmp_path: Path, bootstrap_client: tuple[TestClient, dict]
) -> None:
    _, state = bootstrap_client
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<div id='root'></div>", encoding="utf-8")
    built_client = TestClient(vercel_entrypoint.create_app(dist))
    header = vercel_entrypoint.CDN_CACHE_HEADER

    bare = built_client.get("/api", follow_redirects=False)
    assert bare.status_code == 307
    assert bare.headers["location"] == "/api/"
    assert header not in bare.headers

    with_query = built_client.get(
        "/api?season=2025-26&view=summary", follow_redirects=False
    )
    assert with_query.status_code == 307
    assert with_query.headers["location"] == "/api/?season=2025-26&view=summary"
    assert header not in with_query.headers

    healthy = built_client.get("/api")
    assert healthy.status_code == 200
    assert healthy.json()["latest_gw"] == 1
    assert healthy.headers[header] == vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL

    state["offline"] = True
    backend_api._clear_live_bootstrap_cache()
    degraded = built_client.get("/api")
    assert degraded.status_code == 200
    assert degraded.json() == healthy.json()
    assert degraded.headers[header] == vercel_entrypoint.DEGRADED_CDN_CACHE_CONTROL

    state["offline"] = False
    backend_api._clear_live_bootstrap_cache()
    assert built_client.get("/api").headers == healthy.headers


@pytest.mark.parametrize("with_dist", [False, True])
@pytest.mark.parametrize("path", ["/api", "/api/", "/api/players/form"])
def test_vercel_outage_caching_works_with_and_without_built_frontend(
    tmp_path: Path,
    bootstrap_client: tuple[TestClient, dict],
    with_dist: bool,
    path: str,
) -> None:
    _, state = bootstrap_client
    dist = tmp_path / "dist"
    if with_dist:
        dist.mkdir()
        (dist / "index.html").write_text("<div id='root'></div>", encoding="utf-8")
    app_client = TestClient(vercel_entrypoint.create_app(dist))
    header = vercel_entrypoint.CDN_CACHE_HEADER

    healthy = app_client.get(path)
    assert healthy.status_code == 200
    assert healthy.headers["content-type"].startswith("application/json")
    assert healthy.headers[header] == vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL

    state["offline"] = True
    backend_api._clear_live_bootstrap_cache()
    degraded = app_client.get(path)
    assert degraded.status_code == 200
    assert degraded.json() == healthy.json()
    assert degraded.headers[header] == vercel_entrypoint.DEGRADED_CDN_CACHE_CONTROL

    if with_dist:
        root = app_client.get("/")
        assert root.status_code == 200
        assert "<div id='root'></div>" in root.text
        assert root.headers[header] == vercel_entrypoint.CDN_CACHE_CONTROL

    state["offline"] = False
    backend_api._clear_live_bootstrap_cache()
    assert app_client.get(path).headers == healthy.headers


def test_vercel_shortens_cdn_cache_during_inflight_expired_bootstrap_refresh(
    bootstrap_client: tuple[TestClient, dict],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = bootstrap_client
    clock = {"now": 1000.0}
    monkeypatch.setattr(backend_api.time, "monotonic", lambda: clock["now"])

    calls = 0
    refresh_started = threading.Event()
    refresh_release = threading.Event()

    def slow_bootstrap() -> dict:
        nonlocal calls
        calls += 1
        if calls == 1:
            return _live_bootstrap()
        refresh_started.set()
        assert refresh_release.wait(timeout=5)
        return _live_bootstrap()

    backend_api.app.dependency_overrides[backend_api.get_bootstrap_fetcher] = lambda: (
        slow_bootstrap
    )
    header = vercel_entrypoint.CDN_CACHE_HEADER

    warm = client.get("/api/players/form")
    assert warm.status_code == 200
    assert warm.headers[header] == vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL

    clock["now"] += backend_api.LIVE_BOOTSTRAP_TTL_SECONDS + 1
    refresh_responses: list[tuple[int, str]] = []

    def run_refresh() -> None:
        resp = client.get("/api/players/form")
        refresh_responses.append((resp.status_code, resp.headers[header]))

    refresher = threading.Thread(target=run_refresh)
    refresher.start()
    try:
        assert refresh_started.wait(timeout=5)

        for path in ("/api", "/api/", "/api/players/form"):
            concurrent = client.get(path)
            assert concurrent.status_code == 200
            assert concurrent.headers[header] == (
                vercel_entrypoint.DEGRADED_CDN_CACHE_CONTROL
            )
    finally:
        refresh_release.set()
        refresher.join(timeout=5)

    assert refresh_responses == [
        (200, vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL)
    ]
    recovered = client.get("/api/players/form")
    assert recovered.status_code == 200
    assert recovered.headers[header] == vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL


def test_vercel_outage_keeps_snapshot_and_uncached_policies(
    bootstrap_client: tuple[TestClient, dict],
) -> None:
    client, state = bootstrap_client
    state["offline"] = True
    overrides = backend_api.app.dependency_overrides
    overrides[backend_api.get_entry_picks_fetcher] = lambda: (
        lambda _entry_id, _event: {"picks": []}
    )

    snapshot = client.get("/api/clubs/form")
    team = client.get("/api/fpl-team/123")

    assert snapshot.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
        vercel_entrypoint.CDN_CACHE_CONTROL
    )
    assert team.status_code == 200
    assert vercel_entrypoint.CDN_CACHE_HEADER not in team.headers


def test_vercel_cdn_cache_policy_handles_query_strings_and_trailing_slashes(
    client: TestClient,
) -> None:
    response = client.get("/api/players/form-validation", params={"season": "2025-26"})
    assert response.status_code == 200
    assert response.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
        vercel_entrypoint.CDN_CACHE_CONTROL
    )

    assert vercel_entrypoint._cdn_cache_control("/api/players/form-validation/") == (
        vercel_entrypoint.CDN_CACHE_CONTROL
    )
    assert vercel_entrypoint._cdn_cache_control("/api/players/form/") == (
        vercel_entrypoint.LIVE_OVERLAY_CDN_CACHE_CONTROL
    )
    assert vercel_entrypoint._cdn_cache_control("/api/fpl-team/123/") is None


def test_vercel_api_errors_are_not_cdn_cacheable(client: TestClient) -> None:
    response = client.get("/api/players/form", params={"window": 0})

    assert response.status_code == 422
    assert vercel_entrypoint.CDN_CACHE_HEADER not in response.headers


def test_vercel_live_team_imports_are_not_cdn_cacheable(client: TestClient) -> None:
    pick = {
        "element": 1,
        "position": 1,
        "multiplier": 2,
        "is_captain": True,
        "is_vice_captain": False,
    }

    def fetch_picks(entry_id: int, event: int) -> dict:
        return {"picks": [pick]}

    overrides = backend_api.app.dependency_overrides
    overrides[backend_api.get_entry_picks_fetcher] = lambda: fetch_picks

    response = client.get("/api/fpl-team/123")

    assert response.status_code == 200
    assert vercel_entrypoint.CDN_CACHE_HEADER not in response.headers


def test_vercel_frontend_and_static_files_are_cdn_cacheable(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    (dist / "og-image.png").write_bytes(b"png")
    (assets / "app.js").write_text("console.log('ok')", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))

    for path in ("/", "/players/1", "/og-image.png", "/assets/app.js"):
        response = client.get(path)
        assert response.status_code == 200
        assert response.headers[vercel_entrypoint.CDN_CACHE_HEADER] == (
            vercel_entrypoint.CDN_CACHE_CONTROL
        )

    missing = client.get("/..%2Fprivate.txt")
    assert missing.status_code == 404
    assert vercel_entrypoint.CDN_CACHE_HEADER not in missing.headers


def test_vercel_asset_cache_headers_only_mark_ok_responses_immutable(
    tmp_path: Path,
) -> None:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    (assets / "app-abc123.js").write_text("console.log('ok')", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))

    found = client.get("/assets/app-abc123.js")
    assert found.status_code == 200
    assert (
        found.headers[vercel_entrypoint.BROWSER_CACHE_HEADER]
        == vercel_entrypoint.ASSETS_CACHE_CONTROL
    )
    assert (
        found.headers[vercel_entrypoint.CDN_CACHE_HEADER]
        == vercel_entrypoint.CDN_CACHE_CONTROL
    )

    missing = client.get("/assets/stale-chunk-oldhash.js")
    assert missing.status_code == 404
    assert (
        missing.headers[vercel_entrypoint.BROWSER_CACHE_HEADER]
        == vercel_entrypoint.ASSETS_ERROR_CACHE_CONTROL
    )
    assert vercel_entrypoint.CDN_CACHE_HEADER not in missing.headers

    # Non-asset HTML routes keep default browser caching (not immutable).
    index = client.get("/")
    assert index.status_code == 200
    assert (
        index.headers.get(vercel_entrypoint.BROWSER_CACHE_HEADER)
        != vercel_entrypoint.ASSETS_CACHE_CONTROL
    )


@pytest.mark.parametrize(
    ("method", "path", "request_headers", "status", "edge_cached"),
    [
        ("GET", "/assets/app-abc123.js", {"If-None-Match": "<etag>"}, 304, True),
        ("GET", "/assets/app-abc123.js", {"Range": "bytes=0-3"}, 206, False),
        ("HEAD", "/assets/app-abc123.js", {}, 200, True),
        ("HEAD", "/assets/stale-chunk-oldhash.js", {}, 404, False),
    ],
)
def test_vercel_asset_cache_headers_cover_conditional_partial_and_head_requests(
    tmp_path: Path,
    method: str,
    path: str,
    request_headers: dict[str, str],
    status: int,
    edge_cached: bool,
) -> None:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    assets.mkdir(parents=True)
    (dist / "index.html").write_text("Frontend", encoding="utf-8")
    (assets / "app-abc123.js").write_text("console.log('ok')", encoding="utf-8")
    client = TestClient(vercel_entrypoint.create_app(dist))
    etag = client.get("/assets/app-abc123.js").headers["etag"]

    response = client.request(
        method,
        path,
        headers={
            name: value.replace("<etag>", etag)
            for name, value in request_headers.items()
        },
    )

    assert response.status_code == status
    assert response.headers[vercel_entrypoint.BROWSER_CACHE_HEADER] == (
        "no-store" if status == 404 else "public, max-age=31536000, immutable"
    )
    assert response.headers.get(vercel_entrypoint.CDN_CACHE_HEADER) == (
        vercel_entrypoint.CDN_CACHE_CONTROL if edge_cached else None
    )
