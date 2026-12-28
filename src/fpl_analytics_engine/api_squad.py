"""FPL entry-picks import, autosub reversion, and permanent squad assembly."""

import math
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from typing import Any

import polars as pl
import requests
from fastapi import HTTPException

from fpl_analytics_engine import fixtures, squad
from fpl_analytics_engine.api_bootstrap import _INT64_MAX, _coerce_optional_int
from fpl_analytics_engine.api_overlays import _optional_col, _player_snapshot_metadata
from fpl_analytics_engine.schemas import (
    FplChipAvailability,
    FplChipUsage,
    FplTeam,
    FplTeamPick,
)

STARTING_XI_SIZE = 11
SQUAD_SIZE = 15
EntryPicksFetcher = Callable[[int, int], dict]
EntryTransfersFetcher = Callable[[int], list[dict[str, Any]]]
EntryHistoryFetcher = Callable[[int], dict[str, Any]]


def _revert_automatic_subs(records: list[dict], payload: dict) -> int:
    """Undo FPL's automatic substitutions in place and return how many.

    FPL swaps the squad positions of both players once a gameweek is finalised,
    so swap them back in reverse order along with their multipliers. Skip
    entries that do not describe a bench player who now occupies a starting
    slot, as those were never applied.
    """
    subs = payload.get("automatic_subs")
    if not isinstance(subs, list):
        return 0
    by_element = {record["element"]: record for record in records}
    reverted = 0
    for sub in reversed(subs):
        if not isinstance(sub, dict):
            continue
        came_in = by_element.get(_coerce_optional_int(sub.get("element_in")))
        went_out = by_element.get(_coerce_optional_int(sub.get("element_out")))
        if came_in is None or went_out is None:
            continue
        if not (
            1 <= came_in["squad_position"] <= STARTING_XI_SIZE
            and went_out["squad_position"] > STARTING_XI_SIZE
        ):
            continue
        for key in ("squad_position", "multiplier"):
            came_in[key], went_out[key] = went_out[key], came_in[key]
        reverted += 1
    return reverted


def _restore_captaincy(records: list[dict], payload: dict, reverted: int) -> None:
    """Return an inherited armband to the captain in place.

    FPL moves the captain's multiplier to the vice-captain when the captain
    does not play, even if no bench player could replace them. Leave every
    other multiplier alone so Bench Boost picks keep counting. A substituted
    captain also needs restoring when the vice-captain did not play either.
    """
    captain = next((record for record in records if record["is_captain"]), None)
    vice = next((record for record in records if record["is_vice_captain"]), None)
    if captain is None or captain["multiplier"] > 1:
        return
    inherited = vice is not None and vice["multiplier"] > 1
    if not inherited and not reverted:
        return
    captain["multiplier"] = 3 if _extract_active_chip(payload) == "3xc" else 2
    if vice is not None and inherited:
        vice["multiplier"] = 1


def _parse_pick(pick: object) -> dict:
    """Return one validated squad row from an FPL pick entry.

    Reject booleans explicitly, since Python treats them as integers.

    Raises:
        ValueError: If the entry is not a dict, or any field is missing, has
            the wrong type, or is out of range.
    """
    if not isinstance(pick, dict):
        raise ValueError("Pick must be a dict")
    record: dict[str, int | bool] = {}
    for name, field, minimum in (
        ("element", "element", 1),
        ("squad_position", "position", 1),
        ("multiplier", "multiplier", 0),
    ):
        value = pick.get(field)
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or not minimum <= value <= _INT64_MAX
        ):
            raise ValueError(f"Pick {field} must be an integer of at least {minimum}")
        record[name] = value
    for field in ("is_captain", "is_vice_captain"):
        value = pick.get(field)
        if not isinstance(value, bool):
            raise ValueError(f"Pick {field} must be a boolean")
        record[field] = value
    return record


