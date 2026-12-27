"""Tests for squad state derived from public FPL entry data."""

import pytest

from fpl_analytics_engine import squad
from fpl_analytics_engine.squad import ChipPlay, RemainingChip


def _transfer(element: int, event: int, cost: int, **overrides: object) -> dict:
    return {
        "element_in": element,
        "element_in_cost": cost,
        "event": event,
        "time": f"2026-09-{event:02d}T10:00:00.123456Z",
        **overrides,
    }


def _purchase_costs(
    elements: list[int],
    transfers: list[dict],
    chips: list[ChipPlay] | None = None,
    first_gw: int | None = 1,
) -> dict[int, int]:
    parsed = squad.parse_transfers(transfers, 38)
    assert parsed is not None
    return squad.purchase_costs(
        elements,
        transfers=parsed,
        chips=chips or [],
        first_gw=first_gw,
        start_costs={1: 50, 2: 60},
    )


@pytest.mark.parametrize(
    ("purchase", "current", "expected"),
    [
        (75, 75, 75),
        (75, 76, 75),
        (75, 77, 76),
        (75, 78, 76),
        (75, 79, 77),
        (75, 74, 74),
        (75, 70, 70),
    ],
)
def test_selling_cost_keeps_half_of_rises_and_all_of_falls(
    purchase: int, current: int, expected: int
) -> None:
    assert squad.selling_cost(purchase, current) == expected


def test_purchase_costs_use_latest_transfer_or_gw1_price() -> None:
    transfers = [
        _transfer(3, 5, 82),
        # Bought twice in one gameweek, listed newest first.
        _transfer(1, 4, 55, time="2026-09-04T12:00:00Z"),
        _transfer(1, 4, 54, time="2026-09-04T09:00:00Z"),
        _transfer(1, 2, 51),
    ]

    # Player 4 was never bought and has no known starting price.
    assert _purchase_costs([1, 2, 3, 4], transfers) == {1: 55, 2: 60, 3: 82}


def test_purchase_costs_ignore_free_hit_transfers() -> None:
    transfers = [_transfer(1, 4, 58), _transfer(3, 4, 90), _transfer(3, 2, 80)]

    costs = _purchase_costs([1, 3], transfers, [ChipPlay("freehit", 4)])

    assert costs == {1: 50, 3: 80}


def test_purchase_costs_include_wildcard_transfers_and_held_gw1_originals() -> None:
    transfers = [_transfer(1, 7, 58), _transfer(3, 6, 80), _transfer(4, 5, 45)]
    chips = [ChipPlay("wildcard", 2), ChipPlay("wildcard", 6)]

    # Player 1 was bought after the GW6 Wildcard, player 3 on the GW6 Wildcard,
    # player 4 before it, and player 2 was held since GW1 through both.
    costs = _purchase_costs([1, 2, 3, 4], transfers, chips)
    assert costs == {1: 58, 2: 60, 3: 80, 4: 45}
    assert squad.selling_cost(costs[3], 85) == 82
    assert squad.selling_cost(costs[2], 65) == 62


@pytest.mark.parametrize("first_gw", [None, 5])
def test_purchase_costs_need_a_gw1_start_for_original_players(
    first_gw: int | None,
) -> None:
    costs = _purchase_costs([1, 3], [_transfer(3, 6, 80)], first_gw=first_gw)
    assert costs == {3: 80}


@pytest.mark.parametrize(
    "payload",
    [
        None,
        {},
        ["invalid"],
        [_transfer(1, 2, 50), _transfer(1, 3, 0)],
        [_transfer(1, 2, 50), _transfer(1, 3, 10_001)],
        [_transfer(1, 2, 50), _transfer(1, 3, 10**400)],
        [_transfer(1, 2, 50), _transfer(1, 39, 50, time="2026-09-20T10:00:00Z")],
        [_transfer(1, 2, 50, element_in_cost="50")],
        [_transfer(1, 2, 50, element_in=True)],
        [{**_transfer(1, 2, 50), "event": None}],
        [_transfer(1, 2, 50, time="yesterday")],
        [_transfer(1, 2, 50, time="2026-09-02T10:00:00")],
        [_transfer(1, 2, 50, time=None)],
    ],
)
def test_parse_transfers_rejects_malformed_logs(payload: object) -> None:
    assert squad.parse_transfers(payload, 38) is None


def test_parsers_exclude_gameweeks_after_the_squad() -> None:
    history = {
        "chips": [{"name": "3xc", "event": 6}, {"name": " BBoost ", "event": 2}],
        "current": [{"event": gw, "event_transfers": gw} for gw in range(1, 7)],
    }

    transfers = squad.parse_transfers([_transfer(1, 6, 50), _transfer(2, 5, 50)], 5)
    assert transfers is not None
    assert [transfer.element_in for transfer in transfers] == [2]
    assert squad.parse_chips(history, 5) == [ChipPlay("bboost", 2)]
    assert squad.parse_event_transfers(history, 3) == {1: 1, 2: 2, 3: 3}


@pytest.mark.parametrize(
    "chips",
    [
        None,
        "invalid",
        [None],
        [{"name": "3xc"}],
        [{"name": "", "event": 1}],
        [{"name": "3xc", "event": 39}],
    ],
)
def test_parse_chips_rejects_malformed_history(chips: object) -> None:
    assert squad.parse_chips({"chips": chips}, 38) is None
    assert squad.parse_chips(None, 38) is None


