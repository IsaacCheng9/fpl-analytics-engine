import type {
	CurrentPlayerContext,
	FormPlayer,
	FplTeamPick,
	UpcomingFixture,
} from "../api";
import { MAX_GAMEWEEK } from "../components/FixtureStrip";
import { isUnavailableStatus, statusLabel } from "./playerStatus";

export const MIN_PROJECTION_GAIN = 0.1;
// In backtests, projected gains of 0.50-0.75 points returned about 0.6 points,
// while smaller ones picked the better player barely more often than chance.
export const MIN_POINTS_GAIN = 0.5;
export const DEFAULT_CAPTAIN_LIMIT = 3;
export const DEFAULT_START_SIT_LIMIT = 3;

type OutfieldPosition = "DEF" | "MID" | "FWD";

export const MIN_FORMATION_COUNT: Record<OutfieldPosition, number> = {
	DEF: 3,
	MID: 2,
	FWD: 1,
};

// Tolerance for IEEE-754 subtraction (e.g. 0.3 - 0.2 = 0.09999999999999998).
const FLOAT_EPSILON = 1e-9;

export type SquadInsightRow = {
	pick: FplTeamPick;
	form?: FormPlayer;
	current?: CurrentPlayerContext;
};

// Projections depend on the player alone, not on whether anyone owns them.
export type ProjectionRow = Omit<SquadInsightRow, "pick">;

export type CaptainCandidate = {
	element: number;
	webName: string;
	position: string | null;
	teamName: string | null;
	metric: SquadMetric;
	projection: number;
	projectedXgi: number | null;
	expectedPoints: number | null;
	estXgi90: number | null;
	nextFixtureLabel: string | null;
	nextFdr: number | null;
	isCurrentCaptain: boolean;
	isDoubtful: boolean;
};

// Expected points compare positions fairly, with projected xGI as a fallback.
export type SquadMetric = "points" | "xgi";

export type StartSitPlayerRef = {
	element: number;
	webName: string;
	position: string | null;
	projection: number | null;
	nextFixtureLabel: string | null;
	nextFdr: number | null;
	isDoubtful: boolean;
};

export type StartSitCue = {
	reason: "unavailable" | "projection";
	metric: SquadMetric;
	bench: StartSitPlayerRef;
	starter: StartSitPlayerRef;
	starterIssue: string | null;
	projectionGain: number | null;
};

export type CaptainRankingOptions = {
	nextGw?: number | null;
};

export type StartSitOptions = {
	minProjectionGain?: number;
	limit?: number;
	nextGw?: number | null;
};

function isFiniteNumber(value: number | null | undefined): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isOutfieldPosition(
	position: string | null,
): position is OutfieldPosition {
	return position === "DEF" || position === "MID" || position === "FWD";
}

export function playerName(row: SquadInsightRow): string {
	const name = row.current ? row.current.web_name : row.pick.web_name;
	return name ?? `#${row.pick.element}`;
}

export function playerPosition(row: SquadInsightRow): string | null {
	return row.current ? row.current.position : row.pick.position;
}

export function playerTeam(row: SquadInsightRow): string | null {
	return row.current ? row.current.team_name : row.pick.team_name;
}

function liveStatus(row: ProjectionRow): string | null {
	return (row.current ?? row.form)?.status ?? null;
}

function compareNullableAsc(a: number | null, b: number | null): number {
	if (a === b) {
		return 0;
	}
	if (a === null) {
		return 1;
	}
	if (b === null) {
		return -1;
	}
	return a - b;
}

function compareNullableDesc(a: number | null, b: number | null): number {
	if (a === b) {
		return 0;
	}
	if (a === null) {
		return 1;
	}
	if (b === null) {
		return -1;
	}
	return b - a;
}

function formatFixtureLeg(fixture: UpcomingFixture): string {
	const venue = fixture.was_home ? "H" : "A";
	return `${fixture.opponent_short_name} (${venue})`;
}

