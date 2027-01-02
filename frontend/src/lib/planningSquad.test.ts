// @vitest-environment node
import { expect, test } from "vitest";
import type { FplTeam, FplTeamPick } from "../api";
import { resolvePlanningSquad } from "./planningSquad";

function makePick(element: number): FplTeamPick {
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: "Arsenal",
		squad_position: 1,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: false,
		is_starting: true,
	};
}

const team: FplTeam = {
	entry_id: 123,
	as_of_gw: 18,
	bank: 4.2,
	active_chip: "freehit",
	autosubs_reverted: 2,
	owned_elements: [9],
	picks: [makePick(9)],
	permanent_picks: [makePick(1)],
	permanent_picks_gw: 17,
	permanent_bank: 0.5,
};

test("plans with the permanent squad after a Free Hit", () => {
	expect(resolvePlanningSquad(team)).toEqual({
		picks: team.permanent_picks,
		ownedElements: [1],
		picksGw: 17,
		bank: 0.5,
		autosubsReverted: 0,
		freeHitGw: 18,
	});
});

test.each([
	["the permanent squad is unavailable", { permanent_picks: null }],
	["the permanent squad is empty", { permanent_picks: [] }],
	["another chip was active", { active_chip: "wildcard" }],
])("plans with the imported picks when %s", (_, overrides) => {
	expect(resolvePlanningSquad({ ...team, ...overrides })).toEqual({
		picks: team.picks,
		ownedElements: [9],
		picksGw: 18,
		bank: 4.2,
		autosubsReverted: 2,
		freeHitGw: null,
	});
});

test("returns an empty squad before a team is imported", () => {
	expect(resolvePlanningSquad(undefined).picks).toEqual([]);
});
