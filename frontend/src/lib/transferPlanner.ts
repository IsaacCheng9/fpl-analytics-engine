import type { CurrentPlayerContext, FormPlayer } from "../api";
import { MAX_GAMEWEEK } from "../components/FixtureStrip";
import {
	roundTo1Decimal,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
} from "../state";
import { MAX_PLAYERS_PER_CLUB } from "./filters";
import {
	effectiveProjection,
	MIN_FORMATION_COUNT,
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
	squadMetric,
} from "./squadInsights";

export const MAX_PLANNED_TRANSFERS = 3;
export const POINTS_PER_HIT = 4;
const MAX_FREE_TRANSFERS = 5;
const OUTFIELD_STARTERS = 10;

// One row of the planner form, which may be only partly filled in.
export type TransferDraft = {
	outElement: number | null;
	inElement: number | null;
	sellingPriceOverride?: number | null;
};

export type PlannedTransfer = {
	outgoing: SquadInsightRow;
	incoming: SquadInsightRow;
	sellingPriceOverride?: number | null;
};

export type TransferScenario = {
	transferCount: number;
	projectedTotal: number | null;
	grossDelta: number | null;
	hitCost: number;
	// Null when a points hit cannot be taken off a projected xGI gain.
	netDelta: number | null;
	bank: number | null;
	// True when bank still depends on at least one un-overridden market-price
	// estimate for an outgoing player.
	estimatedBudget: boolean;
	nextFreeTransfers: number | null;
	// Broken FPL rules, which would stop the manager making the transfers.
	warnings: string[];
	// Assumptions behind the figures.
	notes: string[];
};

export type ScenarioComparison = {
	metric: SquadMetric;
	roll: TransferScenario;
	planned: TransferScenario | null;
};

// Add up prices in whole tenths, since 0.1 has no exact binary representation.
function toTenths(price: number): number {
	return Math.round(price * 10);
}

export function normaliseSellingPriceOverride(
	value: number | null | undefined,
): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return null;
	}
	const clamped = Math.min(
		Math.max(value, SELLING_PRICE_MIN),
		SELLING_PRICE_MAX,
	);
	const rounded = roundTo1Decimal(clamped);
	return rounded === 0 ? 0 : rounded;
}

export function setTransferSellingPriceOverride<
	T extends { sellingPriceOverride?: number | null },
>(transfer: T, override: number | null | undefined): T {
	const normalised = normaliseSellingPriceOverride(override);
	if (normalised === null) {
		const { sellingPriceOverride: _, ...rest } = transfer;
		return rest as T;
	}
	return { ...transfer, sellingPriceOverride: normalised };
}

export function sellingPrice(
	row: SquadInsightRow,
	override?: number | null,
): number | null {
	return (
		normaliseSellingPriceOverride(override) ??
		row.pick.selling_price ??
		row.current?.price ??
		null
	);
}

// Match complete drafts to players, skipping any that a refreshed squad has
// made impossible: a sold or already owned player, or a different position.
export function resolveTransfers(
	drafts: readonly TransferDraft[],
	squadRows: readonly SquadInsightRow[],
	currentByElement: ReadonlyMap<number, CurrentPlayerContext>,
	formByElement: ReadonlyMap<number, FormPlayer>,
): PlannedTransfer[] {
	const squad = new Map(squadRows.map((row) => [row.pick.element, row]));
	const used = new Set<number>();
	const transfers: PlannedTransfer[] = [];
	for (const { outElement, inElement, sellingPriceOverride } of drafts) {
		if (outElement === null || inElement === null) {
			continue;
		}
		const outgoing = squad.get(outElement);
		const current = currentByElement.get(inElement);
		if (
			outgoing === undefined ||
			current === undefined ||
			squad.has(inElement) ||
			used.has(outElement) ||
			used.has(inElement) ||
			current.position !== playerPosition(outgoing)
		) {
			continue;
		}
		used.add(outElement).add(inElement);
		const override = normaliseSellingPriceOverride(sellingPriceOverride);
		transfers.push({
			outgoing,
			incoming: {
				pick: {
					element: current.element,
					web_name: current.web_name,
					position: current.position,
					team_name: current.team_name,
					squad_position: outgoing.pick.squad_position,
					multiplier: outgoing.pick.multiplier,
					is_captain: false,
					is_vice_captain: false,
					is_starting: outgoing.pick.is_starting,
				},
				current,
				form: formByElement.get(inElement),
			},
			...(override !== null ? { sellingPriceOverride: override } : {}),
		});
	}
	return transfers;
}

// Total the best legal Starting XI: one goalkeeper and ten outfielders within
// the formation minimums. Taking the top players of each position for every
// legal formation is exhaustive, as positions only interact through counts.
// Count a missing projection as 0, and return null without a legal XI or any
// projection at all.
export function bestStartingXiTotal(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	metric: SquadMetric,
): number | null {
	// Hold running totals, so entry n is the best total from n players.
	const totals = { GK: [0], DEF: [0], MID: [0], FWD: [0] };
	const projected = rows.map((row) => ({
		position: playerPosition(row),
		projection: effectiveProjection(row, nextGw, metric),
	}));
	if (projected.every(({ projection }) => projection === null)) {
		return null;
	}
	projected.sort(
		(left, right) => (right.projection ?? 0) - (left.projection ?? 0),
	);
	for (const { position, projection } of projected) {
		if (
			position === "GK" ||
			position === "DEF" ||
			position === "MID" ||
			position === "FWD"
		) {
			const running = totals[position];
			running.push(running[running.length - 1] + (projection ?? 0));
		}
	}

	const { GK, DEF, MID, FWD } = totals;
	let best: number | null = null;
	for (let def = MIN_FORMATION_COUNT.DEF; def < DEF.length; def += 1) {
		for (let mid = MIN_FORMATION_COUNT.MID; mid < MID.length; mid += 1) {
			const fwd = OUTFIELD_STARTERS - def - mid;
			if (GK.length < 2 || fwd < MIN_FORMATION_COUNT.FWD || fwd >= FWD.length) {
				continue;
			}
			const total = GK[1] + DEF[def] + MID[mid] + FWD[fwd];
			best = best === null ? total : Math.max(best, total);
		}
	}
	return best;
}

