"""Tests for the upcoming-fixture difficulty (FDR) transform."""

from datetime import UTC, datetime

import polars as pl
import pytest

from fpl_analytics_engine import fixtures


def _strips(upcoming: pl.DataFrame) -> dict[int, list[dict]]:
    """Map each team id to its upcoming fixture dictionaries."""
    assert upcoming.schema == {
        "team": pl.Int64,
        "next_fixtures": fixtures.UPCOMING_FIXTURE_DTYPE,
    }
    return {row["team"]: row["next_fixtures"] for row in upcoming.to_dicts()}


def _fixture(event: int | None, home: int, away: int, h_diff: int, a_diff: int) -> dict:
    """Build one fixture record mirroring the FPL fixtures feed."""
    return {
        "event": event,
        "team_h": home,
        "team_a": away,
        "team_h_difficulty": h_diff,
        "team_a_difficulty": a_diff,
    }


def test_team_fixture_difficulty_is_forward_looking() -> None:
    feed = [
        # Already played - must be excluded as of GW2.
        _fixture(1, home=10, away=20, h_diff=2, a_diff=4),
        # Upcoming within the horizon.
        _fixture(3, home=10, away=30, h_diff=3, a_diff=2),
        _fixture(4, home=40, away=10, h_diff=5, a_diff=4),
        # Beyond the horizon - excluded.
        _fixture(9, home=10, away=20, h_diff=1, a_diff=1),
    ]

    table = fixtures.team_fixture_difficulty(pl.DataFrame(feed), as_of_gw=2, horizon=5)
    by_team = {row["team"]: row for row in table.to_dicts()}

    # Team 10 has two upcoming fixtures: home difficulty 3, away difficulty 4.
    assert by_team[10]["n_fixtures"] == 2
    assert by_team[10]["avg_difficulty"] == 3.5
    assert by_team[10]["total_difficulty"] == 7
    assert by_team[10]["next_fixture_gw"] == 3
    assert by_team[10]["next_opponent"] == 30
    assert by_team[10]["next_was_home"] is True
    assert by_team[10]["next_fdr"] == 3
    # The already-played GW1 fixture does not contribute.
    assert by_team[30]["n_fixtures"] == 1
    assert by_team[30]["avg_difficulty"] == 2.0
    # The GW9 fixture is past the horizon, so team 20 never appears.
    assert 20 not in by_team


def test_team_fixture_difficulty_ranks_easiest_first() -> None:
    feed = [
        _fixture(2, home=10, away=20, h_diff=5, a_diff=2),
        _fixture(2, home=30, away=40, h_diff=4, a_diff=3),
    ]

    table = fixtures.team_fixture_difficulty(pl.DataFrame(feed), as_of_gw=1, horizon=3)

    # Lowest average difficulty first: team 20 (2) before team 40 (3) etc.
    assert table["team"].to_list()[0] == 20
    difficulties = table["avg_difficulty"].to_list()
    assert difficulties == sorted(difficulties)


def test_next_fixture_uses_earliest_kickoff_without_losing_dgw_aggregate() -> None:
    later_easy = {
        **_fixture(2, home=10, away=20, h_diff=2, a_diff=4),
        "id": 102,
        "kickoff_time": "2025-08-20T19:00:00Z",
    }
    earlier_hard = {
        **_fixture(2, home=30, away=10, h_diff=3, a_diff=5),
        "id": 101,
        "kickoff_time": "2025-08-20T12:00:00Z",
    }

    table = fixtures.team_fixture_difficulty(
        pl.DataFrame([later_easy, earlier_hard]), as_of_gw=1, horizon=1
    )
    team = table.filter(pl.col("team") == 10).row(0, named=True)

    assert team["n_fixtures"] == 2
    assert team["avg_difficulty"] == pytest.approx(3.5)
    assert team["total_difficulty"] == 7
    assert team["next_opponent"] == 30
    assert team["next_was_home"] is False
    assert team["next_fdr"] == 5


def test_team_fixture_difficulty_handles_empty_feed() -> None:
    table = fixtures.team_fixture_difficulty(pl.DataFrame(), as_of_gw=1, horizon=5)

    assert table.height == 0
    assert {
        "team",
        "n_fixtures",
        "avg_difficulty",
        "total_difficulty",
        "next_fixture_gw",
        "next_opponent",
        "next_was_home",
        "next_fdr",
    } <= set(table.columns)


def test_team_fixture_difficulty_skips_unscheduled_fixtures() -> None:
    # Fixtures with no assigned gameweek (event is null) must be ignored.
    feed = [
        _fixture(None, home=10, away=20, h_diff=3, a_diff=3),
        _fixture(2, home=10, away=30, h_diff=2, a_diff=4),
    ]

    table = fixtures.team_fixture_difficulty(pl.DataFrame(feed), as_of_gw=1, horizon=5)
    by_team = {row["team"]: row for row in table.to_dicts()}

    assert by_team[10]["n_fixtures"] == 1
    assert isinstance(table, pl.DataFrame)


def _form_row(element: int, team_name: str) -> dict:
    return {"element": element, "web_name": f"P{element}", "team_name": team_name}


