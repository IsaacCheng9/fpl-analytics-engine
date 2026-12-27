import type {
	CurrentPlayerContext,
	FormPlayer,
	FplTeamPick,
	Position,
} from "../api";
import {
	ATTACKING_METRICS,
	ATTACKING_THREAT_FILTER_KEYS,
	ATTACKING_THREAT_PERIODS,
	type AttackingMetricVisibility,
	type AttackingThreatFilters,
	type OwnershipFilter,
	type TransferFilterRow,
	type TransferFilters,
	transferFiltersMatchDefault,
	visibleAttackingThreatFiltersMatchDefault,
} from "../state";
import { isUnavailableStatus } from "./playerStatus";

// Apply the client-side player, team and position filters so the chart and
// table stay in sync from a single league-wide source.
export function filterPlayers<
	T extends {
		web_name: string;
		team_name: string | null;
		position: string | null;
	},
>(
	rows: T[],
	playerSearch: string,
	teamFilter: string,
	position: Position | "",
): T[] {
	const query = playerSearch.trim().toLowerCase();
	return rows.filter(
		(row) =>
			(query === "" || row.web_name.toLowerCase().includes(query)) &&
			(teamFilter === "" || row.team_name === teamFilter) &&
			(position === "" || row.position === position),
	);
}

function passesMax(value: number | null | undefined, max: number | null) {
	return max === null || (typeof value === "number" && value <= max);
}

function passesMin(value: number | null | undefined, min: number | null) {
	return min === null || (typeof value === "number" && value >= min);
}

// Drop players below the minutes floor, but let a player search bypass it so a
// named squad player or recent substitute always appears.
export function filterMinMinutes<T extends { window_minutes: number | null }>(
	rows: T[],
	minMinutes: number,
	playerSearch: string,
): T[] {
	if (playerSearch.trim() !== "") {
		return rows;
	}
	return rows.filter((row) => (row.window_minutes ?? 0) >= minMinutes);
}

export const MAX_PLAYERS_PER_CLUB = 3;

export type TransferCandidateFilterOptions = {
	priceByElement?: ReadonlyMap<number, number | null>;
};

function effectivePrice(
	row: TransferFilterRow,
	priceByElement?: ReadonlyMap<number, number | null>,
): number | null | undefined {
	if (priceByElement && row.element !== undefined) {
		const currentPrice = priceByElement.get(row.element);
		if (typeof currentPrice === "number" && Number.isFinite(currentPrice)) {
			return currentPrice;
		}
	}
	return row.price;
}

// Transfer filters are hard candidate-pool constraints (price ceiling, minutes
// per appearance, ownership band), so they apply even when a player search is
// active, unlike the total-minutes and form-quality filters that the search box
// deliberately bypasses. A searched player outside these constraints is
// correctly not a candidate.
export function filterTransferCandidates<T extends TransferFilterRow>(
	rows: T[],
	filters: TransferFilters,
	options?: TransferCandidateFilterOptions,
): T[] {
	if (transferFiltersMatchDefault(filters)) {
		return rows;
	}
	const priceByElement = options?.priceByElement;
	return rows.filter(
		(row) =>
			passesMax(effectivePrice(row, priceByElement), filters.maxPrice) &&
			passesMax(row.avg_fdr, filters.maxFdr) &&
			passesMin(
				typeof row.window_start_rate === "number"
					? row.window_start_rate * 100
					: row.window_start_rate,
				filters.minStartPct,
			) &&
			passesMin(row.window_mins_per_appearance, filters.minMinsPerAppearance) &&
			passesMin(row.current_ownership, filters.minOwnership) &&
			passesMax(row.current_ownership, filters.maxOwnership) &&
			(!filters.excludeUnavailable || !isUnavailableStatus(row.status)) &&
			(!filters.penaltiesOnly || row.penalties_order === 1),
	);
}

export function filterAttackingThreatCandidates(
	rows: FormPlayer[],
	filters: AttackingThreatFilters,
	visibleMetrics: AttackingMetricVisibility,
): FormPlayer[] {
	if (visibleAttackingThreatFiltersMatchDefault(filters, visibleMetrics)) {
		return rows;
	}
	return rows.filter((row) =>
		ATTACKING_METRICS.every((metric) => {
			if (!visibleMetrics[metric]) {
				return true;
			}
			return ATTACKING_THREAT_PERIODS.every((period) => {
				const value = row[ATTACKING_THREAT_FILTER_KEYS[metric][period]];
				return passesMin(
					typeof value === "number" ? value : null,
					filters[metric][period],
				);
			});
		}),
	);
}

export function filterShortlistedPlayers<T extends { element: number }>(
	rows: T[],
	shortlist: number[],
	showShortlistedOnly: boolean,
): T[] {
	if (!showShortlistedOnly) {
		return rows;
	}
	const shortlistedElements = new Set(shortlist);
	return rows.filter((row) => shortlistedElements.has(row.element));
}

export function filterOwnedPlayers<T extends { element: number }>(
	rows: T[],
	ownedElements: Set<number>,
	ownershipFilter: OwnershipFilter,
): T[] {
	if (ownershipFilter === "all") {
		return rows;
	}
	return rows.filter((row) => {
		const isOwned = ownedElements.has(row.element);
		return ownershipFilter === "owned" ? isOwned : !isOwned;
	});
}

// Identify clubs that still have at least 3 owned players after removing the
// outgoing pick, enriching each pick with its live club for mid-season moves.
export function computeBlockedClubs(
	picks: readonly FplTeamPick[],
	outgoingElement: number,
	currentByElement: ReadonlyMap<number, CurrentPlayerContext>,
): string[] {
	const counts = new Map<string, number>();
	for (const pick of picks) {
		if (pick.element === outgoingElement) {
			continue;
		}
		const teamName =
			currentByElement.get(pick.element)?.team_name ?? pick.team_name;
		if (!teamName) {
			continue;
		}
		counts.set(teamName, (counts.get(teamName) ?? 0) + 1);
	}
	return Array.from(counts.entries())
		.filter(([, count]) => count >= MAX_PLAYERS_PER_CLUB)
		.map(([teamName]) => teamName)
		.sort((left, right) => left.localeCompare(right));
}

export function filterBlockedClubPlayers<
	T extends { element: number; team_name: string | null },
>(
	rows: T[],
	blockedClubs: ReadonlySet<string>,
	currentByElement?: ReadonlyMap<number, CurrentPlayerContext>,
): T[] {
	if (blockedClubs.size === 0) {
		return rows;
	}
	return rows.filter((row) => {
		const teamName =
			currentByElement?.get(row.element)?.team_name ?? row.team_name;
		return teamName === null || !blockedClubs.has(teamName);
	});
}

// Name the active filters that always read the present-day snapshot, so a
// historical view can flag them.
export function presentDayFilterLabels(
	filters: TransferFilters,
	ownershipFilter: OwnershipFilter,
): string[] {
	const labels: string[] = [];
	if (filters.minOwnership !== null || filters.maxOwnership !== null) {
		labels.push("Ownership %");
	}
	if (filters.excludeUnavailable) {
		labels.push("Exclude Unavailable");
	}
	if (filters.penaltiesOnly) {
		labels.push("Penalties Only");
	}
	if (ownershipFilter !== "all") {
		labels.push(ownershipFilter === "owned" ? "In Picks" : "Not in Picks");
	}
	return labels;
}

export function formatPlayerCount(count: number): string {
	return `${count} ${count === 1 ? "player" : "players"}`;
}
