import { describe, expect, test } from "vitest";
import { defaultMinMinutes } from "./state";

describe("defaultMinMinutes", () => {
	test.each([
		[1, 0],
		[2, 45],
		[3, 90],
		[4, 135],
		[5, 180],
		[38, 180],
	])("ramps up with gameweeks played (GW%i -> %i)", (gameweeksPlayed, expected) => {
		expect(defaultMinMinutes(gameweeksPlayed)).toBe(expected);
	});

	test("falls back to the cap while metadata loads", () => {
		expect(defaultMinMinutes(0)).toBe(180);
	});
});