def test_attach_team_fdr_joins_by_team_name() -> None:
    form_table = pl.DataFrame([_form_row(1, "Arsenal"), _form_row(2, "Spurs")])
    teams = pl.DataFrame({"id": [10, 20], "name": ["Arsenal", "Spurs"]})
    feed = pl.DataFrame(
        [
            _fixture(2, home=10, away=20, h_diff=2, a_diff=5),
            _fixture(3, home=20, away=10, h_diff=4, a_diff=3),
        ]
    )

    out = fixtures.attach_team_fdr(form_table, feed, teams, as_of_gw=1, horizon=5)
    by_element = {row["element"]: row for row in out.to_dicts()}

    # Arsenal (id 10): home difficulty 2 then away difficulty 3 -> mean 2.5.
    assert by_element[1]["upcoming_fixtures"] == 2
    assert by_element[1]["avg_fdr"] == 2.5
    assert by_element[1]["next_fixture_gw"] == 2
    assert by_element[1]["next_opponent_name"] == "Spurs"
    assert by_element[1]["next_was_home"] is True
    assert by_element[1]["next_fdr"] == 2
    # Spurs (id 20): away difficulty 5 then home difficulty 4 -> mean 4.5.
    assert by_element[2]["avg_fdr"] == 4.5
    assert by_element[2]["next_opponent_name"] == "Arsenal"
    assert by_element[2]["next_was_home"] is False
    assert by_element[2]["next_fdr"] == 5


def test_attach_team_fdr_nulls_when_no_fixtures() -> None:
    form_table = pl.DataFrame([_form_row(1, "Arsenal")])
    teams = pl.DataFrame({"id": [10], "name": ["Arsenal"]})
    empty = pl.DataFrame(
        schema={
            "event": pl.Int64,
            "team_h": pl.Int64,
            "team_a": pl.Int64,
            "team_h_difficulty": pl.Int64,
            "team_a_difficulty": pl.Int64,
        }
    )

    out = fixtures.attach_team_fdr(form_table, empty, teams, as_of_gw=1, horizon=5)

    assert out["upcoming_fixtures"].to_list() == [None]
    assert out["avg_fdr"].to_list() == [None]
    assert out["next_opponent_name"].to_list() == [None]
    assert out["next_fdr"].to_list() == [None]


def _scheduled_fixture(event: int | None, **overrides: object) -> dict:
    return {
        **_fixture(event, home=10, away=20, h_diff=2, a_diff=4),
        "id": 1,
        "kickoff_time": "2026-09-12T14:00:00Z",
        "finished": False,
        "started": None,
        **overrides,
    }


@pytest.mark.parametrize(
    "status",
    [
        {"finished": True, "started": True},
        {"finished": True, "started": False},
        {"finished": False, "started": True},
        {"finished": None, "started": None},
    ],
)
def test_current_fixtures_exclude_played_started_or_unknown_status(
    status: dict,
) -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(3, **status),
            _scheduled_fixture(4, id=2, team_a=30, kickoff_time="2026-09-19T14:00:00Z"),
        ]
    )

    table = fixtures.current_team_fixture_difficulty(feed)
    team = table.filter(pl.col("team") == 10).row(0, named=True)

    assert team["next_fixture_gw"] == 4
    assert team["next_opponent"] == 30
    assert team["n_fixtures"] == 1
    assert 20 not in table["team"].to_list()


def test_current_fixtures_select_second_match_in_live_double_gameweek() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(3, finished=True, started=True),
            _scheduled_fixture(
                3,
                id=2,
                team_h=30,
                team_a=10,
                kickoff_time="2026-09-15T19:00:00Z",
            ),
        ]
    )

    team = (
        fixtures.current_team_fixture_difficulty(feed)
        .filter(pl.col("team") == 10)
        .row(0, named=True)
    )

    assert team["next_fixture_gw"] == 3
    assert team["next_opponent"] == 30
    assert team["next_was_home"] is False
    assert team["next_fdr"] == 4
    assert team["avg_difficulty"] == 4
    assert team["n_fixtures"] == 1


def test_current_fixtures_list_each_double_gameweek_match_without_metadata() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(3),
            _scheduled_fixture(
                3,
                id=2,
                team_a=30,
                team_h_difficulty=None,
                kickoff_time="2026-09-15T19:00:00Z",
            ),
            _scheduled_fixture(4, id=3, kickoff_time="2026-09-19T14:00:00Z"),
        ]
    )

    table = fixtures.current_team_fixture_difficulty(feed)
    scheduled = dict(table.select("team", "scheduled_fixture_gws").iter_rows())

    assert scheduled == {10: [3, 3, 4], 20: [3, 4], 30: [3]}


def test_current_next_fixture_is_not_limited_by_aggregate_horizon() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(3, team_h=30, team_a=40),
            _scheduled_fixture(9, id=2, kickoff_time="2026-10-24T14:00:00Z"),
        ]
    )

    team = (
        fixtures.current_team_fixture_difficulty(feed, horizon=5)
        .filter(pl.col("team") == 10)
        .row(0, named=True)
    )

    assert team["next_fixture_gw"] == 9
    assert team["next_opponent"] == 20
    assert team["n_fixtures"] == 0
    assert team["avg_difficulty"] is None


def test_current_fixtures_use_kickoff_order_for_rearranged_gameweeks() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(2, kickoff_time="2026-10-20T19:00:00Z"),
            _scheduled_fixture(3, id=3, team_a=30),
            _scheduled_fixture(3, id=2, team_a=40),
            _scheduled_fixture(None, team_a=50),
            _scheduled_fixture(1, team_a=60, kickoff_time=None),
        ]
    )

    team = (
        fixtures.current_team_fixture_difficulty(feed)
        .filter(pl.col("team") == 10)
        .row(0, named=True)
    )

    assert team["next_fixture_gw"] == 3
    assert team["next_opponent"] == 40
    assert team["n_fixtures"] == 2


