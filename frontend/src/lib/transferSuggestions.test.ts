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
			projected_xgi: xgi,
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
});