def _team_pick_frame(payload: dict) -> tuple[pl.DataFrame, int]:
    """Normalise an FPL entry-picks payload into deadline-selected squad rows.

    Args:
        payload: Decoded JSON payload returned by the entry-picks endpoint.

    Returns:
        The owned player rows and the number of automatic substitutions undone.

    Raises:
        HTTPException: If the payload has no picks list, or any pick is
            malformed or repeats a player.
    """
    picks = payload.get("picks")
    if not isinstance(picks, list):
        raise HTTPException(status_code=502, detail="FPL picks payload is invalid")
    try:
        records = [_parse_pick(pick) for pick in picks]
        if len({record["element"] for record in records}) != len(records):
            raise ValueError("Picks must not repeat a player")
    except ValueError as exc:
        raise HTTPException(
            status_code=502, detail="FPL picks payload is invalid"
        ) from exc
    autosubs_reverted = _revert_automatic_subs(records, payload)
    _restore_captaincy(records, payload, autosubs_reverted)
    frame = pl.DataFrame(
        records,
        schema={
            "element": pl.Int64,
            "squad_position": pl.Int64,
            "multiplier": pl.Int64,
            "is_captain": pl.Boolean,
            "is_vice_captain": pl.Boolean,
        },
    ).with_columns(
        pl.col("squad_position").is_between(1, STARTING_XI_SIZE).alias("is_starting")
    )
    return frame, autosubs_reverted


def _extract_entry_bank(payload: dict) -> float | None:
    """Return money in the bank in millions from an FPL entry-picks payload."""
    entry_history = payload.get("entry_history")
    if not isinstance(entry_history, dict):
        return None
    raw = entry_history.get("bank")
    if (
        isinstance(raw, bool)
        or not isinstance(raw, (int, float))
        or not math.isfinite(raw)
        or raw < 0
    ):
        return None
    return round(float(raw) / 10, 1)


def _extract_active_chip(payload: dict) -> str | None:
    """Return the normalised active chip code from an FPL picks payload."""
    raw = payload.get("active_chip")
    if not isinstance(raw, str):
        return None
    normalised = raw.strip().lower()
    return normalised or None


def _fetch_team_picks(
    fetch_entry_picks: EntryPicksFetcher, entry_id: int, gw: int
) -> dict | None:
    """Fetch an entry's picks, or return ``None`` when FPL has none for ``gw``.

    Reserve ``None`` for HTTP 404, so an invalid payload cannot trigger the
    archived-gameweek fallback.
    """
    try:
        payload = fetch_entry_picks(entry_id, gw)
    except requests.RequestException as exc:
        response = exc.response if isinstance(exc, requests.HTTPError) else None
        if response is not None and response.status_code == 404:
            return None
        raise HTTPException(status_code=502, detail="FPL API request failed") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="FPL picks payload is invalid")
    return payload


def _fetch_entry_extra[T](fetch: Callable[[int], T], entry_id: int) -> T | None:
    """Fetch supplementary entry data, or return ``None`` when FPL fails."""
    try:
        return fetch(entry_id)
    except requests.RequestException, ValueError:
        return None


def _fetch_permanent_squad(
    fetch_entry_picks: EntryPicksFetcher, entry_id: int, free_hit_gw: int
) -> tuple[pl.DataFrame, float | None] | None:
    """Fetch the squad and bank that return after a Free Hit gameweek.

    Return ``None`` when the previous gameweek's picks are unavailable,
    invalid, incomplete, or themselves from a Free Hit, so the import still
    succeeds.
    """
    try:
        payload = _fetch_team_picks(fetch_entry_picks, entry_id, free_hit_gw - 1)
        if payload is None or _extract_active_chip(payload) == squad.FREE_HIT:
            return None
        picks, _ = _team_pick_frame(payload)
    except HTTPException, ValueError:
        return None
    if picks.height != SQUAD_SIZE or set(picks["squad_position"].to_list()) != set(
        range(1, SQUAD_SIZE + 1)
    ):
        return None
    return picks, _extract_entry_bank(payload)