def test_current_fdr_anchors_to_chronological_gameweek_across_wide_gap() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(
                2, team_h=30, team_a=40, kickoff_time="2026-12-01T19:00:00Z"
            ),
            *[
                _scheduled_fixture(
                    gw,
                    id=gw,
                    team_h_difficulty=2 if gw == 8 else 5,
                    kickoff_time=f"2026-10-{1 + (gw - 8) * 7:02d}T14:00:00Z",
                )
                for gw in range(8, 13)
            ],
            _scheduled_fixture(13, id=13, kickoff_time="2026-11-05T14:00:00Z"),
        ]
    )

    table = fixtures.current_team_fixture_difficulty(feed, horizon=5)
    team = table.filter(pl.col("team") == 10).row(0, named=True)
    rearranged = table.filter(pl.col("team") == 30).row(0, named=True)

    assert team["next_fixture_gw"] == 8
    assert team["next_fdr"] == 2
    assert team["n_fixtures"] == 5
    assert team["total_difficulty"] == 22
    assert team["avg_difficulty"] == pytest.approx(4.4)
    assert rearranged["next_fixture_gw"] == 2
    assert rearranged["n_fixtures"] == 0
    assert rearranged["avg_difficulty"] is None


@pytest.mark.parametrize(
    "feed",
    [
        pl.DataFrame(),
        pl.DataFrame([_scheduled_fixture(38, finished=True, started=True)]),
        pl.DataFrame([_scheduled_fixture(1, finished=None)]),
        pl.DataFrame([_scheduled_fixture(None, kickoff_time=None)]),
        pl.DataFrame([_fixture(1, home=10, away=20, h_diff=2, a_diff=4)]),
    ],
)
def test_current_fixtures_degrade_safely_without_known_upcoming_matches(
    feed: pl.DataFrame,
) -> None:
    table = fixtures.current_team_fixture_difficulty(feed)

    assert table.is_empty()
    assert "next_opponent" in table.columns


def test_current_fixtures_include_preseason_schedule_without_history() -> None:
    feed = pl.DataFrame([_scheduled_fixture(1)])

    table = fixtures.current_team_fixture_difficulty(feed)

    assert table["next_fixture_gw"].to_list() == [1, 1]


def test_historical_fdr_keeps_finished_matches_after_analytical_cutoff() -> None:
    feed = pl.DataFrame([_scheduled_fixture(3, finished=True, started=True)])

    table = fixtures.team_fixture_difficulty(feed, as_of_gw=2)

    assert table["next_fixture_gw"].to_list() == [3, 3]


def test_team_upcoming_fixtures_handles_blanks_doubles_and_short_name_fallback() -> (
    None
):
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30, 40],
            "name": ["Arsenal", "Bournemouth", "Man City", "Chelsea"],
            "short_name": ["ARS", None, "MCI", ""],
        }
    )
    feed = pl.DataFrame(
        [
            # Past fixture excluded.
            {
                **_fixture(10, home=10, away=20, h_diff=2, a_diff=4),
                "id": 1,
                "kickoff_time": "2026-10-01T14:00:00Z",
            },
            # GW11 single fixture.
            {
                **_fixture(11, home=10, away=20, h_diff=2, a_diff=5),
                "id": 2,
                "kickoff_time": "2026-10-10T14:00:00Z",
            },
            # GW12 blank for team 10 (only 30 vs 40).
            {
                **_fixture(12, home=30, away=40, h_diff=3, a_diff=4),
                "id": 3,
                "kickoff_time": "2026-10-17T14:00:00Z",
            },
            # GW13 double for team 10 (later kickoff first to verify sorting).
            {
                **_fixture(13, home=10, away=40, h_diff=3, a_diff=4),
                "id": 5,
                "kickoff_time": "2026-10-28T19:45:00Z",
            },
            {
                **_fixture(13, home=30, away=10, h_diff=4, a_diff=5),
                "id": 4,
                "kickoff_time": "2026-10-24T12:30:00Z",
            },
            # GW16 outside horizon (10, 15] excluded.
            {
                **_fixture(16, home=10, away=20, h_diff=1, a_diff=5),
                "id": 6,
                "kickoff_time": "2026-11-14T15:00:00Z",
            },
        ]
    )

    by_team = _strips(
        fixtures.team_upcoming_fixtures(feed, teams, as_of_gw=10, horizon=5)
    )

    assert by_team[10] == [
        {
            "gw": 11,
            "opponent_name": "Bournemouth",
            "opponent_short_name": "BOU",
            "was_home": True,
            "fdr": 2,
        },
        {
            "gw": 13,
            "opponent_name": "Man City",
            "opponent_short_name": "MCI",
            "was_home": False,
            "fdr": 5,
        },
        {
            "gw": 13,
            "opponent_name": "Chelsea",
            "opponent_short_name": "CHE",
            "was_home": True,
            "fdr": 3,
        },
    ]


