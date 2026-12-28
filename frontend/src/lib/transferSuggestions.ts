import type { CurrentPlayerContext, FormPlayer } from "../api";
import { MAX_PLAYERS_PER_CLUB } from "./filters";
import { isUnavailableStatus } from "./playerStatus";
import {
	hasBlankNextGw,
	isSeasonOver,
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
} from "./squadInsights";
import {
	compareTransferScenarios,
	DEFAULT_PLANNER_HORIZON,
	horizonProjection,
	normaliseSellingPriceOverride,
	type PlannerChip,
	type PlannerHorizon,
	resolveTransfers,
	sellingPrice,
	type TransferDraft,
} from "./transferPlanner";

export const DEFAULT_SUGGESTION_LIMIT = 5;

const FLOAT_EPSILON = 1e-9;
const MIN_POINTS_NET_GAIN = 0.05;
const MIN_XGI_NET_GAIN = 0.005;
const MAX_ONE_TRANSFER_INCOMING_PER_OUT = 20;
const MAX_ONE_TRANSFER_GW1_INCOMING_PER_OUT = 10;
const MAX_TWO_TRANSFER_INCOMING_PRIMARY = 8;
const MAX_TWO_TRANSFER_INCOMING_GW1 = 4;
const MAX_TWO_TRANSFER_INCOMING_ENABLERS = 2;
const MAX_TWO_TRANSFER_EVALUATIONS = 500;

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
};

type OutgoingCandidate = {
	row: SquadInsightRow;
	element: number;
	name: string;
	position: PlayingPosition;
	team: string | null;
	sellPrice: number;
	sellTenths: number;
	override: number | null;
	projection: number;
	gw1Projection: number;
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
	remProjection: number;
};

