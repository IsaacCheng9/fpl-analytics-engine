import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
} from "../api";
import { MAX_GAMEWEEK } from "../components/FixtureStrip";
import {
	roundTo1Decimal,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
} from "../state";
import { MAX_PLAYERS_PER_CLUB } from "./filters";
import { formatChipLabel, normaliseActiveChip } from "./fplChip";
import { isUnavailableStatus } from "./playerStatus";
import {
	effectiveProjection,
	hasBlankNextGw,
	MIN_FORMATION_COUNT,
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
	squadMetric,
} from "./squadInsights";

export const MAX_PLANNED_TRANSFERS = 3;
export const MAX_CHIP_TRANSFERS = 15;
export const POINTS_PER_HIT = 4;
const MAX_FREE_TRANSFERS = 5;
const OUTFIELD_STARTERS = 10;
const FLOAT_EPSILON = 1e-9;

export type PlannerChip = "none" | "wildcard" | "freehit" | "bboost" | "3xc";

export const PLANNER_CHIPS: readonly PlannerChip[] = [
	"none",
	"wildcard",
	"freehit",
	"bboost",
	"3xc",
];

export type PlannerCaptain = {
	element: number;
	webName: string;
	projection: number;
};

// One row of the planner form, which may be only partly filled in.
export type TransferDraft = {
	outElement: number | null;
	inElement: number | null;
	sellingPriceOverride?: number | null;
};

export type PersistedTransferPlan = {
	drafts: TransferDraft[];
	chip: PlannerChip;
};

export type PlannedTransfer = {
	outgoing: SquadInsightRow;
	incoming: SquadInsightRow;
	sellingPriceOverride?: number | null;
};

export type TransferScenario = {
	transferCount: number;
	chip: PlannerChip;
	projectedTotal: number | null;
	captain: PlannerCaptain | null;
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

type PlayingPosition = "GK" | "DEF" | "MID" | "FWD";

type ScoredPlayer = {
	element: number;
	webName: string;
	position: PlayingPosition;
	projection: number | null;
	value: number;
	captainEligible: boolean;
};

export type LineupProjection = {
	total: number | null;
	captain: PlannerCaptain | null;
};

// Add up prices in whole tenths, since 0.1 has no exact binary representation.
function toTenths(price: number): number {
	return Math.round(price * 10);
}

function isPlayingPosition(
	position: string | null,
): position is PlayingPosition {
	return (
		position === "GK" ||
		position === "DEF" ||
		position === "MID" ||
		position === "FWD"
	);
}

export function isPlannerChip(value: unknown): value is PlannerChip {
	return (
		value === "none" ||
		value === "wildcard" ||
		value === "freehit" ||
		value === "bboost" ||
		value === "3xc"
	);
}

export function maxTransfersForChip(chip: PlannerChip): number {
	return chip === "wildcard" || chip === "freehit"
		? MAX_CHIP_TRANSFERS
		: MAX_PLANNED_TRANSFERS;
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

function sanitiseElementId(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value > 0
		? value
		: null;
}

function sanitiseDraft(value: unknown): TransferDraft | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const candidate = value as Record<string, unknown>;
	const outElement = sanitiseElementId(candidate.outElement);
	const inElement = sanitiseElementId(candidate.inElement);
	const override = normaliseSellingPriceOverride(
		typeof candidate.sellingPriceOverride === "number"
			? candidate.sellingPriceOverride
			: null,
	);
	return override !== null
		? { outElement, inElement, sellingPriceOverride: override }
		: { outElement, inElement };
}

export function isDefaultTransferPlan(
	drafts: readonly TransferDraft[],
	chip: PlannerChip,
): boolean {
	if (chip !== "none") {
		return false;
	}
	if (drafts.length === 0) {
		return true;
	}
	if (drafts.length > 1) {
		return false;
	}
	const only = drafts[0];
	return (
		only.outElement === null &&
		only.inElement === null &&
		normaliseSellingPriceOverride(only.sellingPriceOverride) === null
	);
}

export function loadTransferPlan(
	storageKey: string,
): PersistedTransferPlan | null {
	if (typeof window === "undefined") {
		return null;
	}
	let raw: string | null;
	try {
		raw = window.localStorage.getItem(storageKey);
	} catch {
		return null;
	}
	if (raw === null) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}
	const record = parsed as Record<string, unknown>;
	if (!Array.isArray(record.drafts)) {
		return null;
	}
	const chip = isPlannerChip(record.chip) ? record.chip : "none";
	const drafts: TransferDraft[] = [];
	for (const entry of record.drafts) {
		if (drafts.length >= MAX_CHIP_TRANSFERS) {
			break;
		}
		const clean = sanitiseDraft(entry);
		if (clean !== null) {
			drafts.push(clean);
		}
	}
	return { drafts, chip };
}

