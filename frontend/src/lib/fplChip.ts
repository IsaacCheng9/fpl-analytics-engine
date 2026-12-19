const CHIP_LABELS = new Map<string, string>([
	["freehit", "Free Hit"],
	["wildcard", "Wildcard"],
	["bboost", "Bench Boost"],
	["3xc", "Triple Captain"],
	["manager", "Assistant Manager"],
]);

export function normaliseActiveChip(
	chip: string | null | undefined,
): string | null {
	const trimmed = chip?.trim().toLowerCase();
	return trimmed || null;
}

export function formatChipLabel(chip: string | null): string | null {
	if (chip === null) {
		return null;
	}
	return CHIP_LABELS.get(chip) ?? chip;
}
