import type { CurrentPlayerContext, FormPlayer } from "../api";
import { MAX_PLAYERS_PER_CLUB } from "./filters";
import { isUnavailableStatus } from "./playerStatus";
import {
	hasBlankNextGw,
	isSeasonOver,
	MIN_FORMATION_COUNT,
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
	squadMetric,
} from "./squadInsights";
import {
	compareTransferScenarios,
	DEFAULT_PLANNER_HORIZON,
	horizonProjection,
	type MinutesOverrides,
	normaliseSellingPriceOverride,
	type PlannerChip,
	type PlannerHorizon,
	POINTS_PER_HIT,
	resolveTransfers,
	sellingPrice,
	type TransferDraft,
} from "./transferPlanner";

export const DEFAULT_SUGGESTION_LIMIT = 5;

const FLOAT_EPSILON = 1e-9;
const OUTFIELD_STARTERS = 10;
const MIN_POINTS_NET_GAIN = 0.05;
const MIN_XGI_NET_GAIN = 0.005;
const MAX_ONE_TRANSFER_INCOMING_PER_OUT = 20;
const MAX_ONE_TRANSFER_GW1_INCOMING_PER_OUT = 10;
const MAX_TWO_TRANSFER_INCOMING_PRIMARY = 8;
const MAX_TWO_TRANSFER_INCOMING_GW1 = 4;
const MAX_TWO_TRANSFER_INCOMING_ENABLERS = 2;
const MAX_TWO_TRANSFER_EVALUATIONS = 500;
const TWO_TRANSFER_SAFETY_EPSILON_POINTS = 0.25;
const TWO_TRANSFER_SAFETY_EPSILON_XGI = 0.025;

type PlayingPosition = "GK" | "DEF" | "MID" | "FWD";

export type TransferSuggestionCount = 1 | 2;

export type SellingPriceOverrides =
	| ReadonlyMap<number, number | null | undefined>
	| Readonly<Record<number, number | null | undefined>>;

export type TransferSuggestionLeg = {
	outElement: number;
	outName: string;
	inElement: number;
	inName: string;
	position: PlayingPosition;
	sellPrice: number;
	buyPrice: number;
};

export type TransferSuggestion = {
	id: string;
	legs: TransferSuggestionLeg[];
	metric: SquadMetric;
	effectiveHorizon: PlannerHorizon;
	grossDelta: number;
	hitCost: number;
	netDelta: number;
	bankAfter: number;
	estimatedBudget: boolean;
	drafts: TransferDraft[];
};

export type SuggestTransfersParams = {
	squadRows: readonly SquadInsightRow[];
	currentPlayers: readonly CurrentPlayerContext[];
	formPlayers: readonly FormPlayer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
	chip?: PlannerChip;
	horizon?: PlannerHorizon;
	transferCount?: TransferSuggestionCount;
	limit?: number;
	sellingPriceOverrides?: SellingPriceOverrides | null;
	minutesOverrides?: MinutesOverrides | null;
	isLiveAvailabilityDiscounted?: boolean;
};

type FastSquadSlot = {
	position: PlayingPosition;
	value: number;
	captainEligible: boolean;
	gw1Value: number;
	gw1CaptainEligible: boolean;
	remValue: number;
	remCaptainEligible: boolean;
	hasValidGw1: boolean;
};

type PositionScratch = {
	values: Float64Array;
	eligible: Uint8Array;
	prefixSum: Float64Array;
	prefixCap: Float64Array;
	length: number;
};

type OutgoingCandidate = {
	row: SquadInsightRow;
	squadSlotIndex: number;
	element: number;
	name: string;
	position: PlayingPosition;
	team: string | null;
	sellPrice: number;
	sellTenths: number;
	override: number | null;
	isUnavailable: boolean;
	isDoubtful: boolean;
};

type IncomingCandidate = {
	current: CurrentPlayerContext;
	element: number;
	name: string;
	position: PlayingPosition;
	team: string | null;
	buyPrice: number;
	buyTenths: number;
	projection: number;
	gw1Projection: number;
	slot: FastSquadSlot;
};

type PairCandidate = {
	outA: OutgoingCandidate;
	inA: IncomingCandidate;
	outB: OutgoingCandidate;
	inB: IncomingCandidate;
	fastDelta: number;
	remainingBankTenths: number;
	unavailableOutgoingCount: number;
	doubtfulOutgoingCount: number;
};

type RankedSuggestion = {
	suggestion: TransferSuggestion;
	unavailableOutgoingCount: number;
	doubtfulOutgoingCount: number;
};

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

function getSellingPriceOverride(
	overrides: SellingPriceOverrides | null | undefined,
	element: number,
): number | null {
	if (overrides == null) {
		return null;
	}
	const raw =
		overrides instanceof Map
			? overrides.get(element)
			: (overrides as Readonly<Record<number, number | null | undefined>>)[
					element
				];
	return normaliseSellingPriceOverride(raw);
}

type ClubMinPrice = {
	team: string | null;
	minPriceTenths: number;
};

// Precompute the cheapest incoming price per club sorted ascending so
// per-pair minimum price lookup checks at most a few clubs with zero array copies.
function buildClubMinPrices(
	candidates: readonly IncomingCandidate[],
): ClubMinPrice[] {
	const minByClub = new Map<string | null, number>();
	for (const candidate of candidates) {
		const existing = minByClub.get(candidate.team);
		if (existing === undefined || candidate.buyTenths < existing) {
			minByClub.set(candidate.team, candidate.buyTenths);
		}
	}
	const entries: ClubMinPrice[] = [];
	for (const [team, minPriceTenths] of minByClub) {
		entries.push({ team, minPriceTenths });
	}
	entries.sort((left, right) => left.minPriceTenths - right.minPriceTenths);
	return entries;
}

