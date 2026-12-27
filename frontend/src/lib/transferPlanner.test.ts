import { describe, expect, test } from "vitest";
import type { CurrentPlayerContext, FormPlayer, FplTeamPick } from "../api";
import type { SquadInsightRow } from "./squadInsights";
import {
	bestStartingXiTotal,
	compareTransferScenarios,
	normaliseSellingPriceOverride,
	type PlannedTransfer,
	resolveTransfers,
	sellingPrice,
	setTransferSellingPriceOverride,
} from "./transferPlanner";

const NEXT_GW = 18;

type RowOptions = {
	position?: string;
	team?: string;
	price?: number | null;
	sell?: number | null;
	points?: number | null;
	xgi?: number | null;
	status?: string;
	scheduledGws?: number[];
};

function makeRow(element: number, options: RowOptions = {}): SquadInsightRow {
	const {
		position = "MID",
		team = `Club ${element}`,
		price = 5,
		sell = null,
		points = 2,
		xgi = 0.2,
		status = "a",
		scheduledGws = [NEXT_GW],
	} = options;
	const identity = {
		element,
		web_name: `Player ${element}`,
		position,
		team_name: team,
	};
	return {
		pick: {
			...identity,
			squad_position: element,
			selling_price: sell,
		} as FplTeamPick,
		current: {
			...identity,
			price,
			status,
			scheduled_fixture_gws: scheduledGws,
		} as CurrentPlayerContext,
		form: {
			...identity,
			status,
			projected_xgi: xgi,
			expected_points: points,
			expected_points_gw: points === null ? null : NEXT_GW,
		} as FormPlayer,
	};
}

const POSITIONS = [
	...Array(2).fill("GK"),
	...Array(5).fill("DEF"),
	...Array(5).fill("MID"),
	...Array(3).fill("FWD"),
] as string[];

// Build 15 players worth 2 points each: 1-2 GK, 3-7 DEF, 8-12 MID, 13-15 FWD.
function makeSquad(overrides: Record<number, RowOptions> = {}) {
	return POSITIONS.map((position, index) =>
		makeRow(index + 1, { position, ...overrides[index + 1] }),
	);
}

function plan(
	squad: SquadInsightRow[],
	outElement: number,
	incoming: SquadInsightRow,
	sellingPriceOverride?: number | null,
): PlannedTransfer {
	const outgoing = squad.find((row) => row.pick.element === outElement);
	if (outgoing === undefined) {
		throw new Error(`No squad player ${outElement}`);
	}
	return sellingPriceOverride === undefined
		? { outgoing, incoming }
		: { outgoing, incoming, sellingPriceOverride };
}

describe("bestStartingXiTotal", () => {
	test("picks the best formation rather than the current starters", () => {
		// Three strong forwards and five midfielders need exactly two defenders,
		// so the three-defender minimum benches the weakest attacker.
		const squad = makeSquad({
			8: { points: 6 },
			9: { points: 6 },
			10: { points: 6 },
			11: { points: 6 },
			12: { points: 5 },
			13: { points: 6 },
			14: { points: 6 },
			15: { points: 6 },
		});
		// GK 2 + DEF 3 x 2 + seven attackers x 6.
		expect(bestStartingXiTotal(squad, NEXT_GW, "points")).toBe(50);
	});

	test("starts only one goalkeeper", () => {
		const squad = makeSquad({ 1: { points: 9 }, 2: { points: 8 } });
		expect(bestStartingXiTotal(squad, NEXT_GW, "points")).toBe(29);
	});

	test("respects the midfielder and forward minimums", () => {
		const squad = makeSquad({
			...Object.fromEntries([3, 4, 5, 6, 7].map((id) => [id, { points: 9 }])),
			...Object.fromEntries(
				[8, 9, 10, 11, 12].map((id) => [id, { points: 8 }]),
			),
			13: { points: 1 },
			14: { points: 1 },
			15: { points: 1 },
		});
		// Five defenders and four midfielders leave room for one forward.
		expect(bestStartingXiTotal(squad, NEXT_GW, "points")).toBe(2 + 45 + 32 + 1);
	});

	test("counts unavailable, blanking, and unprojected players as zero", () => {
		const squad = makeSquad({
			1: { status: "i", points: 9 },
			2: { scheduledGws: [NEXT_GW + 1], points: 9 },
			13: { points: null, xgi: null },
			14: { status: "i" },
			15: { status: "i" },
		});
		expect(bestStartingXiTotal(squad, NEXT_GW, "points")).toBe(18);
	});

	test("returns null without a legal XI or any projections", () => {
		expect(
			bestStartingXiTotal(makeSquad().slice(2), NEXT_GW, "points"),
		).toBeNull();
		expect(bestStartingXiTotal([], NEXT_GW, "points")).toBeNull();
		const unprojected = makeSquad().map(({ pick }) => ({ pick }));
		expect(bestStartingXiTotal(unprojected, NEXT_GW, "xgi")).toBeNull();
	});
});

