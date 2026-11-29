"""Shared pytest fixtures guarding against accidental network access."""

import pytest
import requests


@pytest.fixture(autouse=True)
def _block_real_network_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_network(self: requests.Session, url: str, *args: object, **kwargs: object):
        raise AssertionError(f"Unexpected real network request in tests: {url}")

    monkeypatch.setattr(requests.Session, "get", fail_network)