function findMinPriceTenthsForPair(
	minPriceEntries: readonly ClubMinPrice[],
	clubCounts: ReadonlyMap<string, number>,
	outA: OutgoingCandidate,
	outB: OutgoingCandidate,
): number | null {
	for (const entry of minPriceEntries) {
		if (isSingleLegClubLegal(clubCounts, outA, outB, entry.team)) {
			return entry.minPriceTenths;
		}
	}
	return null;
}

function findTopAffordablePriceTenths(
	candidates: readonly IncomingCandidate[] | null,
	clubCounts: ReadonlyMap<string, number>,
	outA: OutgoingCandidate,
	outB: OutgoingCandidate,
	maxBuyTenths: number,
): number | null {
	if (candidates === null) {
		return null;
	}
	for (const candidate of candidates) {
		if (
			candidate.buyTenths <= maxBuyTenths &&
			isSingleLegClubLegal(clubCounts, outA, outB, candidate.team)
		) {
			return candidate.buyTenths;
		}
	}
	return null;
}

function isSingleLegClubLegal(
	clubCounts: ReadonlyMap<string, number>,
	outA: OutgoingCandidate,
	outB: OutgoingCandidate,
	team: string | null,
): boolean {
	if (team === null) {
		return true;
	}
	const countAfterOuts =
		(clubCounts.get(team) ?? 0) -
		(outA.team === team ? 1 : 0) -
		(outB.team === team ? 1 : 0);
	return countAfterOuts + 1 <= MAX_PLAYERS_PER_CLUB;
}

// Gather incoming candidates for one leg of a 2-transfer pair: top affordable
// horizon options, optional top 1-GW options for multi-GW single-GW chips, and
// budget enablers that can fund the top option on the paired leg.
function selectIncomingForPairLeg(
	eligible: readonly IncomingCandidate[],
	clubCounts: ReadonlyMap<string, number>,
	outA: OutgoingCandidate,
	outB: OutgoingCandidate,
	combinedBudgetTenths: number,
	pairedMinPriceTenths: number,
	pairedTopPriceTenths: number | null,
	eligibleGw1?: readonly IncomingCandidate[] | null,
	pairedTopGw1PriceTenths?: number | null,
): IncomingCandidate[] {
	const maxBuyTenths = combinedBudgetTenths - pairedMinPriceTenths;
	const chosen: IncomingCandidate[] = [];
	const chosenIds = new Set<number>();

	for (const candidate of eligible) {
		if (chosen.length >= MAX_TWO_TRANSFER_INCOMING_PRIMARY) {
			break;
		}
		if (
			candidate.buyTenths <= maxBuyTenths &&
			!chosenIds.has(candidate.element) &&
			isSingleLegClubLegal(clubCounts, outA, outB, candidate.team)
		) {
			chosen.push(candidate);
			chosenIds.add(candidate.element);
		}
	}

	if (eligibleGw1 != null) {
		let addedGw1 = 0;
		for (const candidate of eligibleGw1) {
			if (addedGw1 >= MAX_TWO_TRANSFER_INCOMING_GW1) {
				break;
			}
			if (
				candidate.buyTenths <= maxBuyTenths &&
				!chosenIds.has(candidate.element) &&
				isSingleLegClubLegal(clubCounts, outA, outB, candidate.team)
			) {
				chosen.push(candidate);
				chosenIds.add(candidate.element);
				addedGw1 += 1;
			}
		}
	}

	const addEnablers = (topPriceTenths: number | null | undefined) => {
		if (topPriceTenths == null) {
			return;
		}
		const enablerMaxBuyTenths = combinedBudgetTenths - topPriceTenths;
		let addedEnablers = 0;
		for (const candidate of eligible) {
			if (addedEnablers >= MAX_TWO_TRANSFER_INCOMING_ENABLERS) {
				break;
			}
			if (
				candidate.buyTenths <= enablerMaxBuyTenths &&
				!chosenIds.has(candidate.element) &&
				isSingleLegClubLegal(clubCounts, outA, outB, candidate.team)
			) {
				chosen.push(candidate);
				chosenIds.add(candidate.element);
				addedEnablers += 1;
			}
		}
	};

	addEnablers(pairedTopPriceTenths);
	if (
		pairedTopGw1PriceTenths != null &&
		(pairedTopPriceTenths === null ||
			pairedTopGw1PriceTenths > pairedTopPriceTenths)
	) {
		addEnablers(pairedTopGw1PriceTenths);
	}

	return chosen;
}

// Compare two candidate pairs in best-first order (negative means left is better).
function comparePairCandidates(
	left: PairCandidate,
	right: PairCandidate,
): number {
	const gainDiff = right.fastDelta - left.fastDelta;
	if (Math.abs(gainDiff) > FLOAT_EPSILON) {
		return gainDiff;
	}
	if (left.remainingBankTenths !== right.remainingBankTenths) {
		return right.remainingBankTenths - left.remainingBankTenths;
	}
	if (left.unavailableOutgoingCount !== right.unavailableOutgoingCount) {
		return right.unavailableOutgoingCount - left.unavailableOutgoingCount;
	}
	if (left.doubtfulOutgoingCount !== right.doubtfulOutgoingCount) {
		return right.doubtfulOutgoingCount - left.doubtfulOutgoingCount;
	}
	if (left.outA.element !== right.outA.element) {
		return left.outA.element - right.outA.element;
	}
	if (left.outB.element !== right.outB.element) {
		return left.outB.element - right.outB.element;
	}
	if (left.inA.element !== right.inA.element) {
		return left.inA.element - right.inA.element;
	}
	return left.inB.element - right.inB.element;
}

