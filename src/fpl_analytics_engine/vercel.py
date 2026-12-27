"""Expose the production FastAPI app for Vercel."""

from collections.abc import Awaitable, Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from fpl_analytics_engine.api import app as api_app

ROOT = Path(__file__).resolve().parents[2]
DIST = ROOT / "frontend" / "dist"
# Snapshots and built frontend files only change on redeploy and Vercel keys
# its CDN cache by deployment, so both can be cached at the edge without going
# stale. Hashed Vite assets also receive browser Cache-Control headers here so
# successful, partial, and revalidated responses stay immutable while 404
# stale-chunk responses return no-store.
CDN_CACHE_HEADER = "Vercel-CDN-Cache-Control"
CDN_CACHE_CONTROL = "public, max-age=86400"
BROWSER_CACHE_HEADER = "Cache-Control"
ASSETS_PREFIX = "/assets/"
ASSETS_CACHE_CONTROL = "public, max-age=31536000, immutable"
ASSETS_ERROR_CACHE_CONTROL = "no-store"
ASSETS_IMMUTABLE_STATUS_CODES = frozenset({200, 206, 304})
# Player views overlay live bootstrap prices and status, and the metadata root
# reports the live deadline, so use a shorter edge TTL matching the in-memory
# bootstrap cache.
LIVE_OVERLAY_CDN_CACHE_CONTROL = "public, max-age=900, stale-while-revalidate=3600"
# Fallback responses served while FPL is unreachable expire with the API's own
# 60-second error backoff, so the edge recovers soon after FPL does.
DEGRADED_CDN_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=60"
# Team imports fetch live FPL data, so they are never cached at the edge.
UNCACHED_API_PREFIXES = ("/api/fpl-team/",)
LIVE_OVERLAY_API_PREFIX = "/api/players/"
API_META_PATH = "/api"
# Historical validation routes read only archived snapshots, not live overlay.
SNAPSHOT_PLAYER_API_PATHS = frozenset(
    {
        "/api/players/form-validation",
        "/api/players/defcon-probability-validation",
        "/api/players/expected-points-validation",
    }
)


def _cdn_cache_control(path: str) -> str | None:
    """Return the edge cache-control policy for a GET request path."""
    if path.startswith(UNCACHED_API_PREFIXES):
        return None
    normalized = path.rstrip("/")
    if normalized == API_META_PATH or (
        path.startswith(LIVE_OVERLAY_API_PREFIX)
        and normalized not in SNAPSHOT_PLAYER_API_PATHS
    ):
        return LIVE_OVERLAY_CDN_CACHE_CONTROL
    return CDN_CACHE_CONTROL


def _apply_asset_cache_headers(response: Response) -> None:
    """Set browser and edge cache headers on a hashed-asset response."""
    if response.status_code in ASSETS_IMMUTABLE_STATUS_CODES:
        # A 304 updates the stored headers, so repeat the immutable policy.
        response.headers[BROWSER_CACHE_HEADER] = ASSETS_CACHE_CONTROL
        if response.status_code != 206:
            response.headers[CDN_CACHE_HEADER] = CDN_CACHE_CONTROL
    elif response.status_code >= 400:
        response.headers[BROWSER_CACHE_HEADER] = ASSETS_ERROR_CACHE_CONTROL
        if CDN_CACHE_HEADER in response.headers:
            del response.headers[CDN_CACHE_HEADER]


def create_app(dist: Path = DIST) -> FastAPI:
    """Create the Vercel ASGI app."""
    dist = dist.resolve()
    vercel_app = FastAPI()

    @vercel_app.middleware("http")
    async def cache_edge_responses(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        """Apply CDN policies to GETs and browser policies to hashed assets."""
        # Create the state before dispatch so the mounted API app shares it.
        request.state.live_data_degraded = False
        response = await call_next(request)
        if request.url.path.startswith(ASSETS_PREFIX):
            if request.method in {"GET", "HEAD"}:
                _apply_asset_cache_headers(response)
        elif request.method == "GET" and response.status_code == 200:
            cache_control = _cdn_cache_control(request.url.path)
            if cache_control is not None and request.state.live_data_degraded:
                cache_control = DEGRADED_CDN_CACHE_CONTROL
            if cache_control is not None:
                response.headers[CDN_CACHE_HEADER] = cache_control
        return response

    vercel_app.mount("/api", api_app)

    index = (dist / "index.html").resolve()
    if not index.is_relative_to(dist) or not index.is_file():
        return vercel_app

    assets = (dist / "assets").resolve()
    if assets.is_relative_to(dist) and assets.is_dir():
        vercel_app.mount("/assets", StaticFiles(directory=assets), name="assets")

    @vercel_app.get(API_META_PATH, include_in_schema=False)
    def api_root_redirect(request: Request) -> RedirectResponse:
        """Redirect bare /api to the mounted API root ahead of SPA fallback."""
        target = (
            f"{API_META_PATH}/?{request.url.query}"
            if request.url.query
            else f"{API_META_PATH}/"
        )
        return RedirectResponse(url=target, status_code=307)

    @vercel_app.get("/{path:path}", include_in_schema=False)
    def frontend(path: str) -> FileResponse:
        """Serve the built Vite app with SPA fallback routing."""
        try:
            file_path = (dist / path).resolve()
        except (OSError, ValueError) as exc:
            raise HTTPException(status_code=404) from exc
        if not file_path.is_relative_to(dist):
            raise HTTPException(status_code=404)
        if path and file_path.is_file():
            return FileResponse(file_path)
        return FileResponse(index)

    return vercel_app


app = create_app()
