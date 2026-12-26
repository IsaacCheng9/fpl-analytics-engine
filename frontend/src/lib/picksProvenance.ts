import { MAX_GAMEWEEK } from "../components/FixtureStrip";

const LATER_PICKS_NOTE =
	" Later transfers and picks appear once FPL publishes them after the next deadline.";

// Explain where imported picks come from: lead with the snapshot, disclose any
// automatic substitutions the API undid, then say when newer picks appear
// unless these are from the final gameweek.
export function describePicksProvenance(
	snapshot: string,
	autosubsReverted: number,
	picksGw: number | null,
): string {
	const laterPicks =
		picksGw !== null && picksGw >= MAX_GAMEWEEK ? "" : LATER_PICKS_NOTE;
	if (autosubsReverted <= 0) {
		return `${snapshot}${laterPicks}`;
	}
	const subs =
		autosubsReverted === 1
			? "1 automatic substitution is"
			: `${autosubsReverted} automatic substitutions are`;
	return `${snapshot} ${subs} undone to show the XI selected at the deadline.${laterPicks}`;
}