// Return true when a candidate with raw fields would strictly beat an existing
// worst entry in the bounded top-K heap, avoiding PairCandidate allocation for
// the vast majority of rejected pairs.
function beatsWorstPair(
	worst: PairCandidate,
	fastDelta: number,
	remainingBankTenths: number,
	unavailableOutgoingCount: number,
	doubtfulOutgoingCount: number,
	outAElement: number,
	outBElement: number,
	inAElement: number,
	inBElement: number,
): boolean {
	const gainDiff = worst.fastDelta - fastDelta;
	if (Math.abs(gainDiff) > FLOAT_EPSILON) {
		return gainDiff < 0;
	}
	if (remainingBankTenths !== worst.remainingBankTenths) {
		return remainingBankTenths > worst.remainingBankTenths;
	}
	if (unavailableOutgoingCount !== worst.unavailableOutgoingCount) {
		return unavailableOutgoingCount > worst.unavailableOutgoingCount;
	}
	if (doubtfulOutgoingCount !== worst.doubtfulOutgoingCount) {
		return doubtfulOutgoingCount > worst.doubtfulOutgoingCount;
	}
	if (outAElement !== worst.outA.element) {
		return outAElement < worst.outA.element;
	}
	if (outBElement !== worst.outB.element) {
		return outBElement < worst.outB.element;
	}
	if (inAElement !== worst.inA.element) {
		return inAElement < worst.inA.element;
	}
	return inBElement < worst.inB.element;
}

// Maintain a bounded heap where index 0 is the worst (largest under
// comparePairCandidates) entry among the retained top K candidates.
function pushTopPairHeap(
	heap: PairCandidate[],
	candidate: PairCandidate,
	capacity: number,
): void {
	if (heap.length < capacity) {
		let index = heap.length;
		heap.push(candidate);
		while (index > 0) {
			const parent = (index - 1) >> 1;
			if (comparePairCandidates(heap[index], heap[parent]) <= 0) {
				break;
			}
			const tmp = heap[parent];
			heap[parent] = heap[index];
			heap[index] = tmp;
			index = parent;
		}
		return;
	}
	heap[0] = candidate;
	let index = 0;
	const length = heap.length;
	while (true) {
		const left = (index << 1) + 1;
		if (left >= length) {
			break;
		}
		const right = left + 1;
		let worstChild = left;
		if (right < length && comparePairCandidates(heap[right], heap[left]) > 0) {
			worstChild = right;
		}
		if (comparePairCandidates(heap[worstChild], heap[index]) <= 0) {
			break;
		}
		const tmp = heap[index];
		heap[index] = heap[worstChild];
		heap[worstChild] = tmp;
		index = worstChild;
	}
}

function exceedsClubLimitAfterPair(
	clubCounts: ReadonlyMap<string, number>,
	outA: OutgoingCandidate,
	inA: IncomingCandidate,
	outB: OutgoingCandidate,
	inB: IncomingCandidate,
): boolean {
	const checkTeam = (team: string | null): boolean => {
		if (team === null) {
			return false;
		}
		let count = clubCounts.get(team) ?? 0;
		if (outA.team === team) {
			count -= 1;
		}
		if (outB.team === team) {
			count -= 1;
		}
		if (inA.team === team) {
			count += 1;
		}
		if (inB.team === team) {
			count += 1;
		}
		return count > MAX_PLAYERS_PER_CLUB;
	};
	return checkTeam(inA.team) || (inB.team !== inA.team && checkTeam(inB.team));
}

function compareRankedSuggestions(
	leftEntry: RankedSuggestion,
	rightEntry: RankedSuggestion,
): number {
	const left = leftEntry.suggestion;
	const right = rightEntry.suggestion;
	const netDiff = right.netDelta - left.netDelta;
	if (Math.abs(netDiff) > FLOAT_EPSILON) {
		return netDiff;
	}
	const grossDiff = right.grossDelta - left.grossDelta;
	if (Math.abs(grossDiff) > FLOAT_EPSILON) {
		return grossDiff;
	}
	const bankDiff = right.bankAfter - left.bankAfter;
	if (Math.abs(bankDiff) > FLOAT_EPSILON) {
		return bankDiff;
	}
	if (
		leftEntry.unavailableOutgoingCount !== rightEntry.unavailableOutgoingCount
	) {
		return (
			rightEntry.unavailableOutgoingCount - leftEntry.unavailableOutgoingCount
		);
	}
	if (leftEntry.doubtfulOutgoingCount !== rightEntry.doubtfulOutgoingCount) {
		return rightEntry.doubtfulOutgoingCount - leftEntry.doubtfulOutgoingCount;
	}
	const legCount = Math.min(left.legs.length, right.legs.length);
	for (let index = 0; index < legCount; index += 1) {
		const outDiff = left.legs[index].outElement - right.legs[index].outElement;
		if (outDiff !== 0) {
			return outDiff;
		}
	}
	for (let index = 0; index < legCount; index += 1) {
		const inDiff = left.legs[index].inElement - right.legs[index].inElement;
		if (inDiff !== 0) {
			return inDiff;
		}
	}
	return left.id.localeCompare(right.id);
}

function makePositionScratch(capacity: number): PositionScratch {
	return {
		values: new Float64Array(capacity),
		eligible: new Uint8Array(capacity),
		prefixSum: new Float64Array(capacity + 1),
		prefixCap: new Float64Array(capacity + 1),
		length: 0,
	};
}

// Sort a tiny per-position buffer descending by value (breaking ties within
// FLOAT_EPSILON in favour of captain-eligible players) and compute prefix
// sums plus running best eligible captain values.
function sortAndPrefixPosition(scratch: PositionScratch): void {
	const { values, eligible, prefixSum, prefixCap, length } = scratch;
	for (let i = 1; i < length; i += 1) {
		const val = values[i];
		const elig = eligible[i];
		let j = i - 1;
		while (j >= 0) {
			const prevVal = values[j];
			const diff = val - prevVal;
			if (
				diff > FLOAT_EPSILON ||
				(Math.abs(diff) <= FLOAT_EPSILON && elig > eligible[j])
			) {
				values[j + 1] = prevVal;
				eligible[j + 1] = eligible[j];
				j -= 1;
			} else {
				break;
			}
		}
		values[j + 1] = val;
		eligible[j + 1] = elig;
	}

	prefixSum[0] = 0;
	prefixCap[0] = 0;
	let runningSum = 0;
	let runningCap = 0;
	for (let i = 0; i < length; i += 1) {
		const val = values[i];
		runningSum += val;
		prefixSum[i + 1] = runningSum;
		if (eligible[i] === 1 && val > runningCap) {
			runningCap = val;
		}
		prefixCap[i + 1] = runningCap;
	}
}