@pytest.mark.parametrize(
    "current",
    [
        None,
        [],
        ["invalid"],
        [{"event": 1}],
        [{"event": 1, "event_transfers": -1}],
        [{"event": 1, "event_transfers": 0}, {"event": 39, "event_transfers": 0}],
        # A gap or a missing latest gameweek would miscount the rollover.
        [{"event": gw, "event_transfers": 0} for gw in (1, 3)],
        [{"event": gw, "event_transfers": 0} for gw in (1, 2)],
        # Duplicate gameweek rows would silently overwrite each other.
        [
            {"event": 1, "event_transfers": 0},
            {"event": 2, "event_transfers": 1},
            {"event": 2, "event_transfers": 0},
            {"event": 3, "event_transfers": 0},
        ],
    ],
)
def test_parse_event_transfers_rejects_unusable_history(current: object) -> None:
    assert squad.parse_event_transfers({"current": current}, 3) is None


@pytest.mark.parametrize(
    ("chips", "gw", "active_chip", "expected"),
    [
        ([], 4, None, True),
        ([ChipPlay("3xc", 2)], 4, None, True),
        ([ChipPlay("freehit", 4)], 4, "freehit", True),
        ([], 4, "freehit", False),
        ([ChipPlay("wildcard", 4)], 4, "freehit", False),
        ([ChipPlay("freehit", 4)], 4, None, False),
        ([ChipPlay("freehit", 4), ChipPlay("3xc", 4)], 4, "freehit", False),
    ],
)
def test_chips_match_active_chip(
    chips: list[ChipPlay], gw: int, active_chip: str | None, expected: bool
) -> None:
    assert squad.chips_match_active_chip(chips, gw, active_chip) is expected


@pytest.mark.parametrize(
    ("event_transfers", "chips", "expected"),
    [
        ([0], [], 1),
        ([0, 0], [], 2),
        ([0, 1], [], 1),
        # Extra transfers cost points rather than leaving a deficit.
        ([0, 3], [], 1),
        ([0, 0, 0, 0, 0, 0, 0], [], 5),
        ([0, 0, 0, 2], [], 2),
        # Chip gameweeks keep banked transfers without earning another.
        ([0, 0, 0], [ChipPlay("wildcard", 3)], 2),
        ([0, 0, 9], [ChipPlay("freehit", 3)], 2),
        ([0, 0, 1], [ChipPlay("bboost", 3)], 2),
    ],
)
def test_estimate_free_transfers_follows_rollover_rules(
    event_transfers: list[int], chips: list[ChipPlay], expected: int
) -> None:
    counts = dict(enumerate(event_transfers, 1))
    assert squad.estimate_free_transfers(counts, chips) == expected


def test_estimate_free_transfers_starts_from_a_late_entrys_first_gameweek() -> None:
    assert squad.estimate_free_transfers({6: 0, 7: 0, 8: 1}, []) == 2


def test_estimate_free_transfers_matches_a_real_hit() -> None:
    # A live entry took a 4-point hit for two GW5 transfers after a GW4 Free
    # Hit, so the Free Hit left it with one free transfer rather than two.
    chips = [ChipPlay("3xc", 3), ChipPlay("freehit", 4)]
    assert squad.estimate_free_transfers({1: 0, 2: 0, 3: 2, 4: 0}, chips) == 1


@pytest.mark.parametrize(
    ("chips", "planning_gw", "expected"),
    [
        (
            [],
            2,
            [
                RemainingChip("wildcard", expires_gw=19),
                RemainingChip("freehit", expires_gw=19),
                RemainingChip("bboost", expires_gw=19),
                RemainingChip("3xc", expires_gw=19),
            ],
        ),
        (
            [ChipPlay("wildcard", 6), ChipPlay("3xc", 3)],
            19,
            [
                RemainingChip("freehit", expires_gw=19),
                RemainingChip("bboost", expires_gw=19),
            ],
        ),
        # The second set replaces every first-half chip, used or not.
        (
            [ChipPlay("wildcard", 19)],
            20,
            [
                RemainingChip("wildcard"),
                RemainingChip("freehit"),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        # A GW19 Free Hit blocks consecutive Free Hit in GW20 until GW21.
        (
            [ChipPlay("freehit", 19)],
            20,
            [
                RemainingChip("wildcard"),
                RemainingChip("freehit", available_from_gw=21),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        # Once GW20 has passed, the second-half Free Hit is playable in GW21.
        (
            [ChipPlay("freehit", 19)],
            21,
            [
                RemainingChip("wildcard"),
                RemainingChip("freehit"),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        # A GW18 Free Hit does not block the second-half Free Hit in GW20.
        (
            [ChipPlay("freehit", 18)],
            20,
            [
                RemainingChip("wildcard"),
                RemainingChip("freehit"),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        # A GW18 Free Hit consumes the first-half Free Hit for GW19.
        (
            [ChipPlay("freehit", 18)],
            19,
            [
                RemainingChip("wildcard", expires_gw=19),
                RemainingChip("bboost", expires_gw=19),
                RemainingChip("3xc", expires_gw=19),
            ],
        ),
        # A GW37 Free Hit leaves no later gameweek for GW38.
        (
            [ChipPlay("freehit", 37)],
            38,
            [
                RemainingChip("wildcard"),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        (
            [ChipPlay("wildcard", 6), ChipPlay("wildcard", 20)],
            38,
            [
                RemainingChip("freehit"),
                RemainingChip("bboost"),
                RemainingChip("3xc"),
            ],
        ),
        ([], 39, []),
    ],
)
def test_remaining_chips_follow_the_two_halves(
    chips: list[ChipPlay], planning_gw: int, expected: list[RemainingChip]
) -> None:
    assert squad.remaining_chips(chips, planning_gw) == expected