def test_current_team_upcoming_fixtures_uses_unstarted_window() -> None:
    teams = pl.DataFrame(
        {"id": [10, 20, 30, 40], "name": ["Arsenal", "Spurs", "Chelsea", "Fulham"]}
    )
    feed = pl.DataFrame(
        [
            _scheduled_fixture(11, id=1, finished=True, started=True),
            _scheduled_fixture(
                11,
                id=2,
                team_h=10,
                team_a=30,
                team_h_difficulty=3,
                team_a_difficulty=4,
                kickoff_time="2026-11-21T15:00:00Z",
            ),
            _scheduled_fixture(
                15,
                id=3,
                team_h=40,
                team_a=10,
                team_h_difficulty=4,
                team_a_difficulty=2,
                kickoff_time="2026-12-19T15:00:00Z",
            ),
            # GW16 falls outside [11, 16) and must be excluded.
            _scheduled_fixture(
                16,
                id=4,
                team_h=10,
                team_a=20,
                team_h_difficulty=3,
                team_a_difficulty=4,
                kickoff_time="2026-12-26T15:00:00Z",
            ),
        ]
    )

    by_team = _strips(fixtures.current_team_upcoming_fixtures(feed, teams, horizon=5))

    assert by_team[10] == [
        {
            "gw": 11,
            "opponent_name": "Chelsea",
            "opponent_short_name": "CHE",
            "was_home": True,
            "fdr": 3,
        },
        {
            "gw": 15,
            "opponent_name": "Fulham",
            "opponent_short_name": "FUL",
            "was_home": False,
            "fdr": 2,
        },
    ]


def test_attach_team_fdr_includes_next_fixtures_and_empty_default() -> None:
    form_table = pl.DataFrame([_form_row(1, "Arsenal"), _form_row(2, "Everton")])
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30],
            "name": ["Arsenal", "Spurs", "Everton"],
            "short_name": ["ARS", "TOT", "EVE"],
        }
    )
    feed = pl.DataFrame([_fixture(2, home=10, away=20, h_diff=2, a_diff=5)])

    out = fixtures.attach_team_fdr(form_table, feed, teams, as_of_gw=1, horizon=5)
    by_element = {row["element"]: row for row in out.to_dicts()}

    assert by_element[1]["next_fixtures"] == [
        {
            "gw": 2,
            "opponent_name": "Spurs",
            "opponent_short_name": "TOT",
            "was_home": True,
            "fdr": 2,
        }
    ]
    assert by_element[2]["next_fixtures"] == []


def test_current_fixtures_ignore_frames_missing_team_or_fdr_columns() -> None:
    partial = pl.DataFrame(
        {
            "event": [11],
            "kickoff_time": ["2026-11-21T15:00:00Z"],
            "finished": [False],
            "started": [None],
        }
    )
    teams = pl.DataFrame({"id": [10], "name": ["Arsenal"], "short_name": ["ARS"]})

    assert fixtures.current_team_fixture_difficulty(partial).is_empty()
    assert _strips(fixtures.current_team_upcoming_fixtures(partial, teams)) == {}


def test_fixtures_as_of_selects_matching_snapshot() -> None:
    current = pl.DataFrame(
        [
            _fixture(2, home=10, away=20, h_diff=5, a_diff=5),
        ]
    )
    snapshots = pl.DataFrame(
        [
            {"as_of_gw": 1, **_fixture(2, home=10, away=20, h_diff=2, a_diff=4)},
            {"as_of_gw": 2, **_fixture(3, home=10, away=20, h_diff=3, a_diff=3)},
        ]
    )

    resolved = fixtures.fixtures_as_of(current, snapshots, as_of_gw=1)

    assert "as_of_gw" not in resolved.columns
    assert resolved.to_dicts() == [_fixture(2, home=10, away=20, h_diff=2, a_diff=4)]


@pytest.mark.parametrize(
    "snapshots",
    [
        pl.DataFrame([_fixture(2, home=10, away=20, h_diff=2, a_diff=4)]),
        pl.DataFrame(
            [{"as_of_gw": 2, **_fixture(3, home=10, away=20, h_diff=2, a_diff=4)}]
        ),
    ],
)
def test_fixtures_as_of_returns_empty_for_missing_observation(
    snapshots: pl.DataFrame,
) -> None:
    current = pl.DataFrame([_fixture(2, home=10, away=20, h_diff=5, a_diff=4)])

    resolved = fixtures.fixtures_as_of(current, snapshots, as_of_gw=1)

    assert resolved.equals(current.clear())
    assert resolved.schema == current.schema


def test_fixtures_as_of_falls_back_for_legacy_season() -> None:
    current = pl.DataFrame([_fixture(2, home=10, away=20, h_diff=5, a_diff=4)])
    assert fixtures.fixtures_as_of(current, pl.DataFrame(), as_of_gw=1).equals(current)


