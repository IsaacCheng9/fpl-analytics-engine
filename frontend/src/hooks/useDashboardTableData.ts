import { useMemo } from "react";
import type {
	CurrentPlayerContext,
	DefconPlayer,
	DefconProbabilityPlayer,
	FormPlayer,
} from "../api";
import {
	buildClubColumns,
	buildDefconColumns,
	buildDefconProbColumns,
	buildFormColumns,
	CLUB_HEAT_KEYS,
	computeRanges,
	DEFCON_HEAT_KEYS,
	DEFCON_PROB_HEAT_KEYS,
	FORM_HEAT_KEYS,
	heatReferenceRows,
} from "../columns";
import {
	filterAttackingThreatCandidates,
	filterBlockedClubPlayers,
	filterMinMinutes,
	filterOwnedPlayers,
	filterPlayers,
	filterShortlistedPlayers,
	filterTransferCandidates,
} from "../lib/filters";
import type { OwnershipFilter } from "../state";
import type { UrlState } from "../urlState";
import type { useDashboardQueries } from "./useDashboardQueries";
import type { useReplacementFlow } from "./useReplacementFlow";

type DashboardQueries = ReturnType<typeof useDashboardQueries>;
type ReplacementFlow = ReturnType<typeof useReplacementFlow>;
type CandidatePlayer = FormPlayer | DefconPlayer | DefconProbabilityPlayer;

function applySharedPlayerFilters<T extends CandidatePlayer>(
	rows: T[],
	ownedFilter: Set<number> | null,
	ownershipFilter: OwnershipFilter,
	activeBlockedClubs: ReadonlySet<string> | null,
	currentContextByElement: ReadonlyMap<number, CurrentPlayerContext>,
	shortlistFilter: number[] | null,
): T[] {
	const owned = ownedFilter
		? filterOwnedPlayers(rows, ownedFilter, ownershipFilter)
		: rows;
	const clubAllowed = activeBlockedClubs
		? filterBlockedClubPlayers(
				owned,
				activeBlockedClubs,
				currentContextByElement,
			)
		: owned;
	return filterShortlistedPlayers(
		clubAllowed,
		shortlistFilter ?? [],
		shortlistFilter !== null,
	);
}

