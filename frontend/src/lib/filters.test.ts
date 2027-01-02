// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { CurrentPlayerContext, FplTeamPick } from "../api";
import { DEFAULT_TRANSFER_FILTERS, type TransferFilterRow } from "../state";
import {
	computeBlockedClubs,
	filterBlockedClubPlayers,
	filterMinMinutes,
	filterTransferCandidates,
} from "./filters";

describe("filterMinMinutes", () => {
	const rows = [
		{ web_name: "Starter", window_minutes: 450 },
		{ web_name: "Calafiori", window_minutes: 175 },
		{ web_name: "João Pedro", window_minutes: 28 },
		{ web_name: "Unknown", window_minutes: null },
	];

	test("keeps only players at or above the floor when not searching", () => {
		expect(filterMinMinutes(rows, 175, " ").map((row) => row.web_name)).toEqual(
			["Starter", "Calafiori"],
		);
		expect(filterMinMinutes(rows, 0, "")).toEqual(rows);
	});

	test("ignores the floor while searching", () => {
		expect(filterMinMinutes(rows, 180, "pedro")).toEqual(rows);
	});
});

type Candidate = TransferFilterRow & { web_name: string };

const candidates: Candidate[] = [
	{ web_name: "AvailablePen", status: "a", penalties_order: 1 },
	{ web_name: "Doubtful", status: "d", penalties_order: 2 },
	{ web_name: "InjuredPen", status: "i", penalties_order: 1 },
	{ web_name: "Suspended", status: "s", penalties_order: null },
	{ web_name: "Unavailable", status: "u", penalties_order: null },
	{ web_name: "NotInSquad", status: "n", penalties_order: null },
	{ web_name: "UnknownStatus", status: null, penalties_order: null },
];

describe("filterTransferCandidates live-snapshot filters", () => {
	test("excludeUnavailable drops i/s/u/n rows and keeps a/d/null rows", () => {
		const filtered = filterTransferCandidates(candidates, {
			...DEFAULT_TRANSFER_FILTERS,
			excludeUnavailable: true,
		});
		expect(filtered.map((row) => row.web_name)).toEqual([
			"AvailablePen",
			"Doubtful",
			"UnknownStatus",
		]);
	});

	test("penaltiesOnly keeps only primary penalty takers", () => {
		const filtered = filterTransferCandidates(candidates, {
			...DEFAULT_TRANSFER_FILTERS,
			penaltiesOnly: true,
		});
		expect(filtered.map((row) => row.web_name)).toEqual([
			"AvailablePen",
			"InjuredPen",
		]);
	});

	test("combines excludeUnavailable and penaltiesOnly", () => {
		const filtered = filterTransferCandidates(candidates, {
			...DEFAULT_TRANSFER_FILTERS,
			excludeUnavailable: true,
			penaltiesOnly: true,
		});
		expect(filtered.map((row) => row.web_name)).toEqual(["AvailablePen"]);
	});
});

function makePick(element: number, teamName: string | null): FplTeamPick {
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: teamName,
		squad_position: element,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: false,
		is_starting: true,
	};
}

function makeCurrentContext(
	element: number,
	teamName: string | null,
	price: number | null = 7.5,
): CurrentPlayerContext {
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: teamName,
		price,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Everton",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [],
		current_ownership: 15,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
	};
}

describe("replacement club limit and current-price helpers", () => {
	test("computeBlockedClubs excludes the outgoing player and uses current club over pick club", () => {
		const picks: FplTeamPick[] = [
			makePick(1, "Arsenal"),
			makePick(2, "Arsenal"),
			makePick(3, "Arsenal"),
			makePick(4, "Liverpool"),
			makePick(5, "Liverpool"),
			// Transferred mid-season from Aston Villa to Liverpool in current context.
			makePick(6, "Aston Villa"),
			makePick(7, "Chelsea"),
		];
		const currentByElement = new Map<number, CurrentPlayerContext>([
			[6, makeCurrentContext(6, "Liverpool")],
		]);

		// Selling Saka (Arsenal, el 1) drops Arsenal to 2 while Liverpool stays at 3.
		expect(computeBlockedClubs(picks, 1, currentByElement)).toEqual([
			"Liverpool",
		]);
		// Selling Chelsea player (el 7) leaves both Arsenal and Liverpool at 3.
		expect(computeBlockedClubs(picks, 7, currentByElement)).toEqual([
			"Arsenal",
			"Liverpool",
		]);
	});

	test("computeBlockedClubs keeps a four-player club blocked after selling one of them", () => {
		const picks = [
			...[1, 2, 3, 4].map((element) => makePick(element, "Arsenal")),
			makePick(5, "Chelsea"),
		];

		expect(computeBlockedClubs(picks, 1, new Map())).toEqual(["Arsenal"]);
		expect(computeBlockedClubs(picks, 5, new Map())).toEqual(["Arsenal"]);
	});

	test("filterBlockedClubPlayers uses current club snapshot when present and falls back to row club", () => {
		const rows = [
			{ element: 10, web_name: "MovedToBlocked", team_name: "Fulham" },
			{ element: 11, web_name: "LeftBlocked", team_name: "Liverpool" },
			{ element: 12, web_name: "StillBlocked", team_name: "Liverpool" },
			{ element: 13, web_name: "SafeClub", team_name: "Newcastle" },
		];
		const currentByElement = new Map<number, CurrentPlayerContext>([
			[10, makeCurrentContext(10, "Liverpool")],
			[11, makeCurrentContext(11, "Fulham")],
		]);

		const filtered = filterBlockedClubPlayers(
			rows,
			new Set(["Liverpool"]),
			currentByElement,
		);
		expect(filtered.map((row) => row.web_name)).toEqual([
			"LeftBlocked",
			"SafeClub",
		]);
	});

	test("filterTransferCandidates uses priceByElement when provided and falls back to row.price", () => {
		const rows = [
			{ element: 1, web_name: "RisenAboveCap", price: 7.5 },
			{ element: 2, web_name: "FallenIntoCap", price: 9.0 },
			{ element: 3, web_name: "AbsentUnderCap", price: 7.9 },
			{ element: 4, web_name: "AbsentOverCap", price: 8.2 },
		];
		const priceByElement = new Map<number, number | null>([
			[1, 8.5],
			[2, 7.8],
		]);

		const filtered = filterTransferCandidates(
			rows,
			{ ...DEFAULT_TRANSFER_FILTERS, maxPrice: 8.0 },
			{ priceByElement },
		);
		expect(filtered.map((row) => row.web_name)).toEqual([
			"FallenIntoCap",
			"AbsentUnderCap",
		]);
	});
});