// Find the earliest upcoming gameweek across a list of fixture contexts.
export function findNextGwFromContexts(
	contexts: readonly (CurrentPlayerContext | undefined)[],
): number | null {
	let earliest: number | null = null;
	for (const context of contexts) {
		const fixtures = context?.next_fixtures ?? [];
		const scheduledGws = context?.scheduled_fixture_gws ?? [];
		if (fixtures.length > 0 || scheduledGws.length > 0) {
			for (const fixture of fixtures) {
				if (
					isFiniteNumber(fixture.gw) &&
					(earliest === null || fixture.gw < earliest)
				) {
					earliest = fixture.gw;
				}
			}
			for (const gw of scheduledGws) {
				if (isFiniteNumber(gw) && (earliest === null || gw < earliest)) {
					earliest = gw;
				}
			}
			continue;
		}
		const fallbackGw = context?.next_fixture_gw;
		if (
			isFiniteNumber(fallbackGw) &&
			(earliest === null || fallbackGw < earliest)
		) {
			earliest = fallbackGw;
		}
	}
	return earliest;
}

// Reconcile the next gameweek from metadata with league-wide fixture contexts,
// which are cached separately and can disagree around a deadline. Deadlines
// only move forwards, so trust whichever source has advanced further. Pass
// undefined when metadata does not report a next gameweek, and null when it
// confirms that none remains. Return a gameweek beyond the final one once the
// season is over, so every fixture counts as locked, or null when unknown.
export function resolvePlanningGw(
	metaNextGw: number | null | undefined,
	contexts: readonly CurrentPlayerContext[],
): number | null {
	if (metaNextGw === null) {
		return MAX_GAMEWEEK + 1;
	}
	const earliestGw = findNextGwFromContexts(contexts);
	if (metaNextGw === undefined) {
		return earliestGw;
	}
	if (earliestGw === null) {
		// Contexts lose their last fixtures when the final deadline passes. Any
		// earlier in the season, missing fixtures mean the schedule is unknown.
		return contexts.length > 0 && metaNextGw >= MAX_GAMEWEEK
			? MAX_GAMEWEEK + 1
			: null;
	}
	return Math.max(metaNextGw, earliestGw);
}

// Return true when the planning gameweek lies beyond the final gameweek.
export function isSeasonOver(planningGw: number | null): boolean {
	return planningGw !== null && planningGw > MAX_GAMEWEEK;
}

// Find the earliest upcoming gameweek across the squad's fixture contexts.
export function findSquadNextGw(
	rows: readonly SquadInsightRow[],
): number | null {
	return findNextGwFromContexts(rows.map((row) => row.current));
}

// Return true when nextGw is known and this player has current fixture context
// with no fixture scheduled in nextGw. Every player blanks after the season.
export function hasBlankNextGw(
	row: ProjectionRow,
	nextGw: number | null,
): boolean {
	if (isSeasonOver(nextGw)) {
		return true;
	}
	if (nextGw === null || !row.current) {
		return false;
	}
	if (Array.isArray(row.current.scheduled_fixture_gws)) {
		return !row.current.scheduled_fixture_gws.includes(nextGw);
	}
	// A matching next_fixture_gw confirms a scheduled match even if incomplete
	// metadata (e.g. null FDR or opponent) omitted it from next_fixtures.
	if (row.current.next_fixture_gw === nextGw) {
		return false;
	}
	const fixtures = row.current.next_fixtures ?? [];
	if (fixtures.length > 0) {
		return !fixtures.some((fixture) => fixture.gw === nextGw);
	}
	return true;
}

// Count the player's fixtures in nextGw: 0 for a blank, 2 for a double. Assume
// a single fixture when nextGw or the player's fixture context is unknown.
export function countNextGwFixtures(
	row: ProjectionRow,
	nextGw: number | null,
): number {
	if (isSeasonOver(nextGw)) {
		return 0;
	}
	if (nextGw === null || !row.current) {
		return 1;
	}
	// Prefer the schedule, because next_fixtures omits matches with incomplete
	// metadata and would count such a double as a single.
	if (Array.isArray(row.current.scheduled_fixture_gws)) {
		return row.current.scheduled_fixture_gws.filter((gw) => gw === nextGw)
			.length;
	}
	if (hasBlankNextGw(row, nextGw)) {
		return 0;
	}
	// Without a schedule, a player who is not blanking has at least one match.
	const listed = (row.current.next_fixtures ?? []).filter(
		(fixture) => fixture.gw === nextGw,
	).length;
	return Math.max(1, listed);
}