// Build an allocation-light numeric squad scorer that mirrors
// compareTransferScenarios across legal formations, captain eligibility,
// 1-GW chips, and two-stage split multi-GW chips without double-counting GW1.
function createFastSquadScorer(
	baseSlots: readonly FastSquadSlot[],
	chip: PlannerChip,
	effectiveHorizon: PlannerHorizon,
	canSplitBaseline: boolean,
): (
	idxA: number,
	inA: FastSquadSlot,
	idxB: number,
	inB: FastSquadSlot,
) => number {
	const counts: Record<PlayingPosition, number> = {
		GK: 0,
		DEF: 0,
		MID: 0,
		FWD: 0,
	};
	for (const slot of baseSlots) {
		counts[slot.position] += 1;
	}
	const gkScratch = makePositionScratch(counts.GK);
	const defScratch = makePositionScratch(counts.DEF);
	const midScratch = makePositionScratch(counts.MID);
	const fwdScratch = makePositionScratch(counts.FWD);
	const workingSlots = [...baseSlots];

	const scoreStage = (
		stage: "main" | "gw1" | "rem",
		captainBonusMultiplier: number,
		includeBench: boolean,
	): number => {
		if (includeBench) {
			let total = 0;
			let bestCap = 0;
			for (let i = 0; i < workingSlots.length; i += 1) {
				const slot = workingSlots[i];
				const val =
					stage === "gw1"
						? slot.gw1Value
						: stage === "rem"
							? slot.remValue
							: slot.value;
				const elig =
					stage === "gw1"
						? slot.gw1CaptainEligible
						: stage === "rem"
							? slot.remCaptainEligible
							: slot.captainEligible;
				total += val;
				if (elig && val > bestCap) {
					bestCap = val;
				}
			}
			return total + bestCap * captainBonusMultiplier;
		}

		gkScratch.length = 0;
		defScratch.length = 0;
		midScratch.length = 0;
		fwdScratch.length = 0;
		for (let i = 0; i < workingSlots.length; i += 1) {
			const slot = workingSlots[i];
			const val =
				stage === "gw1"
					? slot.gw1Value
					: stage === "rem"
						? slot.remValue
						: slot.value;
			const elig = (
				stage === "gw1"
					? slot.gw1CaptainEligible
					: stage === "rem"
						? slot.remCaptainEligible
						: slot.captainEligible
			)
				? 1
				: 0;
			const scratch =
				slot.position === "GK"
					? gkScratch
					: slot.position === "DEF"
						? defScratch
						: slot.position === "MID"
							? midScratch
							: fwdScratch;
			const posIdx = scratch.length;
			scratch.values[posIdx] = val;
			scratch.eligible[posIdx] = elig;
			scratch.length = posIdx + 1;
		}

		sortAndPrefixPosition(gkScratch);
		sortAndPrefixPosition(defScratch);
		sortAndPrefixPosition(midScratch);
		sortAndPrefixPosition(fwdScratch);

		const gk1 = gkScratch.prefixSum[1];
		const gkCap1 = gkScratch.prefixCap[1];
		let bestTotal = Number.NEGATIVE_INFINITY;
		for (
			let def = MIN_FORMATION_COUNT.DEF;
			def <= defScratch.length;
			def += 1
		) {
			const defSum = defScratch.prefixSum[def];
			const defCap = defScratch.prefixCap[def];
			for (
				let mid = MIN_FORMATION_COUNT.MID;
				mid <= midScratch.length;
				mid += 1
			) {
				const fwd = OUTFIELD_STARTERS - def - mid;
				if (fwd < MIN_FORMATION_COUNT.FWD || fwd > fwdScratch.length) {
					continue;
				}
				const baseTotal =
					gk1 + defSum + midScratch.prefixSum[mid] + fwdScratch.prefixSum[fwd];
				let bestCap = gkCap1;
				if (defCap > bestCap) {
					bestCap = defCap;
				}
				const midCap = midScratch.prefixCap[mid];
				if (midCap > bestCap) {
					bestCap = midCap;
				}
				const fwdCap = fwdScratch.prefixCap[fwd];
				if (fwdCap > bestCap) {
					bestCap = fwdCap;
				}
				const total = baseTotal + bestCap * captainBonusMultiplier;
				if (total > bestTotal) {
					bestTotal = total;
				}
			}
		}
		return bestTotal;
	};

	const scoreCurrent = (useSplit: boolean): number => {
		if (useSplit && chip === "bboost") {
			return scoreStage("gw1", 1, true) + scoreStage("rem", 1, false);
		}
		if (useSplit && chip === "3xc") {
			return scoreStage("gw1", 2, false) + scoreStage("rem", 1, false);
		}
		if (effectiveHorizon === 1 && chip === "bboost") {
			return scoreStage("main", 1, true);
		}
		if (effectiveHorizon === 1 && chip === "3xc") {
			return scoreStage("main", 2, false);
		}
		return scoreStage("main", 1, false);
	};

	const baseSplitScore = canSplitBaseline ? scoreCurrent(true) : 0;
	const baseNonSplitScore = scoreCurrent(false);

	return (
		idxA: number,
		inA: FastSquadSlot,
		idxB: number,
		inB: FastSquadSlot,
	): number => {
		const origA = workingSlots[idxA];
		const origB = workingSlots[idxB];
		workingSlots[idxA] = inA;
		workingSlots[idxB] = inB;
		const useSplit = canSplitBaseline && inA.hasValidGw1 && inB.hasValidGw1;
		const score = scoreCurrent(useSplit);
		workingSlots[idxA] = origA;
		workingSlots[idxB] = origB;
		return score - (useSplit ? baseSplitScore : baseNonSplitScore);
	};
}

