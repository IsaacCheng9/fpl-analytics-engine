import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
	FplTeamPick,
} from "../api";
import type { SquadInsightRow } from "./squadInsights";
import {
	applyMinutesOverride,
	bestLineupProjection,
	bestStartingXiTotal,
	clearTransferPlan,
	compareTransferScenarios,
	DEFAULT_PLANNER_HORIZON,
	getBaselineMinutesInfo,
	horizonProjection,
	isDefaultTransferPlan,
	isPlannerHorizon,
	loadTransferPlan,
	MAX_CHIP_TRANSFERS,
	MAX_MINUTES_OVERRIDES,
	MAX_PLANNED_TRANSFERS,
	maxTransfersForChip,
	normaliseMinutesOverride,
	normaliseSellingPriceOverride,
	PLANNER_HORIZONS,
	type PlannedTransfer,
	resolveTransfers,
	sanitiseMinutesOverrides,
	saveTransferPlan,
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
	points3gw?: number | null;
	points5gw?: number | null;
	xgi?: number | null;
	estXgi90?: number | null;
	projectedMinutes?: number;
	status?: string;
	chance?: number | null;
	scheduledGws?: number[];
};

function makeRow(element: number, options: RowOptions = {}): SquadInsightRow {
	const {
		position = "MID",
		team = `Club ${element}`,
		price = 5,
		sell = null,
		points = 2,
		points3gw,
		points5gw,
		xgi = 0.2,
		estXgi90,
		projectedMinutes,
		status = "a",
		chance,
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
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			scheduled_fixture_gws: scheduledGws,
		} as CurrentPlayerContext,
		form: {
			...identity,
			status,
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			projected_xgi: xgi,
			...(estXgi90 !== undefined ? { est_xgi90: estXgi90 } : {}),
			...(projectedMinutes !== undefined
				? { projected_minutes: projectedMinutes }
				: {}),
			expected_points: points,
			expected_points_gw: points === null ? null : NEXT_GW,
			...(points3gw !== undefined ? { expected_points_3gw: points3gw } : {}),
			...(points5gw !== undefined ? { expected_points_5gw: points5gw } : {}),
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

describe("bestLineupProjection", () => {
	test("adds optimal captaincy across all legal formations and breaks ties by element ascending", () => {
		const squad = makeSquad({
			8: { points: 7.5 },
			13: { points: 7.5 },
		});
		// Best XI base: 9 x 2 + 2 x 7.5 = 33. Captain: Player 8 (element 8 < 13).
		expect(bestLineupProjection(squad, NEXT_GW, "points")).toEqual({
			total: 40.5,
			captain: { element: 8, webName: "Player 8", projection: 7.5 },
		});
		// Triple Captain adds 2x captain projection (3x total).
		expect(
			bestLineupProjection(squad, NEXT_GW, "points", {
				captainBonusMultiplier: 2,
			}),
		).toEqual({
			total: 48,
			captain: { element: 8, webName: "Player 8", projection: 7.5 },
		});
	});

	test("allows a goalkeeper captain under points but excludes goalkeepers under xgi", () => {
		const squad = makeSquad({
			1: { points: 9, xgi: 0.9 },
			8: { points: 5, xgi: 0.6 },
		});
		expect(bestLineupProjection(squad, NEXT_GW, "points")).toEqual({
			total: 9 * 2 + 5 + 9 * 2,
			captain: { element: 1, webName: "Player 1", projection: 9 },
		});
		const xgiResult = bestLineupProjection(squad, NEXT_GW, "xgi");
		expect(xgiResult.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 0.6,
		});
		// Base XI: 0.9 (GK) + 0.6 (MID 8) + 9 x 0.2 = 3.3, plus 0.6 captain = 3.9.
		expect(xgiResult.total).toBeCloseTo(3.9);
	});

	test("scores all 15 players plus 1x captain under Bench Boost", () => {
		const squad = makeSquad({
			2: { points: 4 },
			15: { points: 6 },
		});
		// All 15: 13 x 2 + 4 + 6 = 36, plus captain Player 15 (6) = 42.
		expect(
			bestLineupProjection(squad, NEXT_GW, "points", { includeBench: true }),
		).toEqual({
			total: 42,
			captain: { element: 15, webName: "Player 15", projection: 6 },
		});
	});

	test("returns null captain when every player is unavailable, blanking, or zero", () => {
		const squad = makeSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [index + 1, { status: "i" }]),
			),
		);
		expect(bestLineupProjection(squad, NEXT_GW, "points")).toEqual({
			total: 0,
			captain: null,
		});
	});
});