export function useDashboardTableData(
	urlState: UrlState,
	queries: Pick<
		DashboardQueries,
		| "minMinutes"
		| "minGames"
		| "gameweeksPlayed"
		| "formQuery"
		| "defconQuery"
		| "defconProbQuery"
		| "clubQuery"
		| "ownedElements"
	>,
	replacement: Pick<
		ReplacementFlow,
		| "currentContextByElement"
		| "replacementPriceByElement"
		| "historicalReplacementPriceByElement"
		| "activeBlockedClubs"
	>,
) {
	const {
		playerSearch,
		teamFilter,
		position,
		minHitRate,
		ownershipFilter,
		formLens,
		attackingMetrics,
		actualComparisons,
		attackingThreatFilters,
		clubColumnVisibility,
		transferFilters,
		shortlist,
		showShortlistedOnly,
	} = urlState;
	const {
		minMinutes,
		minGames,
		gameweeksPlayed,
		formQuery: { data: formData },
		defconQuery: { data: defconData },
		defconProbQuery: { data: defconProbData },
		clubQuery: { data: clubData },
		ownedElements,
	} = queries;
	const {
		currentContextByElement,
		replacementPriceByElement,
		historicalReplacementPriceByElement,
		activeBlockedClubs,
	} = replacement;

	const hasPlayerSearch = playerSearch.trim() !== "";

	const formHeatRows = useMemo(
		() => heatReferenceRows(formData ?? [], minMinutes, gameweeksPlayed),
		[formData, minMinutes, gameweeksPlayed],
	);
	const defconHeatRows = useMemo(
		() => heatReferenceRows(defconData ?? [], minMinutes, gameweeksPlayed),
		[defconData, minMinutes, gameweeksPlayed],
	);
	const formColumns = useMemo(
		() =>
			buildFormColumns(
				computeRanges(formHeatRows, FORM_HEAT_KEYS),
				attackingMetrics,
				historicalReplacementPriceByElement,
				actualComparisons,
				formLens,
			),
		[
			formHeatRows,
			attackingMetrics,
			historicalReplacementPriceByElement,
			actualComparisons,
			formLens,
		],
	);
	const defconColumns = useMemo(
		() =>
			buildDefconColumns(
				computeRanges(defconHeatRows, DEFCON_HEAT_KEYS),
				historicalReplacementPriceByElement,
			),
		[defconHeatRows, historicalReplacementPriceByElement],
	);
	const defconProbColumns = useMemo(
		() =>
			buildDefconProbColumns(
				computeRanges(defconProbData ?? [], DEFCON_PROB_HEAT_KEYS),
				historicalReplacementPriceByElement,
			),
		[defconProbData, historicalReplacementPriceByElement],
	);
	const clubColumns = useMemo(
		() =>
			buildClubColumns(
				computeRanges(clubData ?? [], CLUB_HEAT_KEYS),
				clubColumnVisibility,
			),
		[clubData, clubColumnVisibility],
	);

	// Keep table pages stable when shortlist or ownership changes only affect styling.
	const shortlistFilter = showShortlistedOnly ? shortlist : null;
	const ownedFilter = ownershipFilter === "all" ? null : ownedElements;

	const visibleFormRows = useMemo(() => {
		const players = filterPlayers(
			filterMinMinutes(formData ?? [], minMinutes, playerSearch),
			playerSearch,
			teamFilter,
			position,
		);
		const transfers = filterTransferCandidates(players, transferFilters, {
			priceByElement: replacementPriceByElement,
		});
		const threats = filterAttackingThreatCandidates(
			transfers,
			attackingThreatFilters,
			attackingMetrics,
		);
		return applySharedPlayerFilters(
			threats,
			ownedFilter,
			ownershipFilter,
			activeBlockedClubs,
			currentContextByElement,
			shortlistFilter,
		);
	}, [
		formData,
		minMinutes,
		playerSearch,
		teamFilter,
		position,
		transferFilters,
		replacementPriceByElement,
		attackingThreatFilters,
		attackingMetrics,
		ownedFilter,
		ownershipFilter,
		activeBlockedClubs,
		currentContextByElement,
		shortlistFilter,
	]);

	const visibleDefconRows = useMemo(() => {
		// Searching for a player ignores the minutes and hit-rate floors so they
		// always appear.
		const players = filterPlayers(
			filterMinMinutes(defconData ?? [], minMinutes, playerSearch),
			playerSearch,
			teamFilter,
			position,
		).filter(
			(row) =>
				hasPlayerSearch || (row.window_defcon_hit_rate ?? 0) >= minHitRate,
		);
		const transfers = filterTransferCandidates(players, transferFilters, {
			priceByElement: replacementPriceByElement,
		});
		return applySharedPlayerFilters(
			transfers,
			ownedFilter,
			ownershipFilter,
			activeBlockedClubs,
			currentContextByElement,
			shortlistFilter,
		);
	}, [
		defconData,
		minMinutes,
		playerSearch,
		teamFilter,
		position,
		hasPlayerSearch,
		minHitRate,
		transferFilters,
		replacementPriceByElement,
		ownedFilter,
		ownershipFilter,
		activeBlockedClubs,
		currentContextByElement,
		shortlistFilter,
	]);

	const visibleDefconProbRows = useMemo(() => {
		// Searching for a player ignores the games floor so they always appear.
		const players = filterPlayers(
			defconProbData ?? [],
			playerSearch,
			teamFilter,
			position,
		).filter((row) => hasPlayerSearch || row.games >= minGames);
		const transfers = filterTransferCandidates(players, transferFilters, {
			priceByElement: replacementPriceByElement,
		});
		return applySharedPlayerFilters(
			transfers,
			ownedFilter,
			ownershipFilter,
			activeBlockedClubs,
			currentContextByElement,
			shortlistFilter,
		);
	}, [
		defconProbData,
		playerSearch,
		teamFilter,
		position,
		hasPlayerSearch,
		minGames,
		transferFilters,
		replacementPriceByElement,
		ownedFilter,
		ownershipFilter,
		activeBlockedClubs,
		currentContextByElement,
		shortlistFilter,
	]);

	const filteredClubs = useMemo(
		() =>
			(clubData ?? []).filter(
				(row) => teamFilter === "" || row.team_name === teamFilter,
			),
		[clubData, teamFilter],
	);

	return {
		formColumns,
		defconColumns,
		defconProbColumns,
		clubColumns,
		visibleFormRows,
		visibleDefconRows,
		visibleDefconProbRows,
		filteredClubs,
	};
}
