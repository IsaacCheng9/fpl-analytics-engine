import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
} from "../api";
import { MAX_GAMEWEEK } from "../components/FixtureStrip";
import { MAX_PLAYERS_PER_CLUB } from "./filters";
import { formatChipLabel, normaliseActiveChip } from "./fplChip";
import {
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
	squadMetric,
} from "./squadInsights";
import {
	bestLineupProjection,
	DEFAULT_PLANNER_HORIZON,
	hasMultiGwPoints,
	horizonProjection,
	type MinutesOverrides,
	type PlannerCaptain,
	type PlannerHorizon,
	type SplitLineupProjection,
	solveSplitLineup,
} from "./transferPlannerLineup";
import {
	MAX_CHIP_TRANSFERS,
	normaliseSellingPriceOverride,
	type PlannerChip,
	type TransferDraft,
} from "./transferPlannerStorage";

export {
	type ApplyMinutesOverrideOptions,
	applyMinutesOverride,
	type BaselineMinutesInfo,
	bestLineupProjection,
	bestStartingXiTotal,
	DEFAULT_PLANNER_HORIZON,
	getBaselineMinutesInfo,
	horizonProjection,
	isPlannerHorizon,
	type LineupProjection,
	MINUTES_OVERRIDE_MAX,
	MINUTES_OVERRIDE_MIN,
	type MinutesOverrides,
	PLANNER_HORIZONS,
	type PlannerCaptain,
	type PlannerHorizon,
} from "./transferPlannerLineup";
export {
	clearTransferPlan,
	isDefaultTransferPlan,
	isPlannerChip,
	type LoadedTransferPlan,
	loadTransferPlan,
	MAX_CHIP_TRANSFERS,
	MAX_MINUTES_OVERRIDES,
	normaliseMinutesOverride,
	normaliseSellingPriceOverride,
	type PersistedTransferPlan,
	type PlannerChip,
	sanitiseMinutesOverrides,
	saveTransferPlan,
	setTransferSellingPriceOverride,
	type TransferDraft,
} from "./transferPlannerStorage";

export const MAX_PLANNED_TRANSFERS = 3;
export const POINTS_PER_HIT = 4;
const MAX_FREE_TRANSFERS = 5;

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
	remainingCaptain?: PlannerCaptain | null;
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
	horizon: PlannerHorizon;
	effectiveHorizon: PlannerHorizon;
	roll: TransferScenario;
	planned: TransferScenario | null;
};

// Add up prices in whole tenths, since 0.1 has no exact binary representation.
function toTenths(price: number): number {
	return Math.round(price * 10);
}

