import type {
	CurrentPlayerContext,
	DefconProbabilityPlayer,
	FormPlayer,
	FplTeamPick,
} from "../api";
import {
	DEFAULT_FIXTURE_HORIZON,
	MAX_GAMEWEEK,
} from "../components/FixtureStrip";
import { isUnavailableStatus } from "./playerStatus";
import { hasBlankNextGw, isSeasonOver } from "./squadInsights";

export type SquadFlagTone = "good" | "neutral" | "risk" | "watch";

export type SquadFlag = {
	label: string;
	tone: SquadFlagTone;
	title?: string;
};

export type SquadOverviewRow = {
	pick: FplTeamPick;
	form?: FormPlayer;
	current?: CurrentPlayerContext;
	defcon?: DefconProbabilityPlayer;
	flags: SquadFlag[];
};

export type SquadSortColumn =
	| "player"
	| "position"
	| "team"
	| "price"
	| "fixtures"
	| "fdr"
	| "expected_points"
	| "expected_points_per_million"
	| "expected_points_3gw"
	| "expected_points_5gw"
	| "projected_xgi"
	| "est_xgi90"
	| "window_xgi90"
	| "season_xgi90"
	| "window_xg90"
	| "window_xa90"
	| "mins_per_app"
	| "start_rate"
	| "defcon_prob"
	| "ownership"
	| "flags";

export type SquadSortDirection = "asc" | "desc";

export type SquadSortState = {
	column: SquadSortColumn;
	direction: SquadSortDirection;
} | null;

export type SquadOverviewSortContext = {
	nextGw: number | null;
	projectionGw?: number | null;
	stripStartGw?: number;
	stripEndGw?: number;
};

export const SQUAD_SORT_COLUMNS: readonly SquadSortColumn[] = [
	"player",
	"position",
	"team",
	"price",
	"fixtures",
	"fdr",
	"expected_points",
	"expected_points_per_million",
	"expected_points_3gw",
	"expected_points_5gw",
	"projected_xgi",
	"est_xgi90",
	"window_xgi90",
	"season_xgi90",
	"window_xg90",
	"window_xa90",
	"mins_per_app",
	"start_rate",
	"defcon_prob",
	"ownership",
	"flags",
];

// Default first-click sort direction per column: ascending for text, position,
// and fixture difficulty; descending for numeric value, output, and severity.
export const SQUAD_SORT_DEFAULT_DIRECTION: Readonly<
	Record<SquadSortColumn, SquadSortDirection>
> = {
	player: "asc",
	position: "asc",
	team: "asc",
	price: "desc",
	fixtures: "asc",
	fdr: "asc",
	expected_points: "desc",
	expected_points_per_million: "desc",
	expected_points_3gw: "desc",
	expected_points_5gw: "desc",
	projected_xgi: "desc",
	est_xgi90: "desc",
	window_xgi90: "desc",
	season_xgi90: "desc",
	window_xg90: "desc",
	window_xa90: "desc",
	mins_per_app: "desc",
	start_rate: "desc",
	defcon_prob: "desc",
	ownership: "desc",
	flags: "desc",
};

const POSITION_RANK = new Map<string, number>([
	["GK", 0],
	["DEF", 1],
	["MID", 2],
	["FWD", 3],
	["MNG", 4],
]);

export function defaultSortDirection(
	column: SquadSortColumn,
): SquadSortDirection {
	return SQUAD_SORT_DEFAULT_DIRECTION[column];
}

// Advance a column through the 3-state cycle: defaultDir -> oppositeDir -> null.
export function nextSquadSortState(
	current: SquadSortState,
	column: SquadSortColumn,
): SquadSortState {
	const defaultDir = defaultSortDirection(column);
	if (current === null || current.column !== column) {
		return { column, direction: defaultDir };
	}
	if (current.direction === defaultDir) {
		return {
			column,
			direction: defaultDir === "asc" ? "desc" : "asc",
		};
	}
	return null;
}

export function squadAriaSort(
	sort: SquadSortState,
	column: SquadSortColumn,
): "ascending" | "descending" | "none" {
	if (sort === null || sort.column !== column) {
		return "none";
	}
	return sort.direction === "asc" ? "ascending" : "descending";
}

function finiteOrNull(value: number | null | undefined): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonEmptyText(value: string | null | undefined): string | null {
	const trimmed = value?.trim();
	return trimmed ? trimmed : null;
}