describe("compareTransferScenarios", () => {
	const base = { bank: 0.5, freeTransfers: 1, nextGw: NEXT_GW };

	test("reports only the roll scenario with optimal captaincy without transfers or chip", () => {
		const result = compareTransferScenarios({
			...base,
			squadRows: makeSquad(),
			transfers: [],
		});

		expect(result.metric).toBe("points");
		expect(result.planned).toBeNull();
		expect(result.roll).toMatchObject({
			chip: "none",
			projectedTotal: 24,
			captain: { element: 1, webName: "Player 1", projection: 2 },
			bank: 0.5,
			nextFreeTransfers: 2,
		});
	});

	test("compares one free transfer using the exact selling price and updated captain", () => {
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

		// Roll: 11 x 2 + 2 (Player 1) = 24.
		// Planned: 10 x 2 + 6 + 6 (Player 100) = 32 -> gross +8.
		expect(planned).toEqual({
			transferCount: 1,
			chip: "none",
			projectedTotal: 32,
			captain: { element: 100, webName: "Player 100", projection: 6 },
			grossDelta: 8,
			hitCost: 0,
			netDelta: 8,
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

		// Roll: 24. Planned: (8 x 2 + 3 x 5) + 5 (Player 108) = 36 -> gross +12.
		expect(compare(1)).toMatchObject({
			grossDelta: 12,
			hitCost: 8,
			netDelta: 4,
			nextFreeTransfers: 1,
		});
		expect(compare(2)).toMatchObject({ hitCost: 4, netDelta: 8 });
		expect(compare(5)).toMatchObject({ hitCost: 0, nextFreeTransfers: 3 });
		expect(compare(null)).toMatchObject({
			hitCost: 8,
			nextFreeTransfers: null,
			notes: expect.arrayContaining([
				"Free transfers are unknown, so one is assumed.",
			]),
		});
	});

	test("simulates Wildcard with zero hits, preserved free transfers, and >3 transfers", () => {
		const squad = makeSquad(
			Object.fromEntries([3, 4, 8, 9, 13].map((id) => [id, { sell: 5 }])),
		);
		const transfers = [3, 4, 8, 9, 13].map((element) => {
			const position = squad[element - 1]?.pick.position ?? "MID";
			return plan(
				squad,
				element,
				makeRow(element + 100, { position, points: 5 }),
			);
		});
		const { planned } = compareTransferScenarios({
			...base,
			freeTransfers: 3,
			squadRows: squad,
			transfers,
			chip: "wildcard",
		});

		// Roll: 24. Planned: (6 x 2 + 5 x 5) + 5 (Player 103) = 42 -> gross +18.
		expect(planned).toMatchObject({
			transferCount: 5,
			chip: "wildcard",
			projectedTotal: 42,
			captain: { element: 103, webName: "Player 103", projection: 5 },
			grossDelta: 18,
			hitCost: 0,
			netDelta: 18,
			nextFreeTransfers: 3,
			warnings: [],
			notes: [],
		});
		expect(maxTransfersForChip("wildcard")).toBe(MAX_CHIP_TRANSFERS);
		expect(maxTransfersForChip("none")).toBe(MAX_PLANNED_TRANSFERS);

		// Unknown freeTransfers stays null without assuming 1 FT for hits.
		const unknownFt = compareTransferScenarios({
			...base,
			freeTransfers: null,
			squadRows: squad,
			transfers,
			chip: "wildcard",
		}).planned;
		expect(unknownFt?.hitCost).toBe(0);
		expect(unknownFt?.nextFreeTransfers).toBeNull();
		expect(unknownFt?.notes).toEqual([]);

		// GW38 returns null nextFreeTransfers even on Wildcard.
		const finalGw = compareTransferScenarios({
			...base,
			nextGw: 38,
			freeTransfers: 3,
			squadRows: squad,
			transfers: [],
			chip: "wildcard",
		}).planned;
		expect(finalGw?.nextFreeTransfers).toBeNull();
	});

	test("simulates Free Hit with zero hits, preserved free transfers, and revert note", () => {
		const squad = makeSquad(
			Object.fromEntries([8, 9, 10, 11].map((id) => [id, { sell: 5 }])),
		);
		const transfers = [8, 9, 10, 11].map((element) =>
			plan(squad, element, makeRow(element + 100, { points: 4 })),
		);
		const { planned } = compareTransferScenarios({
			...base,
			freeTransfers: 2,
			squadRows: squad,
			transfers,
			chip: "freehit",
		});

		expect(planned).toMatchObject({
			transferCount: 4,
			chip: "freehit",
			hitCost: 0,
			nextFreeTransfers: 2,
			notes: ["Free Hit reverts to your permanent squad after this gameweek."],
		});
	});

	test("supports zero-transfer chip previews for Bench Boost and Triple Captain", () => {
		const squad = makeSquad({
			13: { points: 8 },
		});
		// Roll: (10 x 2 + 8) + 8 = 36.
		// Bench Boost (0 transfers): (14 x 2 + 8) + 8 = 44 -> +8 from four bench players.
		const bb = compareTransferScenarios({
			...base,
			freeTransfers: 2,
			squadRows: squad,
			transfers: [],
			chip: "bboost",
		});
		expect(bb.roll.projectedTotal).toBe(36);
		expect(bb.planned).toMatchObject({
			transferCount: 0,
			chip: "bboost",
			projectedTotal: 44,
			captain: { element: 13, webName: "Player 13", projection: 8 },
			grossDelta: 8,
			hitCost: 0,
			netDelta: 8,
			nextFreeTransfers: 3,
			warnings: [],
		});

		// Triple Captain (0 transfers): (10 x 2 + 8) + 2 x 8 = 44 -> +8 from extra 1x captain.
		const tc = compareTransferScenarios({
			...base,
			freeTransfers: 2,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
		});
		expect(tc.planned).toMatchObject({
			transferCount: 0,
			chip: "3xc",
			projectedTotal: 44,
			captain: { element: 13, webName: "Player 13", projection: 8 },
			grossDelta: 8,
			hitCost: 0,
			netDelta: 8,
			nextFreeTransfers: 3,
			warnings: [],
		});
	});

	test("applies normal transfer hits alongside Bench Boost and Triple Captain", () => {
		const squad = makeSquad();
		const transfers = [8, 9].map((element) =>
			plan(squad, element, makeRow(element + 100, { points: 6 })),
		);

		const bb = compareTransferScenarios({
			...base,
			freeTransfers: 1,
			squadRows: squad,
			transfers,
			chip: "bboost",
		}).planned;
		// Roll: 24. Planned BB: (13 x 2 + 2 x 6) + 6 = 44 -> gross +20, hit -4, net +16.
		expect(bb).toMatchObject({
			projectedTotal: 44,
			grossDelta: 20,
			hitCost: 4,
			netDelta: 16,
			nextFreeTransfers: 1,
		});

		const tc = compareTransferScenarios({
			...base,
			freeTransfers: 1,
			squadRows: squad,
			transfers,
			chip: "3xc",
		}).planned;
		// Roll: 24. Planned TC: (9 x 2 + 2 x 6) + 2 x 6 = 42 -> gross +18, hit -4, net +14.
		expect(tc).toMatchObject({
			projectedTotal: 42,
			grossDelta: 18,
			hitCost: 4,
			netDelta: 14,
			nextFreeTransfers: 1,
		});
	});

	test("validates chip availability against chipsRemaining", () => {
		const squad = makeSquad();
		const chipsRemaining: FplChipAvailability[] = [
			{
				name: "wildcard",
				label: "Wildcard",
				expires_gw: 19,
				available_from_gw: null,
			},
			{
				name: "freehit",
				label: "Free Hit",
				expires_gw: 19,
				available_from_gw: 21,
			},
		];

		const usedBenchBoost = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "bboost",
			chipsRemaining,
		}).planned;
		expect(usedBenchBoost?.warnings).toContain(
			"Bench Boost has already been used for this half of the season.",
		);

		const deferredFreeHit = compareTransferScenarios({
			...base,
			nextGw: 18,
			squadRows: squad,
			transfers: [],
			chip: "freehit",
			chipsRemaining,
		}).planned;
		expect(deferredFreeHit?.warnings).toContain(
			"Free Hit is unavailable until GW21.",
		);

		const availableFreeHit = compareTransferScenarios({
			...base,
			nextGw: 21,
			squadRows: squad,
			transfers: [],
			chip: "freehit",
			chipsRemaining,
		}).planned;
		expect(availableFreeHit?.warnings).toEqual([]);

		const availableWildcard = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "wildcard",
			chipsRemaining,
		}).planned;
		expect(availableWildcard?.warnings).toEqual([]);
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

	test("falls back to projected xGI for both scenarios with outfield captaincy", () => {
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

		// Roll: 11 x 0.2 + 0.2 (Player 3, first outfielder) = 2.4.
		// Planned: (9 x 0.2 + 2 x 0.7) + 0.7 (Player 100) = 3.9 -> delta 1.5.
		const free = compare(2);
		expect(free.metric).toBe("xgi");
		expect(free.roll.projectedTotal).toBeCloseTo(2.4);
		expect(free.roll.captain).toEqual({
			element: 3,
			webName: "Player 3",
			projection: 0.2,
		});
		expect(free.planned?.netDelta).toBeCloseTo(1.5);

		// Points cannot be taken off an xGI gain.
		const hit = compare(1);
		expect(hit.planned?.grossDelta).toBeCloseTo(1.5);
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

function mockLocalStorage() {
	const storage = new Map<string, string>();
	const localStorageMock: Storage = {
		get length() {
			return storage.size;
		},
		clear: () => storage.clear(),
		getItem: (key) => storage.get(key) ?? null,
		key: (index) => Array.from(storage.keys())[index] ?? null,
		removeItem: (key) => {
			storage.delete(key);
		},
		setItem: (key, value) => {
			storage.set(key, value);
		},
	};
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
	return localStorageMock;
}

describe("transfer plan persistence", () => {
	const KEY = "test-transfer-plan";

	beforeEach(() => {
		mockLocalStorage();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	test("saves, loads, and clears plans with normalised sellingPriceOverride", () => {
		expect(loadTransferPlan(KEY)).toBeNull();

		saveTransferPlan(KEY, {
			chip: "wildcard",
			drafts: [
				{ outElement: 8, inElement: 100, sellingPriceOverride: 7.26 },
				{ outElement: 9, inElement: null, sellingPriceOverride: Number.NaN },
			],
		});

		expect(loadTransferPlan(KEY)).toEqual({
			chip: "wildcard",
			horizon: 1,
			drafts: [
				{ outElement: 8, inElement: 100, sellingPriceOverride: 7.3 },
				{ outElement: 9, inElement: null },
			],
		});

		clearTransferPlan(KEY);
		expect(loadTransferPlan(KEY)).toBeNull();
	});

	test("sanitises corrupted, malformed, or oversized stored payloads", () => {
		window.localStorage.setItem(KEY, "{not valid json");
		expect(loadTransferPlan(KEY)).toBeNull();

		window.localStorage.setItem(KEY, JSON.stringify("string"));
		expect(loadTransferPlan(KEY)).toBeNull();

		window.localStorage.setItem(
			KEY,
			JSON.stringify({ drafts: "nope", chip: "bboost" }),
		);
		expect(loadTransferPlan(KEY)).toBeNull();

		window.localStorage.setItem(
			KEY,
			JSON.stringify({
				chip: "unknown_chip",
				drafts: [
					null,
					42,
					{ outElement: -1, inElement: 3.5, sellingPriceOverride: "bad" },
					{ outElement: 8, inElement: 20, sellingPriceOverride: 150 },
				],
			}),
		);
		expect(loadTransferPlan(KEY)).toEqual({
			chip: "none",
			horizon: 1,
			drafts: [
				{ outElement: null, inElement: null },
				{ outElement: 8, inElement: 20, sellingPriceOverride: 100 },
			],
		});

		const oversized = Array.from({ length: 20 }, (_, i) => ({
			outElement: i + 1,
			inElement: i + 100,
		}));
		saveTransferPlan(KEY, { chip: "freehit", drafts: oversized });
		expect(loadTransferPlan(KEY)?.drafts).toHaveLength(MAX_CHIP_TRANSFERS);

		// Bypass saveTransferPlan to verify loadTransferPlan enforces the cap on raw JSON.
		window.localStorage.setItem(
			KEY,
			JSON.stringify({ chip: "wildcard", drafts: oversized }),
		);
		const loadedRaw = loadTransferPlan(KEY);
		expect(loadedRaw?.chip).toBe("wildcard");
		expect(loadedRaw?.drafts).toHaveLength(MAX_CHIP_TRANSFERS);
		expect(loadedRaw?.drafts[0]).toEqual({ outElement: 1, inElement: 100 });
		expect(loadedRaw?.drafts[MAX_CHIP_TRANSFERS - 1]).toEqual({
			outElement: MAX_CHIP_TRANSFERS,
			inElement: MAX_CHIP_TRANSFERS + 99,
		});
	});

	test("handles SSR environments where window is undefined", () => {
		vi.stubGlobal("window", undefined);
		try {
			expect(loadTransferPlan(KEY)).toBeNull();
			expect(() =>
				saveTransferPlan(KEY, {
					chip: "wildcard",
					drafts: [{ outElement: 8, inElement: 20 }],
				}),
			).not.toThrow();
			expect(() => clearTransferPlan(KEY)).not.toThrow();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	test("swallows localStorage security and quota errors safely", () => {
		Object.defineProperty(window, "localStorage", {
			configurable: true,
			value: {
				getItem: () => {
					throw new DOMException("Denied", "SecurityError");
				},
				setItem: () => {
					throw new DOMException("Full", "QuotaExceededError");
				},
				removeItem: () => {
					throw new DOMException("Denied", "SecurityError");
				},
			},
		});

		expect(loadTransferPlan(KEY)).toBeNull();
		expect(() =>
			saveTransferPlan(KEY, { chip: "bboost", drafts: [] }),
		).not.toThrow();
		expect(() => clearTransferPlan(KEY)).not.toThrow();
	});

	test("detects default empty plans accurately", () => {
		expect(
			isDefaultTransferPlan([{ outElement: null, inElement: null }], "none"),
		).toBe(true);
		expect(isDefaultTransferPlan([], "none")).toBe(true);
		expect(
			isDefaultTransferPlan([{ outElement: null, inElement: null }], "none", 1),
		).toBe(true);
		expect(
			isDefaultTransferPlan([{ outElement: null, inElement: null }], "none", 3),
		).toBe(false);
		expect(
			isDefaultTransferPlan([{ outElement: null, inElement: null }], "bboost"),
		).toBe(false);
		expect(
			isDefaultTransferPlan([{ outElement: 8, inElement: null }], "none"),
		).toBe(false);
		expect(
			isDefaultTransferPlan(
				[
					{ outElement: null, inElement: null },
					{ outElement: null, inElement: null },
				],
				"none",
			),
		).toBe(false);
	});

	test("persists horizon and defaults missing or invalid stored horizon to 1", () => {
		saveTransferPlan(KEY, {
			chip: "none",
			horizon: 5,
			drafts: [{ outElement: 8, inElement: 100 }],
		});
		expect(loadTransferPlan(KEY)).toEqual({
			chip: "none",
			horizon: 5,
			drafts: [{ outElement: 8, inElement: 100 }],
		});

		window.localStorage.setItem(
			KEY,
			JSON.stringify({ chip: "wildcard", drafts: [], horizon: 99 }),
		);
		expect(loadTransferPlan(KEY)).toEqual({
			chip: "wildcard",
			horizon: 1,
			drafts: [],
		});
	});
});

describe("multi-GW horizon projections and chip semantics", () => {
	const base = { bank: 2, freeTransfers: 1, nextGw: NEXT_GW };

	function makeMultiGwSquad(overrides: Record<number, RowOptions> = {}) {
		return POSITIONS.map((position, index) =>
			makeRow(index + 1, {
				position,
				points: 2,
				points3gw: 6,
				points5gw: 10,
				...overrides[index + 1],
			}),
		);
	}

	test("validates horizon values and computes horizonProjection cleanly", () => {
		expect(PLANNER_HORIZONS).toEqual([1, 3, 5]);
		expect(DEFAULT_PLANNER_HORIZON).toBe(1);
		expect(isPlannerHorizon(1)).toBe(true);
		expect(isPlannerHorizon(3)).toBe(true);
		expect(isPlannerHorizon(5)).toBe(true);
		expect(isPlannerHorizon(2)).toBe(false);
		expect(isPlannerHorizon("3")).toBe(false);

		const player = makeRow(8, {
			points: 4,
			points3gw: 13.5,
			points5gw: 22.0,
			xgi: 0.5,
		});
		expect(horizonProjection(player, NEXT_GW, "points", 1)).toBe(4);
		expect(horizonProjection(player, NEXT_GW, "points", 3)).toBe(13.5);
		expect(horizonProjection(player, NEXT_GW, "points", 5)).toBe(22.0);
		expect(horizonProjection(player, NEXT_GW, "xgi", 3)).toBe(0.5);

		// Post-season returns null for multi-GW horizons.
		expect(horizonProjection(player, 39, "points", 3)).toBeNull();
		expect(horizonProjection(player, null, "points", 5)).toBeNull();

		// Unavailable players project 0 even on multi-GW horizons.
		const injured = makeRow(9, {
			status: "i",
			points: 5,
			points3gw: 15,
			points5gw: 25,
		});
		expect(horizonProjection(injured, NEXT_GW, "points", 3)).toBe(0);
		expect(horizonProjection(injured, NEXT_GW, "points", 5)).toBe(0);

		// A player who blanks only in nextGw keeps their multi-GW total for GW+1..GW+h-1.
		const blankNext = makeRow(10, {
			points: 0,
			points3gw: 11.2,
			points5gw: 19.4,
			scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
		});
		expect(horizonProjection(blankNext, NEXT_GW, "points", 1)).toBe(0);
		expect(horizonProjection(blankNext, NEXT_GW, "points", 3)).toBe(11.2);
		expect(horizonProjection(blankNext, NEXT_GW, "points", 5)).toBe(19.4);
	});

	test("scores transfers and Wildcard across 3-GW and 5-GW horizons", () => {
		const squad = makeMultiGwSquad();
		const incoming = makeRow(100, {
			position: "MID",
			points: 5,
			points3gw: 18,
			points5gw: 30,
		});

		// 3-GW roll: 11 x 6 + 6 captain = 72.
		// Planned (1 FT): 10 x 6 + 18 + 18 captain = 96 (+24).
		const threeGw = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, incoming)],
			horizon: 3,
		});
		expect(threeGw.metric).toBe("points");
		expect(threeGw.horizon).toBe(3);
		expect(threeGw.effectiveHorizon).toBe(3);
		expect(threeGw.roll.projectedTotal).toBe(72);
		expect(threeGw.planned?.projectedTotal).toBe(96);
		expect(threeGw.planned?.grossDelta).toBe(24);
		expect(threeGw.planned?.netDelta).toBe(24);

		// 5-GW Wildcard with 2 transfers: 0 hit, preserves FT, evaluates over full 5 GWs.
		const incomingTwo = makeRow(101, {
			position: "FWD",
			points: 4,
			points3gw: 12,
			points5gw: 20,
		});
		const wildcard5 = compareTransferScenarios({
			...base,
			freeTransfers: 2,
			squadRows: squad,
			transfers: [plan(squad, 8, incoming), plan(squad, 13, incomingTwo)],
			chip: "wildcard",
			horizon: 5,
		});
		// Roll 5-GW: 11 x 10 + 10 = 120.
		// Planned 5-GW: 9 x 10 + 30 + 20 + 30 captain = 170 (+50, 0 hit).
		expect(wildcard5.effectiveHorizon).toBe(5);
		expect(wildcard5.roll.projectedTotal).toBe(120);
		expect(wildcard5.planned?.projectedTotal).toBe(170);
		expect(wildcard5.planned?.hitCost).toBe(0);
		expect(wildcard5.planned?.netDelta).toBe(50);
		expect(wildcard5.planned?.nextFreeTransfers).toBe(2);
	});

	test("evaluates Free Hit over 1 GW even when a multi-GW horizon is selected", () => {
		const squad = makeMultiGwSquad();
		const incoming = makeRow(100, {
			position: "MID",
			points: 8,
			points3gw: 10,
			points5gw: 12,
		});

		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [plan(squad, 8, incoming)],
			chip: "freehit",
			horizon: 5,
		});

		expect(result.horizon).toBe(5);
		expect(result.effectiveHorizon).toBe(1);
		// 1-GW roll: 11 x 2 + 2 = 24. Planned: 10 x 2 + 8 + 8 = 36 (+12).
		expect(result.roll.projectedTotal).toBe(24);
		expect(result.planned?.projectedTotal).toBe(36);
		expect(result.planned?.grossDelta).toBe(12);
		expect(result.planned?.notes).toContain(
			"Free Hit lasts one gameweek, so projections are evaluated over 1 GW.",
		);
	});

	test("decomposes Bench Boost into all 15 in GW1 plus best XI over remaining gameweeks", () => {
		// Probe: GK1 is stronger in GW1 (4 vs 2) while GK2 is stronger over the
		// remaining 2 GWs (6 vs 5), so remaining GWs must rotate to GK2.
		const squad = makeMultiGwSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => {
					const id = index + 1;
					if (id === 1) {
						return [id, { points: 4, points3gw: 9 }];
					}
					if (id === 2) {
						return [id, { points: 2, points3gw: 8 }];
					}
					if (id === 8) {
						return [id, { points: 4, points3gw: 12 }];
					}
					return [id, { points: 3, points3gw: 9 }];
				}),
			),
		);

		// Roll GW1: GK1 (4) + 9 x 3 + MID8 (4) + cap GK1 (4) = 39.
		// Roll Remaining: GK2 (6) + 9 x 6 + MID8 (8) + cap MID8 (8) = 76.
		// Roll Total: 39 + 76 = 115.
		// Planned (BB) GW1: GK1 (4) + GK2 (2) + 12 x 3 + MID8 (4) + cap GK1 (4) = 50.
		// Planned (BB) Remaining: 76.
		// Planned Total: 50 + 76 = 126 -> grossDelta = +11 (exact GW1 bench: 2 + 3 + 3 + 3).
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "bboost",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(115);
		expect(result.roll.captain).toEqual({
			element: 1,
			webName: "Player 1",
			projection: 4,
		});
		expect(result.roll.remainingCaptain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 8,
		});
		expect(result.planned?.projectedTotal).toBe(126);
		expect(result.planned?.grossDelta).toBe(11);
		expect(result.planned?.captain).toEqual({
			element: 1,
			webName: "Player 1",
			projection: 4,
		});
		expect(result.planned?.remainingCaptain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 8,
		});
		expect(result.planned?.notes).toContain(
			"Bench Boost scores all 15 players in GW18 only (single-GW chip); remaining gameweeks use the best XI.",
		);
	});

	test("decomposes Triple Captain into GW1 3x captain plus remaining-GW 2x captain without duplicating GW1 captaincy", () => {
		const squad = makeMultiGwSquad({
			// Best 1-GW captain (9.0), remaining 2 GWs = 6.0.
			8: { points: 9.0, points3gw: 15.0 },
			// Best remaining-GW captain (13.0), weaker in GW1 (5.0).
			13: { points: 5.0, points3gw: 18.0 },
		});

		// Roll GW1: 9 x 2 + 9 + 5 + 9 (Player 8) = 41.
		// Roll Remaining: 9 x 4 + 6 + 13 + 13 (Player 13) = 68.
		// Roll Total: 41 + 68 = 109.
		// Planned (TC) GW1: 9 x 2 + 9 + 5 + 2 x 9 (Player 8) = 50.
		// Planned (TC) Remaining: 68.
		// Planned Total: 50 + 68 = 118 -> grossDelta = +9.
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(109);
		expect(result.roll.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 9,
		});
		expect(result.roll.remainingCaptain).toEqual({
			element: 13,
			webName: "Player 13",
			projection: 13,
		});
		expect(result.planned?.projectedTotal).toBe(118);
		expect(result.planned?.grossDelta).toBe(9);
		expect(result.planned?.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 9,
		});
		expect(result.planned?.remainingCaptain).toEqual({
			element: 13,
			webName: "Player 13",
			projection: 13,
		});
		expect(result.planned?.notes).toContain(
			"Triple Captain adds Player 8 (+9.0 xPts) in GW18 only (single-GW chip). Remaining gameweeks captain Player 13.",
		);
	});

	test("benches a next-GW blanker in GW1 and captains them in remaining gameweeks under Triple Captain", () => {
		const squad = makeMultiGwSquad({
			// Player 13: blanks in GW1 (0), best over remaining 2 GWs (18).
			13: {
				points: 0,
				points3gw: 18,
				scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
			},
			// Player 8: best in GW1 (9), remaining 2 GWs = 6.
			8: { points: 9, points3gw: 15 },
		});

		// Roll GW1: 10 x 2 + 9 + 9 (Player 8) = 38 (Player 13 benched on blank).
		// Roll Remaining: 9 x 4 + 6 + 18 + 18 (Player 13) = 78.
		// Roll Total: 38 + 78 = 116.
		// Planned (TC) GW1: 10 x 2 + 9 + 2 x 9 (Player 8) = 47.
		// Planned (TC) Remaining: 78.
		// Planned Total: 47 + 78 = 125 -> grossDelta = +9.
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(116);
		expect(result.planned?.projectedTotal).toBe(125);
		expect(result.planned?.grossDelta).toBe(9);
		expect(result.planned?.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 9,
		});
		expect(result.planned?.remainingCaptain).toEqual({
			element: 13,
			webName: "Player 13",
			projection: 18,
		});
		expect(result.planned?.notes).toContain(
			"Triple Captain adds Player 8 (+9.0 xPts) in GW18 only (single-GW chip). Remaining gameweeks captain Player 13.",
		);
	});

	test("clamps negative synthetic remaining-GW deltas to zero in split chip scoring", () => {
		const squad = makeMultiGwSquad({
			8: { points: 6, points3gw: 5 },
		});
		// Player 8 has gw1 = 6, remaining = max(0, 5 - 6) = 0 (benched in remaining GWs).
		// Roll GW1: 10 x 2 + 6 + 6 = 32. Roll Rem: 11 x 4 + 4 = 48. Total = 80.
		// TC GW1: 10 x 2 + 6 + 12 = 38. TC Rem: 48. Total = 86 (+6).
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
			horizon: 3,
		});

		expect(result.roll.projectedTotal).toBe(80);
		expect(result.planned?.projectedTotal).toBe(86);
		expect(result.planned?.grossDelta).toBe(6);
	});

	test("clamps effectiveHorizon to 1 at GW38 without emitting multi-GW chip notes", () => {
		const gw38Squad = POSITIONS.map((position, index) => {
			const element = index + 1;
			const baseRow = makeRow(element, {
				position,
				points: element === 8 ? 7 : 3,
				points3gw: element === 8 ? 7 : 3,
				points5gw: element === 8 ? 7 : 3,
				scheduledGws: [38],
			});
			return {
				...baseRow,
				form: baseRow.form
					? { ...baseRow.form, expected_points_gw: 38 }
					: undefined,
			};
		});

		const tc = compareTransferScenarios({
			bank: 2,
			freeTransfers: 1,
			nextGw: 38,
			squadRows: gw38Squad,
			transfers: [],
			chip: "3xc",
			horizon: 5,
		});

		expect(tc.horizon).toBe(5);
		expect(tc.effectiveHorizon).toBe(1);
		// Roll: 10 x 3 + 7 + 7 = 44. Planned (TC): 10 x 3 + 7 + 2 x 7 = 51 (+7).
		expect(tc.roll.projectedTotal).toBe(44);
		expect(tc.planned?.projectedTotal).toBe(51);
		expect(tc.planned?.grossDelta).toBe(7);
		expect(tc.planned?.notes).toEqual([]);
	});

	test("falls back to 1-GW xPts or xGI with an explanatory note when multi-GW data is missing", () => {
		const squadMissing3gw = makeSquad({ 8: { points: 6 } });
		const pointsFallback = compareTransferScenarios({
			...base,
			squadRows: squadMissing3gw,
			transfers: [],
			horizon: 3,
		});
		expect(pointsFallback.metric).toBe("points");
		expect(pointsFallback.horizon).toBe(3);
		expect(pointsFallback.effectiveHorizon).toBe(1);
		expect(pointsFallback.roll.notes).toContain(
			"3-GW expected points are unavailable for this squad, so showing 1-GW xPts.",
		);

		const squadMissingAllPoints = makeSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [index + 1, { points: null }]),
			),
		);
		const xgiFallback = compareTransferScenarios({
			...base,
			squadRows: squadMissingAllPoints,
			transfers: [
				plan(
					squadMissingAllPoints,
					8,
					makeRow(100, { points: null, xgi: 0.9 }),
				),
			],
			horizon: 5,
		});
		expect(xgiFallback.metric).toBe("xgi");
		expect(xgiFallback.effectiveHorizon).toBe(1);
		expect(xgiFallback.planned?.notes).toContain(
			"5-GW expected points are unavailable for this squad, so showing 1-GW projected xGI.",
		);
	});

	test.each([
		"bboost",
		"3xc",
	] as const)("suppresses single-GW chip bonus for %s on multi-GW horizon when next-GW xPts are unavailable", (chip) => {
		const squad = makeMultiGwSquad().map((row) => ({
			...row,
			form: row.form
				? {
						...row.form,
						expected_points: null,
						expected_points_gw: NEXT_GW,
						expected_points_3gw: 6,
					}
				: undefined,
		}));

		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip,
			horizon: 3,
		});

		// 3-GW best XI without chip bonus: 11 x 6 + 6 captain = 72.
		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(72);
		expect(result.planned?.projectedTotal).toBe(result.roll.projectedTotal);
		expect(result.planned?.grossDelta).toBe(0);
		expect(result.planned?.notes).toContain(
			"Next-GW expected points are unavailable, so the single-GW chip bonus is not added to the multi-GW total.",
		);
	});

	test("handles a squad player without form during multi-GW split scoring", () => {
		const squad = makeMultiGwSquad().map((row) =>
			row.pick.element === 15 ? { ...row, form: undefined } : row,
		);

		// 14 players have gw1 = 2, rem = 4 (3gw = 6); element 15 has no form (0).
		// Roll: GW1 = 11 x 2 + 2 = 24; Rem = 11 x 4 + 4 = 48; Total = 72.
		// BB: GW1 = 14 x 2 + 0 + 2 = 30; Rem = 48; Total = 78 (+6 from 3 fit bench).
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "bboost",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(72);
		expect(result.planned?.projectedTotal).toBe(78);
		expect(result.planned?.grossDelta).toBe(6);
	});

	test("reports no Triple Captain bonus when every squad player blanks next GW", () => {
		const squad = makeMultiGwSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [
					index + 1,
					{
						points: 0,
						points3gw: 6,
						scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
					},
				]),
			),
		);

		// GW1: all 15 blank -> 0 total, captain null.
		// Rem: 11 x 6 + 6 captain (Player 1) = 72.
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(72);
		expect(result.planned?.projectedTotal).toBe(72);
		expect(result.planned?.grossDelta).toBe(0);
		expect(result.planned?.captain).toBeNull();
		expect(result.planned?.remainingCaptain).toEqual({
			element: 1,
			webName: "Player 1",
			projection: 6,
		});
		expect(result.planned?.notes).toContain(
			"No eligible captain in GW18, so Triple Captain adds no bonus. Remaining gameweeks captain Player 1.",
		);
	});

	test("handles zero remaining-gameweek projections during split scoring", () => {
		const squad = makeMultiGwSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [
					index + 1,
					{ points: 3, points3gw: 3 },
				]),
			),
		);

		// GW1: 11 x 3 + 3 = 36 (roll), 11 x 3 + 6 = 39 (3xc).
		// Rem: all 15 have remaining = 0 -> total 0, remainingCaptain undefined.
		const result = compareTransferScenarios({
			...base,
			squadRows: squad,
			transfers: [],
			chip: "3xc",
			horizon: 3,
		});

		expect(result.effectiveHorizon).toBe(3);
		expect(result.roll.projectedTotal).toBe(36);
		expect(result.planned?.projectedTotal).toBe(39);
		expect(result.planned?.grossDelta).toBe(3);
		expect(result.planned?.captain).toEqual({
			element: 1,
			webName: "Player 1",
			projection: 3,
		});
		expect(result.planned?.remainingCaptain).toBeUndefined();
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