export function maxTransfersForChip(chip: PlannerChip): number {
	return chip === "wildcard" || chip === "freehit"
		? MAX_CHIP_TRANSFERS
		: MAX_PLANNED_TRANSFERS;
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
// across the selected horizon starting at nextGw. Single-GW chips are scored
// honestly on multi-GW horizons: Free Hit reverts to 1 GW, while Bench Boost
// and Triple Captain decompose both roll and planned lineups into nextGw plus
// the remaining gameweeks so the chip only affects nextGw.
export function compareTransferScenarios({
	squadRows,
	transfers,
	bank,
	freeTransfers,
	nextGw,
	chip = "none",
	chipsRemaining = null,
	horizon = DEFAULT_PLANNER_HORIZON,
	minutesOverrides,
	isLiveAvailabilityDiscounted = true,
}: {
	squadRows: readonly SquadInsightRow[];
	transfers: readonly PlannedTransfer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
	chip?: PlannerChip;
	chipsRemaining?: readonly FplChipAvailability[] | null;
	horizon?: PlannerHorizon;
	minutesOverrides?: MinutesOverrides;
	isLiveAvailabilityDiscounted?: boolean;
}): ScenarioComparison {
	const allCandidateRows = [
		...squadRows,
		...transfers.map((transfer) => transfer.incoming),
	];
	const sharedNotes: string[] = [];
	let metric: SquadMetric;
	let effectiveHorizon: PlannerHorizon;

	if (horizon !== 1 && nextGw !== null && nextGw >= MAX_GAMEWEEK) {
		effectiveHorizon = 1;
		metric = squadMetric(allCandidateRows, nextGw);
	} else if (horizon !== 1 && chip === "freehit") {
		effectiveHorizon = 1;
		metric = squadMetric(allCandidateRows, nextGw);
		sharedNotes.push(
			"Free Hit lasts one gameweek, so projections are evaluated over 1 GW.",
		);
	} else if (horizon !== 1) {
		if (hasMultiGwPoints(allCandidateRows, nextGw, horizon)) {
			effectiveHorizon = horizon;
			metric = "points";
		} else {
			effectiveHorizon = 1;
			metric = squadMetric(allCandidateRows, nextGw);
			sharedNotes.push(
				metric === "points"
					? `${horizon}-GW expected points are unavailable for this squad, so showing 1-GW xPts.`
					: `${horizon}-GW expected points are unavailable for this squad, so showing 1-GW projected xGI.`,
			);
		}
	} else {
		effectiveHorizon = 1;
		metric = squadMetric(allCandidateRows, nextGw);
	}

	const isSingleGwChipOnMultiGw =
		effectiveHorizon > 1 && (chip === "bboost" || chip === "3xc");
	const canSplitNextGw =
		isSingleGwChipOnMultiGw &&
		metric === "points" &&
		squadMetric(allCandidateRows, nextGw) === "points";

	const rollLineup: SplitLineupProjection = canSplitNextGw
		? solveSplitLineup(squadRows, nextGw, effectiveHorizon, {
				captainBonusMultiplier: 1,
				includeBench: false,
				minutesOverrides,
				isLiveAvailabilityDiscounted,
			}).combined
		: bestLineupProjection(squadRows, nextGw, metric, {
				captainBonusMultiplier: 1,
				includeBench: false,
				horizon: effectiveHorizon,
				minutesOverrides,
				isLiveAvailabilityDiscounted,
			});
	const roll: TransferScenario = {
		transferCount: 0,
		chip: "none",
		projectedTotal: rollLineup.total,
		captain: rollLineup.captain,
		...(rollLineup.remainingCaptain !== undefined
			? { remainingCaptain: rollLineup.remainingCaptain }
			: {}),
		grossDelta: null,
		hitCost: 0,
		netDelta: null,
		bank,
		estimatedBudget: false,
		nextFreeTransfers: nextFreeTransfers(freeTransfers, 0, nextGw, "none"),
		warnings: [],
		notes: [...sharedNotes],
	};
	if (transfers.length === 0 && chip === "none") {
		return { metric, horizon, effectiveHorizon, roll, planned: null };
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
	const warnings: string[] = [];
	const notes: string[] = [...sharedNotes];

	let projectedTotal: number | null;
	let plannedCaptain: PlannerCaptain | null;
	let plannedRemainingCaptain: PlannerCaptain | undefined;
	if (canSplitNextGw && chip === "bboost") {
		const plannedSplit = solveSplitLineup(
			plannedRows,
			nextGw,
			effectiveHorizon,
			{
				captainBonusMultiplier: 1,
				includeBench: true,
				minutesOverrides,
				isLiveAvailabilityDiscounted,
			},
		);
		projectedTotal = plannedSplit.combined.total;
		plannedCaptain = plannedSplit.combined.captain;
		plannedRemainingCaptain = plannedSplit.combined.remainingCaptain;
		const gwLabel =
			nextGw !== null ? `in GW${nextGw}` : "for the next gameweek";
		notes.push(
			`Bench Boost scores all 15 players ${gwLabel} only (single-GW chip); remaining gameweeks use the best XI.`,
		);
	} else if (canSplitNextGw && chip === "3xc") {
		const plannedSplit = solveSplitLineup(
			plannedRows,
			nextGw,
			effectiveHorizon,
			{
				captainBonusMultiplier: 2,
				includeBench: false,
				minutesOverrides,
				isLiveAvailabilityDiscounted,
			},
		);
		projectedTotal = plannedSplit.combined.total;
		plannedCaptain = plannedSplit.combined.captain;
		plannedRemainingCaptain = plannedSplit.combined.remainingCaptain;
		const gwLabel =
			nextGw !== null ? `in GW${nextGw}` : "for the next gameweek";
		const gw1Cap = plannedSplit.gw1.captain;
		const remCap = plannedSplit.remaining.captain;
		const remSuffix =
			remCap !== null && (gw1Cap === null || remCap.element !== gw1Cap.element)
				? ` Remaining gameweeks captain ${remCap.webName}.`
				: "";
		if (gw1Cap !== null) {
			notes.push(
				`Triple Captain adds ${gw1Cap.webName} (+${gw1Cap.projection.toFixed(1)} xPts) ${gwLabel} only (single-GW chip).${remSuffix}`,
			);
		} else {
			notes.push(
				`No eligible captain ${gwLabel}, so Triple Captain adds no bonus.${remSuffix}`,
			);
		}
	} else if (isSingleGwChipOnMultiGw) {
		const plannedLineup = bestLineupProjection(plannedRows, nextGw, metric, {
			captainBonusMultiplier: 1,
			includeBench: false,
			horizon: effectiveHorizon,
			minutesOverrides,
			isLiveAvailabilityDiscounted,
		});
		projectedTotal = plannedLineup.total;
		plannedCaptain = plannedLineup.captain;
		notes.push(
			"Next-GW expected points are unavailable, so the single-GW chip bonus is not added to the multi-GW total.",
		);
	} else {
		const plannedLineup = bestLineupProjection(plannedRows, nextGw, metric, {
			captainBonusMultiplier: chip === "3xc" ? 2 : 1,
			includeBench: chip === "bboost",
			horizon: effectiveHorizon,
			minutesOverrides,
			isLiveAvailabilityDiscounted,
		});
		projectedTotal = plannedLineup.total;
		plannedCaptain = plannedLineup.captain;
	}
	const grossDelta =
		projectedTotal !== null && rollLineup.total !== null
			? projectedTotal - rollLineup.total
			: null;
	const waivesHits = chip === "wildcard" || chip === "freehit";
	const hitCost = waivesHits
		? 0
		: Math.max(0, transfers.length - (freeTransfers ?? 1)) * POINTS_PER_HIT;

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
		if (
			horizonProjection(
				incoming,
				nextGw,
				metric,
				effectiveHorizon,
				minutesOverrides,
				isLiveAvailabilityDiscounted,
			) === null
		) {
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
		horizon,
		effectiveHorizon,
		roll,
		planned: {
			transferCount: transfers.length,
			chip,
			projectedTotal,
			captain: plannedCaptain,
			...(plannedRemainingCaptain !== undefined
				? { remainingCaptain: plannedRemainingCaptain }
				: {}),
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
