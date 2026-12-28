import type { ExpectedPointsBreakdown } from "../api";

export const ZERO_EXPECTED_POINTS_BREAKDOWN = "0.0 xPts (blank or ruled out)";
export const NO_PROJECTED_RETURNS_BREAKDOWN =
	"xPts breakdown: 0.0 (no projected returns)";
export const NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN =
	"xPts breakdown: negligible (< 0.05 per component)";

const COMPONENT_THRESHOLD = 0.05;
const NON_ZERO_EPSILON = 1e-9;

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
// omitting components that round to 0.0 at one decimal place. Never infer
// blank or unavailable status from rounded component magnitudes.
export function formatExpectedPointsBreakdown(
	breakdown: ExpectedPointsBreakdown | null | undefined,
): string | null {
	if (breakdown == null) {
		return null;
	}
	const parts: string[] = [];
	let hasNonZeroComponent = false;
	for (const { key, label } of BREAKDOWN_COMPONENTS) {
		const value = breakdown[key];
		if (typeof value !== "number" || !Number.isFinite(value)) {
			continue;
		}
		if (Math.abs(value) >= NON_ZERO_EPSILON) {
			hasNonZeroComponent = true;
		}
		if (Math.abs(value) < COMPONENT_THRESHOLD) {
			continue;
		}
		parts.push(`${label} ${value.toFixed(1)}`);
	}
	if (parts.length === 0) {
		return hasNonZeroComponent
			? NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN
			: NO_PROJECTED_RETURNS_BREAKDOWN;
	}
	return `xPts breakdown: ${parts.join(", ")}`;
}
