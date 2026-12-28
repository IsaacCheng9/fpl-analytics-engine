import { isUnavailableStatus } from "./playerStatus";
import {
	effectiveProjection,
	hasBlankNextGw,
	isSeasonOver,
	MIN_FORMATION_COUNT,
	type ProjectionRow,
	playerName,
	playerPosition,
	type SquadInsightRow,
	type SquadMetric,
} from "./squadInsights";

const OUTFIELD_STARTERS = 10;
const FLOAT_EPSILON = 1e-9;

export type PlannerHorizon = 1 | 3 | 5;

export const PLANNER_HORIZONS = [1, 3, 5] as const;
export const DEFAULT_PLANNER_HORIZON: PlannerHorizon = 1;

export type PlannerCaptain = {
	element: number;
	webName: string;
	projection: number;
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

export type SplitLineupProjection = LineupProjection & {
	remainingCaptain?: PlannerCaptain;
};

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

export function isPlannerHorizon(value: unknown): value is PlannerHorizon {
	return value === 1 || value === 3 || value === 5;
}

function liveStatus(row: ProjectionRow): string | null {
	return (row.current ?? row.form)?.status ?? null;
}

function multiGwExpectedPoints(
	row: ProjectionRow,
	nextGw: number | null,
	horizon: 3 | 5,
): number | null {
	if (nextGw === null || isSeasonOver(nextGw)) {
		return null;
	}
	if (row.form?.expected_points_gw !== nextGw) {
		return null;
	}
	const raw =
		horizon === 3 ? row.form.expected_points_3gw : row.form.expected_points_5gw;
	return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

// Project a player over the requested horizon in the chosen metric. Multi-GW
// horizons read pre-summed backend expected_points_{3,5}gw and still return 0
// for unavailable players (while preserving non-zero later fixtures when only
// nextGw is a blank).
export function horizonProjection(
	row: ProjectionRow,
	nextGw: number | null,
	metric: SquadMetric,
	horizon: PlannerHorizon,
): number | null {
	if (horizon === 1 || metric === "xgi") {
		return effectiveProjection(row, nextGw, metric);
	}
	if (nextGw === null || isSeasonOver(nextGw)) {
		return null;
	}
	if (isUnavailableStatus(liveStatus(row))) {
		return 0;
	}
	return multiGwExpectedPoints(row, nextGw, horizon);
}

export function hasMultiGwPoints(
	rows: readonly ProjectionRow[],
	nextGw: number | null,
	horizon: 3 | 5,
): boolean {
	const withForm = rows.filter((row) => row.form !== undefined);
	return (
		withForm.length > 0 &&
		withForm.every(
			(row) => multiGwExpectedPoints(row, nextGw, horizon) !== null,
		)
	);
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

function scoreSquadRowsWithProjections(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	metric: SquadMetric,
	getProjection: (row: SquadInsightRow) => number | null,
	allowNextGwBlank: boolean,
): ScoredPlayer[] {
	const scored: ScoredPlayer[] = [];
	for (const row of rows) {
		const position = playerPosition(row);
		if (!isPlayingPosition(position)) {
			continue;
		}
		const projection = getProjection(row);
		const status = liveStatus(row);
		const isAvailable =
			!isUnavailableStatus(status) &&
			(allowNextGwBlank || !hasBlankNextGw(row, nextGw));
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

export function solveBestLineupWithProjections(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	metric: SquadMetric,
	getProjection: (row: SquadInsightRow) => number | null,
	{
		captainBonusMultiplier = 1,
		includeBench = false,
		allowNextGwBlank = false,
	}: {
		captainBonusMultiplier?: number;
		includeBench?: boolean;
		allowNextGwBlank?: boolean;
	} = {},
): LineupProjection {
	if (rows.length === 0) {
		return { total: null, captain: null };
	}
	const scored = scoreSquadRowsWithProjections(
		rows,
		nextGw,
		metric,
		getProjection,
		allowNextGwBlank,
	);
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
			if (fwd < MIN_FORMATION_COUNT.FWD || fwd >= FWD.length) {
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

export function combineSplitLineups(
	gw1Lineup: LineupProjection,
	remLineup: LineupProjection,
): SplitLineupProjection {
	const total =
		gw1Lineup.total !== null && remLineup.total !== null
			? gw1Lineup.total + remLineup.total
			: null;
	const gw1Cap = gw1Lineup.captain;
	const remCap = remLineup.captain;
	if (gw1Cap !== null && remCap !== null && gw1Cap.element === remCap.element) {
		return {
			total,
			captain: {
				element: gw1Cap.element,
				webName: gw1Cap.webName,
				projection: gw1Cap.projection + remCap.projection,
			},
		};
	}
	if (remCap !== null) {
		return {
			total,
			captain: gw1Cap,
			remainingCaptain: remCap,
		};
	}
	return { total, captain: gw1Cap };
}

// Decompose a multi-GW squad projection into nextGw (where single-GW chips
// apply) plus the remaining gameweeks using the standard best XI.
export function solveSplitLineup(
	rows: readonly SquadInsightRow[],
	nextGw: number | null,
	effectiveHorizon: PlannerHorizon,
	gw1Options: { captainBonusMultiplier?: number; includeBench?: boolean },
): {
	gw1: LineupProjection;
	remaining: LineupProjection;
	combined: SplitLineupProjection;
} {
	const getGw1Projection = (row: SquadInsightRow): number | null =>
		effectiveProjection(row, nextGw, "points");
	const getRemainingProjection = (row: SquadInsightRow): number | null => {
		const gw1Proj = getGw1Projection(row);
		const horizonProj = horizonProjection(
			row,
			nextGw,
			"points",
			effectiveHorizon,
		);
		if (horizonProj === null || gw1Proj === null) {
			return null;
		}
		return Math.max(0, horizonProj - gw1Proj);
	};
	const gw1 = solveBestLineupWithProjections(
		rows,
		nextGw,
		"points",
		getGw1Projection,
		{ ...gw1Options, allowNextGwBlank: false },
	);
	const remaining = solveBestLineupWithProjections(
		rows,
		nextGw,
		"points",
		getRemainingProjection,
		{
			captainBonusMultiplier: 1,
			includeBench: false,
			allowNextGwBlank: true,
		},
	);
	return { gw1, remaining, combined: combineSplitLineups(gw1, remaining) };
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
		horizon = DEFAULT_PLANNER_HORIZON,
	}: {
		captainBonusMultiplier?: number;
		includeBench?: boolean;
		horizon?: PlannerHorizon;
	} = {},
): LineupProjection {
	return solveBestLineupWithProjections(
		rows,
		nextGw,
		metric,
		(row) => horizonProjection(row, nextGw, metric, horizon),
		{
			captainBonusMultiplier,
			includeBench,
			allowNextGwBlank: horizon > 1,
		},
	);
}
