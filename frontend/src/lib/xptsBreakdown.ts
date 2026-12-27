import type { ExpectedPointsBreakdown } from "../api";

export const ZERO_EXPECTED_POINTS_BREAKDOWN = "0.0 xPts (blank or ruled out)";

const COMPONENT_THRESHOLD = 0.05;

const BREAKDOWN_COMPONENTS: readonly {
	key: keyof ExpectedPointsBreakdown;
	label: string;
}[] = [
	{ key: "appearance", label: "App" },
	{ key: "goals", label: "Goals" },
	{ key: "assists", label: "Assists" },
	{ key: "clean_sheet", label: "CS" },
	{ key: "conceded", label: "Conceded" },
	{ key: "defcon", label: "DefCon" },
	{ key: "bonus", label: "Bonus" },
	{ key: "saves", label: "Saves" },
];

// Format an xPts component breakdown as a concise single-line tooltip,
// omitting components that round to 0.0 at one decimal place.
export function formatExpectedPointsBreakdown(
	breakdown: ExpectedPointsBreakdown | null | undefined,
): string | null {
	if (breakdown == null) {
		return null;
	}
	const parts: string[] = [];
	for (const { key, label } of BREAKDOWN_COMPONENTS) {
		const value = breakdown[key];
		if (
			typeof value !== "number" ||
			!Number.isFinite(value) ||
			Math.abs(value) < COMPONENT_THRESHOLD
		) {
			continue;
		}
		parts.push(`${label} ${value.toFixed(1)}`);
	}
	if (parts.length === 0) {
		return ZERO_EXPECTED_POINTS_BREAKDOWN;
	}
	return `xPts breakdown: ${parts.join(", ")}`;
}
