// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { ExpectedPointsBreakdown } from "../api";
import {
	formatExpectedPointsBreakdown,
	NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN,
	NO_PROJECTED_RETURNS_BREAKDOWN,
} from "./xptsBreakdown";

function makeBreakdown(
	overrides: Partial<ExpectedPointsBreakdown> = {},
): ExpectedPointsBreakdown {
	return {
		appearance: 0,
		goals: 0,
		assists: 0,
		clean_sheet: 0,
		conceded: 0,
		defcon: 0,
		bonus: 0,
		saves: 0,
		...overrides,
	};
}

describe("formatExpectedPointsBreakdown", () => {
	test("returns null when breakdown is null or undefined", () => {
		expect(formatExpectedPointsBreakdown(null)).toBeNull();
		expect(formatExpectedPointsBreakdown(undefined)).toBeNull();
	});

	test("formats non-zero components in canonical order and omits values rounding to 0.0", () => {
		const midfielder = makeBreakdown({
			appearance: 1.9,
			goals: 2.4,
			assists: 1.1,
			clean_sheet: 0.4,
			conceded: -0.3,
			defcon: 0.5,
			bonus: 0.7,
			saves: 0,
		});
		expect(formatExpectedPointsBreakdown(midfielder)).toBe(
			"xPts breakdown: App 1.9, Goals 2.4, Assists 1.1, CS 0.4, Conceded -0.3, DefCon 0.5, Bonus 0.7",
		);

		const goalkeeper = makeBreakdown({
			appearance: 2.0,
			clean_sheet: 1.6,
			conceded: -0.44,
			bonus: 0.3,
			saves: 0.9,
			goals: 0.04,
			assists: 0.01,
		});
		expect(formatExpectedPointsBreakdown(goalkeeper)).toBe(
			"xPts breakdown: App 2.0, CS 1.6, Conceded -0.4, Bonus 0.3, Saves 0.9",
		);
	});

	test("omits small negative conceded values that would otherwise render as -0.0", () => {
		const forward = makeBreakdown({
			appearance: 1.8,
			goals: 2.0,
			conceded: -0.04,
			clean_sheet: 0.02,
		});
		expect(formatExpectedPointsBreakdown(forward)).toBe(
			"xPts breakdown: App 1.8, Goals 2.0",
		);
	});

	test("distinguishes all-zero returns from negligible sub-threshold projections", () => {
		expect(formatExpectedPointsBreakdown(makeBreakdown())).toBe(
			NO_PROJECTED_RETURNS_BREAKDOWN,
		);
		expect(
			formatExpectedPointsBreakdown(
				makeBreakdown({ appearance: 0.04, conceded: -0.04 }),
			),
		).toBe(NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN);
		// Available player with tiny positive components (total 0.0399 xPts) must
		// not be mislabelled as blank or ruled out.
		expect(
			formatExpectedPointsBreakdown(
				makeBreakdown({ appearance: 0.03, saves: 0.0099 }),
			),
		).toBe("xPts breakdown: negligible (< 0.05 per component)");
	});

	test("ignores non-finite component values", () => {
		const malformed = makeBreakdown({
			appearance: 2.0,
			goals: Number.NaN,
			assists: Number.POSITIVE_INFINITY,
		});
		expect(formatExpectedPointsBreakdown(malformed)).toBe(
			"xPts breakdown: App 2.0",
		);
	});
});
