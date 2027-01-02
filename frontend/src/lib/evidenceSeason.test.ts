// @vitest-environment node
import { expect, test } from "vitest";
import {
	defaultEvidenceSeason,
	evidenceSeasons,
	seasonHasDefcon,
	seasonHasMatchContext,
} from "./evidenceSeason";

test("offers every season with a form backtest, newest first", () => {
	expect(evidenceSeasons("2026-27")).toEqual([
		"2026-27",
		"2025-26",
		"2024-25",
		"2023-24",
	]);
	expect(evidenceSeasons("2023-24")).toEqual(["2023-24"]);
	expect(evidenceSeasons("2099-00")[1]).toBe("2098-99");
});

test("reports match-context backtests from 2023-24 and DefCon only from 2025-26", () => {
	expect(seasonHasMatchContext("2022-23")).toBe(false);
	expect(seasonHasMatchContext("2023-24")).toBe(true);
	expect(seasonHasMatchContext("2024-25")).toBe(true);
	expect(seasonHasMatchContext("2025-26")).toBe(true);
	expect(seasonHasMatchContext("2026-27")).toBe(true);

	expect(seasonHasDefcon("2023-24")).toBe(false);
	expect(seasonHasDefcon("2024-25")).toBe(false);
	expect(seasonHasDefcon("2025-26")).toBe(true);
	expect(seasonHasDefcon("2026-27")).toBe(true);
});

test("defaults to the last complete season until the live season reaches GW19", () => {
	expect(defaultEvidenceSeason("2026-27", 4)).toBe("2025-26");
	expect(defaultEvidenceSeason("2026-27", 18)).toBe("2025-26");
	expect(defaultEvidenceSeason("2026-27", 19)).toBe("2026-27");
	expect(defaultEvidenceSeason("2026-27", 38)).toBe("2026-27");
});

test("keeps the live season when no earlier season has DefCon data", () => {
	expect(defaultEvidenceSeason("2025-26", 4)).toBe("2025-26");
});