def test_next_actionable_gw_selects_is_next_and_handles_edge_cases() -> None:
    # Mid-GW5: GW5 is live/unfinished; GW6 is the next actionable deadline.
    mid_gw = pl.DataFrame(
        {
            "id": [4, 5, 6],
            "is_current": [False, True, False],
            "is_next": [False, False, True],
            "finished": [True, False, False],
        }
    )
    assert fixtures.next_actionable_gw(mid_gw) == 6

    # Normal between-GWs: GW15 finished, GW16 is next.
    between_gws = pl.DataFrame(
        {
            "id": [15, 16],
            "is_current": [True, False],
            "is_next": [False, True],
            "finished": [True, False],
        }
    )
    assert fixtures.next_actionable_gw(between_gws) == 16

    # Preseason: GW1 is next.
    preseason = pl.DataFrame({"id": [1, 2], "is_next": [True, False]})
    assert fixtures.next_actionable_gw(preseason) == 1

    # Multiple rows flagged is_next: take the smallest id.
    duplicate_next = pl.DataFrame({"id": [7, 6], "is_next": [True, True]})
    assert fixtures.next_actionable_gw(duplicate_next) == 6

    # Post-GW38 (none is_next), empty, null, or missing required columns.
    post_season = pl.DataFrame({"id": [38], "is_next": [False]})
    assert fixtures.next_actionable_gw(post_season) is None
    assert fixtures.next_actionable_gw(pl.DataFrame()) is None
    assert fixtures.next_actionable_gw(pl.DataFrame({"is_next": [True]})) is None
    assert fixtures.next_actionable_gw(pl.DataFrame({"id": [1]})) is None
    assert (
        fixtures.next_actionable_gw(pl.DataFrame({"id": [1], "is_next": [None]}))
        is None
    )
    assert (
        fixtures.next_actionable_gw(pl.DataFrame({"id": [None], "is_next": [True]}))
        is None
    )


def test_next_actionable_event_advances_past_stale_deadlines() -> None:
    events = pl.DataFrame(
        {
            "id": [18, 17, 19],
            "deadline_time": [
                "2026-12-29T18:00:00Z",
                "2026-12-26T11:00:00Z",
                "2027-01-01T18:30:00Z",
            ],
            "is_next": [False, True, False],
        }
    )

    def at(*args: int) -> tuple[int | None, str | None]:
        return fixtures.next_actionable_event(events, datetime(*args, tzinfo=UTC))

    assert at(2026, 12, 26, 10, 59) == (17, "2026-12-26T11:00:00Z")
    assert at(2026, 12, 26, 11) == (18, "2026-12-29T18:00:00Z")
    assert at(2026, 12, 30) == (19, "2027-01-01T18:30:00Z")
    assert at(2027, 1, 2) == (None, None)
    # Without a clock, trust the flag.
    assert fixtures.next_actionable_event(events) == (17, "2026-12-26T11:00:00Z")


def test_next_actionable_event_falls_back_when_no_event_is_flagged() -> None:
    events = pl.DataFrame(
        {
            "id": [38, 37, 36, None],
            "deadline_time": [
                "2027-05-23T13:30:00Z",
                "2027-05-15T10:00:00Z",
                "2027-05-08T10:00:00Z",
                "2027-05-10T10:00:00Z",
            ],
            "is_current": [False, False, True, False],
            "is_next": [False, None, False, False],
        }
    )
    midseason = datetime(2027, 5, 9, tzinfo=UTC)
    finished = datetime(2027, 5, 23, 13, 30, tzinfo=UTC)

    assert fixtures.next_actionable_event(events, midseason) == (
        37,
        "2027-05-15T10:00:00Z",
    )
    assert fixtures.next_actionable_event(events, finished) == (None, None)
    # Without a clock, there is no way to tell which deadlines are open.
    assert fixtures.next_actionable_event(events) == (None, None)


def test_deadlines_compare_by_instant_and_reject_malformed_values() -> None:
    # GW17 locks at 11:00 UTC and GW18 at 12:00 UTC, despite sorting later.
    events = pl.DataFrame(
        {
            "id": [17, 18, 19],
            "deadline_time": [
                "2026-12-26T12:00:00+01:00",
                "2026-12-26T14:00:00+02:00",
                "not-a-timestamp",
            ],
            "is_next": [True, False, False],
        }
    )
    before = datetime(2026, 12, 26, 10, 59, tzinfo=UTC)
    after = datetime(2026, 12, 26, 11, tzinfo=UTC)
    over = datetime(2026, 12, 26, 12, tzinfo=UTC)

    assert fixtures.next_actionable_gw(events, before) == 17
    assert fixtures.next_actionable_gw(events, after) == 18
    assert fixtures.next_actionable_gw(events, over) is None
    assert fixtures.current_gw(events, before) is None
    assert fixtures.current_gw(events, after) == 17
    assert fixtures.current_gw(events, over) == 18

    malformed = pl.DataFrame(
        {"id": [19], "deadline_time": ["not-a-timestamp"], "is_next": [True]}
    )
    assert fixtures.next_actionable_event(malformed, over) == (19, None)


def test_current_fixtures_compare_kickoffs_by_instant() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(5, id=1, kickoff_time="2026-09-19T15:00:00+01:00"),
            _scheduled_fixture(5, id=2, kickoff_time="not-a-timestamp"),
        ]
    )

    def is_empty(hour: int, minute: int) -> bool:
        now = datetime(2026, 9, 19, hour, minute, tzinfo=UTC)
        return fixtures.current_team_fixture_difficulty(feed, now=now).is_empty()

    assert not is_empty(13, 59)
    assert is_empty(14, 0)


def test_double_gameweek_orders_mixed_offset_kickoffs_by_instant() -> None:
    # 15:00+01:00 is 14:00 UTC, so it precedes 14:30Z despite sorting later.
    feed = pl.DataFrame(
        [
            _scheduled_fixture(5, id=1, team_a=30, kickoff_time="2026-09-19T14:30:00Z"),
            _scheduled_fixture(5, id=2, kickoff_time="2026-09-19T15:00:00+01:00"),
            _scheduled_fixture(4, id=3, team_a=30, kickoff_time="not-a-timestamp"),
        ]
    )
    teams = pl.DataFrame({"id": [10, 20, 30], "name": ["Arsenal", "Spurs", "Villa"]})

    def next_opponent(summary: pl.DataFrame) -> int:
        return summary.filter(pl.col("team") == 10)["next_opponent"].item()

    # Order a malformed kickoff last, so it cannot anchor the window either.
    current = fixtures.current_team_fixture_difficulty(feed)
    assert next_opponent(current) == 20
    assert current.filter(pl.col("team") == 10)["next_fixture_gw"].item() == 5
    assert next_opponent(fixtures.team_fixture_difficulty(feed, 4)) == 20
    upcoming = _strips(fixtures.team_upcoming_fixtures(feed, teams, 4))
    assert [item["opponent_name"] for item in upcoming[10]] == ["Spurs", "Villa"]