// Compute the next-GW expected points shown and sorted in Squad Overview.
// Require expected_points to cover projectionGw and return null once the season
// is over or when projectionGw is unknown; unavailable or blanking players with
// matching expected_points project 0, matching effectiveProjection.
export function squadRowExpectedPoints(
	row: Pick<SquadOverviewRow, "form" | "current">,
	projectionGw: number | null,
): number | null {
	if (projectionGw === null || isSeasonOver(projectionGw)) {
		return null;
	}
	const rawPoints = finiteOrNull(row.form?.expected_points);
	if (rawPoints === null || row.form?.expected_points_gw !== projectionGw) {
		return null;
	}
	const status = (row.current ?? row.form)?.status ?? null;
	if (isUnavailableStatus(status) || hasBlankNextGw(row, projectionGw)) {
		return 0;
	}
	return rawPoints;
}

// Compute next-GW expected points per million from the row's displayed xPts
// and current (or form fallback) price when positive.
export function squadRowExpectedPointsPerMillion(
	row: Pick<SquadOverviewRow, "form" | "current">,
	projectionGw: number | null,
): number | null {
	const points = squadRowExpectedPoints(row, projectionGw);
	if (points === null) {
		return null;
	}
	const price =
		finiteOrNull(row.current?.price) ?? finiteOrNull(row.form?.price);
	if (price === null || price <= 0) {
		return null;
	}
	return points / price;
}

// Compute 3-GW or 5-GW expected points shown and sorted in Squad Overview.
// Return null once the season is over or when projectionGw is unknown. Gate on
// expected_points_gw matching projectionGw when present (single-player blanks
// still carry expected_points_gw = projectionGw with expected_points = 0), and
// on as_of_gw + 1 === projectionGw when expected_points_gw is null (a
// whole-round blank where no club has a fixture in projectionGw) so stale
// cached form rows never leak. Project 0 when the underlying horizon field is
// present and the player is unavailable or has a 0% chance of playing.
export function squadRowHorizonExpectedPoints(
	row: Pick<SquadOverviewRow, "form" | "current">,
	projectionGw: number | null,
	horizon: 3 | 5,
): number | null {
	if (projectionGw === null || isSeasonOver(projectionGw)) {
		return null;
	}
	const rawPoints = finiteOrNull(
		horizon === 3
			? row.form?.expected_points_3gw
			: row.form?.expected_points_5gw,
	);
	if (rawPoints === null) {
		return null;
	}
	if (row.form?.expected_points_gw != null) {
		if (row.form.expected_points_gw !== projectionGw) {
			return null;
		}
	} else if (
		row.form?.as_of_gw == null ||
		row.form.as_of_gw + 1 !== projectionGw
	) {
		return null;
	}
	const context = row.current ?? row.form;
	if (
		isUnavailableStatus(context?.status ?? null) ||
		context?.chance_of_playing_next_round === 0
	) {
		return 0;
	}
	return rawPoints;
}

// Compute the actionable next-GW FDR shown in the Squad Overview FDR cell.
export function actionableNextFdr(
	current: CurrentPlayerContext | undefined,
	nextGw: number | null,
): number | null {
	if (!current) {
		return null;
	}
	if (nextGw !== null) {
		const nextGwFixtures = (current.next_fixtures ?? []).filter(
			(fixture) => fixture.gw === nextGw && Number.isFinite(fixture.fdr),
		);
		if (nextGwFixtures.length > 0) {
			return (
				nextGwFixtures.reduce((sum, fixture) => sum + fixture.fdr, 0) /
				nextGwFixtures.length
			);
		}
		if (current.next_fixture_gw !== nextGw) {
			return null;
		}
	}
	return finiteOrNull(current.next_fdr);
}