def _snapshot_costs(players: pl.DataFrame) -> tuple[dict[int, int], dict[int, int]]:
    """Return each player's current and GW1 prices in tenths of a million."""
    if "id" not in players.columns:
        return {}, {}
    current: dict[int, int] = {}
    start: dict[int, int] = {}
    rows = players.select(
        "id",
        _optional_col(players, "now_cost", pl.Int64),
        _optional_col(players, "cost_change_start", pl.Int64),
    )
    for element, now_cost, change in rows.iter_rows():
        if now_cost is None or now_cost <= 0:
            continue
        current[element] = now_cost
        if change is not None and now_cost > change:
            start[element] = now_cost - change
    return current, start


def _squad_picks(
    frame: pl.DataFrame,
    metadata: pl.DataFrame,
    prices: dict[int, dict[str, float]] | None = None,
) -> list[FplTeamPick]:
    """Label squad rows and attach any known purchase and selling prices."""
    rows = frame.join(metadata, on="element", how="left").sort("squad_position")
    known = prices or {}
    return [
        FplTeamPick.model_validate(row | known.get(row["element"], {}))
        for row in rows.to_dicts()
    ]


def build_fpl_team_response(
    *,
    entry_id: int,
    latest_gw: int,
    players: pl.DataFrame,
    teams: pl.DataFrame,
    fetch_entry_picks: EntryPicksFetcher,
    fetch_entry_transfers: EntryTransfersFetcher,
    fetch_entry_history: EntryHistoryFetcher,
    events: pl.DataFrame,
    now: datetime,
    event: int | None = None,
) -> FplTeam:
    """Import and assemble an FPL entry's deadline-selected squad response.

    Args:
        entry_id: FPL manager entry id.
        latest_gw: Latest archived gameweek from current-season history.
        players: Current bootstrap players snapshot.
        teams: Current team metadata frame.
        fetch_entry_picks: Callable fetching entry picks for ``(entry_id, gw)``.
        fetch_entry_transfers: Callable fetching transfer log for ``entry_id``.
        fetch_entry_history: Callable fetching entry history for ``entry_id``.
        events: Live or archived gameweek event metadata.
        now: Current UTC timestamp.
        event: Optional explicit gameweek override.

    Returns:
        Assembled :class:`FplTeam` payload including picks, bank, chips,
        estimated free transfers, and permanent squad state after a Free Hit.

    Raises:
        HTTPException: If FPL returns 404 for the requested entry/gameweek or
            returns a malformed or failing upstream response.
    """
    if event is not None:
        gw = event
    else:
        gw = max(latest_gw, fixtures.current_gw(events, now) or 0)
    payload = _fetch_team_picks(fetch_entry_picks, entry_id, gw)
    if payload is None and event is None and gw != latest_gw:
        gw = latest_gw
        payload = _fetch_team_picks(fetch_entry_picks, entry_id, gw)
    if payload is None:
        raise HTTPException(status_code=404, detail="FPL team not found")

    frame, autosubs_reverted = _team_pick_frame(payload)
    active_chip = _extract_active_chip(payload)
    is_free_hit = active_chip == squad.FREE_HIT
    # Fetch the extras concurrently, since a user is waiting on the response.
    with ThreadPoolExecutor(max_workers=3) as executor:
        transfers_future = executor.submit(
            _fetch_entry_extra, fetch_entry_transfers, entry_id
        )
        history_future = executor.submit(
            _fetch_entry_extra, fetch_entry_history, entry_id
        )
        permanent_future = (
            executor.submit(_fetch_permanent_squad, fetch_entry_picks, entry_id, gw)
            if is_free_hit and gw > 1
            else None
        )
    entry_history = history_future.result()
    raw_transfers = transfers_future.result()
    chips = squad.parse_chips(entry_history, gw)
    event_transfers = squad.parse_event_transfers(entry_history, gw)
    permanent = permanent_future.result() if permanent_future is not None else None
    history_consistent = chips is not None and squad.chips_match_active_chip(
        chips, gw, active_chip
    )

    # A Free Hit squad is never sold, so only price the permanent squad from
    # gw - 1, excluding GW gw Free Hit transfers even when /history/ lags.
    priced = permanent[0] if permanent is not None else None if is_free_hit else frame
    priced_gw = gw - 1 if permanent is not None else gw
    priced_transfers = squad.parse_transfers(raw_transfers, priced_gw)
    priced_chips = (
        squad.parse_chips(entry_history, priced_gw) if priced_gw != gw else chips
    )
    priced_events = (
        squad.parse_event_transfers(entry_history, priced_gw)
        if priced_gw != gw
        else event_transfers
    )
    contradictory_free_hit = (
        priced_gw == gw
        and not is_free_hit
        and priced_chips is not None
        and any(
            chip.event == gw and chip.name == squad.FREE_HIT for chip in priced_chips
        )
    )
    prices: dict[int, dict[str, float]] = {}
    if (
        priced is not None
        and priced_transfers is not None
        and priced_chips is not None
        and not contradictory_free_hit
    ):
        current_costs, start_costs = _snapshot_costs(players)
        purchases = squad.purchase_costs(
            priced["element"].to_list(),
            transfers=priced_transfers,
            chips=priced_chips,
            first_gw=min(priced_events) if priced_events else None,
            start_costs=start_costs,
        )
        prices = {
            element: {
                "purchase_price": round(purchase / 10, 1),
                "selling_price": round(
                    squad.selling_cost(purchase, current_costs[element]) / 10, 1
                ),
            }
            for element, purchase in purchases.items()
            if element in current_costs
        }

    # Plan for the gameweek after the picks, or a later one when FPL has not
    # yet published picks for a gameweek whose deadline has passed.
    planning_gw = gw + 1
    if event is None:
        planning_gw = max(planning_gw, fixtures.planning_start_gw(events, now) or 0)
    locked_gw = planning_gw - 1
    # Transfers made in a gameweek without published picks are still unknown.
    can_count_transfers = planning_gw == gw + 1 and planning_gw <= squad.FINAL_GW

    # When live picks fall back behind a newly locked gameweek, include chips
    # played through locked_gw if history covers it, or leave remaining null.
    planning_chips: list[squad.ChipPlay] | None = None
    if chips is not None and history_consistent:
        if planning_gw > squad.FINAL_GW:
            planning_chips = []
        elif locked_gw > gw:
            if squad.parse_event_transfers(entry_history, locked_gw) is not None:
                planning_chips = squad.parse_chips(entry_history, locked_gw)
        else:
            planning_chips = chips

    metadata = _player_snapshot_metadata(players, teams)
    picks = _squad_picks(frame, metadata, None if is_free_hit else prices)
    return FplTeam(
        entry_id=entry_id,
        as_of_gw=gw,
        bank=_extract_entry_bank(payload),
        active_chip=active_chip,
        autosubs_reverted=autosubs_reverted,
        owned_elements=[pick.element for pick in picks],
        picks=picks,
        permanent_picks=(
            _squad_picks(permanent[0], metadata, prices)
            if permanent is not None
            else None
        ),
        permanent_picks_gw=gw - 1 if permanent is not None else None,
        permanent_bank=permanent[1] if permanent is not None else None,
        chips_used=(
            [FplChipUsage(name=chip.name, event=chip.event) for chip in chips]
            if chips is not None and history_consistent
            else None
        ),
        chips_remaining=(
            [
                FplChipAvailability(
                    name=chip.name,
                    label=squad.CHIP_LABELS[chip.name],
                    expires_gw=chip.expires_gw,
                    available_from_gw=chip.available_from_gw,
                )
                for chip in squad.remaining_chips(planning_chips, planning_gw)
            ]
            if planning_chips is not None
            else None
        ),
        free_transfers=(
            squad.estimate_free_transfers(event_transfers, chips)
            if can_count_transfers
            and history_consistent
            and event_transfers is not None
            and chips is not None
            else None
        ),
    )
