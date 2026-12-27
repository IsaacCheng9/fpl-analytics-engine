"""Derive selling prices, chips, and free transfers from public FPL entry data.

FPL only shows managers their own selling prices, chips, and free transfers.
Rebuild them from the public transfer log and gameweek history instead, and
report anything that public data cannot settle as unknown.
"""

from collections.abc import Iterable, Mapping, Sequence
from datetime import datetime
from typing import NamedTuple

FINAL_GW = 38
# Unused chips from the first set expire at the GW19 deadline.
FIRST_CHIP_SET_FINAL_GW = 19
MAX_FREE_TRANSFERS = 5
MAX_COST_TENTHS = 10_000
FREE_HIT = "freehit"
WILDCARD = "wildcard"
# One of each chip per half of the season, keyed by FPL's chip code.
CHIP_LABELS = {
    WILDCARD: "Wildcard",
    FREE_HIT: "Free Hit",
    "bboost": "Bench Boost",
    "3xc": "Triple Captain",
}


class ChipPlay(NamedTuple):
    """One chip an entry has played and its gameweek."""

    name: str
    event: int


class RemainingChip(NamedTuple):
    """One remaining chip with its expiry and any cooldown gameweek."""

    name: str
    expires_gw: int | None = None
    available_from_gw: int | None = None


class Transfer(NamedTuple):
    """One incoming player, with the price paid in tenths of a million."""

    event: int
    time: datetime
    element_in: int
    cost: int


def _require_int(
    record: object, field: str, minimum: int, maximum: int | None = None
) -> int:
    """Return an integer field, rejecting booleans and out-of-range values."""
    value = record.get(field) if isinstance(record, dict) else None
    if (
        isinstance(value, bool)
        or not isinstance(value, int)
        or value < minimum
        or (maximum is not None and value > maximum)
    ):
        bounds = (
            f"between {minimum} and {maximum}"
            if maximum is not None
            else f"of at least {minimum}"
        )
        raise ValueError(f"{field} must be an integer {bounds}")
    return value


def _require_str(record: object, field: str) -> str:
    """Return a non-blank string field with surrounding whitespace removed."""
    value = record.get(field) if isinstance(record, dict) else None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} must be a non-blank string")
    return value.strip()


def parse_transfers(payload: object, gw: int) -> list[Transfer] | None:
    """Parse the transfers an entry made for gameweeks up to ``gw``.

    Reject the whole log when any record is malformed, because a dropped
    transfer would make a bought player look like a GW1 original.

    Args:
        payload: Decoded JSON payload from the entry-transfers endpoint.
        gw: Latest gameweek to include.

    Returns:
        The transfers in payload order, or ``None`` when unusable.
    """
    if not isinstance(payload, list):
        return None
    try:
        transfers = [
            Transfer(
                event=_require_int(record, "event", 1, FINAL_GW),
                time=datetime.fromisoformat(_require_str(record, "time")),
                element_in=_require_int(record, "element_in", 1),
                cost=_require_int(record, "element_in_cost", 1, MAX_COST_TENTHS),
            )
            for record in payload
        ]
    except ValueError:
        return None
    if any(transfer.time.tzinfo is None for transfer in transfers):
        return None
    return [transfer for transfer in transfers if transfer.event <= gw]


def parse_chips(payload: object, gw: int) -> list[ChipPlay] | None:
    """Parse the chips an entry played in gameweeks up to ``gw``.

    Args:
        payload: Decoded JSON payload from the entry-history endpoint.
        gw: Latest gameweek to include.

    Returns:
        The chips in gameweek order, or ``None`` when unusable.
    """
    records = payload.get("chips") if isinstance(payload, dict) else None
    if not isinstance(records, list):
        return None
    try:
        chips = [
            ChipPlay(
                name=_require_str(record, "name").lower(),
                event=_require_int(record, "event", 1, FINAL_GW),
            )
            for record in records
        ]
    except ValueError:
        return None
    return sorted(
        (chip for chip in chips if chip.event <= gw), key=lambda chip: chip.event
    )


def parse_event_transfers(payload: object, gw: int) -> dict[int, int] | None:
    """Parse how many transfers an entry made in each gameweek up to ``gw``.

    Args:
        payload: Decoded JSON payload from the entry-history endpoint.
        gw: Latest gameweek to include.

    Returns:
        Transfer counts by gameweek, or ``None`` when unusable or when any
        gameweek between the entry's first and ``gw`` is missing.
    """
    records = payload.get("current") if isinstance(payload, dict) else None
    if not isinstance(records, list):
        return None
    counts: dict[int, int] = {}
    try:
        for record in records:
            event = _require_int(record, "event", 1, FINAL_GW)
            transfers = _require_int(record, "event_transfers", 0)
            if event in counts:
                return None
            counts[event] = transfers
    except ValueError:
        return None
    counts = {event: count for event, count in counts.items() if event <= gw}
    if not counts or set(counts) != set(range(min(counts), gw + 1)):
        return None
    return counts


