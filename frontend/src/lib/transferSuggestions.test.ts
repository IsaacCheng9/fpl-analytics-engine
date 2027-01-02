// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { CurrentPlayerContext, FormPlayer, FplTeamPick } from "../api";
import type { SquadInsightRow } from "./squadInsights";
import { compareTransferScenarios, resolveTransfers } from "./transferPlanner";
import { suggestTransfers } from "./transferSuggestions";

const NEXT_GW = 18;

const POSITIONS = [
	...Array(2).fill("GK"),
	...Array(5).fill("DEF"),
	...Array(5).fill("MID"),
	...Array(3).fill("FWD"),
] as const;

type RowOptions = {
	webName?: string;
	position?: string;
	team?: string;
	price?: number | null;
	sell?: number | null;
	points?: number | null;
	points3gw?: number | null;
	points5gw?: number | null;
	xgi?: number | null;
	projectedMinutes?: number;
	status?: string;
	chance?: number | null;
	scheduledGws?: number[];
	nextGw?: number;
};

function makeRow(element: number, options: RowOptions = {}): SquadInsightRow {
	const {
		webName = `Player ${element}`,
		position = "MID",
		team = `Club ${element}`,
		price = 7.0,
		sell = null,
		points = 3.0,
		points3gw,
		points5gw,
		xgi = 0.3,
		projectedMinutes,
		status = "a",
		chance = null,
		scheduledGws,
		nextGw = NEXT_GW,
	} = options;
	const identity = {
		element,
		web_name: webName,
		position,
		team_name: team,
	};
	return {
		pick: {
			...identity,
			squad_position: element,
			multiplier: 1,
			is_captain: false,
			is_vice_captain: false,
			is_starting: element <= 11,
			selling_price: sell,
		} as FplTeamPick,
		current: {
			...identity,
			price,
			status,
			chance_of_playing_next_round: chance,
			next_fixture_gw: nextGw,
			scheduled_fixture_gws: scheduledGws ?? [nextGw],
		} as CurrentPlayerContext,
		form: {
			...identity,
			price: price ?? 0,
			status,
			chance_of_playing_next_round: chance,
			projected_xgi: xgi,
			...(projectedMinutes !== undefined
				? { projected_minutes: projectedMinutes }
				: {}),
			expected_points: points,
			expected_points_gw: points === null ? null : nextGw,
			...(points3gw !== undefined ? { expected_points_3gw: points3gw } : {}),
			...(points5gw !== undefined ? { expected_points_5gw: points5gw } : {}),
		} as FormPlayer,
	};
}

function makeSquad(
	overrides: Record<number, RowOptions> = {},
	defaults: RowOptions = {},
): SquadInsightRow[] {
	return POSITIONS.map((position, index) => {
		const element = index + 1;
		return makeRow(element, {
			position,
			...defaults,
			...overrides[element],
		});
	});
}

function toMarket(
	squadRows: readonly SquadInsightRow[],
	extras: readonly SquadInsightRow[],
) {
	const all = [...squadRows, ...extras];
	return {
		squadRows,
		currentPlayers: all.flatMap((row) => (row.current ? [row.current] : [])),
		formPlayers: all.flatMap((row) => (row.form ? [row.form] : [])),
	};
}

