import type { CurrentPlayerContext } from "../api";
import { MAX_GAMEWEEK } from "../components/FixtureStrip";

function isFiniteNumber(value: number | null | undefined): value is number {
	return typeof value === "number" && Number.isFinite(value);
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
