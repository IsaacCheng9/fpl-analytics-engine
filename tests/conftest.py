"""Shared pytest fixtures guarding against accidental network access."""

from collections.abc import Iterator

import pytest
import requests

from fpl_analytics_engine import api


@pytest.fixture(autouse=True)
def _block_real_network_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_get(self: requests.Session, url: str, *args: object, **kwargs: object):
        raise AssertionError(f"Unexpected real network request in tests: {url}")

    def fail_request(
        self: requests.Session,
        method: str,
        url: str,
        *args: object,
        **kwargs: object,
    ):
        raise AssertionError(
            f"Unexpected real network request in tests: {method} {url}"
        )

    monkeypatch.setattr(requests.Session, "get", fail_get)
    monkeypatch.setattr(requests.Session, "request", fail_request)


@pytest.fixture(autouse=True)
def _reset_live_bootstrap_cache() -> Iterator[None]:
    api._clear_live_bootstrap_cache()
    yield
    api._clear_live_bootstrap_cache()