describe("suggestTransfers", () => {
	test("ranks 1-transfer moves by net xPts matching compareTransferScenarios", () => {
		const squadRows = makeSquad({
			8: { webName: "WeakMid", price: 7.5, sell: 7.5, points: 2.0 },
			13: { webName: "Haaland", price: 14.0, sell: 14.0, points: 7.4 },
		});
		const extras = [
			makeRow(20, {
				webName: "StarMid",
				position: "MID",
				team: "Leeds",
				price: 8.0,
				points: 8.0,
			}),
			makeRow(21, {
				webName: "SolidMid",
				position: "MID",
				team: "Fulham",
				price: 7.5,
				points: 6.0,
			}),
			makeRow(22, {
				webName: "GoodFwd",
				position: "FWD",
				team: "Wolves",
				price: 7.5,
				points: 6.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		const suggestions = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});

		expect(suggestions.length).toBeGreaterThanOrEqual(2);
		const top = suggestions[0];
		expect(top.legs).toEqual([
			{
				outElement: 8,
				outName: "WeakMid",
				inElement: 20,
				inName: "StarMid",
				position: "MID",
				sellPrice: 7.5,
				buyPrice: 8.0,
			},
		]);
		expect(top.drafts).toEqual([{ outElement: 8, inElement: 20 }]);
		expect(top.hitCost).toBe(0);
		expect(top.bankAfter).toBe(0);
		expect(top.estimatedBudget).toBe(false);

		// Confirm zero divergence with compareTransferScenarios.
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);
		const comparison = compareTransferScenarios({
			squadRows,
			transfers: resolveTransfers(
				top.drafts,
				squadRows,
				currentByElement,
				formByElement,
			),
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});
		expect(top.grossDelta).toBeCloseTo(comparison.planned?.grossDelta ?? 0, 9);
		expect(top.netDelta).toBeCloseTo(comparison.planned?.netDelta ?? 0, 9);
		expect(top.bankAfter).toBe(comparison.planned?.bank);
	});

	test("ranks 2-transfer pairs, deduplicates symmetric moves, and supports downgrade-to-upgrade pairs", () => {
		const squadRows = makeSquad({
			8: { webName: "PriceyMid", price: 10.0, sell: 10.0, points: 3.0 },
			13: { webName: "CheapFwd", price: 5.5, sell: 5.5, points: 2.0 },
			14: { price: 5.5, sell: 5.5, points: 4.0 },
			15: { price: 5.5, sell: 5.5, points: 4.0 },
		});
		const extras = [
			makeRow(20, {
				webName: "EnablerMid",
				position: "MID",
				team: "Fulham",
				price: 5.0,
				points: 4.5,
			}),
			makeRow(21, {
				webName: "SuperFwd",
				position: "FWD",
				team: "Leeds",
				price: 10.5,
				points: 9.5,
			}),
			makeRow(22, {
				webName: "MidTwo",
				position: "MID",
				team: "Wolves",
				price: 7.0,
				points: 5.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		const suggestions = suggestTransfers({
			...market,
			bank: 0.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});

		expect(suggestions.length).toBeGreaterThan(0);
		// Selling PriceyMid (10.0 -> 5.0 EnablerMid) funds CheapFwd (5.5 -> 10.5 SuperFwd).
		expect(
			suggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[8, 20],
			[13, 21],
		]);
		expect(suggestions[0].bankAfter).toBe(0);
		expect(suggestions[0].hitCost).toBe(0);

		// Check symmetric deduplication when two same-position outgoing players swap for two incoming.
		const samePosSquad = makeSquad({
			8: { price: 7.0, sell: 7.0, points: 2.0 },
			9: { price: 7.0, sell: 7.0, points: 2.0 },
		});
		const samePosExtras = [
			makeRow(30, {
				webName: "MidA",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 6.0,
			}),
			makeRow(31, {
				webName: "MidB",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 5.5,
			}),
		];
		const samePosSuggestions = suggestTransfers({
			...toMarket(samePosSquad, samePosExtras),
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
			limit: 10,
		});
		const squadKeys = samePosSuggestions.map((item) => {
			const outs = item.legs
				.map((leg) => leg.outElement)
				.sort((a, b) => a - b)
				.join(",");
			const ins = item.legs
				.map((leg) => leg.inElement)
				.sort((a, b) => a - b)
				.join(",");
			return `${outs}->${ins}`;
		});
		expect(new Set(squadKeys).size).toBe(squadKeys.length);
		for (const item of samePosSuggestions) {
			expect(item.legs[0].outElement).not.toBe(item.legs[1].outElement);
			expect(item.legs[0].inElement).not.toBe(item.legs[1].inElement);
		}
	});

	test("enforces exact vs estimated selling prices and sellingPriceOverrides", () => {
		const squadRows = makeSquad({
			8: { webName: "Mid8", price: 8.0, sell: null, points: 2.0 },
		});
		const extras = [
			makeRow(20, {
				webName: "Target85",
				position: "MID",
				team: "Leeds",
				price: 8.5,
				points: 8.0,
			}),
			makeRow(21, {
				webName: "Target78",
				position: "MID",
				team: "Fulham",
				price: 7.8,
				points: 6.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		// Without exact selling_price or override, Mid8's sell price is estimated at 8.0 -> 8.5 affordable.
		const estimated = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});
		expect(estimated[0].legs[0].inElement).toBe(20);
		expect(estimated[0].estimatedBudget).toBe(true);
		expect(estimated[0].bankAfter).toBe(0);

		// With an explicit sellingPriceOverride of 7.4 for element 8, Target85 (8.5) is unaffordable.
		const overridden = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			sellingPriceOverrides: { 8: 7.4 },
		});
		expect(overridden[0].legs[0].outElement).toBe(8);
		expect(overridden[0].legs[0].inElement).toBe(21);
		expect(overridden[0].legs[0].sellPrice).toBe(7.4);
		expect(overridden[0].bankAfter).toBe(0.1);
		expect(overridden[0].estimatedBudget).toBe(false);
		expect(overridden[0].drafts).toEqual([
			{ outElement: 8, inElement: 21, sellingPriceOverride: 7.4 },
		]);
	});

	test("enforces the 3-per-club limit while allowing same-club swaps", () => {
		const squadRows = makeSquad({
			3: { team: "Arsenal", price: 6.0, sell: 6.0, points: 3.0 },
			8: { team: "Arsenal", price: 7.0, sell: 7.0, points: 2.0 },
			13: { team: "Arsenal", price: 8.0, sell: 8.0, points: 4.0 },
			9: { team: "Chelsea", price: 7.0, sell: 7.0, points: 1.0 },
		});
		const extras = [
			makeRow(20, {
				webName: "ArsenalStar",
				position: "MID",
				team: "Arsenal",
				price: 7.0,
				points: 8.0,
			}),
		];
		const market = toMarket(squadRows, extras);

		const suggestions = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});

		// Cannot sell Chelsea MID (element 9) for ArsenalStar (would make 4 Arsenal players),
		// so only selling Arsenal MID (element 8) for ArsenalStar is legal.
		expect(suggestions).toHaveLength(1);
		expect(suggestions[0].legs[0].outElement).toBe(8);
		expect(suggestions[0].legs[0].inElement).toBe(20);
	});

	test("deducts -4 hits for 2 transfers on 1 FT and waives hits on Wildcard and Free Hit", () => {
		const squadRows = makeSquad({
			8: { price: 7.0, sell: 7.0, points: 3.0 },
			13: { price: 7.0, sell: 7.0, points: 3.0 },
			14: { price: 7.0, sell: 7.0, points: 6.0 },
		});
		const extras = [
			makeRow(20, {
				webName: "MidPlus",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 4.5,
			}),
			makeRow(21, {
				webName: "FwdPlus",
				position: "FWD",
				team: "Fulham",
				price: 7.0,
				points: 4.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		// Combined gross gain is +3.0 (+1.5 each, captain remains element 14 at 6.0).
		// With 1 FT and no chip, net is +3.0 - 4 = -1.0 -> filtered out.
		const noChip = suggestTransfers({
			...market,
			bank: 0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "none",
			transferCount: 2,
		});
		expect(noChip).toEqual([]);

		// On Wildcard, hit is waived -> net +3.0, hitCost 0.
		const wildcard = suggestTransfers({
			...market,
			bank: 0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "wildcard",
			transferCount: 2,
		});
		expect(wildcard.length).toBeGreaterThan(0);
		expect(wildcard[0].hitCost).toBe(0);
		expect(wildcard[0].netDelta).toBeCloseTo(3.0, 9);

		// On Free Hit, hit is also waived -> net +3.0, hitCost 0.
		const freeHit = suggestTransfers({
			...market,
			bank: 0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "freehit",
			transferCount: 2,
		});
		expect(freeHit.length).toBeGreaterThan(0);
		expect(freeHit[0].hitCost).toBe(0);
		expect(freeHit[0].netDelta).toBeCloseTo(3.0, 9);
	});

	test("does not suggest point-losing moves under Bench Boost or Triple Captain", () => {
		const squadRows = makeSquad({}, { price: 7.0, sell: 7.0, points: 5.0 });
		const extras = [
			makeRow(20, {
				webName: "WorseMid",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 3.0,
			}),
		];
		const market = toMarket(squadRows, extras);

		expect(
			suggestTransfers({
				...market,
				bank: 2.0,
				freeTransfers: 1,
				nextGw: NEXT_GW,
				chip: "bboost",
			}),
		).toEqual([]);

		expect(
			suggestTransfers({
				...market,
				bank: 2.0,
				freeTransfers: 1,
				nextGw: NEXT_GW,
				chip: "3xc",
			}),
		).toEqual([]);
	});

	test("excludes unavailable incoming players, zero-chance players, and players missing a price", () => {
		const squadRows = makeSquad({
			8: { price: 7.0, sell: 7.0, points: 2.0 },
		});
		const extras = [
			makeRow(20, {
				webName: "Injured",
				position: "MID",
				price: 7.0,
				points: 9.0,
				status: "i",
			}),
			makeRow(21, {
				webName: "Suspended",
				position: "MID",
				price: 7.0,
				points: 9.0,
				status: "s",
			}),
			makeRow(22, {
				webName: "ZeroChance",
				position: "MID",
				price: 7.0,
				points: 9.0,
				status: "d",
				chance: 0,
			}),
			makeRow(23, {
				webName: "NoPrice",
				position: "MID",
				price: null,
				points: 9.0,
				status: "a",
			}),
			makeRow(24, {
				webName: "FitTarget",
				position: "MID",
				price: 7.0,
				points: 6.0,
				status: "a",
			}),
		];

		const suggestions = suggestTransfers({
			...toMarket(squadRows, extras),
			bank: 2.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});

		expect(suggestions.every((item) => item.legs[0].inElement === 24)).toBe(
			true,
		);
		expect(suggestions[0].legs[0].outElement).toBe(8);
	});

	test("re-ranks suggestions over 3-GW and 5-GW horizons and reverts Free Hit to 1 GW", () => {
		const squadRows = makeSquad(
			{},
			{ price: 7.0, sell: 7.0, points: 3, points3gw: 9, points5gw: 15 },
		);
		const extras = [
			makeRow(20, {
				webName: "SprintStar",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 8,
				points3gw: 14,
				points5gw: 20,
			}),
			makeRow(21, {
				webName: "FixtureRunner",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 4,
				points3gw: 21,
				points5gw: 35,
			}),
		];
		const market = toMarket(squadRows, extras);

		const oneGw = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			horizon: 1,
		});
		expect(oneGw[0].legs[0].inElement).toBe(20);
		expect(oneGw[0].effectiveHorizon).toBe(1);

		const threeGw = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			horizon: 3,
		});
		expect(threeGw[0].legs[0].inElement).toBe(21);
		expect(threeGw[0].effectiveHorizon).toBe(3);

		const fiveGw = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			horizon: 5,
		});
		expect(fiveGw[0].legs[0].inElement).toBe(21);
		expect(fiveGw[0].effectiveHorizon).toBe(5);

		// Free Hit forces effectiveHorizon back to 1 GW so SprintStar wins again.
		const freeHitThreeGw = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "freehit",
			horizon: 3,
		});
		expect(freeHitThreeGw[0].legs[0].inElement).toBe(20);
		expect(freeHitThreeGw[0].effectiveHorizon).toBe(1);
	});

	test("breaks ties deterministically by netDelta, grossDelta, bank, outElement, inElement", () => {
		const squadRows = makeSquad(
			{
				8: { price: 7.0, sell: 7.0, points: 3.0 },
				9: { price: 7.0, sell: 7.0, points: 3.0 },
			},
			{ price: 7.0, sell: 7.0, points: 3.0 },
		);
		const extras = [
			makeRow(22, {
				webName: "MidPricey",
				position: "MID",
				team: "Leeds",
				price: 7.5,
				points: 7.0,
			}),
			makeRow(21, {
				webName: "MidCheapB",
				position: "MID",
				team: "Fulham",
				price: 6.5,
				points: 7.0,
			}),
			makeRow(20, {
				webName: "MidCheapA",
				position: "MID",
				team: "Wolves",
				price: 6.5,
				points: 7.0,
			}),
		];
		const market = toMarket(squadRows, extras);

		const suggestions = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			limit: 5,
		});

		// Same netDelta and grossDelta: higher remaining bank (1.5 vs 0.5) comes first,
		// then lower outElement (8 before 9), then lower inElement (20 before 21).
		expect(
			suggestions.slice(0, 4).map((item) => ({
				out: item.legs[0].outElement,
				in: item.legs[0].inElement,
				bank: item.bankAfter,
			})),
		).toEqual([
			{ out: 8, in: 20, bank: 1.5 },
			{ out: 8, in: 21, bank: 1.5 },
			{ out: 9, in: 20, bank: 1.5 },
			{ out: 9, in: 21, bank: 1.5 },
		]);
	});

	test("returns empty for empty squad, post-season, or when no move improves net xPts", () => {
		const squadRows = makeSquad({}, { price: 7.0, sell: 7.0, points: 6.0 });
		const extras = [
			makeRow(20, {
				webName: "NoiseMove",
				position: "MID",
				price: 7.0,
				points: 6.02,
			}),
		];
		const market = toMarket(squadRows, extras);

		// Tiny +0.02 gain (noise) is ignored.
		expect(
			suggestTransfers({
				...market,
				bank: 2.0,
				freeTransfers: 1,
				nextGw: NEXT_GW,
			}),
		).toEqual([]);

		// Empty squad returns [].
		expect(
			suggestTransfers({
				squadRows: [],
				currentPlayers: market.currentPlayers,
				formPlayers: market.formPlayers,
				bank: 2.0,
				freeTransfers: 1,
				nextGw: NEXT_GW,
			}),
		).toEqual([]);

		// Post-season (GW 39) returns [].
		expect(
			suggestTransfers({
				...market,
				bank: 2.0,
				freeTransfers: 1,
				nextGw: 39,
			}),
		).toEqual([]);
	});

	test("handles large player pools cleanly within performance bounds for 1 and 2 transfers", () => {
		const squadRows = makeSquad({}, { price: 7.0, sell: 7.0, points: 3.0 });
		const extras: SquadInsightRow[] = [];
		const poolPositions = ["GK", "DEF", "MID", "FWD"] as const;
		for (let i = 0; i < 400; i += 1) {
			const pos = poolPositions[i % poolPositions.length];
			extras.push(
				makeRow(100 + i, {
					webName: `Pool${i}`,
					position: pos,
					team: `Team ${i % 20}`,
					price: 4.5 + (i % 10) * 0.5,
					points: 3.5 + (i % 15) * 0.3,
				}),
			);
		}
		const market = toMarket(squadRows, extras);

		const oneTransfer = suggestTransfers({
			...market,
			bank: 2.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			transferCount: 1,
		});
		const twoTransfers = suggestTransfers({
			...market,
			bank: 2.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});

		expect(oneTransfer).toHaveLength(5);
		expect(twoTransfers).toHaveLength(5);
		expect(twoTransfers[0].netDelta).toBeGreaterThan(oneTransfer[0].netDelta);
	});

	test("finds 2-transfer downgrade-to-upgrade from an expensive starter on a realistic 15-player squad", () => {
		const squadRows = makeSquad({
			1: { webName: "Raya", price: 5.5, sell: 5.5, points: 4.0 },
			2: { webName: "Ward", price: 4.0, sell: 4.0, points: 0.5 },
			3: { webName: "Gabriel", price: 6.0, sell: 6.0, points: 4.4 },
			4: { webName: "Gvardiol", price: 6.0, sell: 6.0, points: 4.2 },
			5: { webName: "Robinson", price: 4.8, sell: 4.8, points: 4.0 },
			6: { webName: "THB", price: 4.0, sell: 4.0, points: 1.5 },
			7: { webName: "Faes", price: 4.0, sell: 4.0, points: 1.5 },
			8: { webName: "Salah", price: 13.0, sell: 13.0, points: 8.0 },
			9: { webName: "Palmer", price: 10.5, sell: 10.5, points: 6.8 },
			10: { webName: "Saka", price: 10.0, sell: 10.0, points: 5.2 },
			11: { webName: "Rogers", price: 5.5, sell: 5.5, points: 3.8 },
			12: { webName: "Winks", price: 4.5, sell: 4.5, points: 1.8 },
			13: { webName: "Watkins", price: 9.0, sell: 9.0, points: 6.5 },
			14: { webName: "Solanke", price: 7.5, sell: 7.5, points: 6.0 },
			15: { webName: "Joao Pedro", price: 5.5, sell: 5.5, points: 2.2 },
		});
		// Include 10 mid-priced MIDs above the 4.5m enabler so the enabler pass
		// is exercised alongside the full 15-player outgoing pool.
		const fillerMids = Array.from({ length: 10 }, (_, index) =>
			makeRow(30 + index, {
				webName: `MidFiller${index}`,
				position: "MID",
				team: `MarketClub ${index}`,
				price: 6.5 + (index % 3) * 0.5,
				points: 3.8 + index * 0.05,
			}),
		);
		const extras = [
			...fillerMids,
			makeRow(50, {
				webName: "EnablerMid",
				position: "MID",
				team: "Ipswich",
				price: 4.5,
				points: 2.0,
			}),
			makeRow(51, {
				webName: "Haaland",
				position: "FWD",
				team: "Man City",
				price: 15.0,
				points: 10.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		const suggestions = suggestTransfers({
			...market,
			bank: 4.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});

		expect(suggestions.length).toBeGreaterThan(0);
		expect(
			suggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[10, 50],
			[15, 51],
		]);
		expect(suggestions[0].bankAfter).toBe(0);
		expect(suggestions[0].hitCost).toBe(0);

		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);
		const comparison = compareTransferScenarios({
			squadRows,
			transfers: resolveTransfers(
				suggestions[0].drafts,
				squadRows,
				currentByElement,
				formByElement,
			),
			bank: 4.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
		});
		expect(suggestions[0].netDelta).toBeCloseTo(
			comparison.planned?.netDelta ?? 0,
			9,
		);
	});

	test("enforces 2-transfer club limits before slicing, blocks +2 breaches, and allows cross-position club-slot swaps", () => {
		// (a) Maxed-out club occupying top 10 MID slots still yields legal rank #11 target.
		const maxedSquad = makeSquad(
			{
				1: { team: "Arsenal", price: 5.5, sell: 5.5, points: 8.0 },
				3: { team: "Arsenal", price: 6.0, sell: 6.0, points: 8.0 },
				14: { team: "Arsenal", price: 8.0, sell: 8.0, points: 8.0 },
				4: { team: "Brighton", price: 6.0, sell: 6.0, points: 2.0 },
				8: { team: "Chelsea", price: 7.0, sell: 7.0, points: 2.0 },
			},
			{ price: 6.0, sell: 6.0, points: 4.0 },
		);
		const blockedArsenalMids = Array.from({ length: 10 }, (_, index) =>
			makeRow(30 + index, {
				webName: `ArsenalMid${index}`,
				position: "MID",
				team: "Arsenal",
				price: 7.0,
				points: 9.0 - index * 0.1,
			}),
		);
		const maxedExtras = [
			...blockedArsenalMids,
			makeRow(40, {
				webName: "LegalRank11Mid",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 7.0,
			}),
			makeRow(41, {
				webName: "LegalDefUpgrade",
				position: "DEF",
				team: "Wolves",
				price: 6.0,
				points: 6.0,
			}),
		];
		const maxedSuggestions = suggestTransfers({
			...toMarket(maxedSquad, maxedExtras),
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});
		expect(maxedSuggestions.length).toBeGreaterThan(0);
		expect(
			maxedSuggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[4, 41],
			[8, 40],
		]);

		// (b) Block a 4th player from the same club when both legs buy from that club.
		const twoClubSquad = makeSquad(
			{
				3: { team: "Liverpool", price: 6.0, sell: 6.0, points: 4.5 },
				4: { team: "Liverpool", price: 6.0, sell: 6.0, points: 4.5 },
				8: { team: "Chelsea", price: 7.0, sell: 7.0, points: 2.0 },
				13: { team: "Brentford", price: 7.0, sell: 7.0, points: 2.0 },
			},
			{ price: 7.0, sell: 7.0, points: 4.5 },
		);
		const twoClubExtras = [
			makeRow(50, {
				webName: "LiverpoolMid",
				position: "MID",
				team: "Liverpool",
				price: 7.0,
				points: 8.5,
			}),
			makeRow(51, {
				webName: "LiverpoolFwd",
				position: "FWD",
				team: "Liverpool",
				price: 7.0,
				points: 8.6,
			}),
			makeRow(52, {
				webName: "FulhamMid",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 7.0,
			}),
			makeRow(53, {
				webName: "WolvesFwd",
				position: "FWD",
				team: "Wolves",
				price: 7.0,
				points: 6.5,
			}),
		];
		const twoClubSuggestions = suggestTransfers({
			...toMarket(twoClubSquad, twoClubExtras),
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
			limit: 10,
		});
		expect(twoClubSuggestions.length).toBeGreaterThan(0);
		for (const item of twoClubSuggestions) {
			const incomingIds = item.legs.map((leg) => leg.inElement);
			expect(incomingIds.includes(50) && incomingIds.includes(51)).toBe(false);
		}
		expect(
			twoClubSuggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[8, 52],
			[13, 51],
		]);

		// (c) Allow a cross-position club-slot swap: selling Arsenal DEF frees a
		// slot so the other leg can bring in an Arsenal MID.
		const swapSquad = makeSquad({
			3: { team: "Arsenal", price: 6.0, sell: 6.0, points: 2.0 },
			4: { team: "Arsenal", price: 6.0, sell: 6.0, points: 4.5 },
			14: { team: "Arsenal", price: 8.0, sell: 8.0, points: 4.5 },
			8: { team: "Chelsea", price: 7.0, sell: 7.0, points: 2.0 },
		});
		const swapExtras = [
			makeRow(60, {
				webName: "ArsenalStarMid",
				position: "MID",
				team: "Arsenal",
				price: 7.0,
				points: 9.5,
			}),
			makeRow(61, {
				webName: "WolvesDef",
				position: "DEF",
				team: "Wolves",
				price: 6.0,
				points: 5.0,
			}),
		];
		const swapSuggestions = suggestTransfers({
			...toMarket(swapSquad, swapExtras),
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});
		expect(swapSuggestions.length).toBeGreaterThan(0);
		expect(
			swapSuggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[3, 61],
			[8, 60],
		]);
	});

	test("supports xGI fallback, filters hit-incurring 2-transfer moves on 1 FT, and enforces MIN_XGI_NET_GAIN", () => {
		const squadRows = makeSquad(
			{
				8: { price: 7.0, sell: 7.0, points: null, xgi: 0.2 },
				13: { price: 7.0, sell: 7.0, points: null, xgi: 0.2 },
				14: { price: 7.0, sell: 7.0, points: null, xgi: 0.5 },
			},
			{ price: 7.0, sell: 7.0, points: null, xgi: 0.3 },
		);
		const extras = [
			makeRow(20, {
				webName: "XgiMid",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: null,
				xgi: 0.9,
			}),
			makeRow(21, {
				webName: "XgiFwd",
				position: "FWD",
				team: "Fulham",
				price: 7.0,
				points: null,
				xgi: 0.8,
			}),
		];
		const market = toMarket(squadRows, extras);

		const oneTransfer = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			transferCount: 1,
		});
		expect(oneTransfer.length).toBeGreaterThan(0);
		expect(oneTransfer[0].metric).toBe("xgi");
		expect(oneTransfer[0].effectiveHorizon).toBe(1);
		expect(oneTransfer[0].hitCost).toBe(0);
		expect(oneTransfer[0].legs[0].inElement).toBe(20);

		// With 1 FT on xGI, a 2-transfer move incurs a points hit (netDelta === null)
		// and must be filtered out.
		const twoTransfersOneFt = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			transferCount: 2,
		});
		expect(twoTransfersOneFt).toEqual([]);

		// With 2 FT on xGI, hitCost is 0 so the 2-transfer pair is returned.
		const twoTransfersTwoFt = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
		});
		expect(twoTransfersTwoFt.length).toBeGreaterThan(0);
		expect(twoTransfersTwoFt[0].metric).toBe("xgi");
		expect(twoTransfersTwoFt[0].hitCost).toBe(0);
		expect(
			twoTransfersTwoFt[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[8, 20],
			[13, 21],
		]);

		// Enforce MIN_XGI_NET_GAIN (0.005): +0.003 is filtered out, +0.01 is kept.
		const thresholdSquad = makeSquad(
			{ 14: { price: 7.0, sell: 7.0, points: null, xgi: 0.6 } },
			{ price: 7.0, sell: 7.0, points: null, xgi: 0.3 },
		);
		const noiseExtra = [
			makeRow(30, {
				webName: "NoiseXgi",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: null,
				xgi: 0.303,
			}),
		];
		expect(
			suggestTransfers({
				...toMarket(thresholdSquad, noiseExtra),
				bank: 1.0,
				freeTransfers: 1,
				nextGw: NEXT_GW,
			}),
		).toEqual([]);

		const validExtra = [
			makeRow(31, {
				webName: "ValidXgi",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: null,
				xgi: 0.31,
			}),
		];
		const aboveThreshold = suggestTransfers({
			...toMarket(thresholdSquad, validExtra),
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
		});
		expect(aboveThreshold.length).toBeGreaterThan(0);
		expect(aboveThreshold[0].legs[0].inElement).toBe(31);
		expect(aboveThreshold[0].netDelta).toBeCloseTo(0.01, 9);
	});

	test("prioritises unavailable, blanking, and doubtful outgoing players ahead of fit teammates", () => {
		// All squad players have identical sell price (7.0) and baseline XI total
		// (11 x 3.0 + 3.0 cap = 36.0) because elements 10 (blanking) and 11 (injured)
		// sit on the bench behind fit 3.0 players. Replacing any MID with Star (8.0)
		// gives the exact same +10.0 netDelta and bankAfter, so availability breaks ties.
		const squadRows = makeSquad(
			{
				8: { webName: "FitMid", status: "a", points: 3.0 },
				9: { webName: "DoubtMid", status: "d", chance: 50, points: 3.0 },
				10: {
					webName: "BlankMid",
					status: "a",
					points: 3.0,
					scheduledGws: [NEXT_GW + 1],
				},
				11: { webName: "InjuredMid", status: "i", points: 3.0 },
				12: { webName: "FitMidTwo", status: "a", points: 3.0 },
			},
			{ price: 7.0, sell: 7.0, points: 3.0 },
		);
		const extras = [
			makeRow(20, {
				webName: "StarMid",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 8.0,
			}),
			makeRow(21, {
				webName: "StarMidTwo",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 7.5,
			}),
		];
		const market = toMarket(squadRows, extras);

		const oneTransfer = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			limit: 5,
		});
		// Unavailable (BlankMid #10, InjuredMid #11) -> Doubtful (#9) -> Fit (#8, #12).
		expect(
			oneTransfer
				.filter((item) => item.legs[0].inElement === 20)
				.map((item) => item.legs[0].outElement),
		).toEqual([10, 11, 9, 8, 12]);

		const twoTransfers = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
			limit: 5,
		});
		expect(twoTransfers.length).toBeGreaterThan(0);
		expect(twoTransfers[0].legs.map((leg) => leg.outElement)).toEqual([10, 11]);
	});

	test("surfaces positive-gain Bench Boost and Triple Captain moves on 1-GW and multi-GW horizons", () => {
		// Bench Boost: all 11 starters project 6.0 (18.0 over 3 GW), while bench
		// FWD #15 projects 1.0 (3.0 over 3 GW). Upgrading #15 to a 4.0 (10.0 over 3 GW)
		// FWD gives 0 gain under No Chip because they stay on the bench, but adds
		// +3.0 incremental net gain on both 1-GW and 3-GW Bench Boost.
		const bbSquad = makeSquad(
			{
				2: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				6: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				7: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				15: { price: 6.0, sell: 6.0, points: 1.0, points3gw: 3.0 },
			},
			{ price: 7.0, sell: 7.0, points: 6.0, points3gw: 18.0 },
		);
		const bbExtras = [
			makeRow(20, {
				webName: "BenchBoostFwd",
				position: "FWD",
				team: "Leeds",
				price: 6.0,
				points: 4.0,
				points3gw: 10.0,
			}),
		];
		const bbMarket = toMarket(bbSquad, bbExtras);

		expect(
			suggestTransfers({
				...bbMarket,
				bank: 0.5,
				freeTransfers: 1,
				nextGw: NEXT_GW,
				chip: "none",
				horizon: 1,
			}),
		).toEqual([]);

		const bbOneGw = suggestTransfers({
			...bbMarket,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 1,
		});
		expect(bbOneGw).toHaveLength(1);
		expect(bbOneGw[0].legs[0]).toMatchObject({ outElement: 15, inElement: 20 });
		expect(bbOneGw[0].effectiveHorizon).toBe(1);
		// Baseline BB adds 4 x 1.0 = +4.0; planned BB adds +3.0 more -> +7.0 total vs Roll.
		expect(bbOneGw[0].netDelta).toBeCloseTo(7.0, 9);

		const bbThreeGw = suggestTransfers({
			...bbMarket,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 3,
		});
		expect(bbThreeGw).toHaveLength(1);
		expect(bbThreeGw[0].legs[0]).toMatchObject({
			outElement: 15,
			inElement: 20,
		});
		expect(bbThreeGw[0].effectiveHorizon).toBe(3);
		expect(bbThreeGw[0].netDelta).toBeCloseTo(7.0, 9);

		// Triple Captain: verify 1-GW and 3-GW positive incremental gains match
		// compareTransferScenarios.
		const tcSquad = makeSquad(
			{
				8: { price: 7.0, sell: 7.0, points: 3.0, points3gw: 9.0 },
				13: { price: 9.0, sell: 9.0, points: 6.0, points3gw: 18.0 },
			},
			{ price: 7.0, sell: 7.0, points: 3.0, points3gw: 9.0 },
		);
		const tcExtras = [
			makeRow(25, {
				webName: "TripleCapMid",
				position: "MID",
				team: "Fulham",
				price: 7.5,
				points: 9.0,
				points3gw: 21.0,
			}),
		];
		const tcMarket = toMarket(tcSquad, tcExtras);
		const tcCurrentByElement = new Map(
			tcMarket.currentPlayers.map((player) => [player.element, player]),
		);
		const tcFormByElement = new Map(
			tcMarket.formPlayers.map((player) => [player.element, player]),
		);

		const tcOneGw = suggestTransfers({
			...tcMarket,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 1,
		});
		expect(tcOneGw.length).toBeGreaterThan(0);
		expect(tcOneGw[0].legs[0].inElement).toBe(25);
		const tcOneGwCheck = compareTransferScenarios({
			squadRows: tcSquad,
			transfers: resolveTransfers(
				tcOneGw[0].drafts,
				tcSquad,
				tcCurrentByElement,
				tcFormByElement,
			),
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 1,
		});
		expect(tcOneGw[0].netDelta).toBeCloseTo(
			tcOneGwCheck.planned?.netDelta ?? 0,
			9,
		);

		const tcThreeGw = suggestTransfers({
			...tcMarket,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
		});
		expect(tcThreeGw.length).toBeGreaterThan(0);
		expect(tcThreeGw[0].effectiveHorizon).toBe(3);
		expect(tcThreeGw[0].legs[0].inElement).toBe(25);
		const tcThreeGwCheck = compareTransferScenarios({
			squadRows: tcSquad,
			transfers: resolveTransfers(
				tcThreeGw[0].drafts,
				tcSquad,
				tcCurrentByElement,
				tcFormByElement,
			),
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
		});
		expect(tcThreeGw[0].netDelta).toBeCloseTo(
			tcThreeGwCheck.planned?.netDelta ?? 0,
			9,
		);
	});

	test("clamps multi-GW horizons to 1 GW at GW38", () => {
		const squadRows = makeSquad(
			{},
			{
				price: 7.0,
				sell: 7.0,
				points: 3.0,
				points3gw: 9.0,
				points5gw: 15.0,
				nextGw: 38,
			},
		);
		const extras = [
			makeRow(20, {
				webName: "FinalDayStar",
				position: "MID",
				team: "Leeds",
				price: 7.0,
				points: 9.0,
				points3gw: 12.0,
				points5gw: 15.0,
				nextGw: 38,
			}),
			makeRow(21, {
				webName: "MultiGwDecoy",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 5.0,
				points3gw: 24.0,
				points5gw: 40.0,
				nextGw: 38,
			}),
		];
		const market = toMarket(squadRows, extras);

		for (const horizon of [3, 5] as const) {
			const suggestions = suggestTransfers({
				...market,
				bank: 1.0,
				freeTransfers: 1,
				nextGw: 38,
				horizon,
			});
			expect(suggestions.length).toBeGreaterThan(0);
			expect(suggestions[0].effectiveHorizon).toBe(1);
			expect(suggestions[0].legs[0].inElement).toBe(20);
		}
	});

	test("merges top 1-GW candidates on multi-GW Triple Captain and Bench Boost so DGW rank #26 target is found", () => {
		const squadRows = makeSquad(
			{
				8: { price: 7.5, sell: 7.5, points: 3.0, points3gw: 9.0 },
				13: { price: 8.5, sell: 8.5, points: 5.0, points3gw: 15.0 },
			},
			{ price: 7.0, sell: 7.0, points: 3.0, points3gw: 9.0 },
		);
		// 25 midfielders rank ahead on 3-GW xPts (18.0-20.4) with modest 1-GW xPts (5.0).
		const steadyMids = Array.from({ length: 25 }, (_, index) =>
			makeRow(30 + index, {
				webName: `SteadyMid${index}`,
				position: "MID",
				team: `Team ${index % 15}`,
				price: 7.5,
				points: 5.0,
				points3gw: 20.4 - index * 0.1,
			}),
		);
		// Rank #26 by 3-GW xPts (16.5), but #1 by 1-GW xPts (14.5) due to a GW1 DGW.
		const dgwCaptain = makeRow(60, {
			webName: "DgwTripleCap",
			position: "MID",
			team: "Brighton",
			price: 7.5,
			points: 14.5,
			points3gw: 16.5,
		});
		const goodFwd = makeRow(61, {
			webName: "SteadyFwd",
			position: "FWD",
			team: "Wolves",
			price: 7.0,
			points: 4.5,
			points3gw: 15.5,
		});
		const market = toMarket(squadRows, [...steadyMids, dgwCaptain, goodFwd]);

		const oneTransferTc = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
			transferCount: 1,
		});
		expect(oneTransferTc.length).toBeGreaterThan(0);
		expect(oneTransferTc[0].effectiveHorizon).toBe(3);
		expect(oneTransferTc[0].legs[0].inElement).toBe(60);

		const twoTransferTc = suggestTransfers({
			...market,
			bank: 1.0,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
			transferCount: 2,
		});
		expect(twoTransferTc.length).toBeGreaterThan(0);
		expect(twoTransferTc[0].effectiveHorizon).toBe(3);
		expect(twoTransferTc[0].legs.some((leg) => leg.inElement === 60)).toBe(
			true,
		);

		// Bench Boost on 3 GW also evaluates a rank #26 3-GW bench player with a
		// massive GW1 DGW projection.
		const bbSquad = makeSquad(
			{
				2: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				6: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				7: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				12: { price: 5.5, sell: 5.5, points: 1.0, points3gw: 3.0 },
			},
			{ price: 7.0, sell: 7.0, points: 6.0, points3gw: 18.0 },
		);
		const steadyBenchMids = Array.from({ length: 25 }, (_, index) =>
			makeRow(100 + index, {
				webName: `BenchMid${index}`,
				position: "MID",
				team: `Team ${index % 15}`,
				price: 5.5,
				points: 2.0,
				points3gw: 13.5 - index * 0.1,
			}),
		);
		const dgwBenchMid = makeRow(130, {
			webName: "DgwBenchMid",
			position: "MID",
			team: "Fulham",
			price: 5.5,
			points: 5.8,
			points3gw: 10.0,
		});
		const bbThreeGw = suggestTransfers({
			...toMarket(bbSquad, [...steadyBenchMids, dgwBenchMid]),
			bank: 0.0,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 3,
			transferCount: 1,
		});
		expect(bbThreeGw.length).toBeGreaterThan(0);
		expect(bbThreeGw[0].effectiveHorizon).toBe(3);
		expect(bbThreeGw[0].legs[0]).toMatchObject({
			outElement: 12,
			inElement: 130,
		});
	});

	test("ranks downgrade-to-upgrade ahead of bench-fodder swaps across a full multi-position market on 2 FT and 1 FT", () => {
		const squadRows = makeSquad({
			1: { webName: "Raya", price: 5.5, sell: 5.5, points: 4.2 },
			2: { webName: "Ward", price: 4.0, sell: 4.0, points: 0.0 },
			3: { webName: "Gabriel", price: 6.0, sell: 6.0, points: 4.5 },
			4: { webName: "Gvardiol", price: 6.0, sell: 6.0, points: 4.3 },
			5: { webName: "Robinson", price: 4.8, sell: 4.8, points: 4.1 },
			6: { webName: "THB", price: 4.0, sell: 4.0, points: 0.8 },
			7: { webName: "Faes", price: 4.0, sell: 4.0, points: 0.5 },
			8: { webName: "Salah", price: 13.0, sell: 13.0, points: 8.0 },
			9: { webName: "Palmer", price: 10.5, sell: 10.5, points: 7.2 },
			10: { webName: "Saka", price: 10.0, sell: 10.0, points: 4.8 },
			11: { webName: "Rogers", price: 5.5, sell: 5.5, points: 4.2 },
			12: { webName: "Winks", price: 4.5, sell: 4.5, points: 1.0 },
			13: { webName: "Watkins", price: 9.0, sell: 9.0, points: 5.0 },
			14: { webName: "Solanke", price: 7.5, sell: 7.5, points: 5.6 },
			15: { webName: "Wood", price: 6.5, sell: 6.5, points: 4.6 },
		});
		const marketGks = Array.from({ length: 12 }, (_, index) =>
			makeRow(100 + index, {
				webName: `MarketGk${index}`,
				position: "GK",
				team: `GkClub ${index}`,
				price: 4.5 + (index % 3) * 0.5,
				points: 4.6 - index * 0.08,
			}),
		);
		const marketDefs = Array.from({ length: 18 }, (_, index) =>
			makeRow(200 + index, {
				webName: `MarketDef${index}`,
				position: "DEF",
				team: `DefClub ${index}`,
				price: 4.5 + (index % 4) * 0.5,
				points: 4.9 - index * 0.06,
			}),
		);
		const marketMids = Array.from({ length: 18 }, (_, index) =>
			makeRow(300 + index, {
				webName: `MarketMid${index}`,
				position: "MID",
				team: `MidClub ${index}`,
				price: 6.5 + (index % 6) * 0.5,
				points: 4.5 - index * 0.04,
			}),
		);
		const marketFwds = Array.from({ length: 12 }, (_, index) =>
			makeRow(400 + index, {
				webName: `MarketFwd${index}`,
				position: "FWD",
				team: `FwdClub ${index}`,
				price: 6.0 + (index % 5) * 0.5,
				points: 5.4 - index * 0.08,
			}),
		);
		const extras = [
			...marketGks,
			...marketDefs,
			...marketMids,
			...marketFwds,
			makeRow(500, {
				webName: "EnablerMid",
				position: "MID",
				team: "Ipswich",
				price: 4.5,
				points: 1.5,
			}),
			makeRow(501, {
				webName: "Haaland",
				position: "FWD",
				team: "Man City",
				price: 15.0,
				points: 10.5,
			}),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);

		for (const freeTransfers of [2, 1] as const) {
			const expectedHit = freeTransfers === 2 ? 0 : 4;
			const suggestions = suggestTransfers({
				...market,
				bank: 1.5,
				freeTransfers,
				nextGw: NEXT_GW,
				transferCount: 2,
			});

			expect(suggestions.length).toBeGreaterThan(0);
			expect(
				suggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
			).toEqual([
				[10, 500],
				[13, 501],
			]);
			expect(suggestions[0].hitCost).toBe(expectedHit);
			expect(suggestions[0].bankAfter).toBe(1.0);
			expect(suggestions[0].grossDelta).toBeCloseTo(4.7, 9);
			expect(suggestions[0].netDelta).toBeCloseTo(4.7 - expectedHit, 9);

			const comparison = compareTransferScenarios({
				squadRows,
				transfers: resolveTransfers(
					suggestions[0].drafts,
					squadRows,
					currentByElement,
					formByElement,
				),
				bank: 1.5,
				freeTransfers,
				nextGw: NEXT_GW,
			});
			expect(suggestions[0].grossDelta).toBeCloseTo(
				comparison.planned?.grossDelta ?? 0,
				9,
			);
			expect(suggestions[0].netDelta).toBeCloseTo(
				comparison.planned?.netDelta ?? 0,
				9,
			);
			expect(suggestions[0].bankAfter).toBe(comparison.planned?.bank);
		}
	});

	test("ranks two-starter upgrade ahead of bench-fodder swaps across a full multi-position market on 2 FT and 1 FT", () => {
		const squadRows = makeSquad({
			1: { webName: "StarterGk", price: 5.5, sell: 5.5, points: 4.2 },
			2: { webName: "BenchGk", price: 4.0, sell: 4.0, points: 0.0 },
			3: { webName: "Def1", price: 5.5, sell: 5.5, points: 4.5 },
			4: { webName: "Def2", price: 5.5, sell: 5.5, points: 4.4 },
			5: { webName: "Def3", price: 5.5, sell: 5.5, points: 4.3 },
			6: { webName: "BenchDef1", price: 4.0, sell: 4.0, points: 0.5 },
			7: { webName: "BenchDef2", price: 4.0, sell: 4.0, points: 0.7 },
			8: { webName: "Salah", price: 13.0, sell: 13.0, points: 8.0 },
			9: { webName: "Palmer", price: 10.5, sell: 10.5, points: 6.5 },
			10: { webName: "Mid3", price: 8.5, sell: 8.5, points: 4.2 },
			11: { webName: "Mid4", price: 7.0, sell: 7.0, points: 5.2 },
			12: { webName: "BenchMid", price: 4.5, sell: 4.5, points: 0.9 },
			13: { webName: "Fwd1", price: 7.5, sell: 7.5, points: 4.0 },
			14: { webName: "Fwd2", price: 8.0, sell: 8.0, points: 5.5 },
			15: { webName: "Fwd3", price: 7.0, sell: 7.0, points: 5.0 },
		});
		const marketGks = Array.from({ length: 12 }, (_, index) =>
			makeRow(100 + index, {
				webName: `MarketGk${index}`,
				position: "GK",
				team: `GkClub ${index}`,
				price: 4.5 + (index % 3) * 0.5,
				points: 4.5 - index * 0.08,
			}),
		);
		const marketDefs = Array.from({ length: 18 }, (_, index) =>
			makeRow(200 + index, {
				webName: `MarketDef${index}`,
				position: "DEF",
				team: `DefClub ${index}`,
				price: 4.5 + (index % 4) * 0.5,
				points: 4.8 - index * 0.06,
			}),
		);
		const marketMids = Array.from({ length: 18 }, (_, index) =>
			makeRow(300 + index, {
				webName: `MarketMid${index}`,
				position: "MID",
				team: `MidClub ${index}`,
				price: 5.5 + (index % 6) * 0.5,
				points: 5.6 - index * 0.08,
			}),
		);
		const marketFwds = Array.from({ length: 12 }, (_, index) =>
			makeRow(400 + index, {
				webName: `MarketFwd${index}`,
				position: "FWD",
				team: `FwdClub ${index}`,
				price: 5.5 + (index % 5) * 0.5,
				points: 5.4 - index * 0.1,
			}),
		);
		const extras = [
			...marketGks,
			...marketDefs,
			...marketMids,
			...marketFwds,
			makeRow(500, {
				webName: "TopMid",
				position: "MID",
				team: "Liverpool",
				price: 9.0,
				points: 7.2,
			}),
			makeRow(501, {
				webName: "TopFwd",
				position: "FWD",
				team: "Newcastle",
				price: 8.0,
				points: 6.8,
			}),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);

		for (const freeTransfers of [2, 1] as const) {
			const expectedHit = freeTransfers === 2 ? 0 : 4;
			const suggestions = suggestTransfers({
				...market,
				bank: 1.0,
				freeTransfers,
				nextGw: NEXT_GW,
				transferCount: 2,
			});

			expect(suggestions.length).toBeGreaterThan(0);
			expect(
				suggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
			).toEqual([
				[10, 500],
				[13, 501],
			]);
			expect(suggestions[0].hitCost).toBe(expectedHit);
			expect(suggestions[0].bankAfter).toBe(0);
			expect(suggestions[0].grossDelta).toBeCloseTo(5.8, 9);
			expect(suggestions[0].netDelta).toBeCloseTo(5.8 - expectedHit, 9);

			const comparison = compareTransferScenarios({
				squadRows,
				transfers: resolveTransfers(
					suggestions[0].drafts,
					squadRows,
					currentByElement,
					formByElement,
				),
				bank: 1.0,
				freeTransfers,
				nextGw: NEXT_GW,
			});
			expect(suggestions[0].grossDelta).toBeCloseTo(
				comparison.planned?.grossDelta ?? 0,
				9,
			);
			expect(suggestions[0].netDelta).toBeCloseTo(
				comparison.planned?.netDelta ?? 0,
				9,
			);
			expect(suggestions[0].bankAfter).toBe(comparison.planned?.bank);
		}
	});

	test("scores 2-transfer multi-GW Bench Boost without GW1 double-counting and finds rank #26 DGW bench targets", () => {
		// All 11 starters project 6.0 in GW1 and 18.0 over 3 GW (12.0 in GW2-3).
		// Four bench slots project 1.0 in GW1 and 3.0 over 3 GW.
		const bbSquad = makeSquad(
			{
				2: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				6: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				7: { price: 4.5, sell: 4.5, points: 1.0, points3gw: 3.0 },
				12: { price: 5.5, sell: 5.5, points: 1.0, points3gw: 3.0 },
			},
			{ price: 7.0, sell: 7.0, points: 6.0, points3gw: 18.0 },
		);
		// 25 steady MIDs outrank DgwBenchMid on 3-GW xPts (12.8-14.0 vs 9.8), but
		// stay on the bench in GW2-3 (10.8-12.0 <= 12.0 starters) and only gain
		// +1.0 in GW1. Under old raw all-15 double-counted scoring, these beat
		// DgwBenchMid; exact split scoring ranks DgwBenchMid (+4.8) far ahead.
		const steadyBenchMids = Array.from({ length: 25 }, (_, index) =>
			makeRow(100 + index, {
				webName: `SteadyBenchMid${index}`,
				position: "MID",
				team: `MidClub ${index % 15}`,
				price: 5.5,
				points: 2.0,
				points3gw: 14.0 - index * 0.05,
			}),
		);
		const steadyBenchDefs = Array.from({ length: 15 }, (_, index) =>
			makeRow(200 + index, {
				webName: `SteadyBenchDef${index}`,
				position: "DEF",
				team: `DefClub ${index % 15}`,
				price: 4.5,
				points: 2.0,
				points3gw: 13.5 - index * 0.05,
			}),
		);
		const dgwBenchMid = makeRow(300, {
			webName: "DgwBenchMid",
			position: "MID",
			team: "Fulham",
			price: 5.5,
			points: 5.8,
			points3gw: 9.8,
		});
		const dgwBenchDef = makeRow(301, {
			webName: "DgwBenchDef",
			position: "DEF",
			team: "Brighton",
			price: 5.0,
			points: 5.2,
			points3gw: 9.5,
		});
		const market = toMarket(bbSquad, [
			...steadyBenchMids,
			...steadyBenchDefs,
			dgwBenchMid,
			dgwBenchDef,
		]);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);

		const suggestions = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 3,
			transferCount: 2,
		});

		expect(suggestions.length).toBeGreaterThan(0);
		expect(suggestions[0].effectiveHorizon).toBe(3);
		expect(
			suggestions[0].legs.map((leg) => [leg.outElement, leg.inElement]),
		).toEqual([
			[6, 301],
			[12, 300],
		]);
		expect(suggestions[0].hitCost).toBe(0);
		expect(suggestions[0].bankAfter).toBe(0);
		// Baseline BB adds 4 x 1.0 = +4.0; planned BB adds (5.2 - 1.0) + (5.8 - 1.0) = +9.0 -> +13.0 vs Roll.
		expect(suggestions[0].netDelta).toBeCloseTo(13.0, 9);

		const comparison = compareTransferScenarios({
			squadRows: bbSquad,
			transfers: resolveTransfers(
				suggestions[0].drafts,
				bbSquad,
				currentByElement,
				formByElement,
			),
			bank: 0.5,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 3,
		});
		expect(suggestions[0].grossDelta).toBeCloseTo(
			comparison.planned?.grossDelta ?? 0,
			9,
		);
		expect(suggestions[0].netDelta).toBeCloseTo(
			comparison.planned?.netDelta ?? 0,
			9,
		);
		expect(suggestions[0].bankAfter).toBe(comparison.planned?.bank);
	});

	test("respects minutesOverrides with exact compareTransferScenarios parity", () => {
		const squadRows = makeSquad(
			{
				8: {
					webName: "RestedStar",
					price: 9.0,
					sell: 9.0,
					points: 8.5,
					projectedMinutes: 85,
				},
				9: {
					webName: "BenchMid",
					price: 5.5,
					sell: 5.5,
					points: 3.0,
					projectedMinutes: 75,
				},
				13: {
					webName: "SteadyFwd",
					price: 8.0,
					sell: 8.0,
					points: 6.0,
					projectedMinutes: 85,
				},
			},
			{ price: 6.0, sell: 6.0, points: 3.0, projectedMinutes: 80 },
		);
		const extras = [
			makeRow(20, {
				webName: "FitReplacement",
				position: "MID",
				team: "Leeds",
				price: 9.0,
				points: 7.5,
				projectedMinutes: 85,
			}),
			makeRow(21, {
				webName: "DoubtfulStar",
				position: "MID",
				team: "Fulham",
				price: 8.5,
				status: "d",
				chance: 50,
				points: 4.5,
				projectedMinutes: 80,
			}),
			makeRow(22, {
				webName: "TargetFwd",
				position: "FWD",
				team: "Wolves",
				price: 6.5,
				points: 6.5,
				projectedMinutes: 85,
			}),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);

		// Overriding RestedStar (8) to 0m makes selling them for FitReplacement #1.
		const restedOverrides = new Map<number, number>([[8, 0]]);
		const restedSuggestions = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			minutesOverrides: restedOverrides,
		});
		expect(restedSuggestions.length).toBeGreaterThan(0);
		expect(restedSuggestions[0].legs[0].outElement).toBe(8);
		expect(restedSuggestions[0].legs[0].inElement).toBe(20);

		const restedCheck = compareTransferScenarios({
			squadRows,
			transfers: resolveTransfers(
				restedSuggestions[0].drafts,
				squadRows,
				currentByElement,
				formByElement,
			),
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			minutesOverrides: restedOverrides,
		});
		expect(restedSuggestions[0].grossDelta).toBeCloseTo(
			restedCheck.planned?.grossDelta ?? 0,
			9,
		);
		expect(restedSuggestions[0].netDelta).toBeCloseTo(
			restedCheck.planned?.netDelta ?? 0,
			9,
		);

		// Also overriding DoubtfulStar (21) to 80m recovers their fit 9.0 xPts,
		// vaulting them above FitReplacement (7.5) as #1 target.
		const confirmedOverrides = new Map<number, number>([
			[8, 0],
			[21, 80],
		]);
		const confirmedSuggestions = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			minutesOverrides: confirmedOverrides,
		});
		expect(confirmedSuggestions[0].legs[0].outElement).toBe(8);
		expect(confirmedSuggestions[0].legs[0].inElement).toBe(21);

		const confirmedCheck = compareTransferScenarios({
			squadRows,
			transfers: resolveTransfers(
				confirmedSuggestions[0].drafts,
				squadRows,
				currentByElement,
				formByElement,
			),
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			minutesOverrides: confirmedOverrides,
		});
		expect(confirmedSuggestions[0].grossDelta).toBeCloseTo(
			confirmedCheck.planned?.grossDelta ?? 0,
			9,
		);
		expect(confirmedSuggestions[0].netDelta).toBeCloseTo(
			confirmedCheck.planned?.netDelta ?? 0,
			9,
		);

		// Also verify 2-transfer fast scorer parity when overriding an incoming candidate to 0m.
		const excludeFitReplacement = new Map<number, number>([
			[8, 0],
			[20, 0],
			[21, 80],
		]);
		const twoTransferSuggestions = suggestTransfers({
			...market,
			bank: 0.5,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			transferCount: 2,
			minutesOverrides: excludeFitReplacement,
		});
		expect(twoTransferSuggestions.length).toBeGreaterThan(0);
		for (const item of twoTransferSuggestions) {
			expect(item.legs.some((leg) => leg.inElement === 20)).toBe(false);
		}
		const topTwo = twoTransferSuggestions[0];
		expect(topTwo.legs.some((leg) => leg.outElement === 8)).toBe(true);
		expect(topTwo.legs.some((leg) => leg.inElement === 21)).toBe(true);
		expect(topTwo.legs.some((leg) => leg.inElement === 22)).toBe(true);
		const twoCheck = compareTransferScenarios({
			squadRows,
			transfers: resolveTransfers(
				topTwo.drafts,
				squadRows,
				currentByElement,
				formByElement,
			),
			bank: 0.5,
			freeTransfers: 2,
			nextGw: NEXT_GW,
			minutesOverrides: excludeFitReplacement,
		});
		expect(topTwo.grossDelta).toBeCloseTo(twoCheck.planned?.grossDelta ?? 0, 9);
		expect(topTwo.netDelta).toBeCloseTo(twoCheck.planned?.netDelta ?? 0, 9);
	});

	test("preserves undiscounted projections for doubtful players when isLiveAvailabilityDiscounted is false", () => {
		const squadRows = makeSquad(
			{
				8: {
					webName: "DoubtfulHold",
					price: 8.5,
					sell: 8.5,
					status: "d",
					chance: 50,
					points: 6.0,
					points3gw: 18.0,
					projectedMinutes: 90,
				},
				9: {
					webName: "WeakMid",
					price: 7.5,
					sell: 7.5,
					points: 2.0,
					points3gw: 6.0,
					projectedMinutes: 90,
				},
				13: {
					webName: "WeakFwd",
					price: 7.5,
					sell: 7.5,
					points: 2.0,
					points3gw: 6.0,
					projectedMinutes: 90,
				},
			},
			{
				price: 6.0,
				sell: 6.0,
				points: 3.0,
				points3gw: 9.0,
				projectedMinutes: 90,
			},
		);
		const extras = [
			makeRow(20, {
				webName: "DoubtfulTarget",
				position: "MID",
				team: "Fulham",
				price: 7.5,
				status: "d",
				chance: 50,
				points: 5.0,
				points3gw: 15.0,
				projectedMinutes: 90,
			}),
			makeRow(21, {
				webName: "FitTarget",
				position: "MID",
				team: "Leeds",
				price: 7.5,
				points: 7.5,
				points3gw: 22.5,
				projectedMinutes: 90,
			}),
			makeRow(22, {
				webName: "TargetFwd",
				position: "FWD",
				team: "Wolves",
				price: 7.5,
				points: 6.5,
				points3gw: 19.5,
				projectedMinutes: 90,
			}),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);
		const overrides = new Map<number, number>([
			[8, 90],
			[20, 90],
		]);

		for (const horizon of [1, 3] as const) {
			const oneTransfer = suggestTransfers({
				...market,
				bank: 0.5,
				freeTransfers: 1,
				nextGw: NEXT_GW,
				horizon,
				minutesOverrides: overrides,
				isLiveAvailabilityDiscounted: false,
			});
			expect(oneTransfer.length).toBeGreaterThan(0);
			// Without live availability discounting, DoubtfulTarget stays at 5.0/15.0
			// (not inflated to 10.0/20.0), so FitTarget (7.5/22.5) ranks #1.
			expect(oneTransfer[0].legs[0]).toMatchObject({
				outElement: 9,
				inElement: 21,
			});

			const oneCheck = compareTransferScenarios({
				squadRows,
				transfers: resolveTransfers(
					oneTransfer[0].drafts,
					squadRows,
					currentByElement,
					formByElement,
				),
				bank: 0.5,
				freeTransfers: 1,
				nextGw: NEXT_GW,
				horizon,
				minutesOverrides: overrides,
				isLiveAvailabilityDiscounted: false,
			});
			expect(oneTransfer[0].grossDelta).toBeCloseTo(
				oneCheck.planned?.grossDelta ?? 0,
				9,
			);
			expect(oneTransfer[0].netDelta).toBeCloseTo(
				oneCheck.planned?.netDelta ?? 0,
				9,
			);

			const twoTransfer = suggestTransfers({
				...market,
				bank: 0.5,
				freeTransfers: 2,
				nextGw: NEXT_GW,
				horizon,
				transferCount: 2,
				minutesOverrides: overrides,
				isLiveAvailabilityDiscounted: false,
			});
			expect(twoTransfer.length).toBeGreaterThan(0);
			expect(
				twoTransfer[0].legs.map((leg) => [leg.outElement, leg.inElement]),
			).toEqual([
				[9, 21],
				[13, 22],
			]);
			const twoCheck = compareTransferScenarios({
				squadRows,
				transfers: resolveTransfers(
					twoTransfer[0].drafts,
					squadRows,
					currentByElement,
					formByElement,
				),
				bank: 0.5,
				freeTransfers: 2,
				nextGw: NEXT_GW,
				horizon,
				minutesOverrides: overrides,
				isLiveAvailabilityDiscounted: false,
			});
			expect(twoTransfer[0].grossDelta).toBeCloseTo(
				twoCheck.planned?.grossDelta ?? 0,
				9,
			);
			expect(twoTransfer[0].netDelta).toBeCloseTo(
				twoCheck.planned?.netDelta ?? 0,
				9,
			);
		}
	});

	test("maintains exact 2-transfer split-chip parity for bboost and 3xc with minutesOverrides on doubtful and GW1-blanking players", () => {
		const squadRows = makeSquad(
			{
				2: {
					webName: "BenchGk",
					price: 4.5,
					sell: 4.5,
					points: 1.0,
					points3gw: 3.0,
					projectedMinutes: 90,
				},
				6: {
					webName: "BenchDef",
					price: 4.5,
					sell: 4.5,
					points: 1.0,
					points3gw: 3.0,
					projectedMinutes: 90,
				},
				8: {
					webName: "DoubtfulMid",
					price: 8.5,
					sell: 8.5,
					status: "d",
					chance: 50,
					points: 3.0,
					points3gw: 15.0,
					projectedMinutes: 80,
				},
				9: {
					webName: "BlankingMid",
					price: 7.5,
					sell: 7.5,
					points: 0,
					points3gw: 10.0,
					projectedMinutes: 80,
					scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
				},
				12: {
					webName: "WeakMid",
					price: 5.5,
					sell: 5.5,
					points: 1.0,
					points3gw: 3.0,
					projectedMinutes: 80,
				},
				13: {
					webName: "WeakFwd",
					price: 7.0,
					sell: 7.0,
					points: 2.0,
					points3gw: 6.0,
					projectedMinutes: 80,
				},
			},
			{
				price: 6.5,
				sell: 6.5,
				points: 4.0,
				points3gw: 12.0,
				projectedMinutes: 90,
			},
		);
		const extras = [
			makeRow(20, {
				webName: "DoubtfulStarMid",
				position: "MID",
				team: "Leeds",
				price: 7.5,
				status: "d",
				chance: 50,
				points: 4.5,
				points3gw: 16.5,
				projectedMinutes: 80,
			}),
			makeRow(21, {
				webName: "BlankingStarMid",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 0,
				points3gw: 18.0,
				projectedMinutes: 80,
				scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
			}),
			makeRow(22, {
				webName: "DgwCapFwd",
				position: "FWD",
				team: "Wolves",
				price: 7.5,
				points: 8.5,
				points3gw: 17.5,
				projectedMinutes: 90,
			}),
			makeRow(23, {
				webName: "DgwBenchDef",
				position: "DEF",
				team: "Brighton",
				price: 5.0,
				points: 5.5,
				points3gw: 11.5,
				projectedMinutes: 90,
			}),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);
		const overrides = new Map<number, number>([
			[8, 80],
			[9, 90],
			[20, 80],
			[21, 90],
		]);

		for (const chip of ["bboost", "3xc"] as const) {
			const topNetByMode = new Map<boolean, number>();
			for (const isLiveAvailabilityDiscounted of [true, false] as const) {
				const suggestions = suggestTransfers({
					...market,
					bank: 1.5,
					freeTransfers: 2,
					nextGw: NEXT_GW,
					chip,
					horizon: 3,
					transferCount: 2,
					minutesOverrides: overrides,
					isLiveAvailabilityDiscounted,
				});
				expect(suggestions.length).toBeGreaterThan(0);
				topNetByMode.set(isLiveAvailabilityDiscounted, suggestions[0].netDelta);

				for (const suggestion of suggestions) {
					expect(suggestion.effectiveHorizon).toBe(3);
					expect(suggestion.legs).toHaveLength(2);
					const comparison = compareTransferScenarios({
						squadRows,
						transfers: resolveTransfers(
							suggestion.drafts,
							squadRows,
							currentByElement,
							formByElement,
						),
						bank: 1.5,
						freeTransfers: 2,
						nextGw: NEXT_GW,
						chip,
						horizon: 3,
						minutesOverrides: overrides,
						isLiveAvailabilityDiscounted,
					});
					expect(suggestion.grossDelta).toBeCloseTo(
						comparison.planned?.grossDelta ?? 0,
						6,
					);
					expect(suggestion.netDelta).toBeCloseTo(
						comparison.planned?.netDelta ?? 0,
						6,
					);
					expect(suggestion.bankAfter).toBe(comparison.planned?.bank);
				}
			}
			// Live discounting recovers doubtful GW1 xPts on 80m overrides, whereas
			// snapshot mode leaves them undiscounted, so the two modes differ.
			expect(topNetByMode.get(true)).not.toBeCloseTo(
				topNetByMode.get(false) ?? 0,
				6,
			);
		}
	});

	test("produces unique 2-transfer pair IDs with exact tie-breaking under early-stop search", () => {
		const squadRows = makeSquad(
			{
				8: { price: 7.0, sell: 7.0, points: 2.0, points3gw: 6.0 },
				9: { price: 7.0, sell: 7.0, points: 2.0, points3gw: 6.0 },
				10: { price: 7.0, sell: 7.0, points: 2.0, points3gw: 6.0 },
				13: { price: 7.0, sell: 7.0, points: 2.0, points3gw: 6.0 },
			},
			{ price: 6.5, sell: 6.5, points: 4.0, points3gw: 12.0 },
		);
		// Build tied high-scoring MIDs and FWDs so ties at the top-K boundary
		// exercise tie-breaking and safety-buffered early-stop across all chips.
		const extras = [
			...Array.from({ length: 10 }, (_, idx) =>
				makeRow(100 + idx, {
					webName: `TiedMid${idx}`,
					position: "MID",
					team: `MidClub ${idx}`,
					price: 7.0 + (idx % 2) * 0.5,
					points: idx < 4 ? 7.5 : 5.0 - idx * 0.2,
					points3gw: idx < 4 ? 22.5 : 15.0 - idx * 0.5,
				}),
			),
			...Array.from({ length: 8 }, (_, idx) =>
				makeRow(200 + idx, {
					webName: `TiedFwd${idx}`,
					position: "FWD",
					team: `FwdClub ${idx}`,
					price: 7.0 + (idx % 2) * 0.5,
					points: idx < 3 ? 7.5 : 4.5 - idx * 0.2,
					points3gw: idx < 3 ? 22.5 : 13.5 - idx * 0.5,
				}),
			),
		];
		const market = toMarket(squadRows, extras);
		const currentByElement = new Map(
			market.currentPlayers.map((player) => [player.element, player]),
		);
		const formByElement = new Map(
			market.formPlayers.map((player) => [player.element, player]),
		);

		for (const chip of [
			"none",
			"3xc",
			"bboost",
			"wildcard",
			"freehit",
		] as const) {
			for (const horizon of [1, 3] as const) {
				const suggestions = suggestTransfers({
					...market,
					bank: 1.5,
					freeTransfers: 1,
					nextGw: NEXT_GW,
					chip,
					horizon,
					transferCount: 2,
					limit: 5,
				});
				expect(suggestions).toHaveLength(5);
				// Every emitted pair ID is unique without needing seenPairKeys.
				expect(new Set(suggestions.map((item) => item.id)).size).toBe(5);
				// Cheaper 7.0 tied targets (bankAfter === 1.5) win over 7.5 tied
				// targets (bankAfter === 1.0) in deterministic ascending element order.
				expect(suggestions.map((item) => item.drafts)).toEqual([
					[
						{ outElement: 8, inElement: 100 },
						{ outElement: 9, inElement: 102 },
					],
					[
						{ outElement: 8, inElement: 100 },
						{ outElement: 10, inElement: 102 },
					],
					[
						{ outElement: 8, inElement: 100 },
						{ outElement: 13, inElement: 200 },
					],
					[
						{ outElement: 8, inElement: 100 },
						{ outElement: 13, inElement: 202 },
					],
					[
						{ outElement: 8, inElement: 102 },
						{ outElement: 13, inElement: 200 },
					],
				]);
				for (const suggestion of suggestions) {
					expect(suggestion.bankAfter).toBe(1.5);
					expect(suggestion.legs.every((leg) => leg.buyPrice === 7.0)).toBe(
						true,
					);
					const comparison = compareTransferScenarios({
						squadRows,
						transfers: resolveTransfers(
							suggestion.drafts,
							squadRows,
							currentByElement,
							formByElement,
						),
						bank: 1.5,
						freeTransfers: 1,
						nextGw: NEXT_GW,
						chip,
						horizon,
					});
					expect(suggestion.netDelta).toBeCloseTo(
						comparison.planned?.netDelta ?? 0,
						6,
					);
					expect(suggestion.bankAfter).toBe(comparison.planned?.bank);
				}
			}
		}
	});

	test("deduplicates duplicate currentPlayers entries to emit unique suggestion IDs", () => {
		const squadRows = makeSquad(
			{
				8: { price: 7.0, sell: 7.0, points: 2.0 },
				9: { price: 7.0, sell: 7.0, points: 2.0 },
				13: { price: 7.0, sell: 7.0, points: 2.0 },
			},
			{ price: 6.5, sell: 6.5, points: 4.0 },
		);
		const extras = [
			makeRow(100, {
				webName: "DupMidA",
				position: "MID",
				team: "Club A",
				price: 7.0,
				points: 8.0,
			}),
			makeRow(101, {
				webName: "DupMidB",
				position: "MID",
				team: "Club B",
				price: 7.0,
				points: 7.5,
			}),
			makeRow(200, {
				webName: "DupFwdA",
				position: "FWD",
				team: "Club C",
				price: 7.0,
				points: 7.8,
			}),
		];
		const market = toMarket(squadRows, extras);
		// Duplicate every market entry in currentPlayers to simulate repeated feed rows.
		const duplicatedCurrentPlayers = [
			...market.currentPlayers,
			...market.currentPlayers.map((player) => ({ ...player })),
		];

		for (const transferCount of [1, 2] as const) {
			const suggestions = suggestTransfers({
				...market,
				currentPlayers: duplicatedCurrentPlayers,
				bank: 1.5,
				freeTransfers: 2,
				nextGw: NEXT_GW,
				transferCount,
				limit: 10,
			});
			expect(suggestions.length).toBeGreaterThan(0);
			expect(new Set(suggestions.map((item) => item.id)).size).toBe(
				suggestions.length,
			);
			for (const suggestion of suggestions) {
				const incomingIds = suggestion.legs.map((leg) => leg.inElement);
				expect(new Set(incomingIds).size).toBe(incomingIds.length);
			}
		}
	});
});
