"""Fetch raw data from the Fantasy Premier League API."""

import threading
import time
from typing import Any, cast

import requests

FPL_BASE_URL = "https://fantasy.premierleague.com/api"
BOOTSTRAP_ENDPOINT = f"{FPL_BASE_URL}/bootstrap-static/"
ELEMENT_SUMMARY_ENDPOINT = f"{FPL_BASE_URL}/element-summary/{{element_id}}/"
ENTRY_EVENT_PICKS_ENDPOINT = f"{FPL_BASE_URL}/entry/{{entry_id}}/event/{{event}}/picks/"
ENTRY_TRANSFERS_ENDPOINT = f"{FPL_BASE_URL}/entry/{{entry_id}}/transfers/"
ENTRY_HISTORY_ENDPOINT = f"{FPL_BASE_URL}/entry/{{entry_id}}/history/"
FIXTURES_ENDPOINT = f"{FPL_BASE_URL}/fixtures/"
REQUEST_TIMEOUT_SECONDS = 10
LIVE_BOOTSTRAP_TIMEOUT_SECONDS = 3.0
MAX_RETRIES = 3
RETRY_BACKOFF_SECONDS = 2.0
# Team imports block an interactive request, so bound each stalled entry fetch
# to about 8.5 seconds (two attempts and one backoff) instead of a bulk
# fetch's 36 seconds or more.
ENTRY_TIMEOUT_SECONDS = 4.0
ENTRY_MAX_RETRIES = 2
ENTRY_RETRY_BACKOFF_SECONDS = 0.5
# Identify as a browser; the FPL API rejects some default client user agents.
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; fpl-analytics-engine/0.1)"}
# Keep one HTTP session per thread: requests.Session is not thread-safe, but
# reusing it lets archival runs share pooled keep-alive connections.
_THREAD_LOCAL = threading.local()


def _get_session() -> requests.Session:
    """Return the calling thread's HTTP session, creating it on first use."""
    session = getattr(_THREAD_LOCAL, "session", None)
    if session is None:
        session = _THREAD_LOCAL.session = requests.Session()
    return session


def _is_retryable(exc: requests.RequestException) -> bool:
    """Return whether an FPL API error is transient and worth retrying."""
    if not isinstance(exc, requests.HTTPError):
        return True
    response = exc.response
    if response is None:
        return True
    return response.status_code == 429 or response.status_code >= 500


def _get_json(
    url: str,
    *,
    timeout: float = REQUEST_TIMEOUT_SECONDS,
    max_retries: int = MAX_RETRIES,
    backoff: float = RETRY_BACKOFF_SECONDS,
) -> dict:
    """Fetch and decode a JSON payload from the FPL API.

    Retry transient failures (network errors, HTTP 429 and 5xx) with a linear
    backoff so a single blip does not abort a long archival run, while failing
    fast on client errors such as 404.

    Args:
        url: The fully-qualified endpoint URL to request.
        timeout: Request timeout in seconds.
        max_retries: Maximum number of attempts (must be at least 1).
        backoff: Seconds to wait after the first failure, growing linearly
            with each further attempt.

    Returns:
        The decoded JSON response.

    Raises:
        ValueError: If ``max_retries`` is less than 1.
        requests.RequestException: If a non-retryable error occurs or every
            attempt fails.
    """
    if max_retries < 1:
        raise ValueError("max_retries must be at least 1")
    for attempt in range(1, max_retries + 1):
        try:
            response = _get_session().get(url, headers=HEADERS, timeout=timeout)
            response.raise_for_status()
            return response.json()
        except requests.RequestException as exc:
            if attempt == max_retries or not _is_retryable(exc):
                raise
            time.sleep(backoff * attempt)
    # Unreachable: the loop always returns or raises, but satisfies the checker.
    raise RuntimeError(f"Failed to fetch {url} after {max_retries} attempts")


def get_fpl_data() -> dict:
    """Fetch the bootstrap-static payload from the FPL API.

    Returns:
        The decoded JSON response containing teams, players, and game
        metadata.
    """
    return _get_json(BOOTSTRAP_ENDPOINT)


def get_fpl_bootstrap_live(
    timeout: float = LIVE_BOOTSTRAP_TIMEOUT_SECONDS,
) -> dict:
    """Fetch the bootstrap-static payload with a short fail-fast timeout.

    Skip retry backoff so live API overlays fall back quickly to the on-disk
    snapshot when the upstream FPL API is slow or unreachable.

    Args:
        timeout: Request timeout in seconds.

    Returns:
        The decoded JSON response containing teams, players, and game
        metadata.
    """
    return _get_json(BOOTSTRAP_ENDPOINT, timeout=timeout, max_retries=1)


def get_player_history(element_id: int) -> list[dict]:
    """Fetch a player's per-gameweek history for the current season.

    Args:
        element_id: The FPL element (player) identifier.

    Returns:
        A list of per-gameweek records, each containing minutes, points, and
        expected-stat fields (xG, xA, xGC).
    """
    data = _get_json(ELEMENT_SUMMARY_ENDPOINT.format(element_id=element_id))
    return data["history"]


def get_fixtures() -> list[dict]:
    """Fetch the season's fixtures from the FPL API.

    Returns:
        A list of fixture records, each carrying the gameweek (``event``),
        the home and away team ids, and their fixture-difficulty ratings.
    """
    return cast(list[dict], _get_json(FIXTURES_ENDPOINT))


def _get_entry_json(url: str) -> Any:
    """Fetch an FPL entry payload under the interactive retry policy.

    Use a tighter timeout and retry budget than bulk fetches, because a user
    is waiting on the response.
    """
    return _get_json(
        url,
        timeout=ENTRY_TIMEOUT_SECONDS,
        max_retries=ENTRY_MAX_RETRIES,
        backoff=ENTRY_RETRY_BACKOFF_SECONDS,
    )


def get_entry_event_picks(entry_id: int, event: int) -> dict:
    """Fetch the public picks for an FPL entry and completed gameweek.

    Args:
        entry_id: Public FPL entry/team identifier.
        event: Gameweek number to fetch picks for.

    Returns:
        The decoded picks payload for the requested entry and gameweek.
    """
    return _get_entry_json(
        ENTRY_EVENT_PICKS_ENDPOINT.format(entry_id=entry_id, event=event)
    )


def get_entry_transfers(entry_id: int) -> list[dict[str, Any]]:
    """Fetch every public transfer an FPL entry has made this season.

    Args:
        entry_id: Public FPL entry/team identifier.

    Returns:
        Transfer records, newest first, each carrying the players and prices
        involved (in tenths of a million) and the gameweek (``event``).
    """
    return _get_entry_json(ENTRY_TRANSFERS_ENDPOINT.format(entry_id=entry_id))


def get_entry_history(entry_id: int) -> dict[str, Any]:
    """Fetch an FPL entry's gameweek history and the chips it has played.

    Args:
        entry_id: Public FPL entry/team identifier.

    Returns:
        The decoded payload, with one ``current`` row per gameweek this season
        and the ``chips`` played so far.
    """
    return _get_entry_json(ENTRY_HISTORY_ENDPOINT.format(entry_id=entry_id))


if __name__ == "__main__":
    fpl_data = get_fpl_data()
    teams_data = fpl_data["teams"]
    players_data = fpl_data["elements"]