describe("compareTransferScenarios", () => {
	const base = { bank: 0.5, freeTransfers: 1, nextGw: NEXT_GW };

	test("reports only the roll scenario without transfers", () => {
		const result = compareTransferScenarios({
			...base,
			squadRows: makeSquad(),
			transfers: [],
		});

		expect(result.metric).toBe("points");
		expect(result.planned).toBeNull();
		expect(result.roll).toMatchObject({
			projectedTotal: 22,
			bank: 0.5,
			nextFreeTransfers: 2,
		});
	});

	test("compares one free transfer using the exact selling price", () => {
		const squad = makeSquad({ 13: { price: 7.5, sell: 7.2 } });
		const { planned } = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [
				plan(
					squad,
					13,
					makeRow(100, { position: "FWD", price: 7.7, points: 6 }),
				),
			],
		});

		expect(planned).toEqual({
			transferCount: 1,
			projectedTotal: 26,
			grossDelta: 4,
			hitCost: 0,
			netDelta: 4,
			bank: 0,
			estimatedBudget: false,
			nextFreeTransfers: 1,
			warnings: [],
			notes: [],
		});
	});

	test("takes hits off the gross gain", () => {
		const squad = makeSquad();
		const transfers = [8, 9, 10].map((element) =>
			plan(squad, element, makeRow(element + 100, { points: 5 })),
		);
		const compare = (freeTransfers: number | null) =>
			compareTransferScenarios({
				...base,
				freeTransfers,
				squadRows: squad,
				transfers,
			}).planned;

		expect(compare(1)).toMatchObject({
			grossDelta: 9,
			hitCost: 8,
			netDelta: 1,
			nextFreeTransfers: 1,
		});
		expect(compare(2)).toMatchObject({ hitCost: 4, netDelta: 5 });
		expect(compare(5)).toMatchObject({ hitCost: 0, nextFreeTransfers: 3 });
		expect(compare(null)).toMatchObject({
			hitCost: 8,
			nextFreeTransfers: null,
			notes: expect.arrayContaining([
				"Free transfers are unknown, so one is assumed.",
			]),
		});
	});

	test("caps rolled transfers at five and stops after the final gameweek", () => {
		const roll = (freeTransfers: number, nextGw: number) =>
			compareTransferScenarios({
				bank: 0,
				freeTransfers,
				nextGw,
				squadRows: makeSquad(),
				transfers: [],
			}).roll.nextFreeTransfers;

		expect(roll(5, NEXT_GW)).toBe(5);
		expect(roll(4, NEXT_GW)).toBe(5);
		expect(roll(2, 38)).toBeNull();
	});

	test("warns about the budget and flags estimated selling prices", () => {
		const squad = makeSquad({ 8: { price: 5.1 }, 9: { price: null } });
		const compare = (outElement: number) =>
			compareTransferScenarios({
				...base,
				squadRows: squad,
				transfers: [plan(squad, outElement, makeRow(100, { price: 5.9 }))],
			}).planned;

		expect(compare(8)).toMatchObject({
			bank: -0.3,
			estimatedBudget: true,
			warnings: ["Over budget by \u00a30.3m."],
			notes: [
				"Player 8's selling price is estimated from the market price, so it may be lower.",
			],
		});
		expect(compare(9)).toMatchObject({
			bank: null,
			estimatedBudget: false,
			warnings: ["Player 9 has no price, so the budget is unknown."],
		});
	});

	test("applies manual selling-price overrides and clears estimatedBudget", () => {
		const squad = makeSquad({
			8: { price: 7.5 },
			9: { price: 6.0 },
			10: { price: null },
		});

		// Overriding an estimated selling price recomputes budget and clears the
		// estimated-budget flag and note.
		const overridden = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, makeRow(100, { price: 7.6 }), 7.16)],
		}).planned;
		expect(overridden).toMatchObject({
			bank: 0.1,
			estimatedBudget: false,
			warnings: [],
			notes: [],
		});

		// Clamping bounds [0, 100] and rounding apply before bank calculation.
		const clampedLow = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, makeRow(100, { price: 5.0 }), -3.4)],
		}).planned;
		expect(clampedLow).toMatchObject({
			bank: -4.5,
			estimatedBudget: false,
			warnings: ["Over budget by \u00a34.5m."],
		});

		const clampedHigh = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, makeRow(100, { price: 10.0 }), 140)],
		}).planned;
		expect(clampedHigh).toMatchObject({
			bank: 90.5,
			estimatedBudget: false,
			warnings: [],
		});

		// An override supplies a selling price even when market price is unknown.
		const unknownResolved = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 10, makeRow(100, { price: 6.5 }), 6.0)],
		}).planned;
		expect(unknownResolved).toMatchObject({
			bank: 0,
			estimatedBudget: false,
			warnings: [],
			notes: [],
		});

		// When one transfer is overridden and another still relies on a market
		// estimate, estimatedBudget stays true until every estimate is overridden.
		const mixed = compareTransferScenarios({
			...base,
			freeTransfers: 2,
			squadRows: squad,
			transfers: [
				plan(squad, 8, makeRow(100, { price: 7.0 }), 7.0),
				plan(squad, 9, makeRow(101, { price: 6.0 })),
			],
		}).planned;
		expect(mixed).toMatchObject({
			bank: 0.5,
			estimatedBudget: true,
			notes: [
				"Player 9's selling price is estimated from the market price, so it may be lower.",
			],
		});

		// Non-finite overrides are ignored and fall back to the default price.
		const invalid = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, makeRow(100, { price: 7.5 }), Number.NaN)],
		}).planned;
		expect(invalid).toMatchObject({
			bank: 0.5,
			estimatedBudget: true,
		});
	});

	test("enforces the club limit on the squad after every transfer", () => {
		const squad = makeSquad({
			3: { team: "Arsenal" },
			4: { team: "Arsenal" },
			8: { team: "Arsenal" },
		});
		const arrival = makeRow(100, { team: "Arsenal" });
		const compare = (outElement: number) =>
			compareTransferScenarios({
				...base,
				squadRows: squad,
				transfers: [plan(squad, outElement, arrival)],
			}).planned?.warnings;

		expect(compare(9)).toEqual(["Arsenal would have 4 players (limit 3)."]);
		// Selling an Arsenal player makes room for another.
		expect(compare(8)).toEqual([]);
	});

	test("falls back to pick team name when current context omits it", () => {
		const squad = makeSquad({
			3: { team: "Arsenal" },
			4: { team: "Arsenal" },
			8: { team: "Arsenal" },
		});
		const partialCurrent = squad.map((row) =>
			row.pick.element === 8 && row.current
				? { ...row, current: { ...row.current, team_name: null } }
				: row,
		);
		const arrival = makeRow(100, { team: "Arsenal" });
		const { planned } = compareTransferScenarios({
			...base,
			squadRows: partialCurrent,
			transfers: [plan(partialCurrent, 9, arrival)],
		});

		expect(planned?.warnings).toEqual([
			"Arsenal would have 4 players (limit 3).",
		]);
	});

	test("warns on a pre-existing four-player club squad until one is sold", () => {
		const squad = makeSquad({
			3: { team: "Arsenal" },
			4: { team: "Arsenal" },
			8: { team: "Arsenal" },
			9: { team: "Arsenal" },
		});
		const arrival = makeRow(100, { team: "Chelsea" });
		const compare = (outElement: number) =>
			compareTransferScenarios({
				...base,
				squadRows: squad,
				transfers: [plan(squad, outElement, arrival)],
			}).planned?.warnings;

		expect(compare(10)).toEqual(["Arsenal would have 4 players (limit 3)."]);
		expect(compare(8)).toEqual([]);
	});

	test("falls back to projected xGI for both scenarios", () => {
		const squad = makeSquad();
		const transfers = [
			plan(squad, 8, makeRow(100, { points: null, xgi: 0.7 })),
			plan(squad, 9, makeRow(101, { points: null, xgi: 0.7 })),
		];
		const compare = (freeTransfers: number) =>
			compareTransferScenarios({
				...base,
				freeTransfers,
				squadRows: squad,
				transfers,
			});

		const free = compare(2);
		expect(free.metric).toBe("xgi");
		expect(free.roll.projectedTotal).toBeCloseTo(2.2);
		expect(free.planned?.netDelta).toBeCloseTo(1);

		// Points cannot be taken off an xGI gain.
		const hit = compare(1);
		expect(hit.planned?.grossDelta).toBeCloseTo(1);
		expect(hit.planned?.hitCost).toBe(4);
		expect(hit.planned?.netDelta).toBeNull();
	});

	test("discloses incoming players without a projection", () => {
		const squad = makeSquad();
		const { form: _, ...arrival } = makeRow(100);
		const { metric, planned } = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, arrival)],
		});

		expect(metric).toBe("points");
		expect(planned?.notes).toContain(
			"Player 100 has no projection, so counts as zero.",
		);
	});
});