// Scale the per-match projection to the player's nextGw fixtures. Unavailable
// and blanking players project 0; return null without a usable projection.
export function effectiveProjectedXgi(
	row: ProjectionRow,
	nextGw: number | null,
): number | null {
	const fixtureCount = countNextGwFixtures(row, nextGw);
	if (isUnavailableStatus(liveStatus(row)) || fixtureCount === 0) {
		return 0;
	}
	const projectedXgi = row.form?.projected_xgi;
	return isFiniteNumber(projectedXgi) ? projectedXgi * fixtureCount : null;
}

function expectedPoints(
	row: ProjectionRow,
	nextGw: number | null,
): number | null {
	const points = row.form?.expected_points;
	return nextGw !== null &&
		row.form?.expected_points_gw === nextGw &&
		isFiniteNumber(points)
		? points
		: null;
}

// Choose one unit for the whole squad so points are never compared with xGI.
// Use expected points only when they cover nextGw for every player with form.
export function squadMetric(
	rows: readonly ProjectionRow[],
	nextGw: number | null,
): SquadMetric {
	const withForm = rows.filter((row) => row.form !== undefined);
	return withForm.length > 0 &&
		withForm.every((row) => expectedPoints(row, nextGw) !== null)
		? "points"
		: "xgi";
}

// Project a player over their nextGw fixtures in the squad's unit. Expected
// points already sum doubles, so only xGI needs scaling by fixture count.
export function effectiveProjection(
	row: ProjectionRow,
	nextGw: number | null,
	metric: SquadMetric,
): number | null {
	if (metric === "xgi") {
		return effectiveProjectedXgi(row, nextGw);
	}
	return isUnavailableStatus(liveStatus(row)) || hasBlankNextGw(row, nextGw)
		? 0
		: expectedPoints(row, nextGw);
}

function getNextFixtureSummary(
	row: SquadInsightRow,
	nextGw: number | null,
): { nextFixtureLabel: string | null; nextFdr: number | null } {
	if (hasBlankNextGw(row, nextGw)) {
		return { nextFixtureLabel: null, nextFdr: null };
	}

	const fixtures = row.current?.next_fixtures ?? [];
	if (fixtures.length > 0 && nextGw !== null) {
		const nextGwFixtures = fixtures.filter((fixture) => fixture.gw === nextGw);
		if (nextGwFixtures.length > 0) {
			const fdrs = nextGwFixtures
				.map((fixture) => fixture.fdr)
				.filter((fdr) => isFiniteNumber(fdr));
			const avgFdr =
				fdrs.length > 0
					? fdrs.reduce((sum, value) => sum + value, 0) / fdrs.length
					: null;
			return {
				nextFixtureLabel: nextGwFixtures.map(formatFixtureLeg).join(" / "),
				nextFdr: avgFdr,
			};
		}
	}

	// Avoid falling back to an earlier locked GW's opponent or FDR when the
	// actionable GW is scheduled but omitted from next_fixtures.
	if (
		nextGw !== null &&
		Array.isArray(row.current?.scheduled_fixture_gws) &&
		row.current.scheduled_fixture_gws.includes(nextGw) &&
		row.current.next_fixture_gw !== nextGw
	) {
		return { nextFixtureLabel: "TBD", nextFdr: null };
	}

	const opponent = row.current?.next_opponent_name;
	let nextFixtureLabel: string | null = null;
	if (opponent) {
		if (typeof row.current?.next_was_home === "boolean") {
			nextFixtureLabel = `${opponent} (${row.current.next_was_home ? "H" : "A"})`;
		} else {
			nextFixtureLabel = opponent;
		}
	}

	const nextFdr = isFiniteNumber(row.current?.next_fdr)
		? row.current.next_fdr
		: null;
	return { nextFixtureLabel, nextFdr };
}

function toPlayerRef(
	row: SquadInsightRow,
	nextGw: number | null,
	metric: SquadMetric,
): StartSitPlayerRef {
	const { nextFixtureLabel, nextFdr } = getNextFixtureSummary(row, nextGw);
	return {
		element: row.pick.element,
		webName: playerName(row),
		position: playerPosition(row),
		projection: effectiveProjection(row, nextGw, metric),
		nextFixtureLabel,
		nextFdr,
		isDoubtful: liveStatus(row) === "d",
	};
}

