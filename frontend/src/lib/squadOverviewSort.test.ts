// @vitest-environment node
import { describe, expect, test } from "vitest";
import type {
	CurrentPlayerContext,
	DefconProbabilityPlayer,
	FormPlayer,
	FplTeamPick,
	UpcomingFixture,
} from "../api";
import {
	actionableNextFdr,
	defaultSortDirection,
	fixturesStripAvgFdr,
	nextSquadSortState,
	SQUAD_SORT_COLUMNS,
	type SquadFlag,
	type SquadOverviewRow,
	type SquadOverviewSortContext,
	type SquadSortColumn,
	type SquadSortState,
	sortSquadOverviewRows,
	sortSquadOverviewSections,
	squadAriaSort,
	squadRowExpectedPoints,
	squadRowExpectedPointsPerMillion,
	squadRowHorizonExpectedPoints,
} from "./squadOverviewSort";

function makePick(
	overrides: Partial<FplTeamPick> & { element: number },
): FplTeamPick {
	return {
		web_name: `Player ${overrides.element}`,
		position: "MID",
		team_name: "Arsenal",
		squad_position: overrides.element,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: false,
		is_starting: true,
		...overrides,
	};
}

function makeCurrent(
	overrides: Partial<CurrentPlayerContext> & { element: number },
): CurrentPlayerContext {
	return {
		web_name: `Player ${overrides.element}`,
		position: "MID",
		team_name: "Arsenal",
		price: 7.5,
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
		...overrides,
	};
}

function makeForm(
	overrides: Partial<FormPlayer> & { element: number },
): FormPlayer {
	return {
		web_name: `Player ${overrides.element}`,
		position: "MID",
		team_name: "Arsenal",
		price: 7.5,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.3,
		window_xa90: 0.2,
		window_xgi90: 0.5,
		season_xg90: 0.3,
		season_xa90: 0.2,
		season_xgi90: 0.5,
		delta_xg90: 0,
		delta_xa90: 0,
		delta_xgi90: 0,
		window_goals: 1,
		window_assists: 0,
		season_goals: 5,
		season_assists: 2,
		window_goals90: 0.2,
		window_assists90: 0,
		season_goals90: 0.5,
		season_assists90: 0.2,
		window_goals_minus_xg: 0.4,
		season_goals_minus_xg: 1.2,
		window_assists_minus_xa: -0.3,
		season_assists_minus_xa: 0.6,
		window_goals_minus_xg90: 0.08,
		season_goals_minus_xg90: 0.12,
		window_assists_minus_xa90: -0.06,
		season_assists_minus_xa90: 0.06,
		est_xg90: 0.3,
		est_xa90: 0.2,
		est_xgi90: 0.5,
		projected_minutes: 85,
		projected_xgi: 0.45,
		window_xg90_per_million: 0.04,
		window_xa90_per_million: 0.03,
		window_xgi90_per_million: 0.07,
		season_points_per_million: 4,
		window_start_rate: 1.0,
		window_mins_per_appearance: 85,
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
		as_of_gw: 10,
		...overrides,
	};
}

function makeDefcon(
	overrides: Partial<DefconProbabilityPlayer> & { element: number },
): DefconProbabilityPlayer {
	return {
		web_name: `Player ${overrides.element}`,
		position: "DEF",
		team_name: "Arsenal",
		price: 5.5,
		window_minutes: 450,
		window_defcon: 8,
		games: 10,
		hits: 5,
		raw_rate: 0.5,
		prob: 0.5,
		window_xgi90_per_million: null,
		season_points_per_million: null,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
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
		as_of_gw: 10,
		...overrides,
	};
}

function makeFixture(gw: number, fdr: number): UpcomingFixture {
	return {
		gw,
		opponent_name: `Club ${gw}`,
		opponent_short_name: `C${gw}`,
		was_home: gw % 2 === 1,
		fdr,
	};
}

function makeRow(options: {
	element: number;
	squadPosition?: number;
	webName?: string | null;
	position?: string | null;
	teamName?: string | null;
	isStarting?: boolean;
	current?: Partial<CurrentPlayerContext> | null;
	form?: Partial<FormPlayer> | null;
	defcon?: Partial<DefconProbabilityPlayer> | null;
	flags?: SquadFlag[];
}): SquadOverviewRow {
	const webName =
		options.webName !== undefined
			? options.webName
			: `Player ${options.element}`;
	const position = options.position !== undefined ? options.position : "MID";
	const teamName =
		options.teamName !== undefined ? options.teamName : "Arsenal";
	const squadPosition = options.squadPosition ?? options.element;
	const isStarting = options.isStarting ?? squadPosition <= 11;

	return {
		pick: makePick({
			element: options.element,
			squad_position: squadPosition,
			web_name: webName,
			position,
			team_name: teamName,
			is_starting: isStarting,
			multiplier: isStarting ? 1 : 0,
		}),
		current:
			options.current === null
				? undefined
				: makeCurrent({
						element: options.element,
						web_name: webName,
						position,
						team_name: teamName,
						...options.current,
					}),
		form:
			options.form === null
				? undefined
				: makeForm({
						element: options.element,
						web_name: webName ?? `Player ${options.element}`,
						position,
						team_name: teamName,
						...options.form,
					}),
		defcon:
			options.defcon === null
				? undefined
				: makeDefcon({
						element: options.element,
						web_name: webName ?? `Player ${options.element}`,
						position,
						team_name: teamName,
						...options.defcon,
					}),
		flags: options.flags ?? [{ label: "Good Hold", tone: "good" }],
	};
}

