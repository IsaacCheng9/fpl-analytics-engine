// @vitest-environment node
import { describe, expect, test } from "vitest";
import { defaultMinMinutes, nailedMinMinutes } from "./state";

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

describe("nailedMinMinutes", () => {
	test.each([
		[1, 2, 60],
		[2, 2, 120],
		[4, 3, 180],
		[6, 5, 270],
		[38, 2, 120],
		[38, 20, 270],
	])("stays reachable at GW%i with a %i-gameweek window (%i)", (gameweeksPlayed, windowSize, expected) => {
		expect(nailedMinMinutes(gameweeksPlayed, windowSize)).toBe(expected);
	});
});
