import type { PlayerGameweek } from "../api";

// Every fixture in a double gameweek carries the same end-of-gameweek rolling
// figures, so plot one point per round instead of duplicating the round.
export function rollingChartRows(
	gameweeks: PlayerGameweek[],
): PlayerGameweek[] {
	const byRound = new Map<number, PlayerGameweek>();
	for (const gameweek of gameweeks) {
		byRound.set(gameweek.round, gameweek);
	}
	return [...byRound.values()];
}

// Average defensive contributions per appearance (0-minute games excluded),
// matching the rolling mean's treatment of missing and bench rows.
export function meanDefensiveContribution(
	gameweeks: PlayerGameweek[],
): number | null {
	const values = gameweeks
		.filter((gameweek) => gameweek.minutes > 0)
		.map((gameweek) => gameweek.defensive_contribution)
		.filter((value): value is number => value !== null);
	if (values.length === 0) {
		return null;
	}
	return values.reduce((total, value) => total + value, 0) / values.length;
}

export interface CompareTrendPoint {
	round: number;
	leftXgi90: number | null;
	rightXgi90: number | null;
	leftDefcon: number | null;
	rightDefcon: number | null;
}

// Index end-of-gameweek rows by round, omitting rounds the player sat out. Their
// rolling figures still carry over from earlier games, so plotting them would
// draw a trend across gameweeks without an appearance.
function playedRowsByRound(
	gameweeks: PlayerGameweek[],
): Map<number, PlayerGameweek> {
	const playedRounds = new Set(
		gameweeks.filter((row) => row.minutes > 0).map((row) => row.round),
	);
	return new Map(
		rollingChartRows(gameweeks)
			.filter((row) => playedRounds.has(row.round))
			.map((row) => [row.round, row]),
	);
}

// Align two players onto a shared timeline covering every round between their
// first and last appearances, with nulls wherever a player did not play so the
// chart lines break instead of joining across the gap.
export function alignCompareTrends(
	leftGameweeks: PlayerGameweek[],
	rightGameweeks: PlayerGameweek[],
): CompareTrendPoint[] {
	const leftByRound = playedRowsByRound(leftGameweeks);
	const rightByRound = playedRowsByRound(rightGameweeks);
	const rounds = [...leftByRound.keys(), ...rightByRound.keys()];
	if (rounds.length === 0) {
		return [];
	}
	const firstRound = Math.min(...rounds);
	const lastRound = Math.max(...rounds);

	return Array.from({ length: lastRound - firstRound + 1 }, (_, index) => {
		const round = firstRound + index;
		const left = leftByRound.get(round);
		const right = rightByRound.get(round);
		return {
			round,
			leftXgi90: left?.rolling_xgi90 ?? null,
			rightXgi90: right?.rolling_xgi90 ?? null,
			leftDefcon: left?.rolling_defcon ?? null,
			rightDefcon: right?.rolling_defcon ?? null,
		};
	});
}