describe("resolveTransfers", () => {
	const squad = makeSquad();
	const market = [makeRow(100), makeRow(101, { position: "DEF" }), ...squad];
	const currentByElement = new Map(
		market.flatMap((row) =>
			row.current ? [[row.pick.element, row.current]] : [],
		),
	);
	const formByElement = new Map(
		market.flatMap((row) => (row.form ? [[row.pick.element, row.form]] : [])),
	);
	const resolve = (...drafts: Array<[number | null, number | null]>) =>
		resolveTransfers(
			drafts.map(([outElement, inElement]) => ({ outElement, inElement })),
			squad,
			currentByElement,
			formByElement,
		).map(({ outgoing, incoming }) => [
			outgoing.pick.element,
			incoming.pick.element,
		]);

	test("keeps complete same-position transfers", () => {
		expect(resolve([8, 100], [3, 101])).toEqual([
			[8, 100],
			[3, 101],
		]);
	});

	test.each([
		["incomplete", [8, null]],
		["not in the squad", [99, 100]],
		["unknown to the market", [8, 999]],
		["already owned", [8, 9]],
		["in another position", [8, 101]],
	] as Array<
		[string, [number | null, number | null]]
	>)("skips players who are %s", (_, draft) => {
		expect(resolve(draft)).toEqual([]);
	});

	test("uses each player only once", () => {
		expect(resolve([8, 100], [9, 100], [8, 100])).toEqual([[8, 100]]);
	});

	test("carries normalised sellingPriceOverride onto resolved transfers", () => {
		const resolved = resolveTransfers(
			[
				{ outElement: 8, inElement: 100, sellingPriceOverride: 7.26 },
				{ outElement: 3, inElement: 101, sellingPriceOverride: Number.NaN },
			],
			squad,
			currentByElement,
			formByElement,
		);
		expect(resolved[0]?.sellingPriceOverride).toBe(7.3);
		expect(resolved[1]?.sellingPriceOverride).toBeUndefined();
	});
});