def chips_match_active_chip(
    chips: Sequence[ChipPlay], gw: int, active_chip: str | None
) -> bool:
    """Return whether ``chips`` agrees with ``active_chip`` on ``gw``.

    Args:
        chips: Parsed chip plays from entry history.
        gw: Gameweek of the entry-picks payload.
        active_chip: Normalised ``active_chip`` from the entry-picks payload.
    """
    gw_chips = [chip.name for chip in chips if chip.event == gw]
    if active_chip is None:
        return not gw_chips
    return gw_chips == [active_chip]


def purchase_costs(
    elements: Iterable[int],
    *,
    transfers: Sequence[Transfer],
    chips: Sequence[ChipPlay],
    first_gw: int | None,
    start_costs: Mapping[int, int],
) -> dict[int, int]:
    """Work out what an entry paid for each player it owns.

    Ignore Free Hit transfers, since that squad is reverted; Wildcard transfers
    appear in the public transfer log with their exact purchase cost. A player
    who was never bought has been held since GW1, so use their starting price
    when the entry began in GW1.

    Args:
        elements: Players in the entry's permanent squad.
        transfers: Transfers up to the squad's gameweek.
        chips: Chips played up to the squad's gameweek.
        first_gw: The entry's first gameweek, or ``None`` when unknown.
        start_costs: Each player's GW1 price in tenths of a million.

    Returns:
        Purchase prices in tenths of a million, omitting unknown ones.
    """
    free_hit_gws = {chip.event for chip in chips if chip.name == FREE_HIT}
    latest: dict[int, Transfer] = {}
    for transfer in transfers:
        if transfer.event in free_hit_gws:
            continue
        previous = latest.get(transfer.element_in)
        if previous is None or transfer.time > previous.time:
            latest[transfer.element_in] = transfer

    costs: dict[int, int] = {}
    for element in elements:
        bought = latest.get(element)
        if bought is not None:
            costs[element] = bought.cost
        elif first_gw == 1 and element in start_costs:
            costs[element] = start_costs[element]
    return costs


def selling_cost(purchase: int, current: int) -> int:
    """Return a player's selling price in tenths of a million.

    Managers keep half of any price rise, rounded down to 0.1m, and take the
    whole of any fall.

    Args:
        purchase: Purchase price in tenths of a million.
        current: Current price in tenths of a million.
    """
    if current > purchase:
        return purchase + (current - purchase) // 2
    return current


def remaining_chips(chips: Sequence[ChipPlay], planning_gw: int) -> list[RemainingChip]:
    """Return remaining chips for ``planning_gw`` with expiry and cooldowns.

    Each half of the season has its own set, so a chip only uses up the set
    for the half in which it was played. Free Hit cannot be played in two
    consecutive gameweeks, including across the GW19/GW20 reset: if Free Hit
    was played in ``planning_gw - 1`` and another remains for the current
    half, mark it available from ``planning_gw + 1``, or omit it once no later
    gameweek exists.

    Args:
        chips: Chips the entry has played.
        planning_gw: The gameweek being planned.
    """
    if planning_gw > FINAL_GW:
        return []
    is_first_set = planning_gw <= FIRST_CHIP_SET_FINAL_GW
    expires_gw = FIRST_CHIP_SET_FINAL_GW if is_first_set else None
    used = {
        chip.name
        for chip in chips
        if (chip.event <= FIRST_CHIP_SET_FINAL_GW) == is_first_set
    }
    played_prev_free_hit = any(
        chip.name == FREE_HIT and chip.event == planning_gw - 1 for chip in chips
    )
    remaining: list[RemainingChip] = []
    for name in CHIP_LABELS:
        if name in used:
            continue
        available_from_gw: int | None = None
        if name == FREE_HIT and played_prev_free_hit:
            if planning_gw >= FINAL_GW:
                continue
            available_from_gw = planning_gw + 1
        remaining.append(
            RemainingChip(
                name=name,
                expires_gw=expires_gw,
                available_from_gw=available_from_gw,
            )
        )
    return remaining


def estimate_free_transfers(
    event_transfers: Mapping[int, int], chips: Sequence[ChipPlay]
) -> int:
    """Estimate the free transfers available after the latest gameweek.

    Start with one after the entry's first gameweek, then spend each
    gameweek's transfers and add one, up to five. A Wildcard or Free Hit
    gameweek leaves the count unchanged: its transfers are free, but it does
    not earn an extra one.

    Args:
        event_transfers: Transfer counts for every gameweek the entry played.
        chips: Chips the entry has played.
    """
    unlimited_gws = {chip.event for chip in chips if chip.name in (WILDCARD, FREE_HIT)}
    available = 1
    for event in sorted(event_transfers)[1:]:
        if event in unlimited_gws:
            continue
        unspent = max(0, available - event_transfers[event])
        available = min(MAX_FREE_TRANSFERS, unspent + 1)
    return available