const defaultContext: SquadOverviewSortContext = {
	nextGw: 11,
	stripStartGw: 11,
	stripEndGw: 15,
};

describe("squadOverviewSort", () => {
	test("cycles every column through defaultDir -> oppositeDir -> null", () => {
		const ascColumns: SquadSortColumn[] = [
			"player",
			"position",
			"team",
			"fixtures",
			"fdr",
		];
		const descColumns: SquadSortColumn[] = [
			"price",
			"expected_points",
			"expected_points_per_million",
			"expected_points_3gw",
			"expected_points_5gw",
			"projected_xgi",
			"est_xgi90",
			"window_xgi90",
			"season_xgi90",
			"window_xg90",
			"window_xa90",
			"mins_per_app",
			"start_rate",
			"defcon_prob",
			"ownership",
			"flags",
		];

		expect(new Set([...ascColumns, ...descColumns])).toEqual(
			new Set(SQUAD_SORT_COLUMNS),
		);

		for (const column of ascColumns) {
			expect(defaultSortDirection(column)).toBe("asc");
			const first = nextSquadSortState(null, column);
			expect(first).toEqual({ column, direction: "asc" });
			expect(squadAriaSort(first, column)).toBe("ascending");
			const second = nextSquadSortState(first, column);
			expect(second).toEqual({ column, direction: "desc" });
			expect(squadAriaSort(second, column)).toBe("descending");
			const third = nextSquadSortState(second, column);
			expect(third).toBeNull();
			expect(squadAriaSort(third, column)).toBe("none");
		}

		for (const column of descColumns) {
			expect(defaultSortDirection(column)).toBe("desc");
			const first = nextSquadSortState(null, column);
			expect(first).toEqual({ column, direction: "desc" });
			expect(squadAriaSort(first, column)).toBe("descending");
			const second = nextSquadSortState(first, column);
			expect(second).toEqual({ column, direction: "asc" });
			expect(squadAriaSort(second, column)).toBe("ascending");
			const third = nextSquadSortState(second, column);
			expect(third).toBeNull();
			expect(squadAriaSort(third, column)).toBe("none");
		}

		// Switching columns starts fresh at the new column's default direction.
		const activePlayer: SquadSortState = { column: "player", direction: "asc" };
		expect(squadAriaSort(activePlayer, "price")).toBe("none");
		expect(nextSquadSortState(activePlayer, "price")).toEqual({
			column: "price",
			direction: "desc",
		});
	});

	test("preserves input order without mutating when sort is null", () => {
		const rows = [
			makeRow({ element: 3, squadPosition: 10, webName: "Watkins" }),
			makeRow({ element: 1, squadPosition: 1, webName: "Raya" }),
			makeRow({ element: 2, squadPosition: 5, webName: "Saka" }),
		];
		const sorted = sortSquadOverviewRows(rows, null, defaultContext);
		expect(sorted).not.toBe(rows);
		expect(sorted.map((row) => row.pick.element)).toEqual([3, 1, 2]);
	});

	test("sorts text and position columns with nulls always last", () => {
		const playerRows = [
			makeRow({ element: 1, squadPosition: 1, webName: null }),
			makeRow({ element: 2, squadPosition: 2, webName: "Saka" }),
			makeRow({ element: 3, squadPosition: 3, webName: "Bruno" }),
			makeRow({ element: 4, squadPosition: 4, webName: "Palmer" }),
		];
		expect(
			sortSquadOverviewRows(
				playerRows,
				{ column: "player", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([3, 4, 2, 1]);
		expect(
			sortSquadOverviewRows(
				playerRows,
				{ column: "player", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([2, 4, 3, 1]);

		const positionRows = [
			makeRow({ element: 1, squadPosition: 1, position: "FWD" }),
			makeRow({ element: 2, squadPosition: 2, position: null }),
			makeRow({ element: 3, squadPosition: 3, position: "GK" }),
			makeRow({ element: 4, squadPosition: 4, position: "MID" }),
			makeRow({ element: 5, squadPosition: 5, position: "DEF" }),
			makeRow({ element: 6, squadPosition: 6, position: "MNG" }),
		];
		expect(
			sortSquadOverviewRows(
				positionRows,
				{ column: "position", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([3, 5, 4, 1, 6, 2]);
		expect(
			sortSquadOverviewRows(
				positionRows,
				{ column: "position", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([6, 1, 4, 5, 3, 2]);

		const teamRows = [
			makeRow({ element: 1, squadPosition: 1, teamName: "Liverpool" }),
			makeRow({ element: 2, squadPosition: 2, teamName: null }),
			makeRow({ element: 3, squadPosition: 3, teamName: "Arsenal" }),
			makeRow({ element: 4, squadPosition: 4, teamName: "Chelsea" }),
		];
		expect(
			sortSquadOverviewRows(
				teamRows,
				{ column: "team", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([3, 4, 1, 2]);
		expect(
			sortSquadOverviewRows(
				teamRows,
				{ column: "team", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([1, 4, 3, 2]);
	});

	test("sorts every numeric column with null, undefined, and NaN always last", () => {
		const numericCases: Array<{
			column: Exclude<
				SquadSortColumn,
				"player" | "position" | "team" | "flags"
			>;
			makeRows: () => SquadOverviewRow[];
		}> = [
			{
				column: "price",
				makeRows: () => [
					makeRow({ element: 1, squadPosition: 1, current: { price: null } }),
					makeRow({
						element: 2,
						squadPosition: 2,
						current: { price: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, current: null }),
					makeRow({ element: 4, squadPosition: 4, current: { price: 8.5 } }),
					makeRow({ element: 5, squadPosition: 5, current: { price: 4.5 } }),
					makeRow({ element: 6, squadPosition: 6, current: { price: 12.0 } }),
				],
			},
			{
				column: "fixtures",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						current: { next_fixtures: [], avg_fdr: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						current: { next_fixtures: [], avg_fdr: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, current: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						current: {
							next_fixtures: [makeFixture(11, 3), makeFixture(12, 3)],
						},
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						current: {
							next_fixtures: [makeFixture(11, 2), makeFixture(12, 2)],
						},
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						current: {
							next_fixtures: [makeFixture(11, 4), makeFixture(12, 5)],
						},
					}),
				],
			},
			{
				column: "fdr",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						current: { next_fdr: null, next_fixtures: [] },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						current: { next_fdr: Number.NaN, next_fixtures: [] },
					}),
					makeRow({ element: 3, squadPosition: 3, current: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						current: {
							next_fixtures: [makeFixture(11, 2), makeFixture(11, 4)],
						},
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						current: { next_fixtures: [makeFixture(11, 2)] },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						current: { next_fixtures: [makeFixture(11, 5)] },
					}),
				],
			},
			{
				column: "expected_points",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { expected_points: null, expected_points_gw: 11 },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { expected_points: Number.NaN, expected_points_gw: 11 },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { expected_points: 5.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { expected_points: 0.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { expected_points: 8.4, expected_points_gw: 11 },
					}),
				],
			},
			{
				column: "expected_points_per_million",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						current: { price: 8.0 },
						form: { expected_points: null, expected_points_gw: 11 },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						current: { price: 0 },
						form: { price: 0, expected_points: 6.0, expected_points_gw: 11 },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						current: { price: 10.0 },
						form: { expected_points: 6.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						current: { price: 8.0 },
						form: { expected_points: 2.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						current: { price: 5.0 },
						form: { expected_points: 5.0, expected_points_gw: 11 },
					}),
				],
			},
			{
				column: "expected_points_3gw",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { expected_points_3gw: null, expected_points_gw: 11 },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { expected_points_3gw: Number.NaN, expected_points_gw: 11 },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { expected_points_3gw: 14.2, expected_points_gw: 11 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { expected_points_3gw: 0.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { expected_points_3gw: 22.8, expected_points_gw: 11 },
					}),
				],
			},
			{
				column: "expected_points_5gw",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { expected_points_5gw: null, expected_points_gw: 11 },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { expected_points_5gw: Number.NaN, expected_points_gw: 11 },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { expected_points_5gw: 24.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { expected_points_5gw: 0.0, expected_points_gw: 11 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { expected_points_5gw: 36.5, expected_points_gw: 11 },
					}),
				],
			},
			{
				column: "projected_xgi",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { projected_xgi: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { projected_xgi: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { projected_xgi: 0.45 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { projected_xgi: 0.0 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { projected_xgi: 0.92 },
					}),
				],
			},
			{
				column: "est_xgi90",
				makeRows: () => [
					makeRow({ element: 1, squadPosition: 1, form: { est_xgi90: null } }),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { est_xgi90: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({ element: 4, squadPosition: 4, form: { est_xgi90: 0.55 } }),
					makeRow({ element: 5, squadPosition: 5, form: { est_xgi90: 0.12 } }),
					makeRow({ element: 6, squadPosition: 6, form: { est_xgi90: 0.88 } }),
				],
			},
			{
				column: "window_xgi90",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { window_xgi90: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { window_xgi90: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { window_xgi90: 0.5 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { window_xgi90: 0.2 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { window_xgi90: 1.1 },
					}),
				],
			},
			{
				column: "season_xgi90",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { season_xgi90: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { season_xgi90: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { season_xgi90: 0.4 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { season_xgi90: 0.1 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { season_xgi90: 0.8 },
					}),
				],
			},
			{
				column: "window_xg90",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { window_xg90: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { window_xg90: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { window_xg90: 0.35 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { window_xg90: 0.05 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { window_xg90: 0.72 },
					}),
				],
			},
			{
				column: "window_xa90",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { window_xa90: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { window_xa90: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { window_xa90: 0.25 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { window_xa90: 0.08 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { window_xa90: 0.44 },
					}),
				],
			},
			{
				column: "mins_per_app",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { window_mins_per_appearance: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { window_mins_per_appearance: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { window_mins_per_appearance: 78 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { window_mins_per_appearance: 42 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { window_mins_per_appearance: 90 },
					}),
				],
			},
			{
				column: "start_rate",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						form: { window_start_rate: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						form: { window_start_rate: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, form: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						form: { window_start_rate: 0.6 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						form: { window_start_rate: 0.2 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						form: { window_start_rate: 1.0 },
					}),
				],
			},
			{
				column: "defcon_prob",
				makeRows: () => [
					makeRow({ element: 1, squadPosition: 1, defcon: { prob: null } }),
					makeRow({
						element: 2,
						squadPosition: 2,
						defcon: { prob: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, defcon: null }),
					makeRow({ element: 4, squadPosition: 4, defcon: { prob: 0.35 } }),
					makeRow({ element: 5, squadPosition: 5, defcon: { prob: 0.1 } }),
					makeRow({ element: 6, squadPosition: 6, defcon: { prob: 0.65 } }),
				],
			},
			{
				column: "ownership",
				makeRows: () => [
					makeRow({
						element: 1,
						squadPosition: 1,
						current: { current_ownership: null },
					}),
					makeRow({
						element: 2,
						squadPosition: 2,
						current: { current_ownership: Number.NaN },
					}),
					makeRow({ element: 3, squadPosition: 3, current: null }),
					makeRow({
						element: 4,
						squadPosition: 4,
						current: { current_ownership: 22.5 },
					}),
					makeRow({
						element: 5,
						squadPosition: 5,
						current: { current_ownership: 4.1 },
					}),
					makeRow({
						element: 6,
						squadPosition: 6,
						current: { current_ownership: 61.3 },
					}),
				],
			},
		];

		for (const { column, makeRows } of numericCases) {
			const rows = makeRows();
			// Low = 5, mid = 4, high = 6; missing/null/NaN = 1, 2, 3 (in squad_position order).
			expect(
				sortSquadOverviewRows(
					rows,
					{ column, direction: "asc" },
					defaultContext,
				).map((r) => r.pick.element),
				`${column} asc`,
			).toEqual([5, 4, 6, 1, 2, 3]);
			expect(
				sortSquadOverviewRows(
					rows,
					{ column, direction: "desc" },
					defaultContext,
				).map((r) => r.pick.element),
				`${column} desc`,
			).toEqual([6, 4, 5, 1, 2, 3]);
		}
	});

	test("sorts Flags by severity tier and count with empty flags last", () => {
		const rows = [
			makeRow({ element: 1, squadPosition: 1, flags: [] }),
			makeRow({
				element: 2,
				squadPosition: 2,
				flags: [{ label: "Good Hold", tone: "good" }],
			}),
			makeRow({
				element: 3,
				squadPosition: 3,
				flags: [{ label: "Review", tone: "neutral" }],
			}),
			makeRow({
				element: 4,
				squadPosition: 4,
				flags: [{ label: "Fixture Risk", tone: "watch" }],
			}),
			makeRow({
				element: 5,
				squadPosition: 5,
				flags: [
					{ label: "Doubtful", tone: "watch" },
					{ label: "Card Risk", tone: "watch" },
				],
			}),
			makeRow({
				element: 6,
				squadPosition: 6,
				flags: [{ label: "Minutes Risk", tone: "risk" }],
			}),
			makeRow({
				element: 7,
				squadPosition: 7,
				flags: [
					{ label: "Injured", tone: "risk" },
					{ label: "Minutes Risk", tone: "risk" },
				],
			}),
		];

		// Desc: most severe first (2 risks -> 1 risk -> 2 watches -> 1 watch -> neutral -> good), empty last.
		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "flags", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([7, 6, 5, 4, 3, 2, 1]);

		// Asc: healthiest first (good -> neutral -> 1 watch -> 2 watches -> 1 risk -> 2 risks), empty last.
		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "flags", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([2, 3, 4, 5, 6, 7, 1]);
	});

	test("breaks Flags ties across mixed-tone combinations", () => {
		const rows = [
			makeRow({ element: 1, squadPosition: 1, flags: [] }),
			makeRow({
				element: 2,
				squadPosition: 2,
				flags: [{ label: "Minutes Risk", tone: "risk" }],
			}),
			makeRow({
				element: 3,
				squadPosition: 3,
				flags: [
					{ label: "Minutes Risk", tone: "risk" },
					{ label: "Card Risk", tone: "watch" },
				],
			}),
			makeRow({
				element: 4,
				squadPosition: 4,
				flags: [
					{ label: "Minutes Risk", tone: "risk" },
					{ label: "Good Hold", tone: "good" },
				],
			}),
			makeRow({
				element: 5,
				squadPosition: 5,
				flags: [
					{ label: "Fixture Risk", tone: "watch" },
					{ label: "Good Hold", tone: "good" },
				],
			}),
			makeRow({
				element: 6,
				squadPosition: 6,
				flags: [{ label: "Fixture Risk", tone: "watch" }],
			}),
			makeRow({
				element: 7,
				squadPosition: 7,
				flags: [
					{ label: "Fixture Risk", tone: "watch" },
					{ label: "Review", tone: "neutral" },
				],
			}),
			makeRow({
				element: 8,
				squadPosition: 8,
				flags: [
					{ label: "Injured", tone: "risk" },
					{ label: "Minutes Risk", tone: "risk" },
				],
			}),
		];

		// Desc: [risk, risk] > [risk, watch] > [risk] > [risk, good] > [watch, neutral] > [watch] > [watch, good], empty last.
		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "flags", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([8, 3, 2, 4, 7, 6, 5, 1]);

		// Asc: [watch, good] < [watch] < [watch, neutral] < [risk, good] < [risk] < [risk, watch] < [risk, risk], empty last.
		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "flags", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([5, 6, 7, 4, 2, 3, 8, 1]);
	});

	test("breaks ties deterministically by squad_position ascending then element ascending", () => {
		const rows = [
			makeRow({
				element: 50,
				squadPosition: 6,
				current: { price: 8.0 },
			}),
			makeRow({
				element: 20,
				squadPosition: 3,
				current: { price: 8.0 },
			}),
			makeRow({
				element: 10,
				squadPosition: 3,
				current: { price: 8.0 },
			}),
			makeRow({
				element: 40,
				squadPosition: 8,
				current: { price: null },
			}),
			makeRow({
				element: 30,
				squadPosition: 8,
				current: { price: null },
			}),
			makeRow({
				element: 5,
				squadPosition: 2,
				current: { price: null },
			}),
		];

		// Even in desc order, tie-breakers stay squad_position asc then element asc.
		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "price", direction: "desc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([10, 20, 50, 5, 30, 40]);

		expect(
			sortSquadOverviewRows(
				rows,
				{ column: "price", direction: "asc" },
				defaultContext,
			).map((r) => r.pick.element),
		).toEqual([10, 20, 50, 5, 30, 40]);
	});

	test("sorts Starting XI and Bench independently and preserves squad_position on each row", () => {
		const starting = [
			makeRow({
				element: 1,
				squadPosition: 1,
				webName: "Raya",
				current: { price: 5.5 },
			}),
			makeRow({
				element: 2,
				squadPosition: 7,
				webName: "Saka",
				current: { price: 10.0 },
			}),
			makeRow({
				element: 3,
				squadPosition: 10,
				webName: "Watkins",
				current: { price: 9.0 },
			}),
		];
		const bench = [
			makeRow({
				element: 12,
				squadPosition: 12,
				webName: "Fabianski",
				isStarting: false,
				current: { price: 4.0 },
			}),
			makeRow({
				element: 13,
				squadPosition: 13,
				webName: "Rogers",
				isStarting: false,
				current: { price: 5.4 },
			}),
			makeRow({
				element: 14,
				squadPosition: 14,
				webName: "Greaves",
				isStarting: false,
				current: { price: 4.1 },
			}),
			makeRow({
				element: 15,
				squadPosition: 15,
				webName: "HaalandBench",
				isStarting: false,
				current: { price: 15.0 },
			}),
		];

		const sorted = sortSquadOverviewSections(
			starting,
			bench,
			{ column: "price", direction: "desc" },
			defaultContext,
		);

		// Expensive bench player stays in Bench; cheap starter stays in Starting XI.
		expect(sorted.startingRows.map((r) => r.pick.web_name)).toEqual([
			"Saka",
			"Watkins",
			"Raya",
		]);
		expect(
			sorted.benchRows.map((r) => ({
				name: r.pick.web_name,
				slot: r.pick.squad_position - 11,
			})),
		).toEqual([
			{ name: "HaalandBench", slot: 4 },
			{ name: "Rogers", slot: 2 },
			{ name: "Greaves", slot: 3 },
			{ name: "Fabianski", slot: 1 },
		]);
	});

	test("computes fixture strip average FDR and actionable next-GW FDR accurately", () => {
		const dgwCurrent = makeCurrent({
			element: 1,
			next_fixture_gw: 11,
			next_fdr: 5,
			avg_fdr: 4.0,
			next_fixtures: [
				makeFixture(11, 2),
				makeFixture(11, 4),
				makeFixture(12, 3),
				makeFixture(16, 5), // Outside GW11-15 strip window.
			],
		});

		expect(actionableNextFdr(dgwCurrent, 11)).toBe(3);
		expect(fixturesStripAvgFdr(dgwCurrent, defaultContext)).toBe(3);

		// Outside-window fixtures only return null instead of stale avg_fdr.
		const outOfWindowCurrent = makeCurrent({
			element: 2,
			next_fixture_gw: 16,
			next_fdr: 2,
			avg_fdr: 2.0,
			next_fixtures: [makeFixture(16, 2)],
		});
		expect(actionableNextFdr(outOfWindowCurrent, 11)).toBeNull();
		expect(fixturesStripAvgFdr(outOfWindowCurrent, defaultContext)).toBeNull();

		// Season over returns null for fixtures strip.
		expect(
			fixturesStripAvgFdr(dgwCurrent, {
				nextGw: 39,
				stripStartGw: 39,
				stripEndGw: 38,
			}),
		).toBeNull();
	});

	test("handles fixturesStripAvgFdr unanchored strip windows and empty next_fixtures fallbacks", () => {
		const unanchoredContext: SquadOverviewSortContext = { nextGw: null };

		// Unanchored window derives startGw from the earliest known GW and spans 5 GWs.
		const unanchoredFixtures = makeCurrent({
			element: 1,
			avg_fdr: 4.5,
			next_fixtures: [
				makeFixture(11, 2),
				makeFixture(12, 4),
				makeFixture(16, 5), // Outside derived GW11-15 window.
			],
		});
		expect(fixturesStripAvgFdr(unanchoredFixtures, unanchoredContext)).toBe(3);

		// Earlier scheduled_fixture_gws anchors the derived unanchored window start.
		const unanchoredWithEarlierScheduled = makeCurrent({
			element: 2,
			avg_fdr: 4.5,
			next_fixtures: [makeFixture(11, 2), makeFixture(15, 4)],
			scheduled_fixture_gws: [10, 11, 15],
		});
		expect(
			fixturesStripAvgFdr(unanchoredWithEarlierScheduled, unanchoredContext),
		).toBe(2);

		// Empty next_fixtures with empty scheduled_fixture_gws returns null in both anchored and unanchored contexts.
		const emptyScheduled = makeCurrent({
			element: 3,
			avg_fdr: 2.5,
			next_fixtures: [],
			scheduled_fixture_gws: [],
		});
		expect(fixturesStripAvgFdr(emptyScheduled, defaultContext)).toBeNull();
		expect(fixturesStripAvgFdr(emptyScheduled, unanchoredContext)).toBeNull();

		// Empty next_fixtures with out-of-window scheduled_fixture_gws returns null when anchored,
		// and falls back to avg_fdr when unanchored.
		const outOfWindowScheduled = makeCurrent({
			element: 4,
			avg_fdr: 2.5,
			next_fixtures: [],
			scheduled_fixture_gws: [16],
		});
		expect(
			fixturesStripAvgFdr(outOfWindowScheduled, defaultContext),
		).toBeNull();
		expect(fixturesStripAvgFdr(outOfWindowScheduled, unanchoredContext)).toBe(
			2.5,
		);

		// Empty next_fixtures with in-window scheduled_fixture_gws falls back to avg_fdr.
		const inWindowScheduled = makeCurrent({
			element: 5,
			avg_fdr: 2.5,
			next_fixtures: [],
			scheduled_fixture_gws: [11, 12],
		});
		expect(fixturesStripAvgFdr(inWindowScheduled, defaultContext)).toBe(2.5);
		expect(fixturesStripAvgFdr(inWindowScheduled, unanchoredContext)).toBe(2.5);
	});

	test("computes squadRowExpectedPoints and squadRowExpectedPointsPerMillion consistently with availability, blanks, GW match, and season end", () => {
		const healthy = makeRow({
			element: 1,
			current: { price: 10.0, status: "a" },
			form: { price: 9.5, expected_points: 6.4, expected_points_gw: 11 },
		});
		expect(squadRowExpectedPoints(healthy, 11)).toBe(6.4);
		expect(squadRowExpectedPointsPerMillion(healthy, 11)).toBeCloseTo(0.64);

		// Falls back to form.price when current.price is null.
		const formPriceOnly = makeRow({
			element: 2,
			current: { price: null, status: "a" },
			form: { price: 5.0, expected_points: 4.5, expected_points_gw: 11 },
		});
		expect(squadRowExpectedPointsPerMillion(formPriceOnly, 11)).toBeCloseTo(
			0.9,
		);

		// Unavailable or blanking players with matching expected_points_gw project 0.
		const injured = makeRow({
			element: 3,
			current: { price: 8.0, status: "i" },
			form: { expected_points: 6.0, expected_points_gw: 11 },
		});
		expect(squadRowExpectedPoints(injured, 11)).toBe(0);
		expect(squadRowExpectedPointsPerMillion(injured, 11)).toBe(0);

		const blanking = makeRow({
			element: 4,
			current: {
				price: 8.0,
				next_fixture_gw: 12,
				next_fixtures: [makeFixture(12, 2)],
			},
			form: { expected_points: 5.5, expected_points_gw: 11 },
		});
		expect(squadRowExpectedPoints(blanking, 11)).toBe(0);
		expect(squadRowExpectedPointsPerMillion(blanking, 11)).toBe(0);

		// Mismatched expected_points_gw returns null even for injured/blanking rows.
		expect(squadRowExpectedPoints(healthy, 12)).toBeNull();
		expect(squadRowExpectedPoints(injured, 12)).toBeNull();
		expect(squadRowExpectedPointsPerMillion(healthy, 12)).toBeNull();

		// Season over (GW39) or unknown projectionGw (null) returns null instead of 0.
		expect(squadRowExpectedPoints(healthy, 39)).toBeNull();
		expect(squadRowExpectedPointsPerMillion(healthy, 39)).toBeNull();
		expect(squadRowExpectedPoints(healthy, null)).toBeNull();

		// Context projectionGw overrides null nextGw when sorting.
		const sorted = sortSquadOverviewRows(
			[injured, healthy],
			{ column: "expected_points", direction: "desc" },
			{ nextGw: null, projectionGw: 11 },
		);
		expect(sorted.map((row) => row.pick.element)).toEqual([1, 3]);
	});

	test("computes squadRowHorizonExpectedPoints consistently with availability, GW1 blanks, stale GW gating, and season end", () => {
		const healthy = makeRow({
			element: 1,
			current: { status: "a" },
			form: {
				expected_points_gw: 11,
				expected_points_3gw: 19.5,
				expected_points_5gw: 31.2,
			},
		});
		expect(squadRowHorizonExpectedPoints(healthy, 11, 3)).toBe(19.5);
		expect(squadRowHorizonExpectedPoints(healthy, 11, 5)).toBe(31.2);

		// Unavailable players with a present horizon field project 0 (via current or form fallback).
		const injured = makeRow({
			element: 2,
			current: { status: "i" },
			form: {
				expected_points_gw: 11,
				expected_points_3gw: 18.0,
				expected_points_5gw: 28.0,
			},
		});
		expect(squadRowHorizonExpectedPoints(injured, 11, 3)).toBe(0);
		expect(squadRowHorizonExpectedPoints(injured, 11, 5)).toBe(0);

		const suspendedFormOnly = makeRow({
			element: 3,
			current: null,
			form: {
				status: "s",
				expected_points_gw: 11,
				expected_points_3gw: 12.0,
				expected_points_5gw: 20.0,
			},
		});
		expect(squadRowHorizonExpectedPoints(suspendedFormOnly, 11, 3)).toBe(0);
		expect(squadRowHorizonExpectedPoints(suspendedFormOnly, 11, 5)).toBe(0);

		// Doubtful players with a 0% chance of playing project 0 (via current or form fallback),
		// while non-zero doubtful chances preserve the underlying horizon projection.
		const doubtfulZeroCurrent = makeRow({
			element: 31,
			current: { status: "d", chance_of_playing_next_round: 0 },
			form: {
				expected_points_gw: 11,
				expected_points_3gw: 16.5,
				expected_points_5gw: 26.5,
			},
		});
		expect(squadRowHorizonExpectedPoints(doubtfulZeroCurrent, 11, 3)).toBe(0);
		expect(squadRowHorizonExpectedPoints(doubtfulZeroCurrent, 11, 5)).toBe(0);

		const doubtfulZeroFormOnly = makeRow({
			element: 32,
			current: null,
			form: {
				status: "d",
				chance_of_playing_next_round: 0,
				expected_points_gw: 11,
				expected_points_3gw: 14.0,
				expected_points_5gw: 22.0,
			},
		});
		expect(squadRowHorizonExpectedPoints(doubtfulZeroFormOnly, 11, 3)).toBe(0);
		expect(squadRowHorizonExpectedPoints(doubtfulZeroFormOnly, 11, 5)).toBe(0);

		const doubtfulFifty = makeRow({
			element: 33,
			current: { status: "d", chance_of_playing_next_round: 50 },
			form: {
				expected_points_gw: 11,
				expected_points_3gw: 14.0,
				expected_points_5gw: 22.0,
			},
		});
		expect(squadRowHorizonExpectedPoints(doubtfulFifty, 11, 3)).toBe(14.0);
		expect(squadRowHorizonExpectedPoints(doubtfulFifty, 11, 5)).toBe(22.0);

		// Missing underlying horizon value returns null even when unavailable.
		const injuredMissing = makeRow({
			element: 4,
			current: { status: "i" },
			form: {
				expected_points_gw: 11,
				expected_points_3gw: null,
				expected_points_5gw: undefined,
			},
		});
		expect(squadRowHorizonExpectedPoints(injuredMissing, 11, 3)).toBeNull();
		expect(squadRowHorizonExpectedPoints(injuredMissing, 11, 5)).toBeNull();

		// Single-player GW1 blank carries expected_points_gw = projectionGw and
		// expected_points = 0 while preserving later-window horizon totals.
		const singlePlayerBlank = makeRow({
			element: 51,
			current: {
				status: "a",
				next_fixture_gw: 12,
				next_fixtures: [makeFixture(12, 2), makeFixture(13, 2)],
			},
			form: {
				as_of_gw: 10,
				expected_points: 0,
				expected_points_gw: 11,
				expected_points_3gw: 12.4,
				expected_points_5gw: 21.0,
			},
		});
		expect(squadRowExpectedPoints(singlePlayerBlank, 11)).toBe(0);
		expect(squadRowHorizonExpectedPoints(singlePlayerBlank, 11, 3)).toBe(12.4);
		expect(squadRowHorizonExpectedPoints(singlePlayerBlank, 11, 5)).toBe(21.0);

		// Whole-round blank (expected_points_gw: null) preserves later-window points
		// when as_of_gw + 1 === projectionGw, and suppresses stale historical rows.
		const wholeRoundBlank = makeRow({
			element: 52,
			current: {
				status: "a",
				next_fixture_gw: 7,
				next_fixtures: [makeFixture(7, 2), makeFixture(8, 2)],
			},
			form: {
				as_of_gw: 5,
				expected_points: null,
				expected_points_gw: null,
				expected_points_3gw: 11.7,
				expected_points_5gw: 17.6,
			},
		});
		expect(squadRowHorizonExpectedPoints(wholeRoundBlank, 6, 3)).toBe(11.7);
		expect(squadRowHorizonExpectedPoints(wholeRoundBlank, 6, 5)).toBe(17.6);

		const staleWholeRoundBlank = makeRow({
			element: 53,
			current: { status: "a" },
			form: {
				as_of_gw: 4,
				expected_points: null,
				expected_points_gw: null,
				expected_points_3gw: 5.9,
				expected_points_5gw: 11.7,
			},
		});
		expect(
			squadRowHorizonExpectedPoints(staleWholeRoundBlank, 6, 3),
		).toBeNull();
		expect(
			squadRowHorizonExpectedPoints(staleWholeRoundBlank, 6, 5),
		).toBeNull();

		// Whole-round blank in GW11 (as_of_gw: 10) preserves later-window points.
		const gw1BlankLaterPopulated = makeRow({
			element: 5,
			current: {
				status: "a",
				next_fixture_gw: 12,
				next_fixtures: [makeFixture(12, 2), makeFixture(13, 2)],
			},
			form: {
				as_of_gw: 10,
				expected_points: null,
				expected_points_gw: null,
				expected_points_3gw: 11.4,
				expected_points_5gw: 22.6,
			},
		});
		expect(squadRowHorizonExpectedPoints(gw1BlankLaterPopulated, 11, 3)).toBe(
			11.4,
		);
		expect(squadRowHorizonExpectedPoints(gw1BlankLaterPopulated, 11, 5)).toBe(
			22.6,
		);

		// Null expected_points_gw still zeroes out unavailable players in the same
		// window and stays null once the season ends.
		const gw1BlankInjured = makeRow({
			element: 6,
			current: { status: "i" },
			form: {
				as_of_gw: 10,
				expected_points_gw: null,
				expected_points_3gw: 11.4,
				expected_points_5gw: 22.6,
			},
		});
		expect(squadRowHorizonExpectedPoints(gw1BlankInjured, 11, 3)).toBe(0);
		expect(squadRowHorizonExpectedPoints(gw1BlankInjured, 39, 3)).toBeNull();
		expect(
			squadRowHorizonExpectedPoints(gw1BlankLaterPopulated, 39, 3),
		).toBeNull();

		// Stale expected_points_gw returns null even for healthy or injured rows.
		expect(squadRowHorizonExpectedPoints(healthy, 12, 3)).toBeNull();
		expect(squadRowHorizonExpectedPoints(healthy, 12, 5)).toBeNull();
		expect(squadRowHorizonExpectedPoints(injured, 12, 3)).toBeNull();

		// Season over (GW39) or unknown projectionGw (null) returns null.
		expect(squadRowHorizonExpectedPoints(healthy, 39, 3)).toBeNull();
		expect(squadRowHorizonExpectedPoints(healthy, 39, 5)).toBeNull();
		expect(squadRowHorizonExpectedPoints(healthy, null, 3)).toBeNull();
		expect(squadRowHorizonExpectedPoints(healthy, null, 5)).toBeNull();

		// Context projectionGw overrides null nextGw when sorting 3-GW and 5-GW xPts.
		const sorted3 = sortSquadOverviewRows(
			[injuredMissing, injured, gw1BlankLaterPopulated, healthy],
			{ column: "expected_points_3gw", direction: "desc" },
			{ nextGw: null, projectionGw: 11 },
		);
		expect(sorted3.map((row) => row.pick.element)).toEqual([1, 5, 2, 4]);
		const sorted5 = sortSquadOverviewRows(
			[injuredMissing, injured, gw1BlankLaterPopulated, healthy],
			{ column: "expected_points_5gw", direction: "asc" },
			{ nextGw: null, projectionGw: 11 },
		);
		expect(sorted5.map((row) => row.pick.element)).toEqual([2, 5, 1, 4]);
	});
});
