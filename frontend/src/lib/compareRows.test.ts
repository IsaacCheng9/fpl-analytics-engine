// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { DefconPlayer, FormPlayer, PlayerDetail } from "../api";
import {
	buildCompareRows,
	type CompareRow,
	type CompareSide,
	winningSide,
} from "./compareRows";

function makeSide(overrides: Partial<CompareSide> = {}): CompareSide {
	const detail: PlayerDetail = {
		element: 1,
		code: 100,
		as_of_gw: 10,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		rolling_window: 5,
		selected_season: "2026-27",
		available_seasons: ["2026-27"],
		next_fixtures: [],
		gameweeks: [
			{
				round: 8,
				kickoff_time: null,
				opponent_name: null,
				opponent_short_name: null,
				was_home: null,
				minutes: 0,
				total_points: 0,
				goals_scored: null,
				assists: null,
				bonus: null,
				price: 10.0,
				expected_goals: 0,
				expected_assists: 0,
				expected_goal_involvements: 0,
				defensive_contribution: 0,
				defcon_hit: false,
				rolling_xg90: null,
				rolling_xa90: null,
				rolling_xgi90: null,
				rolling_defcon: null,
			},
			{
				round: 9,
				kickoff_time: null,
				opponent_name: null,
				opponent_short_name: null,
				was_home: null,
				minutes: 90,
				total_points: 8,
				goals_scored: null,
				assists: null,
				bonus: null,
				price: 10.0,
				expected_goals: 0.4,
				expected_assists: 0.2,
				expected_goal_involvements: 0.6,
				defensive_contribution: 10,
				defcon_hit: false,
				rolling_xg90: 0.4,
				rolling_xa90: 0.2,
				rolling_xgi90: 0.6,
				rolling_defcon: 10,
			},
			{
				round: 10,
				kickoff_time: null,
				opponent_name: null,
				opponent_short_name: null,
				was_home: null,
				minutes: 90,
				total_points: 10,
				goals_scored: null,
				assists: null,
				bonus: null,
				price: 10.0,
				expected_goals: 0.5,
				expected_assists: 0.3,
				expected_goal_involvements: 0.8,
				defensive_contribution: 12,
				defcon_hit: true,
				rolling_xg90: 0.45,
				rolling_xa90: 0.25,
				rolling_xgi90: 0.7,
				rolling_defcon: 11,
			},
		],
		seasons: [
			{
				season: "2026-27",
				games: 3,
				appearances: 3,
				minutes: 180,
				points: 18,
				xg90: 0.45,
				xa90: 0.25,
				xgi90: 0.7,
				points_per_million: 1.8,
				defcon_hit_rate: 0.5,
			},
		],
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
	};
	return {
		option: {
			element: 1,
			web_name: "Saka",
			position: "MID",
			team_name: "Arsenal",
		},
		form: undefined,
		defcon: undefined,
		defconProb: undefined,
		club: undefined,
		detail,
		...overrides,
	};
}