function nextFreeTransfers(
	freeTransfers: number | null,
	transferCount: number,
	nextGw: number | null,
): number | null {
	if (freeTransfers === null || (nextGw !== null && nextGw >= MAX_GAMEWEEK)) {
		return null;
	}
	return Math.min(
		MAX_FREE_TRANSFERS,
		Math.max(0, freeTransfers - transferCount) + 1,
	);
}

function clubLimitWarnings(rows: readonly SquadInsightRow[]): string[] {
	const counts = new Map<string, number>();
	for (const row of rows) {
		const team = row.current?.team_name ?? row.pick.team_name;
		if (team !== null) {
			counts.set(team, (counts.get(team) ?? 0) + 1);
		}
	}
	return Array.from(counts)
		.filter(([, count]) => count > MAX_PLAYERS_PER_CLUB)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(
			([team, count]) =>
				`${team} would have ${count} players (limit ${MAX_PLAYERS_PER_CLUB}).`,
		);
}

// Compare rolling the transfer with making the planned ones for nextGw. Both
// scenarios use one unit, and project the best XI rather than the picked one.
// Assume one free transfer when the real number is unknown.
export function compareTransferScenarios({
	squadRows,
	transfers,
	bank,
	freeTransfers,
	nextGw,
}: {
	squadRows: readonly SquadInsightRow[];
	transfers: readonly PlannedTransfer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
}): ScenarioComparison {
	const metric = squadMetric(
		[...squadRows, ...transfers.map((transfer) => transfer.incoming)],
		nextGw,
	);
	const rollTotal = bestStartingXiTotal(squadRows, nextGw, metric);
	const roll: TransferScenario = {
		transferCount: 0,
		projectedTotal: rollTotal,
		grossDelta: null,
		hitCost: 0,
		netDelta: null,
		bank,
		estimatedBudget: false,
		nextFreeTransfers: nextFreeTransfers(freeTransfers, 0, nextGw),
		warnings: [],
		notes: [],
	};
	if (transfers.length === 0) {
		return { metric, roll, planned: null };
	}

	const incomingByOutgoing = new Map(
		transfers.map(({ outgoing, incoming }) => [
			outgoing.pick.element,
			incoming,
		]),
	);
	const plannedRows = squadRows.map(
		(row) => incomingByOutgoing.get(row.pick.element) ?? row,
	);
	const projectedTotal = bestStartingXiTotal(plannedRows, nextGw, metric);
	const grossDelta =
		projectedTotal !== null && rollTotal !== null
			? projectedTotal - rollTotal
			: null;
	const hitCost =
		Math.max(0, transfers.length - (freeTransfers ?? 1)) * POINTS_PER_HIT;

	const warnings: string[] = [];
	const notes: string[] = [];
	let bankTenths: number | null = toTenths(bank);
	let hasEstimatedSellPrice = false;
	for (const { outgoing, incoming, sellingPriceOverride } of transfers) {
		const override = normaliseSellingPriceOverride(sellingPriceOverride);
		const sell = sellingPrice(outgoing, override);
		const buy = incoming.current?.price ?? null;
		for (const [row, price] of [
			[outgoing, sell],
			[incoming, buy],
		] as const) {
			if (price === null) {
				warnings.push(
					`${playerName(row)} has no price, so the budget is unknown.`,
				);
			}
		}
		if (
			override === null &&
			sell !== null &&
			outgoing.pick.selling_price == null
		) {
			hasEstimatedSellPrice = true;
			notes.push(
				`${playerName(outgoing)}'s selling price is estimated from the market price, so it may be lower.`,
			);
		}
		if (effectiveProjection(incoming, nextGw, metric) === null) {
			notes.push(
				`${playerName(incoming)} has no projection, so counts as zero.`,
			);
		}
		bankTenths =
			bankTenths === null || sell === null || buy === null
				? null
				: bankTenths + toTenths(sell) - toTenths(buy);
	}
	if (bankTenths !== null && bankTenths < 0) {
		warnings.push(`Over budget by \u00a3${(-bankTenths / 10).toFixed(1)}m.`);
	}
	warnings.push(...clubLimitWarnings(plannedRows));
	if (freeTransfers === null) {
		notes.push("Free transfers are unknown, so one is assumed.");
	}
	if (metric === "xgi" && hitCost > 0) {
		notes.push(
			"Expected points do not cover this gameweek, so the hit cannot be taken off the projected xGI gain.",
		);
	}

	return {
		metric,
		roll,
		planned: {
			transferCount: transfers.length,
			projectedTotal,
			grossDelta,
			hitCost,
			netDelta:
				grossDelta === null || (metric === "xgi" && hitCost > 0)
					? null
					: grossDelta - hitCost,
			bank: bankTenths === null ? null : bankTenths / 10,
			estimatedBudget: bankTenths !== null && hasEstimatedSellPrice,
			nextFreeTransfers: nextFreeTransfers(
				freeTransfers,
				transfers.length,
				nextGw,
			),
			warnings,
			notes,
		},
	};
}
