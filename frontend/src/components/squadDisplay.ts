import type { SquadFlag } from "../lib/squadOverviewSort";

export const flagClass: Record<SquadFlag["tone"], string> = {
	good: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300",
	neutral:
		"border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300",
	risk: "border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300",
	watch:
		"border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300",
};

export function fixtureClass(fdr: number | null | undefined): string {
	if (fdr == null) {
		return "text-zinc-400 dark:text-zinc-500";
	}
	if (fdr >= 4) {
		return "font-medium text-red-700 dark:text-red-400";
	}
	if (fdr >= 3) {
		return "font-medium text-amber-700 dark:text-amber-400";
	}
	return "font-medium text-emerald-700 dark:text-emerald-400";
}

export function formatFdrValue(fdr: number): string {
	return Number.isInteger(fdr) ? String(fdr) : fdr.toFixed(1);
}