def test_naive_now_is_treated_as_utc() -> None:
    events = pl.DataFrame(
        {
            "id": [17, 18],
            "deadline_time": ["2026-12-26T11:00:00Z", "2026-12-29T18:00:00Z"],
            "is_next": [True, False],
        }
    )
    feed = pl.DataFrame([_scheduled_fixture(17, kickoff_time="2026-12-26T12:30:00Z")])

    assert fixtures.next_actionable_gw(events, datetime(2026, 12, 26, 10, 59)) == 17
    assert fixtures.next_actionable_gw(events, datetime(2026, 12, 26, 11)) == 18
    assert fixtures.current_gw(events, datetime(2026, 12, 26, 10, 59)) is None
    assert fixtures.current_gw(events, datetime(2026, 12, 26, 11)) == 17
    for minute, is_empty in ((29, False), (30, True)):
        now = datetime(2026, 12, 26, 12, minute)
        summary = fixtures.current_team_fixture_difficulty(feed, now=now)
        assert summary.is_empty() is is_empty


def test_planning_start_gw_distinguishes_exhausted_from_unusable_events() -> None:
    events = pl.DataFrame(
        {
            "id": [37, 38],
            "deadline_time": ["2027-05-23T12:30:00Z", "2027-05-30T13:30:00Z"],
            "is_next": [False, True],
        }
    )
    before = datetime(2027, 5, 30, 13, 29, tzinfo=UTC)
    after = datetime(2027, 5, 30, 13, 30, tzinfo=UTC)

    assert fixtures.planning_start_gw(events, before) == 38
    assert fixtures.planning_start_gw(events, after) == 39
    assert fixtures.planning_start_gw(events.drop("is_next"), after) == 39
    assert fixtures.planning_start_gw(pl.DataFrame(), after) is None
    assert fixtures.planning_start_gw(events.select("id"), after) is None


def test_current_gw_combines_flag_with_passed_deadlines() -> None:
    events = pl.DataFrame(
        {
            "id": [16, 17, 18],
            "deadline_time": [
                "2026-12-19T11:00:00Z",
                "2026-12-26T11:00:00Z",
                None,
            ],
            "is_current": [True, False, False],
        }
    )
    before = datetime(2026, 12, 26, 10, 59, tzinfo=UTC)
    after = datetime(2026, 12, 26, 11, tzinfo=UTC)

    assert fixtures.current_gw(events, before) == 16
    assert fixtures.current_gw(events, after) == 17
    assert fixtures.current_gw(events.drop("deadline_time"), after) == 16
    assert fixtures.current_gw(events.drop("is_current"), after) == 17
    preseason = datetime(2026, 8, 1, tzinfo=UTC)
    assert fixtures.current_gw(events.drop("is_current"), preseason) is None
    assert fixtures.current_gw(events.drop("id"), after) is None
    assert fixtures.current_gw(pl.DataFrame(), after) is None


def test_current_fixtures_exclude_past_kickoffs_without_actionable_gw() -> None:
    feed = pl.DataFrame(
        [
            _scheduled_fixture(38, id=1, kickoff_time="2027-05-23T15:00:00Z"),
            _scheduled_fixture(38, id=2, kickoff_time="2027-05-24T15:00:00Z"),
        ]
    )
    teams = pl.DataFrame({"id": [10, 20], "name": ["Arsenal", "Spurs"]})

    def fixture_counts(now: datetime) -> set[int]:
        fdr = fixtures.current_team_fixture_difficulty(feed, now=now)
        return set(fdr["n_fixtures"].to_list())

    assert fixture_counts(datetime(2027, 5, 23, 14, tzinfo=UTC)) == {2}
    assert fixture_counts(datetime(2027, 5, 23, 15, tzinfo=UTC)) == {1}
    over = datetime(2027, 5, 25, tzinfo=UTC)
    assert fixture_counts(over) == set()
    assert _strips(fixtures.current_team_upcoming_fixtures(feed, teams, now=over)) == {}