function isFormationLegalSwap(
	formationCounts: Readonly<Record<OutfieldPosition, number>>,
	benchPos: OutfieldPosition,
	starterPos: OutfieldPosition,
): boolean {
	return (
		benchPos === starterPos ||
		formationCounts[starterPos] > MIN_FORMATION_COUNT[starterPos]
	);
}

function applyFormationSwap(
	formationCounts: Record<OutfieldPosition, number>,
	benchPos: OutfieldPosition,
	starterPos: OutfieldPosition,
): void {
	if (benchPos !== starterPos) {
		formationCounts[starterPos] -= 1;
		formationCounts[benchPos] += 1;
	}
}

function starterUnavailableIssue(
	row: SquadInsightRow,
	nextGw: number | null,
): string | null {
	const status = liveStatus(row);
	if (isUnavailableStatus(status)) {
		return statusLabel(status) ?? "Unavailable";
	}
	if (hasBlankNextGw(row, nextGw)) {
		return "BGW";
	}
	return null;
}

// Rank eligible outfield Starting XI players for captaincy by expected points
// when expected points cover nextGw, falling back to projected xGI across
// nextGw fixtures. Break ties deterministically with next FDR, projected xGI,
// estimated xGI/90, and player name.
export function rankCaptainCandidates(
	startingRows: readonly SquadInsightRow[],
	limit = DEFAULT_CAPTAIN_LIMIT,
	options?: CaptainRankingOptions,
): CaptainCandidate[] {
	if (limit <= 0) {
		return [];
	}

	const nextGw =
		options?.nextGw !== undefined
			? options.nextGw
			: findSquadNextGw(startingRows);
	const metric = squadMetric(startingRows, nextGw);
	const candidates: CaptainCandidate[] = [];

	for (const row of startingRows) {
		const position = playerPosition(row);
		if (position === "GK" || position === "MNG") {
			continue;
		}
		const status = liveStatus(row);
		if (isUnavailableStatus(status) || hasBlankNextGw(row, nextGw)) {
			continue;
		}
		const projectedXgi = effectiveProjectedXgi(row, nextGw);
		const expectedPointsValue = effectiveProjection(row, nextGw, "points");
		const projection = metric === "points" ? expectedPointsValue : projectedXgi;
		if (projection === null || projection <= 0) {
			continue;
		}

		const estXgi90 = isFiniteNumber(row.form?.est_xgi90)
			? row.form.est_xgi90
			: null;
		const { nextFixtureLabel, nextFdr } = getNextFixtureSummary(row, nextGw);

		candidates.push({
			element: row.pick.element,
			webName: playerName(row),
			position,
			teamName: playerTeam(row),
			metric,
			projection,
			projectedXgi,
			expectedPoints: expectedPointsValue,
			estXgi90,
			nextFixtureLabel,
			nextFdr,
			isCurrentCaptain: row.pick.is_captain,
			isDoubtful: status === "d",
		});
	}

	candidates.sort((left, right) => {
		if (left.projection !== right.projection) {
			return right.projection - left.projection;
		}
		const fdrDiff = compareNullableAsc(left.nextFdr, right.nextFdr);
		if (fdrDiff !== 0) {
			return fdrDiff;
		}
		const xgiDiff = compareNullableDesc(left.projectedXgi, right.projectedXgi);
		if (xgiDiff !== 0) {
			return xgiDiff;
		}
		const estDiff = compareNullableDesc(left.estXgi90, right.estXgi90);
		if (estDiff !== 0) {
			return estDiff;
		}
		return left.webName.localeCompare(right.webName);
	});

	return candidates.slice(0, limit);
}

function compareBenchCoverCandidates(
	left: SquadInsightRow,
	right: SquadInsightRow,
	nextGw: number | null,
	metric: SquadMetric,
	isGoalkeeper: boolean,
): number {
	// Always prefer fit bench players over doubtful ones for unavailable cover.
	const leftDoubtful = liveStatus(left) === "d" ? 1 : 0;
	const rightDoubtful = liveStatus(right) === "d" ? 1 : 0;
	if (leftDoubtful !== rightDoubtful) {
		return leftDoubtful - rightDoubtful;
	}

	if (!isGoalkeeper || metric === "points") {
		const projectionDiff = compareNullableDesc(
			effectiveProjection(left, nextGw, metric),
			effectiveProjection(right, nextGw, metric),
		);
		if (projectionDiff !== 0) {
			return projectionDiff;
		}
	}

	const leftFdr = getNextFixtureSummary(left, nextGw).nextFdr;
	const rightFdr = getNextFixtureSummary(right, nextGw).nextFdr;
	const fdrDiff = compareNullableAsc(leftFdr, rightFdr);
	if (fdrDiff !== 0) {
		return fdrDiff;
	}

	if (left.pick.squad_position !== right.pick.squad_position) {
		return left.pick.squad_position - right.pick.squad_position;
	}
	return playerName(left).localeCompare(playerName(right));
}

