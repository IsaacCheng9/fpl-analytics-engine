// @vitest-environment node
import { expect, test } from "vitest";
import {
	fmtDelta,
	fmtNum,
	fmtPctPoints,
	fmtPrice,
	fmtTransferPrices,
} from "./format";

test("shows deltas that round to zero without a sign", () => {
	expect(fmtDelta(-0.004)).toBe("0.00");
	expect(fmtDelta(0.004)).toBe("0.00");
	expect(fmtDelta(-0)).toBe("0.00");
	expect(fmtDelta(0.005)).toBe("+0.01");
	expect(fmtDelta(-0.32)).toBe("-0.32");
	expect(fmtDelta(0.4, 1)).toBe("+0.4");
	expect(fmtDelta(null)).toBe("-");
});

test("shows numbers and percentage points that round to zero as zero", () => {
	expect(fmtNum(-0.001)).toBe("0.00");
	expect(fmtNum(-1.5, 1)).toBe("-1.5");
	expect(fmtPctPoints(-0.01)).toBe("0.0%");
	expect(fmtPctPoints(15.55, 1)).toBe("15.6%");
});

test("formats prices with the minus sign before the pound symbol", () => {
	expect(fmtPrice(7.5)).toBe("\u00a37.5m");
	expect(fmtPrice(0)).toBe("\u00a30.0m");
	expect(fmtPrice(-0.04)).toBe("\u00a30.0m");
	expect(fmtPrice(-0.5)).toBe("-\u00a30.5m");
	expect(fmtPrice(null)).toBe("-");
	expect(fmtPrice(undefined)).toBe("-");
});

test("shows transfer prices only when both are known", () => {
	expect(fmtTransferPrices(7, 7.2)).toBe(
		"Purchase \u00a37.0m \u00b7 Sell \u00a37.2m",
	);
	expect(fmtTransferPrices(null, 7.2)).toBeNull();
	expect(fmtTransferPrices(7, undefined)).toBeNull();
});