def test_current_fixtures_anchor_window_to_actionable_gw_during_live_round() -> None:
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30, 40],
            "name": ["Arsenal", "Chelsea", "Man City", "Everton"],
            "short_name": ["ARS", "CHE", "MCI", "EVE"],
        }
    )
    # GW5 is live: Arsenal/Chelsea already started; Man City/Everton has not.
    feed = pl.DataFrame(
        [
            _scheduled_fixture(
                5,
                id=1,
                team_h=10,
                team_a=20,
                team_h_difficulty=4,
                team_a_difficulty=4,
                kickoff_time="2026-09-19T12:30:00Z",
                finished=False,
                started=True,
            ),
            _scheduled_fixture(
                5,
                id=2,
                team_h=30,
                team_a=40,
                team_h_difficulty=5,
                team_a_difficulty=5,
                kickoff_time="2026-09-20T16:30:00Z",
                finished=False,
                started=False,
            ),
            # GW6..GW10 scheduled for all four clubs (easy FDR 2 for all).
            *[
                _scheduled_fixture(
                    gw,
                    id=10 + gw,
                    team_h=10,
                    team_a=30,
                    team_h_difficulty=2,
                    team_a_difficulty=2,
                    kickoff_time=f"2026-10-{gw:02d}T14:00:00Z",
                )
                for gw in range(6, 11)
            ],
            *[
                _scheduled_fixture(
                    gw,
                    id=30 + gw,
                    team_h=20,
                    team_a=40,
                    team_h_difficulty=3,
                    team_a_difficulty=3,
                    kickoff_time=f"2026-10-{gw:02d}T16:00:00Z",
                )
                for gw in range(6, 11)
            ],
            # GW11 falls outside [6, 11) and must be excluded.
            _scheduled_fixture(
                11,
                id=99,
                team_h=10,
                team_a=20,
                team_h_difficulty=5,
                team_a_difficulty=5,
                kickoff_time="2026-11-01T14:00:00Z",
            ),
        ]
    )

    fdr = fixtures.current_team_fixture_difficulty(feed, horizon=5, window_start_gw=6)
    by_team = {row["team"]: row for row in fdr.to_dicts()}
    strips = _strips(
        fixtures.current_team_upcoming_fixtures(
            feed, teams, horizon=5, window_start_gw=6
        )
    )

    # Every club gets the same 5-GW actionable planning window [GW6..GW10].
    for team_id in (10, 20, 30, 40):
        assert by_team[team_id]["n_fixtures"] == 5
        assert [item["gw"] for item in strips[team_id]] == [6, 7, 8, 9, 10]

    # GW5's FDR 5 does not skew Man City's GW6..GW10 aggregate average (2.0).
    assert by_team[10]["avg_difficulty"] == pytest.approx(2.0)
    assert by_team[30]["avg_difficulty"] == pytest.approx(2.0)

    # Man City's unstarted but locked GW5 match cannot be its next fixture.
    assert by_team[10]["next_fixture_gw"] == 6
    assert by_team[10]["next_fdr"] == 2
    assert by_team[30]["next_fixture_gw"] == 6
    assert by_team[30]["next_opponent"] == 10
    assert by_team[30]["next_fdr"] == 2


def test_club_completed_matches_distinguishes_postponements_and_dgws() -> None:
    # Club 10 plays 19 finished matches (including a GW18 DGW) while Club 20
    # has a postponed fixture leaving it on 18 finished matches in the same GW.
    rows: list[dict] = []
    # GW1..GW17: Club 10 vs Club 20 (alternating home/away) -> 17 finished each.
    for gw in range(1, 18):
        home, away = (10, 20) if gw % 2 == 1 else (20, 10)
        rows.append(
            _scheduled_fixture(
                gw, id=gw, team_h=home, team_a=away, finished=True, started=True
            )
        )
    # GW18: Club 10 plays a DGW (two finished matches vs 30 and 40);
    # Club 20 plays once (finished vs 30) and has one postponed match (vs 40).
    rows.extend(
        [
            _scheduled_fixture(
                18, id=101, team_h=10, team_a=30, finished=True, started=True
            ),
            _scheduled_fixture(
                18, id=102, team_h=40, team_a=10, finished=True, started=True
            ),
            _scheduled_fixture(
                18, id=103, team_h=20, team_a=30, finished=True, started=True
            ),
            _scheduled_fixture(
                None, id=104, team_h=20, team_a=40, finished=False, started=False
            ),
            # Scheduled GW19 fixtures (unplayed) must not be counted.
            _scheduled_fixture(
                19, id=105, team_h=10, team_a=20, finished=False, started=False
            ),
            # Live/started-but-unfinished fixture must not be counted.
            _scheduled_fixture(
                19, id=106, team_h=30, team_a=40, finished=False, started=True
            ),
        ]
    )

    counts = fixtures.club_completed_matches(pl.DataFrame(rows))
    by_team = dict(
        zip(
            counts["team"].to_list(),
            counts["club_matches_played"].to_list(),
            strict=True,
        )
    )

    assert counts.schema == {"team": pl.Int64, "club_matches_played": pl.Int64}
    assert by_team[10] == 19
    assert by_team[20] == 18
    assert by_team[30] == 2
    assert by_team[40] == 1


def test_club_completed_matches_returns_zero_in_preseason() -> None:
    preseason = pl.DataFrame(
        [
            _scheduled_fixture(
                1, id=1, team_h=10, team_a=20, finished=False, started=False
            ),
            _scheduled_fixture(
                2, id=2, team_h=20, team_a=30, finished=False, started=None
            ),
        ]
    )

    counts = fixtures.club_completed_matches(preseason)
    by_team = dict(
        zip(
            counts["team"].to_list(),
            counts["club_matches_played"].to_list(),
            strict=True,
        )
    )

    assert by_team == {10: 0, 20: 0, 30: 0}


@pytest.mark.parametrize(
    "feed",
    [
        pl.DataFrame(),
        pl.DataFrame([_fixture(1, home=10, away=20, h_diff=2, a_diff=4)]),
        pl.DataFrame([_scheduled_fixture(1, finished=None)]),
        pl.DataFrame({"team_h": [10], "team_a": [20], "finished": ["true"]}),
        pl.DataFrame({"team_h": ["10"], "team_a": ["20"], "finished": [True]}),
    ],
)
def test_club_completed_matches_degrades_safely_on_missing_or_invalid_schema(
    feed: pl.DataFrame,
) -> None:
    counts = fixtures.club_completed_matches(feed)

    assert counts.is_empty()
    assert counts.schema == {"team": pl.Int64, "club_matches_played": pl.Int64}