// Identify formation-legal bench-to-starter swap cues for unavailable or
// blanking starters first, then outfield upgrades by expected points, or by
// projected xGI when expected points do not cover nextGw.
export function findStartSitCues(
	startingRows: readonly SquadInsightRow[],
	benchRows: readonly SquadInsightRow[],
	options?: StartSitOptions,
): StartSitCue[] {
	const limit = options?.limit ?? DEFAULT_START_SIT_LIMIT;
	if (limit <= 0) {
		return [];
	}

	const squadRows = [...startingRows, ...benchRows];
	const nextGw =
		options?.nextGw !== undefined ? options.nextGw : findSquadNextGw(squadRows);
	const metric = squadMetric(squadRows, nextGw);
	const minProjectionGain =
		options?.minProjectionGain ??
		(metric === "points" ? MIN_POINTS_GAIN : MIN_PROJECTION_GAIN);

	const formationCounts: Record<OutfieldPosition, number> = {
		DEF: 0,
		MID: 0,
		FWD: 0,
	};
	for (const row of startingRows) {
		const pos = playerPosition(row);
		if (isOutfieldPosition(pos)) {
			formationCounts[pos] += 1;
		}
	}

	const eligibleBench = benchRows.filter((row) => {
		const status = liveStatus(row);
		return !isUnavailableStatus(status) && !hasBlankNextGw(row, nextGw);
	});

	const cues: StartSitCue[] = [];
	const usedStarters = new Set<number>();
	const usedBench = new Set<number>();

	const unavailableStarters = startingRows
		.map((row) => ({ row, issue: starterUnavailableIssue(row, nextGw) }))
		.filter(
			(item): item is { row: SquadInsightRow; issue: string } =>
				item.issue !== null,
		);

	// 1. Cover unavailable or blanking starters first, resolving the most
	// constrained starters first so floor-locked positions are not starved.
	while (cues.length < limit) {
		const optionsByStarter = unavailableStarters
			.filter(({ row }) => !usedStarters.has(row.pick.element))
			.map(({ row, issue }) => {
				const starterPos = playerPosition(row);
				const replacements = eligibleBench.filter((benchRow) => {
					if (usedBench.has(benchRow.pick.element)) {
						return false;
					}
					const benchPos = playerPosition(benchRow);
					if (starterPos === "GK") {
						return benchPos === "GK";
					}
					if (isOutfieldPosition(starterPos) && isOutfieldPosition(benchPos)) {
						return isFormationLegalSwap(formationCounts, benchPos, starterPos);
					}
					return false;
				});
				return { row, issue, starterPos, replacements };
			})
			.filter((entry) => entry.replacements.length > 0);

		if (optionsByStarter.length === 0) {
			break;
		}

		optionsByStarter.sort((left, right) => {
			if (left.replacements.length !== right.replacements.length) {
				return left.replacements.length - right.replacements.length;
			}
			if (left.row.pick.squad_position !== right.row.pick.squad_position) {
				return left.row.pick.squad_position - right.row.pick.squad_position;
			}
			return playerName(left.row).localeCompare(playerName(right.row));
		});

		const chosen = optionsByStarter[0];
		const isGk = chosen.starterPos === "GK";
		chosen.replacements.sort((left, right) =>
			compareBenchCoverCandidates(left, right, nextGw, metric, isGk),
		);
		const bestBench = chosen.replacements[0];

		cues.push({
			reason: "unavailable",
			metric,
			bench: toPlayerRef(bestBench, nextGw, metric),
			starter: toPlayerRef(chosen.row, nextGw, metric),
			starterIssue: chosen.issue,
			projectionGain: null,
		});
		usedStarters.add(chosen.row.pick.element);
		usedBench.add(bestBench.pick.element);

		const benchPos = playerPosition(bestBench);
		if (isOutfieldPosition(chosen.starterPos) && isOutfieldPosition(benchPos)) {
			applyFormationSwap(formationCounts, benchPos, chosen.starterPos);
		}
	}

	// 2. Flag fit outfield bench players who out-project a formation-legal
	// outfield starter by at least minProjectionGain.
	const projectionStarters = startingRows.filter((row) => {
		if (usedStarters.has(row.pick.element)) {
			return false;
		}
		const pos = playerPosition(row);
		if (!isOutfieldPosition(pos)) {
			return false;
		}
		if (starterUnavailableIssue(row, nextGw) !== null) {
			return false;
		}
		return effectiveProjection(row, nextGw, metric) !== null;
	});

	const projectionBench = eligibleBench.filter((row) => {
		if (usedBench.has(row.pick.element)) {
			return false;
		}
		const pos = playerPosition(row);
		if (!isOutfieldPosition(pos)) {
			return false;
		}
		if (liveStatus(row) === "d") {
			return false;
		}
		return effectiveProjection(row, nextGw, metric) !== null;
	});

	while (cues.length < limit) {
		let bestPair: {
			bench: SquadInsightRow;
			benchPos: OutfieldPosition;
			starter: SquadInsightRow;
			starterPos: OutfieldPosition;
			gain: number;
			benchProjection: number;
		} | null = null;

		for (const benchRow of projectionBench) {
			if (usedBench.has(benchRow.pick.element)) {
				continue;
			}
			const benchPos = playerPosition(benchRow);
			const benchProjection = effectiveProjection(benchRow, nextGw, metric);
			if (!isOutfieldPosition(benchPos) || benchProjection === null) {
				continue;
			}

			for (const starterRow of projectionStarters) {
				if (usedStarters.has(starterRow.pick.element)) {
					continue;
				}
				const starterPos = playerPosition(starterRow);
				const starterProjection = effectiveProjection(
					starterRow,
					nextGw,
					metric,
				);
				if (!isOutfieldPosition(starterPos) || starterProjection === null) {
					continue;
				}
				if (!isFormationLegalSwap(formationCounts, benchPos, starterPos)) {
					continue;
				}

				const gain: number = benchProjection - starterProjection;
				if (gain + FLOAT_EPSILON < minProjectionGain) {
					continue;
				}

				if (bestPair === null) {
					bestPair = {
						bench: benchRow,
						benchPos,
						starter: starterRow,
						starterPos,
						gain,
						benchProjection,
					};
					continue;
				}

				const gainDiff = gain - bestPair.gain;
				let isBetter = false;
				if (Math.abs(gainDiff) > FLOAT_EPSILON) {
					isBetter = gainDiff > 0;
				} else if (benchProjection !== bestPair.benchProjection) {
					isBetter = benchProjection > bestPair.benchProjection;
				} else if (
					benchRow.pick.squad_position !== bestPair.bench.pick.squad_position
				) {
					isBetter =
						benchRow.pick.squad_position < bestPair.bench.pick.squad_position;
				} else {
					const benchNameDiff = playerName(benchRow).localeCompare(
						playerName(bestPair.bench),
					);
					if (benchNameDiff !== 0) {
						isBetter = benchNameDiff < 0;
					} else {
						isBetter =
							playerName(starterRow).localeCompare(
								playerName(bestPair.starter),
							) < 0;
					}
				}

				if (isBetter) {
					bestPair = {
						bench: benchRow,
						benchPos,
						starter: starterRow,
						starterPos,
						gain,
						benchProjection,
					};
				}
			}
		}

		if (bestPair === null) {
			break;
		}

		cues.push({
			reason: "projection",
			metric,
			bench: toPlayerRef(bestPair.bench, nextGw, metric),
			starter: toPlayerRef(bestPair.starter, nextGw, metric),
			starterIssue: null,
			projectionGain: bestPair.gain,
		});
		usedBench.add(bestPair.bench.pick.element);
		usedStarters.add(bestPair.starter.pick.element);
		applyFormationSwap(formationCounts, bestPair.benchPos, bestPair.starterPos);
	}

	return cues;
}