function toLeg(
	outgoing: OutgoingCandidate,
	incoming: IncomingCandidate,
): TransferSuggestionLeg {
	return {
		outElement: outgoing.element,
		outName: outgoing.name,
		inElement: incoming.element,
		inName: incoming.name,
		position: outgoing.position,
		sellPrice: outgoing.sellPrice,
		buyPrice: incoming.buyPrice,
	};
}

function toDraft(
	outgoing: OutgoingCandidate,
	incoming: IncomingCandidate,
): TransferDraft {
	return outgoing.override !== null
		? {
				outElement: outgoing.element,
				inElement: incoming.element,
				sellingPriceOverride: outgoing.override,
			}
		: {
				outElement: outgoing.element,
				inElement: incoming.element,
			};
}

// Scan legal, budget-valid, club-limit-valid 1-transfer or 2-transfer moves
// using compareTransferScenarios so recommendations match the Transfer Planner
// table's exact lineup, captaincy, chip, budget, and hit-cost arithmetic.
export function suggestTransfers({
	squadRows,
	currentPlayers,
	formPlayers,
	bank,
	freeTransfers,
	nextGw,
	chip = "none",
	horizon = DEFAULT_PLANNER_HORIZON,
	transferCount = 1,
	limit = DEFAULT_SUGGESTION_LIMIT,
	sellingPriceOverrides = null,
	minutesOverrides = null,
	isLiveAvailabilityDiscounted = true,
}: SuggestTransfersParams): TransferSuggestion[] {
	if (
		squadRows.length === 0 ||
		isSeasonOver(nextGw) ||
		limit <= 0 ||
		!Number.isFinite(bank)
	) {
		return [];
	}

	const activeMinutesOverrides =
		minutesOverrides !== null && minutesOverrides.size > 0
			? minutesOverrides
			: undefined;

	const baseline = compareTransferScenarios({
		squadRows,
		transfers: [],
		bank,
		freeTransfers,
		nextGw,
		chip,
		horizon,
		minutesOverrides: activeMinutesOverrides,
		isLiveAvailabilityDiscounted,
	});
	if (baseline.roll.projectedTotal === null) {
		return [];
	}

	const baselineMetric = baseline.metric;
	const baselineEffectiveHorizon = baseline.effectiveHorizon;
	const baselineChipNet = baseline.planned?.netDelta ?? 0;
	const minNetGain =
		baselineMetric === "points" ? MIN_POINTS_NET_GAIN : MIN_XGI_NET_GAIN;
	const includeGw1Candidates =
		baselineEffectiveHorizon > 1 &&
		baselineMetric === "points" &&
		(chip === "3xc" || chip === "bboost") &&
		squadMetric(squadRows, nextGw) === "points";

	const bankTenths = toTenths(bank);
	const squadByElement = new Map(
		squadRows.map((row) => [row.pick.element, row]),
	);
	const currentByElement = new Map(
		currentPlayers.map((player) => [player.element, player]),
	);
	const formByElement = new Map(
		formPlayers.map((player) => [player.element, player]),
	);

	const clubCounts = new Map<string, number>();
	for (const row of squadRows) {
		const team = row.current?.team_name ?? row.pick.team_name;
		if (team !== null) {
			clubCounts.set(team, (clubCounts.get(team) ?? 0) + 1);
		}
	}

	const baseSquadSlots: FastSquadSlot[] = [];
	const outgoingCandidates: OutgoingCandidate[] = [];
	const seenOutgoingElements = new Set<number>();
	for (const row of squadRows) {
		const position = playerPosition(row);
		if (!isPlayingPosition(position)) {
			continue;
		}
		const rawProjection = horizonProjection(
			row,
			nextGw,
			baselineMetric,
			baselineEffectiveHorizon,
			activeMinutesOverrides,
			isLiveAvailabilityDiscounted,
		);
		const status = (row.current ?? row.form)?.status ?? null;
		const unavailableStatus = isUnavailableStatus(status);
		const overrideMinutes = activeMinutesOverrides?.get(row.pick.element);
		const overriddenOut =
			overrideMinutes !== undefined &&
			Number.isFinite(overrideMinutes) &&
			overrideMinutes <= 0;
		const overriddenAvailable =
			overrideMinutes !== undefined &&
			Number.isFinite(overrideMinutes) &&
			overrideMinutes > 0;
		const blankNextGw = hasBlankNextGw(row, nextGw);
		const positionCaptainEligible =
			baselineMetric === "points" || position !== "GK";
		const rawGw1 = includeGw1Candidates
			? horizonProjection(
					row,
					nextGw,
					"points",
					1,
					activeMinutesOverrides,
					isLiveAvailabilityDiscounted,
				)
			: null;
		const rawRem =
			includeGw1Candidates && rawProjection !== null && rawGw1 !== null
				? Math.max(0, rawProjection - rawGw1)
				: null;
		const effectiveAvailable = overriddenAvailable || !unavailableStatus;
		const squadSlotIndex = baseSquadSlots.length;
		baseSquadSlots.push({
			position,
			value: rawProjection ?? 0,
			captainEligible:
				effectiveAvailable &&
				(baselineEffectiveHorizon > 1 || !blankNextGw) &&
				positionCaptainEligible &&
				rawProjection !== null &&
				rawProjection > 0,
			gw1Value: rawGw1 ?? 0,
			gw1CaptainEligible:
				includeGw1Candidates &&
				effectiveAvailable &&
				!blankNextGw &&
				rawGw1 !== null &&
				rawGw1 > 0,
			remValue: rawRem ?? 0,
			remCaptainEligible:
				includeGw1Candidates &&
				effectiveAvailable &&
				rawRem !== null &&
				rawRem > 0,
			hasValidGw1: includeGw1Candidates,
		});
		if (seenOutgoingElements.has(row.pick.element)) {
			continue;
		}
		const override = getSellingPriceOverride(
			sellingPriceOverrides,
			row.pick.element,
		);
		const sell = sellingPrice(row, override);
		if (sell === null) {
			continue;
		}
		seenOutgoingElements.add(row.pick.element);
		const isUnavailable =
			overriddenOut ||
			(!overriddenAvailable &&
				(unavailableStatus ||
					row.current?.chance_of_playing_next_round === 0)) ||
			(baselineEffectiveHorizon === 1 && blankNextGw);
		const isDoubtful = !isUnavailable && !overriddenAvailable && status === "d";
		outgoingCandidates.push({
			row,
			squadSlotIndex,
			element: row.pick.element,
			name: playerName(row),
			position,
			team: row.current?.team_name ?? row.pick.team_name ?? null,
			sellPrice: sell,
			sellTenths: toTenths(sell),
			override,
			isUnavailable,
			isDoubtful,
		});
	}

	if (outgoingCandidates.length < transferCount) {
		return [];
	}

	const eligibleByPosition: Record<PlayingPosition, IncomingCandidate[]> = {
		GK: [],
		DEF: [],
		MID: [],
		FWD: [],
	};
	const seenIncomingElements = new Set<number>();
	for (const current of currentPlayers) {
		if (
			squadByElement.has(current.element) ||
			seenIncomingElements.has(current.element)
		) {
			continue;
		}
		if (!isPlayingPosition(current.position)) {
			continue;
		}
		if (current.price == null || !Number.isFinite(current.price)) {
			continue;
		}
		const form = formByElement.get(current.element);
		const status = current.status ?? form?.status ?? null;
		const overrideMinutes = activeMinutesOverrides?.get(current.element);
		const overriddenAvailable =
			overrideMinutes !== undefined &&
			Number.isFinite(overrideMinutes) &&
			overrideMinutes > 0;
		if (
			!overriddenAvailable &&
			(isUnavailableStatus(status) ||
				current.chance_of_playing_next_round === 0)
		) {
			continue;
		}
		const projection = horizonProjection(
			{ current, form },
			nextGw,
			baselineMetric,
			baselineEffectiveHorizon,
			activeMinutesOverrides,
			isLiveAvailabilityDiscounted,
		);
		if (projection === null || projection <= FLOAT_EPSILON) {
			continue;
		}
		const blankNextGw = hasBlankNextGw({ current, form }, nextGw);
		const rawGw1 = includeGw1Candidates
			? horizonProjection(
					{ current, form },
					nextGw,
					"points",
					1,
					activeMinutesOverrides,
					isLiveAvailabilityDiscounted,
				)
			: null;
		const rawRem =
			includeGw1Candidates && rawGw1 !== null
				? Math.max(0, projection - rawGw1)
				: null;
		const hasValidGw1 =
			includeGw1Candidates &&
			(form === undefined ||
				(nextGw !== null &&
					form.expected_points_gw === nextGw &&
					typeof form.expected_points === "number" &&
					Number.isFinite(form.expected_points)));
		const gw1Projection = rawGw1 ?? 0;
		seenIncomingElements.add(current.element);
		eligibleByPosition[current.position].push({
			current,
			element: current.element,
			name: current.web_name ?? `#${current.element}`,
			position: current.position,
			team: current.team_name ?? null,
			buyPrice: current.price,
			buyTenths: toTenths(current.price),
			projection,
			gw1Projection,
			slot: {
				position: current.position,
				value: projection,
				captainEligible:
					(baselineEffectiveHorizon > 1 || !blankNextGw) &&
					(baselineMetric === "points" || current.position !== "GK"),
				gw1Value: gw1Projection,
				gw1CaptainEligible:
					includeGw1Candidates && !blankNextGw && rawGw1 !== null && rawGw1 > 0,
				remValue: rawRem ?? 0,
				remCaptainEligible:
					includeGw1Candidates && rawRem !== null && rawRem > 0,
				hasValidGw1,
			},
		});
	}

	for (const position of ["GK", "DEF", "MID", "FWD"] as const) {
		eligibleByPosition[position].sort((left, right) => {
			const projDiff = right.projection - left.projection;
			if (Math.abs(projDiff) > FLOAT_EPSILON) {
				return projDiff;
			}
			if (left.buyTenths !== right.buyTenths) {
				return left.buyTenths - right.buyTenths;
			}
			return left.element - right.element;
		});
	}

	const eligibleByPositionByGw1: Record<
		PlayingPosition,
		IncomingCandidate[]
	> | null = includeGw1Candidates
		? { GK: [], DEF: [], MID: [], FWD: [] }
		: null;
	if (eligibleByPositionByGw1 !== null) {
		for (const position of ["GK", "DEF", "MID", "FWD"] as const) {
			eligibleByPositionByGw1[position] = eligibleByPosition[position]
				.filter((candidate) => candidate.gw1Projection > FLOAT_EPSILON)
				.sort((left, right) => {
					const gw1Diff = right.gw1Projection - left.gw1Projection;
					if (Math.abs(gw1Diff) > FLOAT_EPSILON) {
						return gw1Diff;
					}
					const projDiff = right.projection - left.projection;
					if (Math.abs(projDiff) > FLOAT_EPSILON) {
						return projDiff;
					}
					if (left.buyTenths !== right.buyTenths) {
						return left.buyTenths - right.buyTenths;
					}
					return left.element - right.element;
				});
		}
	}

	const evaluateMove = (
		pairs: readonly [OutgoingCandidate, IncomingCandidate][],
	): RankedSuggestion | null => {
		const orderedPairs = [...pairs].sort(
			([leftOut], [rightOut]) => leftOut.element - rightOut.element,
		);
		const drafts = orderedPairs.map(([outCandidate, inCandidate]) =>
			toDraft(outCandidate, inCandidate),
		);
		const resolved = resolveTransfers(
			drafts,
			squadRows,
			currentByElement,
			formByElement,
		);
		if (resolved.length !== drafts.length) {
			return null;
		}
		const comparison = compareTransferScenarios({
			squadRows,
			transfers: resolved,
			bank,
			freeTransfers,
			nextGw,
			chip,
			horizon,
			minutesOverrides: activeMinutesOverrides,
			isLiveAvailabilityDiscounted,
		});
		const { planned } = comparison;
		if (
			planned === null ||
			comparison.metric !== baselineMetric ||
			comparison.effectiveHorizon !== baselineEffectiveHorizon ||
			planned.warnings.length > 0 ||
			planned.grossDelta === null ||
			planned.netDelta === null ||
			planned.bank === null
		) {
			return null;
		}
		const incrementalNet = planned.netDelta - baselineChipNet;
		if (
			planned.netDelta <= minNetGain + FLOAT_EPSILON ||
			incrementalNet <= minNetGain + FLOAT_EPSILON
		) {
			return null;
		}
		const legs = orderedPairs.map(([outCandidate, inCandidate]) =>
			toLeg(outCandidate, inCandidate),
		);
		let unavailableOutgoingCount = 0;
		let doubtfulOutgoingCount = 0;
		for (const [outCandidate] of orderedPairs) {
			if (outCandidate.isUnavailable) {
				unavailableOutgoingCount += 1;
			} else if (outCandidate.isDoubtful) {
				doubtfulOutgoingCount += 1;
			}
		}
		return {
			suggestion: {
				id: legs.map((leg) => `${leg.outElement}-${leg.inElement}`).join("|"),
				legs,
				metric: comparison.metric,
				effectiveHorizon: comparison.effectiveHorizon,
				grossDelta: planned.grossDelta,
				hitCost: planned.hitCost,
				netDelta: planned.netDelta,
				bankAfter: planned.bank,
				estimatedBudget: planned.estimatedBudget,
				drafts,
			},
			unavailableOutgoingCount,
			doubtfulOutgoingCount,
		};
	};

	const rankedSuggestions: RankedSuggestion[] = [];

	if (transferCount === 1) {
		for (const outCandidate of outgoingCandidates) {
			const maxBuyTenths = bankTenths + outCandidate.sellTenths;
			const isLegalOneTransfer = (inCandidate: IncomingCandidate): boolean =>
				inCandidate.buyTenths <= maxBuyTenths &&
				(inCandidate.team === null ||
					(clubCounts.get(inCandidate.team) ?? 0) +
						(outCandidate.team === inCandidate.team ? 0 : 1) <=
						MAX_PLAYERS_PER_CLUB);

			const evaluatedIds = new Set<number>();
			let evaluated = 0;
			for (const inCandidate of eligibleByPosition[outCandidate.position]) {
				if (evaluated >= MAX_ONE_TRANSFER_INCOMING_PER_OUT) {
					break;
				}
				if (!isLegalOneTransfer(inCandidate)) {
					continue;
				}
				evaluated += 1;
				evaluatedIds.add(inCandidate.element);
				const ranked = evaluateMove([[outCandidate, inCandidate]]);
				if (ranked !== null) {
					rankedSuggestions.push(ranked);
				}
			}

			if (eligibleByPositionByGw1 !== null) {
				let gw1Evaluated = 0;
				for (const inCandidate of eligibleByPositionByGw1[
					outCandidate.position
				]) {
					if (gw1Evaluated >= MAX_ONE_TRANSFER_GW1_INCOMING_PER_OUT) {
						break;
					}
					if (
						evaluatedIds.has(inCandidate.element) ||
						!isLegalOneTransfer(inCandidate)
					) {
						continue;
					}
					gw1Evaluated += 1;
					evaluatedIds.add(inCandidate.element);
					const ranked = evaluateMove([[outCandidate, inCandidate]]);
					if (ranked !== null) {
						rankedSuggestions.push(ranked);
					}
				}
			}
		}
		rankedSuggestions.sort(compareRankedSuggestions);
		return rankedSuggestions.slice(0, limit).map((entry) => entry.suggestion);
	}

	const scorePairDelta = createFastSquadScorer(
		baseSquadSlots,
		chip,
		baselineEffectiveHorizon,
		includeGw1Candidates,
	);
	const minPriceByPosition: Record<PlayingPosition, ClubMinPrice[]> = {
		GK: buildClubMinPrices(eligibleByPosition.GK),
		DEF: buildClubMinPrices(eligibleByPosition.DEF),
		MID: buildClubMinPrices(eligibleByPosition.MID),
		FWD: buildClubMinPrices(eligibleByPosition.FWD),
	};
	const topPairsHeap: PairCandidate[] = [];

	// Every emitted tuple (outA, inA, outB, inB) is unique by construction:
	// leftIndex < rightIndex with distinct outgoing elements gives unique
	// outA < outB; poolA and poolB deduplicate incoming elements; inA !== inB;
	// and samePosition enforces inA < inB while cross-position pools are disjoint.
	for (
		let leftIndex = 0;
		leftIndex < outgoingCandidates.length;
		leftIndex += 1
	) {
		for (
			let rightIndex = leftIndex + 1;
			rightIndex < outgoingCandidates.length;
			rightIndex += 1
		) {
			const first = outgoingCandidates[leftIndex];
			const second = outgoingCandidates[rightIndex];
			const [outA, outB] =
				first.element < second.element ? [first, second] : [second, first];
			const combinedBudgetTenths =
				bankTenths + outA.sellTenths + outB.sellTenths;

			const samePosition = outA.position === outB.position;
			const minPriceA = findMinPriceTenthsForPair(
				minPriceByPosition[outA.position],
				clubCounts,
				outA,
				outB,
			);
			const minPriceB = samePosition
				? minPriceA
				: findMinPriceTenthsForPair(
						minPriceByPosition[outB.position],
						clubCounts,
						outA,
						outB,
					);
			if (minPriceA === null || minPriceB === null) {
				continue;
			}
			if (minPriceA + minPriceB > combinedBudgetTenths) {
				continue;
			}

			const eligibleA = eligibleByPosition[outA.position];
			const eligibleB = eligibleByPosition[outB.position];
			const topAffordablePriceA = findTopAffordablePriceTenths(
				eligibleA,
				clubCounts,
				outA,
				outB,
				combinedBudgetTenths - minPriceB,
			);
			const topAffordablePriceB = samePosition
				? topAffordablePriceA
				: findTopAffordablePriceTenths(
						eligibleB,
						clubCounts,
						outA,
						outB,
						combinedBudgetTenths - minPriceA,
					);

			const eligibleGw1A =
				eligibleByPositionByGw1 !== null
					? eligibleByPositionByGw1[outA.position]
					: null;
			const eligibleGw1B =
				eligibleByPositionByGw1 !== null
					? eligibleByPositionByGw1[outB.position]
					: null;
			const topAffordableGw1PriceA = findTopAffordablePriceTenths(
				eligibleGw1A,
				clubCounts,
				outA,
				outB,
				combinedBudgetTenths - minPriceB,
			);
			const topAffordableGw1PriceB = samePosition
				? topAffordableGw1PriceA
				: findTopAffordablePriceTenths(
						eligibleGw1B,
						clubCounts,
						outA,
						outB,
						combinedBudgetTenths - minPriceA,
					);

			const poolA = selectIncomingForPairLeg(
				eligibleA,
				clubCounts,
				outA,
				outB,
				combinedBudgetTenths,
				minPriceB,
				topAffordablePriceB,
				eligibleGw1A,
				topAffordableGw1PriceB,
			);
			const poolB = samePosition
				? poolA
				: selectIncomingForPairLeg(
						eligibleB,
						clubCounts,
						outA,
						outB,
						combinedBudgetTenths,
						minPriceA,
						topAffordablePriceA,
						eligibleGw1B,
						topAffordableGw1PriceA,
					);

			const unavailableOutgoingCount =
				(outA.isUnavailable ? 1 : 0) + (outB.isUnavailable ? 1 : 0);
			const doubtfulOutgoingCount =
				(outA.isDoubtful ? 1 : 0) + (outB.isDoubtful ? 1 : 0);

			for (const inA of poolA) {
				for (const inB of poolB) {
					if (inA.element === inB.element) {
						continue;
					}
					if (samePosition && inA.element > inB.element) {
						continue;
					}
					const spendTenths = inA.buyTenths + inB.buyTenths;
					if (spendTenths > combinedBudgetTenths) {
						continue;
					}
					if (exceedsClubLimitAfterPair(clubCounts, outA, inA, outB, inB)) {
						continue;
					}

					const fastDelta = scorePairDelta(
						outA.squadSlotIndex,
						inA.slot,
						outB.squadSlotIndex,
						inB.slot,
					);
					const remainingBankTenths = combinedBudgetTenths - spendTenths;
					if (
						topPairsHeap.length === MAX_TWO_TRANSFER_EVALUATIONS &&
						!beatsWorstPair(
							topPairsHeap[0],
							fastDelta,
							remainingBankTenths,
							unavailableOutgoingCount,
							doubtfulOutgoingCount,
							outA.element,
							outB.element,
							inA.element,
							inB.element,
						)
					) {
						continue;
					}
					pushTopPairHeap(
						topPairsHeap,
						{
							outA,
							inA,
							outB,
							inB,
							fastDelta,
							remainingBankTenths,
							unavailableOutgoingCount,
							doubtfulOutgoingCount,
						},
						MAX_TWO_TRANSFER_EVALUATIONS,
					);
				}
			}
		}
	}

	topPairsHeap.sort(comparePairCandidates);

	const waivesHits = chip === "wildcard" || chip === "freehit";
	const twoTransferHitCost =
		baselineMetric === "points" && !waivesHits
			? Math.max(0, 2 - (freeTransfers ?? 1)) * POINTS_PER_HIT
			: 0;
	const baselineChipGross = baseline.planned?.grossDelta ?? 0;
	const safetyEpsilon =
		baselineMetric === "points"
			? TWO_TRANSFER_SAFETY_EPSILON_POINTS
			: TWO_TRANSFER_SAFETY_EPSILON_XGI;
	// Track the top-limit confirmed net deltas so we can stop evaluating once
	// remaining fast-scored candidates cannot catch the kth move even with a
	// generous safety buffer.
	const topConfirmedNetDeltas: number[] = [];

	for (let index = 0; index < topPairsHeap.length; index += 1) {
		const pair = topPairsHeap[index];
		const estimatedGrossDelta = pair.fastDelta + baselineChipGross;
		const upperBoundNetDelta = estimatedGrossDelta - twoTransferHitCost;
		const upperBoundIncrementalNet = pair.fastDelta - twoTransferHitCost;
		if (
			upperBoundNetDelta + safetyEpsilon <= minNetGain ||
			upperBoundIncrementalNet + safetyEpsilon <= minNetGain
		) {
			break;
		}
		if (
			topConfirmedNetDeltas.length >= limit &&
			estimatedGrossDelta + safetyEpsilon <
				topConfirmedNetDeltas[limit - 1] + twoTransferHitCost
		) {
			break;
		}

		const ranked = evaluateMove([
			[pair.outA, pair.inA],
			[pair.outB, pair.inB],
		]);
		if (ranked !== null) {
			rankedSuggestions.push(ranked);
			const netDelta = ranked.suggestion.netDelta;
			if (
				topConfirmedNetDeltas.length < limit ||
				netDelta > topConfirmedNetDeltas[limit - 1]
			) {
				let insertAt = topConfirmedNetDeltas.length;
				while (insertAt > 0 && topConfirmedNetDeltas[insertAt - 1] < netDelta) {
					insertAt -= 1;
				}
				topConfirmedNetDeltas.splice(insertAt, 0, netDelta);
				if (topConfirmedNetDeltas.length > limit) {
					topConfirmedNetDeltas.pop();
				}
			}
		}
	}

	rankedSuggestions.sort(compareRankedSuggestions);
	return rankedSuggestions.slice(0, limit).map((entry) => entry.suggestion);
}