test("prefers override, then exact selling price, then market price", () => {
	expect(sellingPrice(makeRow(1, { price: 7.5, sell: 7.2 }), 6.84)).toBe(6.8);
	expect(sellingPrice(makeRow(1, { price: 7.5, sell: 7.2 }), Number.NaN)).toBe(
		7.2,
	);
	expect(sellingPrice(makeRow(1, { price: 7.5, sell: 7.2 }))).toBe(7.2);
	expect(sellingPrice(makeRow(1, { price: 7.5 }))).toBe(7.5);
	expect(sellingPrice(makeRow(1, { price: null }))).toBeNull();
	expect(sellingPrice(makeRow(1, { price: null }), 5.4)).toBe(5.4);
});

describe("selling-price override helpers", () => {
	test("clamps to [0, 100], rounds to nearest 0.1, and rejects non-finite values", () => {
		expect(normaliseSellingPriceOverride(-2.5)).toBe(0);
		expect(normaliseSellingPriceOverride(-0)).toBe(0);
		expect(normaliseSellingPriceOverride(7.24)).toBe(7.2);
		expect(normaliseSellingPriceOverride(7.25)).toBe(7.3);
		expect(normaliseSellingPriceOverride(150)).toBe(100);
		expect(normaliseSellingPriceOverride(null)).toBeNull();
		expect(normaliseSellingPriceOverride(undefined)).toBeNull();
		expect(normaliseSellingPriceOverride(Number.NaN)).toBeNull();
		expect(normaliseSellingPriceOverride(Number.POSITIVE_INFINITY)).toBeNull();
	});

	test("immutably sets and clears sellingPriceOverride", () => {
		const squad = makeSquad();
		const original = plan(squad, 8, makeRow(100));

		const updated = setTransferSellingPriceOverride(original, 7.36);
		expect(updated).not.toBe(original);
		expect(updated.sellingPriceOverride).toBe(7.4);
		expect(original.sellingPriceOverride).toBeUndefined();

		const cleared = setTransferSellingPriceOverride(updated, null);
		expect(cleared).not.toBe(updated);
		expect("sellingPriceOverride" in cleared).toBe(false);
		expect(updated.sellingPriceOverride).toBe(7.4);
	});
});