@pytest.mark.parametrize("dtype", [pl.Null, pl.Int64])
@pytest.mark.parametrize("all_null", [False, True], ids=["empty", "all-null"])
def test_fixture_difficulty_dtypes_survive_empty_and_all_null_frames(
    dtype: type[pl.DataType], all_null: bool
) -> None:
    feed = pl.DataFrame([_scheduled_fixture(3)]).with_columns(
        pl.lit(None, dtype=dtype).alias("team_h_difficulty"),
        pl.lit(None, dtype=dtype).alias("team_a_difficulty"),
    )
    if not all_null:
        feed = feed.clear()
    teams = pl.DataFrame({"id": [10, 20], "name": ["Arsenal", "Spurs"]})

    exploded = fixtures._explode_to_team_rows(feed)
    summary = fixtures.team_fixture_difficulty(feed, as_of_gw=2)
    current = fixtures.current_team_fixture_difficulty(feed)

    assert exploded.schema == fixtures._FIXTURE_SCHEMA
    assert exploded.height == (2 if all_null else 0)
    assert summary.schema == fixtures._SUMMARY_SCHEMA
    for name, expected in fixtures._CURRENT_SUMMARY_SCHEMA.items():
        assert current.schema[name] == expected
    assert summary["avg_difficulty"].to_list() == [None] * exploded.height
    assert _strips(fixtures.team_upcoming_fixtures(feed, teams, 2)) == {}


def test_fixture_difficulty_past_the_final_gameweek_keeps_its_schema() -> None:
    feed = pl.DataFrame([_scheduled_fixture(38)])

    summary = fixtures.team_fixture_difficulty(feed, as_of_gw=38)

    assert summary.is_empty()
    assert summary.schema == fixtures._SUMMARY_SCHEMA


def test_fused_point_in_time_summary_matches_separate_helpers() -> None:
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30],
            "name": ["Arsenal", "Spurs", "Chelsea"],
            "short_name": ["ARS", None, "CHE"],
        }
    )
    feed = pl.DataFrame(
        [
            {
                **_fixture(11, home=10, away=20, h_diff=2, a_diff=5),
                "id": 2,
                "kickoff_time": "2026-10-10T14:00:00Z",
            },
            # Double gameweek with reversed kickoff order and an unknown opponent.
            {
                **_fixture(13, home=10, away=30, h_diff=3, a_diff=4),
                "id": 5,
                "kickoff_time": "2026-10-28T19:45:00Z",
            },
            {
                **_fixture(13, home=99, away=10, h_diff=4, a_diff=5),
                "id": 4,
                "kickoff_time": "2026-10-24T12:30:00Z",
            },
        ]
    )

    fused = fixtures.team_fixture_summary_and_upcoming(
        feed, teams, as_of_gw=10, horizon=5
    )
    fdr = fixtures.team_fixture_difficulty(feed, as_of_gw=10, horizon=5)
    upcoming = fixtures.team_upcoming_fixtures(feed, teams, as_of_gw=10, horizon=5)

    assert fused.drop("next_fixtures").equals(fdr)
    expected_strips = _strips(upcoming)
    for row in fused.to_dicts():
        assert row["next_fixtures"] == expected_strips.get(row["team"], [])


def test_fused_current_summary_matches_separate_helpers() -> None:
    teams = pl.DataFrame(
        {
            "id": [10, 20, 30, 40],
            "name": ["Arsenal", "Spurs", "Chelsea", "Fulham"],
            "short_name": ["ARS", "TOT", "CHE", "FUL"],
        }
    )
    feed = pl.DataFrame(
        [
            _scheduled_fixture(
                6,
                id=1,
                team_h=10,
                team_a=20,
                team_h_difficulty=2,
                team_a_difficulty=4,
                kickoff_time="2026-10-03T14:00:00Z",
            ),
            _scheduled_fixture(
                6,
                id=2,
                team_h=30,
                team_a=10,
                team_h_difficulty=3,
                team_a_difficulty=5,
                kickoff_time="2026-10-06T19:30:00Z",
            ),
            # Outside [6, 11) window: still sets next fixture for team 40.
            _scheduled_fixture(
                12,
                id=3,
                team_h=40,
                team_a=20,
                team_h_difficulty=2,
                team_a_difficulty=3,
                kickoff_time="2026-11-14T15:00:00Z",
            ),
        ]
    )
    now = datetime(2026, 10, 1, tzinfo=UTC)

    fused = fixtures.current_team_fixture_summary_and_upcoming(
        feed, teams, horizon=5, window_start_gw=6, now=now
    )
    fdr = fixtures.current_team_fixture_difficulty(
        feed, horizon=5, window_start_gw=6, now=now
    )
    upcoming = fixtures.current_team_upcoming_fixtures(
        feed, teams, horizon=5, window_start_gw=6, now=now
    )

    assert fused.drop("next_fixtures").sort("team").equals(fdr.sort("team"))
    expected_strips = _strips(upcoming)
    for row in fused.to_dicts():
        assert row["next_fixtures"] == expected_strips.get(row["team"], [])