// Compute average FDR across the visible FixtureStrip horizon, falling back to
// current.avg_fdr when individual next_fixtures are absent.
export function fixturesStripAvgFdr(
	current: CurrentPlayerContext | undefined,
	context: SquadOverviewSortContext,
): number | null {
	if (!current || isSeasonOver(context.nextGw)) {
		return null;
	}
	const fixtures = current.next_fixtures ?? [];
	const scheduledGws = current.scheduled_fixture_gws;
	if (fixtures.length > 0) {
		let startGw: number;
		let endGw: number;
		if (context.stripStartGw !== undefined) {
			startGw = context.stripStartGw;
			endGw =
				context.stripEndGw ??
				Math.min(startGw + DEFAULT_FIXTURE_HORIZON - 1, MAX_GAMEWEEK);
		} else {
			const knownGws = [
				...fixtures.map((fixture) => fixture.gw),
				...(scheduledGws ?? []),
			].filter((gw) => Number.isFinite(gw));
			if (knownGws.length === 0) {
				return finiteOrNull(current.avg_fdr);
			}
			startGw = Math.min(...knownGws);
			const maxKnownGw = Math.max(...knownGws);
			const upperBound = Math.max(
				context.stripEndGw ?? MAX_GAMEWEEK,
				maxKnownGw,
			);
			endGw = Math.min(startGw + DEFAULT_FIXTURE_HORIZON - 1, upperBound);
		}
		if (endGw < startGw) {
			return null;
		}
		const inWindow = fixtures.filter(
			(fixture) =>
				fixture.gw >= startGw &&
				fixture.gw <= endGw &&
				Number.isFinite(fixture.fdr),
		);
		if (inWindow.length === 0) {
			return null;
		}
		return (
			inWindow.reduce((sum, fixture) => sum + fixture.fdr, 0) / inWindow.length
		);
	}
	if (Array.isArray(scheduledGws)) {
		if (scheduledGws.length === 0) {
			return null;
		}
		if (context.stripStartGw !== undefined) {
			const startGw = context.stripStartGw;
			const endGw =
				context.stripEndGw ??
				Math.min(startGw + DEFAULT_FIXTURE_HORIZON - 1, MAX_GAMEWEEK);
			const hasInWindow = scheduledGws.some(
				(gw) => gw >= startGw && gw <= endGw,
			);
			if (!hasInWindow) {
				return null;
			}
		}
	}
	return finiteOrNull(current.avg_fdr);
}

// Build a lexicographic severity tuple for Flags sorting so Risk outranks
// Watch, Neutral, and Good, with higher warning counts sorting more severe.
function flagSeverityTuple(
	flags: readonly SquadFlag[] | null | undefined,
): readonly [number, number, number, number, number] | null {
	if (!flags || flags.length === 0) {
		return null;
	}
	let highestTier = 0;
	let riskCount = 0;
	let watchCount = 0;
	let neutralCount = 0;
	let goodCount = 0;
	for (const flag of flags) {
		if (flag.tone === "risk") {
			highestTier = Math.max(highestTier, 3);
			riskCount += 1;
		} else if (flag.tone === "watch") {
			highestTier = Math.max(highestTier, 2);
			watchCount += 1;
		} else if (flag.tone === "neutral") {
			highestTier = Math.max(highestTier, 1);
			neutralCount += 1;
		} else if (flag.tone === "good") {
			goodCount += 1;
		}
	}
	return [highestTier, riskCount, watchCount, neutralCount, -goodCount];
}

function compareTuples(
	left: readonly number[],
	right: readonly number[],
): number {
	const length = Math.min(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		const diff = left[index] - right[index];
		if (diff !== 0) {
			return diff;
		}
	}
	return left.length - right.length;
}

function compareNullable<T>(
	left: T | null,
	right: T | null,
	direction: SquadSortDirection,
	compareNonNull: (a: T, b: T) => number,
): number {
	if (left === null && right === null) {
		return 0;
	}
	if (left === null) {
		return 1;
	}
	if (right === null) {
		return -1;
	}
	const cmp = compareNonNull(left, right);
	if (cmp === 0) {
		return 0;
	}
	return direction === "asc" ? cmp : -cmp;
}

function compareTieBreakers(
	left: SquadOverviewRow,
	right: SquadOverviewRow,
): number {
	if (left.pick.squad_position !== right.pick.squad_position) {
		return left.pick.squad_position - right.pick.squad_position;
	}
	return left.pick.element - right.pick.element;
}

