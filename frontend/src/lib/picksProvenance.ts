const LATER_PICKS_NOTE =
	"Later transfers and picks appear once FPL publishes them after the next deadline.";

// Explain where imported picks come from: lead with the snapshot, disclose any
// automatic substitutions the API undid, then say when newer picks appear.
export function describePicksProvenance(
	snapshot: string,
	autosubsReverted: number,
): string {
	if (autosubsReverted <= 0) {
		return `${snapshot} ${LATER_PICKS_NOTE}`;
	}
	const subs =
		autosubsReverted === 1
			? "1 automatic substitution is"
			: `${autosubsReverted} automatic substitutions are`;
	return `${snapshot} ${subs} undone to show the XI selected at the deadline. ${LATER_PICKS_NOTE}`;
}