type PairCandidate = {
	outA: OutgoingCandidate;
	inA: IncomingCandidate;
	outB: OutgoingCandidate;
	inB: IncomingCandidate;
	proxyGain: number;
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

function findMinPriceTenths(
	candidates: readonly IncomingCandidate[],
): number | null {
	let minPrice: number | null = null;
	for (const candidate of candidates) {
		if (minPrice === null || candidate.buyTenths < minPrice) {
			minPrice = candidate.buyTenths;
		}
	}
	return minPrice;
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
		if (candidate.buyTenths <= maxBuyTenths) {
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
				!chosenIds.has(candidate.element)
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
				!chosenIds.has(candidate.element)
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
}: SuggestTransfersParams): TransferSuggestion[] {
	if (
		squadRows.length === 0 ||
		isSeasonOver(nextGw) ||
		limit <= 0 ||
		!Number.isFinite(bank)
	) {
		return [];
	}

	const baseline = compareTransferScenarios({
		squadRows,
		transfers: [],
		bank,
		freeTransfers,
		nextGw,
		chip,
		horizon,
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
		(chip === "3xc" || chip === "bboost");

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

	const outgoingCandidates: OutgoingCandidate[] = [];
	let maxSquadProjection = 0;
	let maxSquadGw1Projection = 0;
	let maxSquadRemProjection = 0;
	for (const row of squadRows) {
		const position = playerPosition(row);
		if (!isPlayingPosition(position)) {
			continue;
		}
		const projection =
			horizonProjection(
				row,
				nextGw,
				baselineMetric,
				baselineEffectiveHorizon,
			) ?? 0;
		const gw1Projection = includeGw1Candidates
			? (horizonProjection(row, nextGw, "points", 1) ?? 0)
			: 0;
		const remProjection = includeGw1Candidates
			? Math.max(0, projection - gw1Projection)
			: 0;
		if (projection > maxSquadProjection) {
			maxSquadProjection = projection;
		}
		if (gw1Projection > maxSquadGw1Projection) {
			maxSquadGw1Projection = gw1Projection;
		}
		if (remProjection > maxSquadRemProjection) {
			maxSquadRemProjection = remProjection;
		}
		const override = getSellingPriceOverride(
			sellingPriceOverrides,
			row.pick.element,
		);
		const sell = sellingPrice(row, override);
		if (sell === null) {
			continue;
		}
		const status = (row.current ?? row.form)?.status ?? null;
		const isUnavailable =
			isUnavailableStatus(status) ||
			row.current?.chance_of_playing_next_round === 0 ||
			(baselineEffectiveHorizon === 1 && hasBlankNextGw(row, nextGw));
		const isDoubtful = !isUnavailable && status === "d";
		outgoingCandidates.push({
			row,
			element: row.pick.element,
			name: playerName(row),
			position,
			team: row.current?.team_name ?? row.pick.team_name ?? null,
			sellPrice: sell,
			sellTenths: toTenths(sell),
			override,
			projection,
			gw1Projection,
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
	for (const current of currentPlayers) {
		if (squadByElement.has(current.element)) {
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
		if (
			isUnavailableStatus(status) ||
			current.chance_of_playing_next_round === 0
		) {
			continue;
		}
		const projection = horizonProjection(
			{ current, form },
			nextGw,
			baselineMetric,
			baselineEffectiveHorizon,
		);
		if (projection === null || projection <= FLOAT_EPSILON) {
			continue;
		}
		const gw1Projection = includeGw1Candidates
			? (horizonProjection({ current, form }, nextGw, "points", 1) ?? 0)
			: 0;
		const remProjection = includeGw1Candidates
			? Math.max(0, projection - gw1Projection)
			: 0;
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
			remProjection,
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

	const pairCandidates: PairCandidate[] = [];
	const seenPairKeys = new Set<string>();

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

			const eligibleA = eligibleByPosition[outA.position].filter((candidate) =>
				isSingleLegClubLegal(clubCounts, outA, outB, candidate.team),
			);
			const samePosition = outA.position === outB.position;
			const eligibleB = samePosition
				? eligibleA
				: eligibleByPosition[outB.position].filter((candidate) =>
						isSingleLegClubLegal(clubCounts, outA, outB, candidate.team),
					);
			const minPriceA = findMinPriceTenths(eligibleA);
			const minPriceB = samePosition
				? minPriceA
				: findMinPriceTenths(eligibleB);
			if (minPriceA === null || minPriceB === null) {
				continue;
			}
			if (minPriceA + minPriceB > combinedBudgetTenths) {
				continue;
			}

			const topAffordableA =
				eligibleA.find(
					(candidate) =>
						candidate.buyTenths <= combinedBudgetTenths - minPriceB,
				) ?? null;
			const topAffordableB =
				eligibleB.find(
					(candidate) =>
						candidate.buyTenths <= combinedBudgetTenths - minPriceA,
				) ?? null;

			const eligibleGw1A =
				eligibleByPositionByGw1 !== null
					? eligibleByPositionByGw1[outA.position].filter((candidate) =>
							isSingleLegClubLegal(clubCounts, outA, outB, candidate.team),
						)
					: null;
			const eligibleGw1B =
				eligibleByPositionByGw1 !== null
					? samePosition
						? eligibleGw1A
						: eligibleByPositionByGw1[outB.position].filter((candidate) =>
								isSingleLegClubLegal(clubCounts, outA, outB, candidate.team),
							)
					: null;
			const topAffordableGw1A =
				eligibleGw1A?.find(
					(candidate) =>
						candidate.buyTenths <= combinedBudgetTenths - minPriceB,
				) ?? null;
			const topAffordableGw1B =
				eligibleGw1B?.find(
					(candidate) =>
						candidate.buyTenths <= combinedBudgetTenths - minPriceA,
				) ?? null;

			const poolA = selectIncomingForPairLeg(
				eligibleA,
				combinedBudgetTenths,
				minPriceB,
				topAffordableB?.buyTenths ?? null,
				eligibleGw1A,
				topAffordableGw1B?.buyTenths ?? null,
			);
			const poolB = selectIncomingForPairLeg(
				eligibleB,
				combinedBudgetTenths,
				minPriceA,
				topAffordableA?.buyTenths ?? null,
				eligibleGw1B,
				topAffordableGw1A?.buyTenths ?? null,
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
					const key = `${outA.element}-${inA.element}|${outB.element}-${inB.element}`;
					if (seenPairKeys.has(key)) {
						continue;
					}
					seenPairKeys.add(key);

					let proxyGain: number;
					if (includeGw1Candidates && chip === "3xc") {
						const gw1CaptainUpside =
							2 *
							Math.max(
								0,
								Math.max(inA.gw1Projection, inB.gw1Projection) -
									maxSquadGw1Projection,
							);
						const remCaptainUpside = Math.max(
							0,
							Math.max(inA.remProjection, inB.remProjection) -
								maxSquadRemProjection,
						);
						proxyGain =
							inA.projection -
							outA.projection +
							(inB.projection - outB.projection) +
							gw1CaptainUpside +
							remCaptainUpside;
					} else if (includeGw1Candidates && chip === "bboost") {
						const gw1CaptainUpside = Math.max(
							0,
							Math.max(inA.gw1Projection, inB.gw1Projection) -
								maxSquadGw1Projection,
						);
						const remCaptainUpside = Math.max(
							0,
							Math.max(inA.remProjection, inB.remProjection) -
								maxSquadRemProjection,
						);
						const gw1BenchUpside =
							Math.max(0, inA.gw1Projection - outA.gw1Projection) +
							Math.max(0, inB.gw1Projection - outB.gw1Projection);
						proxyGain =
							inA.projection -
							outA.projection +
							(inB.projection - outB.projection) +
							gw1CaptainUpside +
							remCaptainUpside +
							gw1BenchUpside;
					} else {
						const captainUpside = Math.max(
							0,
							Math.max(inA.projection, inB.projection) - maxSquadProjection,
						);
						proxyGain =
							inA.projection -
							outA.projection +
							(inB.projection - outB.projection) +
							captainUpside;
					}
					pairCandidates.push({
						outA,
						inA,
						outB,
						inB,
						proxyGain,
						remainingBankTenths: combinedBudgetTenths - spendTenths,
						unavailableOutgoingCount,
						doubtfulOutgoingCount,
					});
				}
			}
		}
	}

	pairCandidates.sort((left, right) => {
		const gainDiff = right.proxyGain - left.proxyGain;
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
	});

	const evalCount = Math.min(
		pairCandidates.length,
		MAX_TWO_TRANSFER_EVALUATIONS,
	);
	for (let index = 0; index < evalCount; index += 1) {
		const pair = pairCandidates[index];
		const ranked = evaluateMove([
			[pair.outA, pair.inA],
			[pair.outB, pair.inB],
		]);
		if (ranked !== null) {
			rankedSuggestions.push(ranked);
		}
	}

	rankedSuggestions.sort(compareRankedSuggestions);
	return rankedSuggestions.slice(0, limit).map((entry) => entry.suggestion);
}