function extractNumericValue(
	row: SquadOverviewRow,
	column: Exclude<SquadSortColumn, "player" | "position" | "team" | "flags">,
	context: SquadOverviewSortContext,
): number | null {
	const projectionGw =
		context.projectionGw !== undefined ? context.projectionGw : context.nextGw;
	switch (column) {
		case "price":
			return finiteOrNull(row.current?.price);
		case "fixtures":
			return fixturesStripAvgFdr(row.current, context);
		case "fdr":
			return actionableNextFdr(row.current, context.nextGw);
		case "expected_points":
			return squadRowExpectedPoints(row, projectionGw);
		case "expected_points_per_million":
			return squadRowExpectedPointsPerMillion(row, projectionGw);
		case "expected_points_3gw":
			return squadRowHorizonExpectedPoints(row, projectionGw, 3);
		case "expected_points_5gw":
			return squadRowHorizonExpectedPoints(row, projectionGw, 5);
		case "projected_xgi":
			return finiteOrNull(row.form?.projected_xgi);
		case "est_xgi90":
			return finiteOrNull(row.form?.est_xgi90);
		case "window_xgi90":
			return finiteOrNull(row.form?.window_xgi90);
		case "season_xgi90":
			return finiteOrNull(row.form?.season_xgi90);
		case "window_xg90":
			return finiteOrNull(row.form?.window_xg90);
		case "window_xa90":
			return finiteOrNull(row.form?.window_xa90);
		case "mins_per_app":
			return finiteOrNull(row.form?.window_mins_per_appearance);
		case "start_rate":
			return finiteOrNull(row.form?.window_start_rate);
		case "defcon_prob":
			return finiteOrNull(row.defcon?.prob);
		case "ownership":
			return finiteOrNull(row.current?.current_ownership);
	}
}

function compareByColumn(
	left: SquadOverviewRow,
	right: SquadOverviewRow,
	column: SquadSortColumn,
	direction: SquadSortDirection,
	context: SquadOverviewSortContext,
): number {
	if (column === "player") {
		const leftName = nonEmptyText(
			left.current ? left.current.web_name : left.pick.web_name,
		);
		const rightName = nonEmptyText(
			right.current ? right.current.web_name : right.pick.web_name,
		);
		return compareNullable(leftName, rightName, direction, (a, b) =>
			a.localeCompare(b),
		);
	}
	if (column === "team") {
		const leftTeam = nonEmptyText(
			left.current ? left.current.team_name : left.pick.team_name,
		);
		const rightTeam = nonEmptyText(
			right.current ? right.current.team_name : right.pick.team_name,
		);
		return compareNullable(leftTeam, rightTeam, direction, (a, b) =>
			a.localeCompare(b),
		);
	}
	if (column === "position") {
		const leftPos = nonEmptyText(
			left.current ? left.current.position : left.pick.position,
		);
		const rightPos = nonEmptyText(
			right.current ? right.current.position : right.pick.position,
		);
		return compareNullable(leftPos, rightPos, direction, (a, b) => {
			const leftRank = POSITION_RANK.get(a) ?? 99;
			const rightRank = POSITION_RANK.get(b) ?? 99;
			if (leftRank !== rightRank) {
				return leftRank - rightRank;
			}
			return a.localeCompare(b);
		});
	}
	if (column === "flags") {
		return compareNullable(
			flagSeverityTuple(left.flags),
			flagSeverityTuple(right.flags),
			direction,
			compareTuples,
		);
	}
	return compareNullable(
		extractNumericValue(left, column, context),
		extractNumericValue(right, column, context),
		direction,
		(a, b) => a - b,
	);
}

// Return a sorted copy of a single Squad Overview section. A null sort leaves
// the caller's default section order untouched (Starting XI by position then
// name; Bench by FPL squad_position).
export function sortSquadOverviewRows<T extends SquadOverviewRow>(
	rows: readonly T[],
	sort: SquadSortState,
	context: SquadOverviewSortContext,
): T[] {
	const copy = [...rows];
	if (sort === null) {
		return copy;
	}
	return copy.sort((left, right) => {
		const primary = compareByColumn(
			left,
			right,
			sort.column,
			sort.direction,
			context,
		);
		if (primary !== 0) {
			return primary;
		}
		return compareTieBreakers(left, right);
	});
}

// Sort Starting XI and Bench sections independently so players never cross
// between sections.
export function sortSquadOverviewSections<T extends SquadOverviewRow>(
	startingRows: readonly T[],
	benchRows: readonly T[],
	sort: SquadSortState,
	context: SquadOverviewSortContext,
): { startingRows: T[]; benchRows: T[] } {
	return {
		startingRows: sortSquadOverviewRows(startingRows, sort, context),
		benchRows: sortSquadOverviewRows(benchRows, sort, context),
	};
}