describe("minutes overrides engine", () => {
	test("zeroes a fit starter projection and prevents captaincy when overridden to 0m", () => {
		const squad = makeSquad({
			8: {
				points: 9,
				points3gw: 24,
				points5gw: 40,
				projectedMinutes: 85,
			},
			13: {
				points: 6,
				points3gw: 18,
				points5gw: 30,
				projectedMinutes: 90,
			},
		});
		const overrides = new Map<number, number>([[8, 0]]);

		expect(horizonProjection(squad[7], NEXT_GW, "points", 1, overrides)).toBe(
			0,
		);
		expect(horizonProjection(squad[7], NEXT_GW, "points", 3, overrides)).toBe(
			0,
		);
		expect(horizonProjection(squad[7], NEXT_GW, "points", 5, overrides)).toBe(
			0,
		);

		const lineup = bestLineupProjection(squad, NEXT_GW, "points", {
			minutesOverrides: overrides,
		});
		// Player 8 is benched at 0, Player 13 becomes captain (6).
		// Best XI: 10 x 2 + 6 + 6 captain = 32.
		expect(lineup).toEqual({
			total: 32,
			captain: { element: 13, webName: "Player 13", projection: 6 },
		});
	});

	test("scales fit players proportionally across 1 GW, 3 GW, 5 GW, and xGI", () => {
		const fitMid = makeRow(8, {
			points: 6,
			points3gw: 18,
			points5gw: 30,
			projectedMinutes: 90,
			xgi: 0.9,
			estXgi90: 0.9,
		});

		const half = new Map([[8, 45]]);
		expect(horizonProjection(fitMid, NEXT_GW, "points", 1, half)).toBeCloseTo(
			3,
			9,
		);
		expect(horizonProjection(fitMid, NEXT_GW, "points", 3, half)).toBeCloseTo(
			9,
			9,
		);
		expect(horizonProjection(fitMid, NEXT_GW, "points", 5, half)).toBeCloseTo(
			15,
			9,
		);
		expect(horizonProjection(fitMid, NEXT_GW, "xgi", 1, half)).toBeCloseTo(
			0.45,
			9,
		);

		// Scaling up from 60m baseline to 90m multiplies by 1.5x.
		const rotatedMid = makeRow(9, {
			points: 4,
			points3gw: 12,
			points5gw: 20,
			projectedMinutes: 60,
			xgi: 0.6,
		});
		const fullNinety = new Map([[9, 90]]);
		expect(
			horizonProjection(rotatedMid, NEXT_GW, "points", 1, fullNinety),
		).toBeCloseTo(6, 9);
		expect(
			horizonProjection(rotatedMid, NEXT_GW, "points", 3, fullNinety),
		).toBeCloseTo(18, 9);
		expect(
			horizonProjection(rotatedMid, NEXT_GW, "points", 5, fullNinety),
		).toBeCloseTo(30, 9);
		// Without est_xgi90, xGI falls back to scaling projected_xgi by minutes ratio.
		expect(
			horizonProjection(rotatedMid, NEXT_GW, "xgi", 1, fullNinety),
		).toBeCloseTo(0.9, 9);

		// Caps extreme scale-up on tiny cameo baselines to avoid absurd explosions,
		// including sub-1-minute cameos without a discontinuity at 1m.
		const cameo = makeRow(10, { points: 0.5, projectedMinutes: 2 });
		expect(
			horizonProjection(cameo, NEXT_GW, "points", 1, new Map([[10, 90]])),
		).toBeCloseTo(3.0, 9);

		const subMinuteCameo = makeRow(15, { points: 0.5, projectedMinutes: 0.5 });
		expect(
			horizonProjection(
				subMinuteCameo,
				NEXT_GW,
				"points",
				1,
				new Map([[15, 1]]),
			),
		).toBeCloseTo(1.0, 9);
		expect(
			horizonProjection(
				subMinuteCameo,
				NEXT_GW,
				"points",
				1,
				new Map([[15, 90]]),
			),
		).toBeCloseTo(3.0, 9);

		// Caps est_xgi90 cameo scale-up at 6x (30m effective from 5m baseline)
		// just like the projected_xgi fallback path, while leaving null/0
		// baseline minutes uncapped.
		const cameoXgiRate = makeRow(11, {
			projectedMinutes: 5,
			xgi: 0.05,
			estXgi90: 0.9,
		});
		const cameoXgiFallback = makeRow(12, {
			projectedMinutes: 5,
			xgi: 0.05,
		});
		expect(
			horizonProjection(cameoXgiRate, NEXT_GW, "xgi", 1, new Map([[11, 90]])),
		).toBeCloseTo(0.3, 9);
		expect(
			horizonProjection(
				cameoXgiFallback,
				NEXT_GW,
				"xgi",
				1,
				new Map([[12, 90]]),
			),
		).toBeCloseTo(0.3, 9);

		const zeroBaseXgiRate = makeRow(13, {
			projectedMinutes: 0,
			xgi: 0,
			estXgi90: 0.9,
		});
		const nullBaseXgiRate = makeRow(14, {
			xgi: 0,
			estXgi90: 0.9,
		});
		expect(
			horizonProjection(
				zeroBaseXgiRate,
				NEXT_GW,
				"xgi",
				1,
				new Map([[13, 90]]),
			),
		).toBeCloseTo(0.9, 9);
		expect(
			horizonProjection(
				nullBaseXgiRate,
				NEXT_GW,
				"xgi",
				1,
				new Map([[14, 90]]),
			),
		).toBeCloseTo(0.9, 9);

		// Passing undefined override returns base projection unchanged.
		expect(
			applyMinutesOverride(fitMid, 6, undefined, {
				nextGw: NEXT_GW,
				metric: "points",
				horizon: 1,
			}),
		).toBe(6);
	});

	test("recovers full fit xPts for doubtful players on GW1 and scales remaining GWs cleanly", () => {
		// Fit GW1 = 6.0, 50% doubtful -> live expected_points = 3.0.
		// GW2-3 = 12.0 (6.0 each), so 3-GW = 15.0; GW2-5 = 24.0, so 5-GW = 27.0.
		const saka = makeRow(8, {
			status: "d",
			chance: 50,
			projectedMinutes: 80,
			points: 3.0,
			points3gw: 15.0,
			points5gw: 27.0,
		});

		expect(getBaselineMinutesInfo(saka)).toEqual({
			projectedMinutes: 80,
			effectiveMinutes: 40,
			isDoubtfulAdjusted: true,
		});

		// Continuity at effective baseline (40m): GW1 stays 3.0; remaining GWs halve.
		const atEff = new Map([[8, 40]]);
		expect(horizonProjection(saka, NEXT_GW, "points", 1, atEff)).toBeCloseTo(
			3.0,
			9,
		);
		expect(horizonProjection(saka, NEXT_GW, "points", 3, atEff)).toBeCloseTo(
			9.0,
			9,
		);
		expect(horizonProjection(saka, NEXT_GW, "points", 5, atEff)).toBeCloseTo(
			15.0,
			9,
		);

		// Confirmed fit to start (80m): GW1 doubles to 6.0; remaining GWs stay at fit rate.
		const confirmedFit = new Map([[8, 80]]);
		expect(
			horizonProjection(saka, NEXT_GW, "points", 1, confirmedFit),
		).toBeCloseTo(6.0, 9);
		expect(
			horizonProjection(saka, NEXT_GW, "points", 3, confirmedFit),
		).toBeCloseTo(18.0, 9);
		expect(
			horizonProjection(saka, NEXT_GW, "points", 5, confirmedFit),
		).toBeCloseTo(30.0, 9);

		// Ruled out (0m): zeroes across all horizons.
		const ruledOut = new Map([[8, 0]]);
		expect(horizonProjection(saka, NEXT_GW, "points", 1, ruledOut)).toBe(0);
		expect(horizonProjection(saka, NEXT_GW, "points", 3, ruledOut)).toBe(0);

		// Null chance on doubtful status defaults to 50% just like the backend.
		const nullChanceDoubt = makeRow(9, {
			status: "d",
			chance: null,
			projectedMinutes: 80,
			points: 3.0,
		});
		expect(
			horizonProjection(
				nullChanceDoubt,
				NEXT_GW,
				"points",
				1,
				new Map([[9, 80]]),
			),
		).toBeCloseTo(6.0, 9);

		// 0%-chance doubtful players report 0m effective baseline when live-discounted,
		// and full baseline minutes on explicit snapshots.
		const zeroChanceDoubt = makeRow(10, {
			status: "d",
			chance: 0,
			projectedMinutes: 80,
			points: 0,
		});
		expect(getBaselineMinutesInfo(zeroChanceDoubt)).toEqual({
			projectedMinutes: 80,
			effectiveMinutes: 0,
			isDoubtfulAdjusted: true,
		});
		expect(getBaselineMinutesInfo(zeroChanceDoubt, false)).toEqual({
			projectedMinutes: 80,
			effectiveMinutes: 80,
			isDoubtfulAdjusted: false,
		});
	});

	test("does not divide out doubtful availability factor when isLiveAvailabilityDiscounted is false", () => {
		// On explicit as_of_gw snapshots, backend projections are undiscounted even
		// when currentPlayers still carries live status "d" at 50% chance.
		const sakaSnapshot = makeRow(8, {
			status: "d",
			chance: 50,
			projectedMinutes: 90,
			points: 6.0,
			points3gw: 18.0,
			points5gw: 30.0,
		});

		expect(getBaselineMinutesInfo(sakaSnapshot, false)).toEqual({
			projectedMinutes: 90,
			effectiveMinutes: 90,
			isDoubtfulAdjusted: false,
		});

		const atNinety = new Map([[8, 90]]);
		expect(
			applyMinutesOverride(sakaSnapshot, 6.0, 90, {
				nextGw: NEXT_GW,
				metric: "points",
				horizon: 1,
				isLiveAvailabilityDiscounted: false,
			}),
		).toBeCloseTo(6.0, 9);
		expect(
			horizonProjection(sakaSnapshot, NEXT_GW, "points", 1, atNinety, false),
		).toBeCloseTo(6.0, 9);
		expect(
			horizonProjection(sakaSnapshot, NEXT_GW, "points", 3, atNinety, false),
		).toBeCloseTo(18.0, 9);
		expect(
			horizonProjection(sakaSnapshot, NEXT_GW, "points", 5, atNinety, false),
		).toBeCloseTo(30.0, 9);

		// Scaling down to 45m halves undiscounted 1-GW and multi-GW projections.
		const atFortyFive = new Map([[8, 45]]);
		expect(
			horizonProjection(sakaSnapshot, NEXT_GW, "points", 1, atFortyFive, false),
		).toBeCloseTo(3.0, 9);
		expect(
			horizonProjection(sakaSnapshot, NEXT_GW, "points", 3, atFortyFive, false),
		).toBeCloseTo(9.0, 9);

		const squad = makeSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [
					index + 1,
					{ points: 2, points3gw: 6, projectedMinutes: 90, sell: 5 },
				]),
			),
		);
		squad[7] = makeRow(8, {
			position: "MID",
			status: "d",
			chance: 50,
			projectedMinutes: 90,
			points: 6.0,
			points3gw: 18.0,
			sell: 5,
		});

		const lineup = bestLineupProjection(squad, NEXT_GW, "points", {
			minutesOverrides: atNinety,
			isLiveAvailabilityDiscounted: false,
		});
		// 10 x 2 + 6 + 6 captain = 32 (no 2x inflation to 12).
		expect(lineup.total).toBeCloseTo(32, 9);
		expect(lineup.captain?.projection).toBeCloseTo(6, 9);

		const comparison = compareTransferScenarios({
			squadRows: squad,
			transfers: [],
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
			minutesOverrides: atNinety,
			isLiveAvailabilityDiscounted: false,
		});
		// Roll 3 GW: GW1 (10 x 2 + 6 + 6 = 32) + Rem (10 x 4 + 12 + 12 = 64) = 96.
		// Planned 3xc: 96 + 6 (GW1 TC bonus) = 102.
		expect(comparison.roll.projectedTotal).toBeCloseTo(96, 9);
		expect(comparison.planned?.projectedTotal).toBeCloseTo(102, 9);
		expect(comparison.planned?.grossDelta).toBeCloseTo(6, 9);
	});

	test("keeps blanking GW1 players at 0 on 1 GW while scaling remaining GWs on 3-GW and 5-GW", () => {
		const blanker = makeRow(8, {
			points: 0,
			points3gw: 12.0,
			points5gw: 24.0,
			projectedMinutes: 80,
			estXgi90: 0.9,
			scheduledGws: [NEXT_GW + 1, NEXT_GW + 2],
		});
		const overrides = new Map([[8, 90]]);

		expect(horizonProjection(blanker, NEXT_GW, "points", 1, overrides)).toBe(0);
		expect(horizonProjection(blanker, NEXT_GW, "xgi", 1, overrides)).toBe(0);
		// Remaining GWs scale by 90/80 = 1.125x.
		expect(
			horizonProjection(blanker, NEXT_GW, "points", 3, overrides),
		).toBeCloseTo(13.5, 9);
		expect(
			horizonProjection(blanker, NEXT_GW, "points", 5, overrides),
		).toBeCloseTo(27.0, 9);
	});

	test("handles returning players still flagged unavailable without hallucinating zeroed xPts", () => {
		// Live API already zeroed expected_points -> stays 0 for xPts, but xGI uses est_xgi90.
		const zeroedInjured = makeRow(8, {
			status: "i",
			points: 0,
			projectedMinutes: 80,
			estXgi90: 0.9,
		});
		expect(
			horizonProjection(
				zeroedInjured,
				NEXT_GW,
				"points",
				1,
				new Map([[8, 80]]),
			),
		).toBe(0);
		expect(
			horizonProjection(zeroedInjured, NEXT_GW, "xgi", 1, new Map([[8, 80]])),
		).toBeCloseTo(0.8, 9);

		// Unzeroed expected_points on a stale unavailable flag scales and becomes captain-eligible.
		const squad = makeSquad({
			8: { status: "i", points: 7.0, projectedMinutes: 80 },
		});
		const lineup = bestLineupProjection(squad, NEXT_GW, "points", {
			minutesOverrides: new Map([[8, 80]]),
		});
		expect(lineup.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 7,
		});
	});

	test("applies minutesOverrides consistently to both roll and planned under split multi-GW chips", () => {
		const squad = makeSquad(
			Object.fromEntries(
				Array.from({ length: 15 }, (_, index) => [
					index + 1,
					{
						points: 2,
						points3gw: 6,
						projectedMinutes: 80,
						sell: 5,
					},
				]),
			),
		);
		// Boost squad player 8 (MID) who is doubtful 50% (3.0 GW1, 15.0 3GW).
		squad[7] = makeRow(8, {
			position: "MID",
			status: "d",
			chance: 50,
			points: 3.0,
			points3gw: 15.0,
			projectedMinutes: 80,
			sell: 5,
		});
		// Bench player 15 (FWD) has 4.0 GW1, 12.0 3GW at 80m.
		squad[14] = makeRow(15, {
			position: "FWD",
			points: 4.0,
			points3gw: 12.0,
			projectedMinutes: 80,
			sell: 5,
		});
		const incoming = makeRow(100, {
			position: "MID",
			points: 5.0,
			points3gw: 15.0,
			projectedMinutes: 80,
			price: 5,
		});

		// Override Player 8 to 80m (fit: GW1 = 6.0, Rem = 12.0) and Player 15 to 0m (benched).
		const overrides = new Map<number, number>([
			[8, 80],
			[15, 0],
		]);

		const bb = compareTransferScenarios({
			squadRows: squad,
			transfers: [plan(squad, 9, incoming)],
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "bboost",
			horizon: 3,
			minutesOverrides: overrides,
		});
		// Roll split:
		// GW1 XI: Player 8 (6) + 10 x 2 + cap 6 = 32.
		// Rem XI: Player 8 (12) + 10 x 4 + cap 12 = 64. Total roll = 96.
		// Planned (9 -> 100, BB):
		// GW1 all 15: Player 8 (6) + Player 100 (5) + 12 x 2 + Player 15 (0) + cap 6 = 41.
		// Rem XI: Player 8 (12) + Player 100 (10) + 9 x 4 + cap 12 = 70. Total planned = 111.
		expect(bb.roll.projectedTotal).toBeCloseTo(96, 9);
		expect(bb.planned?.projectedTotal).toBeCloseTo(111, 9);
		expect(bb.planned?.grossDelta).toBeCloseTo(15, 9);

		const tc = compareTransferScenarios({
			squadRows: squad,
			transfers: [plan(squad, 9, incoming)],
			bank: 0.5,
			freeTransfers: 1,
			nextGw: NEXT_GW,
			chip: "3xc",
			horizon: 3,
			minutesOverrides: overrides,
		});
		// Roll: 96.
		// Planned (9 -> 100, TC):
		// GW1 XI: Player 8 (6) + Player 100 (5) + 9 x 2 + 2x cap (12) = 41.
		// Rem XI: Player 8 (12) + Player 100 (10) + 9 x 4 + 1x cap (12) = 70. Total = 111.
		expect(tc.roll.projectedTotal).toBeCloseTo(96, 9);
		expect(tc.planned?.projectedTotal).toBeCloseTo(111, 9);
		expect(tc.planned?.grossDelta).toBeCloseTo(15, 9);
		expect(tc.planned?.captain).toEqual({
			element: 8,
			webName: "Player 8",
			projection: 18,
		});
	});
});