function makeForm(overrides: Partial<FormPlayer> = {}): FormPlayer {
	return {
		element: 1,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10.0,
		window_games: 3,
		window_minutes: 180,
		window_xg90: 0.51,
		window_xa90: 0.31,
		window_xgi90: 0.82,
		season_xg90: 0.48,
		season_xa90: 0.36,
		season_xgi90: 0.84,
		delta_xg90: 0.03,
		delta_xa90: -0.05,
		delta_xgi90: -0.02,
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
		est_xg90: 0.49,
		est_xa90: 0.35,
		est_xgi90: 0.84,
		projected_minutes: 85,
		projected_xgi: 0.79,
		window_xg90_per_million: 0.051,
		window_xa90_per_million: 0.031,
		window_xgi90_per_million: 0.082,
		season_points_per_million: 6.5,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Chelsea",
		next_was_home: true,
		next_fdr: 3,
		next_fixtures: [],
		current_ownership: 35,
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

function makeDefcon(overrides: Partial<DefconPlayer> = {}): DefconPlayer {
	return {
		element: 1,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10.0,
		window_games: 3,
		window_minutes: 180,
		window_defcon_hits: 1,
		window_defcon_games: 2,
		window_defcon_hit_rate: 0.5,
		window_defcon: 11.0,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Chelsea",
		next_was_home: true,
		next_fdr: 3,
		next_fixtures: [],
		current_ownership: 35,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		window_xgi90_per_million: 0.082,
		season_points_per_million: 6.5,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		as_of_gw: 10,
		...overrides,
	};
}

describe("buildCompareRows", () => {
	test("reuses matching backend aggregates while keeping Games and Mins Per App scoped to appearances", () => {
		const left = makeSide({ form: makeForm(), defcon: makeDefcon() });
		const right = makeSide();

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const byLabel = (label: string) =>
			rows.find((row) => row.label === label)?.left;

		// 3 fixture rows include one 0-minute DNP, so appearances stay 2 and Mins Per App stays 90.
		expect(byLabel("Window Games")).toBe("2");
		expect(byLabel("Window Minutes")).toBe("180");
		expect(byLabel("Window Mins Per App")).toBe("90");
		expect(byLabel("Window xGI Per 90")).toBe("0.82");
		expect(byLabel("Window DefCon Games")).toBe("2");
		expect(byLabel("Window DefCon Hits")).toBe("1");
		expect(byLabel("Window DefCon Hit Rate")).toBe("50%");
		expect(byLabel("Season Games")).toBe("2");
		expect(byLabel("Season Mins Per App")).toBe("90");
		expect(byLabel("Season Points")).toBe("18");
		expect(byLabel("Season xGI Per 90")).toBe("0.84");
		expect(byLabel("Season DefCon Hit Rate")).toBe("50%");
	});

	test("maps zero qualifying backend DefCon games to null and preserves authoritative null rates", () => {
		const left = makeSide({
			form: makeForm({ season_xgi90: null }),
			defcon: makeDefcon({
				window_defcon_games: 0,
				window_defcon_hits: 0,
				window_defcon_hit_rate: null,
			}),
		});
		const right = makeSide();

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const byLabel = (label: string) =>
			rows.find((row) => row.label === label)?.left;

		expect(byLabel("Window DefCon Games")).toBe("-");
		expect(byLabel("Window DefCon Hits")).toBe("-");
		expect(byLabel("Window DefCon Hit Rate")).toBe("n/a");
		expect(byLabel("Season xGI Per 90")).toBe("-");
	});

	test("places Next 5 Fixtures strip data in the Fixtures section", () => {
		const leftFixtures = [
			{
				gw: 11,
				opponent_name: "Bournemouth",
				opponent_short_name: "BOU",
				was_home: true,
				fdr: 2,
			},
		];
		const rightFixtures = [
			{
				gw: 11,
				opponent_name: "Man City",
				opponent_short_name: "MCI",
				was_home: false,
				fdr: 5,
			},
		];
		const left = makeSide({
			form: makeForm({ next_fixtures: leftFixtures, avg_fdr: 2.0 }),
		});
		const right = makeSide({
			form: makeForm({ next_fixtures: rightFixtures, avg_fdr: 5.0 }),
		});

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const stripRow = rows.find((row) => row.label === "Next 5 Fixtures");

		expect(stripRow?.section).toBe("Fixtures");
		expect(stripRow?.fixtureStartGw).toBe(11);
		expect(stripRow?.leftFixtures).toEqual(leftFixtures);
		expect(stripRow?.rightFixtures).toEqual(rightFixtures);
		expect(rows.find((row) => row.label === "FDR (Next 5)")?.section).toBe(
			"Fixtures",
		);
	});

	test("drops stale fixtures when no compare source matches comparisonGw", () => {
		const staleFixtures = [
			{
				gw: 11,
				opponent_name: "Bournemouth",
				opponent_short_name: "BOU",
				was_home: true,
				fdr: 2,
			},
		];
		const left = makeSide({
			form: makeForm({ as_of_gw: 10, next_fixtures: staleFixtures }),
		});
		const right = makeSide();

		const rows = buildCompareRows(left, right, 5, 5, 10);
		const stripRow = rows.find((row) => row.label === "Next 5 Fixtures");

		expect(stripRow?.fixtureStartGw).toBe(6);
		expect(stripRow?.leftFixtures).toEqual([]);
		expect(stripRow?.left).toBe("-");
	});

	test("adds Live Snapshot Availability and Set Pieces rows", () => {
		const left = makeSide();
		const right = makeSide();
		left.detail = {
			...(left.detail as PlayerDetail),
			status: "i",
			chance_of_playing_next_round: 0,
			news: "Hamstring injury",
			yellow_cards: 4,
			penalties_order: 1,
			corners_order: 1,
			direct_freekicks_order: 2,
		};
		right.detail = {
			...(right.detail as PlayerDetail),
			status: "a",
			chance_of_playing_next_round: null,
			news: null,
			yellow_cards: 1,
			penalties_order: null,
			corners_order: null,
			direct_freekicks_order: null,
		};

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const availability = rows.find(
			(row) => row.section === "Live Snapshot" && row.label === "Availability",
		);
		const setPieces = rows.find(
			(row) => row.section === "Live Snapshot" && row.label === "Set Pieces",
		);

		expect(availability).toMatchObject({
			left: "Injured (0%, 4 YC - suspension watch) - Hamstring injury",
			right: "Available",
		});
		expect(setPieces).toMatchObject({
			left: "Penalties, Corners",
			right: "None",
		});
		expect(winningSide(availability as CompareRow)).toBeNull();
		expect(winningSide(setPieces as CompareRow)).toBeNull();
	});

	test("renders dashes for missing history metrics on metadata-only and 404 sides without penalising against zero", () => {
		const metadataFixtures = [
			{
				gw: 2,
				opponent_name: "Arsenal",
				opponent_short_name: "ARS",
				was_home: true,
				fdr: 4,
			},
			{
				gw: 3,
				opponent_name: "Hull City",
				opponent_short_name: "HUL",
				was_home: false,
				fdr: 2,
			},
		];
		const metadataOnlyLeft = makeSide({
			option: {
				element: 611,
				web_name: "Wan-Bissaka",
				position: "DEF",
				team_name: "Aston Villa",
			},
			detail: {
				element: 611,
				code: 214590,
				as_of_gw: 1,
				web_name: "Wan-Bissaka",
				position: "DEF",
				team_name: "Aston Villa",
				rolling_window: 5,
				selected_season: "2026-27",
				available_seasons: ["2025-26", "2026-27"],
				next_fixtures: metadataFixtures,
				gameweeks: [],
				seasons: [
					{
						season: "2025-26",
						games: 38,
						appearances: 30,
						minutes: 2500,
						points: 110,
						xg90: 0.05,
						xa90: 0.1,
						xgi90: 0.15,
						points_per_million: 24.4,
						defcon_hit_rate: 0.4,
					},
				],
				status: "a",
				chance_of_playing_next_round: null,
				news: null,
				yellow_cards: 0,
				penalties_order: null,
				corners_order: null,
				direct_freekicks_order: null,
			},
		});
		const populatedRight = makeSide({
			detail: {
				...(makeSide().detail as PlayerDetail),
				as_of_gw: 1,
				gameweeks: [
					{
						...(makeSide().detail as PlayerDetail).gameweeks[1],
						round: 1,
					},
				],
				seasons: [
					{
						season: "2026-27",
						games: 1,
						appearances: 1,
						minutes: 90,
						points: 8,
						xg90: 0.4,
						xa90: 0.2,
						xgi90: 0.6,
						points_per_million: 0.8,
						defcon_hit_rate: 0,
					},
				],
			},
		});

		const rows = buildCompareRows(metadataOnlyLeft, populatedRight, 5, 1, 15);
		const rowByLabel = (label: string) =>
			rows.find((row) => row.label === label) as CompareRow;

		expect(rowByLabel("Position").left).toBe("DEF");
		expect(rowByLabel("Team").left).toBe("Aston Villa");
		expect(rowByLabel("FDR (Next 5)").left).toBe("3.0");
		expect(rowByLabel("Upcoming Fixtures").left).toBe("2");
		expect(rowByLabel("2025-26 Appearances").left).toBe("30");

		for (const label of [
			"Window Games",
			"Window Minutes",
			"Window Points",
			"Window DefCon Hit Rate",
			"Season Games",
			"Season Minutes",
			"Season Points",
			"Season DefCon Hit Rate",
		]) {
			const row = rowByLabel(label);
			expect(row.left, label).toBe("-");
			expect(winningSide(row), label).toBeNull();
		}

		// A 404 side with no detail falls back to option metadata and dashes.
		const notFoundLeft = makeSide({
			option: {
				element: 99,
				web_name: "NewSigning",
				position: "MID",
				team_name: "Arsenal",
			},
			detail: undefined,
		});
		const notFoundRows = buildCompareRows(
			notFoundLeft,
			populatedRight,
			5,
			1,
			15,
		);
		const nfByLabel = (label: string) =>
			notFoundRows.find((row) => row.label === label) as CompareRow;

		expect(nfByLabel("Player").left).toBe("NewSigning");
		expect(nfByLabel("Position").left).toBe("MID");
		expect(nfByLabel("Team").left).toBe("Arsenal");
		expect(nfByLabel("Season Games").left).toBe("-");
		expect(nfByLabel("Season Points").left).toBe("-");
		expect(nfByLabel("Season Points").right).toBe("8");
		expect(winningSide(nfByLabel("Season Points"))).toBeNull();
	});

	test("places Expected Points and Expected Points per million in Projection above Projected xGI with GW labels and stale-cutoff protection", () => {
		const left = makeSide({
			form: makeForm({
				as_of_gw: 10,
				price: 12.5,
				expected_points: 7.5,
				expected_points_gw: 11,
				expected_points_3gw: 21.4,
				expected_points_5gw: 32.0,
			}),
		});
		const right = makeSide({
			form: makeForm({
				as_of_gw: 10,
				price: 5.0,
				expected_points: 5.0,
				expected_points_gw: 11,
				expected_points_3gw: 16.0,
				expected_points_5gw: 34.5,
			}),
		});

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const projectionRows = rows.filter((row) => row.section === "Projection");
		expect(projectionRows.map((row) => row.label)).toEqual([
			"Expected Points (GW11)",
			"Expected Points Per \u00a3m",
			"Expected Points (3 GW)",
			"Expected Points (5 GW)",
			"Projected xGI",
			"Projected Mins",
			"Est. xGI Per 90",
		]);

		const xptsRow = projectionRows[0];
		const xptsPerMRow = projectionRows[1];
		const xpts3gwRow = projectionRows[2];
		const xpts5gwRow = projectionRows[3];
		expect(xptsRow).toMatchObject({ left: "7.5", right: "5.0" });
		expect(winningSide(xptsRow)).toBe("left");
		expect(xptsPerMRow).toMatchObject({ left: "0.60", right: "1.00" });
		expect(winningSide(xptsPerMRow)).toBe("right");
		expect(xpts3gwRow).toMatchObject({ left: "21.4", right: "16.0" });
		expect(xpts3gwRow.tooltip).toMatch(/next 3 gameweeks/i);
		expect(winningSide(xpts3gwRow)).toBe("left");
		expect(xpts5gwRow).toMatchObject({ left: "32.0", right: "34.5" });
		expect(xpts5gwRow.tooltip).toMatch(/next 5 gameweeks/i);
		expect(winningSide(xpts5gwRow)).toBe("right");

		// Single-sided GW still labels GW11 and avoids picking a winner against "-".
		const oneSided = buildCompareRows(left, makeSide(), 5, 10, 10).filter(
			(row) => row.section === "Projection",
		);
		expect(oneSided[0]).toMatchObject({
			label: "Expected Points (GW11)",
			left: "7.5",
			right: "-",
		});
		expect(winningSide(oneSided[0])).toBeNull();
		expect(oneSided[1]).toMatchObject({
			label: "Expected Points Per \u00a3m",
			left: "0.60",
			right: "-",
		});
		expect(winningSide(oneSided[1])).toBeNull();
		expect(oneSided[2]).toMatchObject({
			label: "Expected Points (3 GW)",
			left: "21.4",
			right: "-",
		});
		expect(winningSide(oneSided[2])).toBeNull();
		expect(oneSided[3]).toMatchObject({
			label: "Expected Points (5 GW)",
			left: "32.0",
			right: "-",
		});
		expect(winningSide(oneSided[3])).toBeNull();

		// Mismatched expected_points_gw falls back to plain "Expected Points"
		// while still preserving 3-GW and 5-GW expected points, winners, and tooltips.
		const mismatchedRight = makeSide({
			form: makeForm({
				as_of_gw: 10,
				price: 5.0,
				expected_points: 5.0,
				expected_points_gw: 12,
				expected_points_3gw: 18.2,
				expected_points_5gw: 35.1,
			}),
		});
		const mismatchedRows = buildCompareRows(
			left,
			mismatchedRight,
			5,
			10,
			10,
		).filter((row) => row.section === "Projection");
		expect(mismatchedRows[0].label).toBe("Expected Points");
		expect(mismatchedRows[2]).toMatchObject({
			label: "Expected Points (3 GW)",
			left: "21.4",
			right: "18.2",
		});
		expect(mismatchedRows[2].tooltip).toMatch(/next 3 gameweeks/i);
		expect(winningSide(mismatchedRows[2])).toBe("left");
		expect(mismatchedRows[3]).toMatchObject({
			label: "Expected Points (5 GW)",
			left: "32.0",
			right: "35.1",
		});
		expect(mismatchedRows[3].tooltip).toMatch(/next 5 gameweeks/i);
		expect(winningSide(mismatchedRows[3])).toBe("right");

		// Stale form (as_of_gw !== comparisonGw) never leaks expected_points or GW.
		const staleRows = buildCompareRows(left, right, 5, 5, 10).filter(
			(row) => row.section === "Projection",
		);
		expect(staleRows[0]).toMatchObject({
			label: "Expected Points",
			left: "-",
			right: "-",
		});
		expect(staleRows[1]).toMatchObject({
			label: "Expected Points Per \u00a3m",
			left: "-",
			right: "-",
		});
		expect(staleRows[2]).toMatchObject({
			label: "Expected Points (3 GW)",
			left: "-",
			right: "-",
		});
		expect(winningSide(staleRows[2])).toBeNull();
		expect(staleRows[3]).toMatchObject({
			label: "Expected Points (5 GW)",
			left: "-",
			right: "-",
		});
		expect(winningSide(staleRows[3])).toBeNull();

		// Zero price yields "-" for Expected Points per million while keeping Expected Points.
		const zeroPriceLeft = makeSide({
			form: makeForm({
				as_of_gw: 10,
				price: 0,
				expected_points: 4.2,
				expected_points_gw: 11,
			}),
		});
		const zeroPriceRows = buildCompareRows(
			zeroPriceLeft,
			right,
			5,
			10,
			10,
		).filter((row) => row.section === "Projection");
		expect(zeroPriceRows[0]).toMatchObject({ left: "4.2", right: "5.0" });
		expect(zeroPriceRows[1]).toMatchObject({ left: "-", right: "1.00" });
		expect(winningSide(zeroPriceRows[1])).toBeNull();
	});

	test("populates leftTitle and rightTitle with formatted xPts breakdowns gated on comparisonGw", () => {
		const left = makeSide({
			form: makeForm({
				as_of_gw: 10,
				expected_points: 6.7,
				expected_points_gw: 11,
				expected_points_breakdown: {
					appearance: 1.9,
					goals: 2.4,
					assists: 1.1,
					clean_sheet: 0.4,
					conceded: -0.3,
					defcon: 0.5,
					bonus: 0.7,
					saves: 0,
				},
			}),
		});
		const right = makeSide({
			form: makeForm({
				as_of_gw: 10,
				expected_points: 0,
				expected_points_gw: 11,
				expected_points_breakdown: {
					appearance: 0,
					goals: 0,
					assists: 0,
					clean_sheet: 0,
					conceded: 0,
					defcon: 0,
					bonus: 0,
					saves: 0,
				},
			}),
		});

		const rows = buildCompareRows(left, right, 5, 10, 10);
		const xptsRow = rows.find(
			(row) =>
				row.section === "Projection" && row.label === "Expected Points (GW11)",
		);
		expect(xptsRow?.leftTitle).toBe(
			"xPts breakdown: App 1.9, Goals 2.4, Assists 1.1, CS 0.4, Conceded -0.3, DefCon 0.5, Bonus 0.7",
		);
		expect(xptsRow?.rightTitle).toBe(
			"xPts breakdown: 0.0 (no projected returns)",
		);

		// Stale comparisonGw must not leak breakdown tooltips.
		const staleRows = buildCompareRows(left, right, 5, 9, 10);
		const staleXptsRow = staleRows.find(
			(row) => row.section === "Projection" && row.label === "Expected Points",
		);
		expect(staleXptsRow?.leftTitle).toBeUndefined();
		expect(staleXptsRow?.rightTitle).toBeUndefined();
	});
});