export function saveTransferPlan(
	storageKey: string,
	plan: PersistedTransferPlan,
): void {
	if (typeof window === "undefined") {
		return;
	}
	const chip: PlannerChip = isPlannerChip(plan.chip) ? plan.chip : "none";
	const drafts: TransferDraft[] = [];
	for (const entry of plan.drafts) {
		if (drafts.length >= MAX_CHIP_TRANSFERS) {
			break;
		}
		const clean = sanitiseDraft(entry);
		if (clean !== null) {
			drafts.push(clean);
		}
	}
	try {
		window.localStorage.setItem(storageKey, JSON.stringify({ drafts, chip }));
	} catch {
		// Ignore storage quota or security errors.
	}
}

export function clearTransferPlan(storageKey: string): void {
	if (typeof window === "undefined") {
		return;
	}
	try {
		window.localStorage.removeItem(storageKey);
	} catch {
		// Ignore storage security errors.
	}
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

function compareCaptains(left: PlannerCaptain, right: PlannerCaptain): number {
	const diff = right.projection - left.projection;
	if (Math.abs(diff) > FLOAT_EPSILON) {
		return diff;
	}
	return left.element - right.element;
}

function pickBetterCaptain(
	candidates: readonly (PlannerCaptain | null)[],
): PlannerCaptain | null {
	let best: PlannerCaptain | null = null;
	for (const candidate of candidates) {
		if (candidate === null) {
			continue;
		}
		if (best === null || compareCaptains(candidate, best) < 0) {
			best = candidate;
		}
	}
	return best;
}

function scoreSquadRows(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	metric: SquadMetric,
): ScoredPlayer[] {
	const scored: ScoredPlayer[] = [];
	for (const row of rows) {
		const position = playerPosition(row);
		if (!isPlayingPosition(position)) {
			continue;
		}
		const projection = effectiveProjection(row, nextGw, metric);
		const status = (row.current ?? row.form)?.status ?? null;
		const isAvailable =
			!isUnavailableStatus(status) && !hasBlankNextGw(row, nextGw);
		const positionEligible = metric === "points" || position !== "GK";
		const captainEligible =
			isAvailable && positionEligible && projection !== null && projection > 0;
		scored.push({
			element: row.pick.element,
			webName: playerName(row),
			position,
			projection,
			value: projection ?? 0,
			captainEligible,
		});
	}
	return scored;
}

function toCaptain(player: ScoredPlayer): PlannerCaptain {
	return {
		element: player.element,
		webName: player.webName,
		projection: player.value,
	};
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
	return bestLineupProjection(rows, nextGw, metric, {
		captainBonusMultiplier: 0,
		includeBench: false,
	}).total;
}

// Compute the optimal projected total and optimal captain across every legal
// formation (or all 15 players when Bench Boost is active). Adding 1x captain
// normally (or 2x under Triple Captain) within each legal formation guarantees
// the exact optimum.
export function bestLineupProjection(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	metric: SquadMetric,
	{
		captainBonusMultiplier = 1,
		includeBench = false,
	}: {
		captainBonusMultiplier?: number;
		includeBench?: boolean;
	} = {},
): LineupProjection {
	if (rows.length === 0) {
		return { total: null, captain: null };
	}
	const scored = scoreSquadRows(rows, nextGw, metric);
	if (scored.every(({ projection }) => projection === null)) {
		return { total: null, captain: null };
	}

	const byPosition: Record<PlayingPosition, ScoredPlayer[]> = {
		GK: [],
		DEF: [],
		MID: [],
		FWD: [],
	};
	for (const player of scored) {
		byPosition[player.position].push(player);
	}

	const comparePlayers = (left: ScoredPlayer, right: ScoredPlayer): number => {
		const diff = right.value - left.value;
		if (Math.abs(diff) > FLOAT_EPSILON) {
			return diff;
		}
		if (left.captainEligible !== right.captainEligible) {
			return right.captainEligible ? 1 : -1;
		}
		return left.element - right.element;
	};

	const prefixTotals: Record<PlayingPosition, number[]> = {
		GK: [0],
		DEF: [0],
		MID: [0],
		FWD: [0],
	};
	const prefixCaptains: Record<PlayingPosition, (PlannerCaptain | null)[]> = {
		GK: [null],
		DEF: [null],
		MID: [null],
		FWD: [null],
	};

	for (const pos of ["GK", "DEF", "MID", "FWD"] as const) {
		const players = byPosition[pos];
		players.sort(comparePlayers);
		let runningTotal = 0;
		let runningCaptain: PlannerCaptain | null = null;
		for (const player of players) {
			runningTotal += player.value;
			prefixTotals[pos].push(runningTotal);
			if (player.captainEligible) {
				runningCaptain = pickBetterCaptain([runningCaptain, toCaptain(player)]);
			}
			prefixCaptains[pos].push(runningCaptain);
		}
	}

	const hasLegalFormation =
		byPosition.GK.length >= 1 &&
		byPosition.DEF.length >= MIN_FORMATION_COUNT.DEF &&
		byPosition.MID.length >= MIN_FORMATION_COUNT.MID &&
		byPosition.FWD.length >= MIN_FORMATION_COUNT.FWD &&
		byPosition.DEF.length + byPosition.MID.length + byPosition.FWD.length >=
			OUTFIELD_STARTERS;

	if (!hasLegalFormation) {
		return { total: null, captain: null };
	}

	if (includeBench) {
		const baseTotal = scored.reduce((sum, player) => sum + player.value, 0);
		const captain = pickBetterCaptain(
			scored
				.filter((player) => player.captainEligible)
				.map((player) => toCaptain(player)),
		);
		const bonus = captain ? captain.projection * captainBonusMultiplier : 0;
		return { total: baseTotal + bonus, captain };
	}

	const { GK, DEF, MID, FWD } = prefixTotals;
	let bestTotal: number | null = null;
	let bestCaptain: PlannerCaptain | null = null;

	for (let def = MIN_FORMATION_COUNT.DEF; def < DEF.length; def += 1) {
		for (let mid = MIN_FORMATION_COUNT.MID; mid < MID.length; mid += 1) {
			const fwd = OUTFIELD_STARTERS - def - mid;
			if (GK.length < 2 || fwd < MIN_FORMATION_COUNT.FWD || fwd >= FWD.length) {
				continue;
			}
			const baseTotal = GK[1] + DEF[def] + MID[mid] + FWD[fwd];
			const captain = pickBetterCaptain([
				prefixCaptains.GK[1],
				prefixCaptains.DEF[def],
				prefixCaptains.MID[mid],
				prefixCaptains.FWD[fwd],
			]);
			const total =
				baseTotal + (captain ? captain.projection * captainBonusMultiplier : 0);

			if (bestTotal === null) {
				bestTotal = total;
				bestCaptain = captain;
				continue;
			}
			const diff = total - bestTotal;
			if (diff > FLOAT_EPSILON) {
				bestTotal = total;
				bestCaptain = captain;
			} else if (Math.abs(diff) <= FLOAT_EPSILON && captain !== null) {
				if (bestCaptain === null || compareCaptains(captain, bestCaptain) < 0) {
					bestTotal = total;
					bestCaptain = captain;
				}
			}
		}
	}

	return { total: bestTotal, captain: bestCaptain };
}

function nextFreeTransfers(
	freeTransfers: number | null,
	transferCount: number,
	nextGw: number | null,
	chip: PlannerChip = "none",
): number | null {
	if (freeTransfers === null || (nextGw !== null && nextGw >= MAX_GAMEWEEK)) {
		return null;
	}
	// FPL 2024-25+ rule: Wildcard and Free Hit preserve saved free transfers
	// unchanged without consuming them or adding +1 for the following gameweek.
	if (chip === "wildcard" || chip === "freehit") {
		return freeTransfers;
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

function chipAvailabilityWarnings(
	chip: PlannerChip,
	chipsRemaining: readonly FplChipAvailability[] | null,
	nextGw: number | null,
): string[] {
	if (chip === "none" || chipsRemaining === null) {
		return [];
	}
	const availability = chipsRemaining.find(
		(entry) => normaliseActiveChip(entry.name) === chip,
	);
	const label = availability?.label ?? formatChipLabel(chip) ?? chip;
	if (!availability) {
		return [`${label} has already been used for this half of the season.`];
	}
	if (
		availability.available_from_gw != null &&
		nextGw !== null &&
		nextGw < availability.available_from_gw
	) {
		return [
			`${label} is unavailable until GW${availability.available_from_gw}.`,
		];
	}
	return [];
}

// Compare rolling the transfer with making the planned ones (and optional chip)
// for nextGw. Both scenarios use one unit, and project the best XI (or all 15
// players under Bench Boost) plus optimal captaincy. Assume one free transfer
// when the real number is unknown and hits apply.
export function compareTransferScenarios({
	squadRows,
	transfers,
	bank,
	freeTransfers,
	nextGw,
	chip = "none",
	chipsRemaining = null,
}: {
	squadRows: readonly SquadInsightRow[];
	transfers: readonly PlannedTransfer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
	chip?: PlannerChip;
	chipsRemaining?: readonly FplChipAvailability[] | null;
}): ScenarioComparison {
	const metric = squadMetric(
		[...squadRows, ...transfers.map((transfer) => transfer.incoming)],
		nextGw,
	);
	const rollLineup = bestLineupProjection(squadRows, nextGw, metric, {
		captainBonusMultiplier: 1,
		includeBench: false,
	});
	const roll: TransferScenario = {
		transferCount: 0,
		chip: "none",
		projectedTotal: rollLineup.total,
		captain: rollLineup.captain,
		grossDelta: null,
		hitCost: 0,
		netDelta: null,
		bank,
		estimatedBudget: false,
		nextFreeTransfers: nextFreeTransfers(freeTransfers, 0, nextGw, "none"),
		warnings: [],
		notes: [],
	};
	if (transfers.length === 0 && chip === "none") {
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
	const plannedLineup = bestLineupProjection(plannedRows, nextGw, metric, {
		captainBonusMultiplier: chip === "3xc" ? 2 : 1,
		includeBench: chip === "bboost",
	});
	const projectedTotal = plannedLineup.total;
	const grossDelta =
		projectedTotal !== null && rollLineup.total !== null
			? projectedTotal - rollLineup.total
			: null;
	const waivesHits = chip === "wildcard" || chip === "freehit";
	const hitCost = waivesHits
		? 0
		: Math.max(0, transfers.length - (freeTransfers ?? 1)) * POINTS_PER_HIT;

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
	warnings.push(...chipAvailabilityWarnings(chip, chipsRemaining, nextGw));
	if (chip === "freehit") {
		notes.push("Free Hit reverts to your permanent squad after this gameweek.");
	}
	if (freeTransfers === null && transfers.length > 0 && !waivesHits) {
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
			chip,
			projectedTotal,
			captain: plannedLineup.captain,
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
				chip,
			),
			warnings,
			notes,
		},
	};
}