describe("minutesOverrides persistence and sanitisation", () => {
	const KEY = "test-xmins-plan";

	beforeEach(() => {
		mockLocalStorage();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	test("round-trips valid minutesOverrides and rejects invalid keys and out-of-range values", () => {
		saveTransferPlan(KEY, {
			drafts: [{ outElement: 8, inElement: 100 }],
			chip: "none",
			horizon: 3,
			minutesOverrides: {
				"8": 0,
				"13": 90,
				"14": 60,
				"-1": 45,
				"0": 45,
				"01": 45,
				abc: 45,
				"15": -5,
				"16": 95,
				"17": Number.NaN,
				"18": 45.5,
			},
		});

		expect(loadTransferPlan(KEY)).toEqual({
			drafts: [{ outElement: 8, inElement: 100 }],
			chip: "none",
			horizon: 3,
			minutesOverrides: { "8": 0, "13": 90, "14": 60 },
		});

		// Caps entries at MAX_MINUTES_OVERRIDES.
		const oversized: Record<string, number> = {};
		for (let i = 1; i <= MAX_MINUTES_OVERRIDES + 10; i += 1) {
			oversized[String(i)] = 60;
		}
		expect(Object.keys(sanitiseMinutesOverrides(oversized))).toHaveLength(
			MAX_MINUTES_OVERRIDES,
		);

		// Clamping helper for UI input normalisation.
		expect(normaliseMinutesOverride(-5)).toBe(0);
		expect(normaliseMinutesOverride(-0)).toBe(0);
		expect(normaliseMinutesOverride(45.4)).toBe(45);
		expect(normaliseMinutesOverride(45.6)).toBe(46);
		expect(normaliseMinutesOverride(120)).toBe(90);
		expect(normaliseMinutesOverride(Number.NaN)).toBeNull();
	});

	test("loads legacy stored plans without minutesOverrides cleanly and updates isDefaultTransferPlan", () => {
		window.localStorage.setItem(
			KEY,
			JSON.stringify({
				drafts: [{ outElement: 8, inElement: null }],
				chip: "none",
				horizon: 1,
			}),
		);
		expect(loadTransferPlan(KEY)).toEqual({
			drafts: [{ outElement: 8, inElement: null }],
			chip: "none",
			horizon: 1,
		});

		const emptyDraft = [{ outElement: null, inElement: null }];
		expect(isDefaultTransferPlan(emptyDraft, "none", 1, {})).toBe(true);
		expect(isDefaultTransferPlan(emptyDraft, "none", 1, new Map())).toBe(true);
		expect(isDefaultTransferPlan(emptyDraft, "none", 1, { "8": 0 })).toBe(
			false,
		);
		expect(
			isDefaultTransferPlan(emptyDraft, "none", 1, new Map([[8, 60]])),
		).toBe(false);
	});
});
