// @vitest-environment node
import { expect, test } from "vitest";
import { describePicksProvenance } from "./picksProvenance";

test.each([
	[
		0,
		"Snapshot. Later transfers and picks appear once FPL publishes them after the next deadline.",
	],
	[
		1,
		"Snapshot. 1 automatic substitution is undone to show the XI selected at the deadline. Later transfers and picks appear once FPL publishes them after the next deadline.",
	],
	[
		2,
		"Snapshot. 2 automatic substitutions are undone to show the XI selected at the deadline. Later transfers and picks appear once FPL publishes them after the next deadline.",
	],
])("describes picks with %i reverted autosubs", (count, expected) => {
	expect(describePicksProvenance("Snapshot.", count, 37)).toBe(expected);
	expect(describePicksProvenance("Snapshot.", count, null)).toBe(expected);
});

test("does not promise later picks after the final gameweek", () => {
	expect(describePicksProvenance("Snapshot.", 0, 38)).toBe("Snapshot.");
	expect(describePicksProvenance("Snapshot.", 1, 38)).toBe(
		"Snapshot. 1 automatic substitution is undone to show the XI selected at the deadline.",
	);
});
