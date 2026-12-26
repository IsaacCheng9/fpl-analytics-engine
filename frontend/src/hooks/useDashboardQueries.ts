import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
	type FplTeamPick,
	fetchClubForm,
	fetchClubFormValidation,
	fetchCurrentPlayerContext,
	fetchDefcon,
	fetchDefconProbability,
	fetchDefconProbabilityValidation,
	fetchForm,
	fetchFormValidation,
	fetchFplTeam,
	fetchMeta,
} from "../api";
import { defaultEvidenceSeason, evidenceSeasons } from "../lib/evidenceSeason";
import {
	LIVE_TEAM_STALE_TIME_MS,
	SNAPSHOT_QUERY_OPTIONS,
} from "../queryClient";
import {
	clampWindowSize,
	defaultMinGames,
	defaultWindowSize,
	isPlayerTab,
	maxWindowSize,
} from "../state";
import type { UrlState } from "../urlState";

// Preserve previous table rows while only the window or minutes filter changes,
// but clear them whenever asOfGw changes so point-in-time rows never mix.
function keepSameAsOfGwData<T>(asOfGw: number | null) {
	return (
		previousData: T | undefined,
		previousQuery: { queryKey: readonly unknown[] } | undefined,
	): T | undefined => {
		if (previousData === undefined || previousQuery === undefined) {
			return undefined;
		}
		const previousAsOfGw =
			previousQuery.queryKey[previousQuery.queryKey.length - 1];
		return previousAsOfGw === asOfGw ? previousData : undefined;
	};
}

export function useDashboardQueries(
	urlState: UrlState,
	options: { isReplacing?: boolean } = {},
) {
	const {
		tab,
		windowSize: windowSizeChoice,
		minMinutes,
		minGames: minGamesChoice,
		asOfGw,
		fplTeamId,
		showSquadView,
		compareOpen,
		compareWindow,
		compareAsOfGw,
		evidenceSeason: evidenceSeasonChoice,
	} = urlState;

	// Share the 15-minute default so overnight tabs pick up new deployment
	// metadata (latest_gw, season, next_deadline) alongside live-overlay views.
	const meta = useQuery({ queryKey: ["meta"], queryFn: fetchMeta });
	const analyticsReady = meta.data?.data_status === "ready";
	const latestGw = meta.data?.latest_gw ?? 0;
	const liveSeason = meta.data?.season ?? "";
	const resolvedAsOfGw = asOfGw ?? latestGw;
	const gameweeksPlayed = resolvedAsOfGw;
	const maxWindow = maxWindowSize(gameweeksPlayed);
	const windowSize =
		windowSizeChoice === null
			? defaultWindowSize(gameweeksPlayed)
			: clampWindowSize(windowSizeChoice, maxWindow);
	const minGames = minGamesChoice ?? defaultMinGames(gameweeksPlayed);
	const resolvedCompareAsOfGw = compareAsOfGw ?? latestGw;
	const compareGameweeksPlayed = resolvedCompareAsOfGw;
	const effectiveCompareWindow = clampWindowSize(
		compareWindow,
		maxWindowSize(compareGameweeksPlayed),
	);
	const isSquadViewActive =
		isPlayerTab(tab) && showSquadView && fplTeamId !== null;

	const fplTeamQuery = useQuery({
		queryKey: ["fplTeam", fplTeamId],
		queryFn: () => fetchFplTeam(fplTeamId as number, null),
		enabled: analyticsReady && fplTeamId !== null,
		staleTime: LIVE_TEAM_STALE_TIME_MS,
		refetchOnWindowFocus: true,
	});
	const importedTeam =
		fplTeamQuery.data?.entry_id === fplTeamId ? fplTeamQuery.data : undefined;
	const teamImportIdentityError =
		fplTeamQuery.data !== undefined && importedTeam === undefined;
	const ownedElements = useMemo(
		() => new Set(importedTeam?.owned_elements ?? []),
		[importedTeam],
	);
	const ownedElementList = useMemo(
		() => importedTeam?.owned_elements ?? [],
		[importedTeam],
	);
	const ownedCount = importedTeam?.owned_elements.length ?? 0;
	const hasImportedTeam = importedTeam !== undefined;
	const importedTeamBank = importedTeam?.bank ?? null;
	const squadPicks: FplTeamPick[] = importedTeam?.picks ?? [];

	// Fetch each table league-wide so heat ranges stay fixed as filters change;
	// position, hit-rate and games filters then apply client-side.
	const base = {
		window: windowSize,
		position: "" as const,
		minMinutes,
		asOfGw,
	};
	const squadBase = {
		window: windowSize,
		position: "" as const,
		minMinutes: 0,
		asOfGw,
	};
	const formQuery = useQuery({
		queryKey: ["form", windowSize, minMinutes, asOfGw],
		queryFn: () => fetchForm(base),
		enabled: analyticsReady && tab === "form",
		placeholderData: keepSameAsOfGwData(asOfGw),
	});
	const defconQuery = useQuery({
		queryKey: ["defcon", windowSize, minMinutes, asOfGw],
		queryFn: () => fetchDefcon({ ...base, minHitRate: 0 }),
		enabled: analyticsReady && tab === "defcon",
		placeholderData: keepSameAsOfGwData(asOfGw),
	});
	const defconProbQuery = useQuery({
		queryKey: ["defconProb", asOfGw],
		queryFn: () =>
			fetchDefconProbability({ position: "", minGames: 0, asOfGw }),
		enabled: analyticsReady && tab === "defconProb",
	});
	// Club form reads only archived snapshots with no live bootstrap overlay.
	// Key by season and resolved gameweek, and send the same explicit cutoff
	// so a mid-deployment refresh never stores a newer GW under an older key.
	const clubQuery = useQuery({
		queryKey: ["clubs", liveSeason, windowSize, resolvedAsOfGw],
		queryFn: () =>
			fetchClubForm({ window: windowSize, asOfGw: resolvedAsOfGw }),
		enabled: analyticsReady && tab === "clubs",
		placeholderData: keepSameAsOfGwData(resolvedAsOfGw),
		...SNAPSHOT_QUERY_OPTIONS,
	});

	const availableEvidenceSeasons = liveSeason
		? evidenceSeasons(liveSeason)
		: [];
	const evidenceSeason =
		evidenceSeasonChoice !== null &&
		(availableEvidenceSeasons.length === 0 ||
			availableEvidenceSeasons.includes(evidenceSeasonChoice))
			? evidenceSeasonChoice
			: defaultEvidenceSeason(liveSeason, latestGw);
	const validationSnapshotGw = evidenceSeason === liveSeason ? latestGw : null;
	// Keep the previous season on screen while a newly selected one loads, so
	// the season selector stays put. Validation endpoints read archived
	// snapshots only and never carry live bootstrap overlays; include latestGw
	// only for the live season so archived seasons stay cached while active.
	const defconValidationQuery = useQuery({
		queryKey: ["defconValidation", evidenceSeason, validationSnapshotGw],
		queryFn: () => fetchDefconProbabilityValidation({ season: evidenceSeason }),
		enabled: analyticsReady && tab === "evidence",
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});
	const formValidationQuery = useQuery({
		queryKey: ["formValidation", evidenceSeason, validationSnapshotGw],
		queryFn: () => fetchFormValidation({ season: evidenceSeason }),
		enabled: analyticsReady && tab === "evidence",
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});
	const clubValidationQuery = useQuery({
		queryKey: ["clubValidation", evidenceSeason, validationSnapshotGw],
		queryFn: () => fetchClubFormValidation({ season: evidenceSeason }),
		enabled: analyticsReady && tab === "evidence",
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});

	const squadFormQuery = useQuery({
		queryKey: ["form", windowSize, 0, asOfGw],
		queryFn: () => fetchForm(squadBase),
		enabled: analyticsReady && isSquadViewActive,
		placeholderData: keepSameAsOfGwData(asOfGw),
	});
	// Key by the next gameweek so advancing metadata refetches fixtures cached
	// before the deadline. Keep the previous rows on screen meanwhile, since
	// SquadInspection reconciles their gameweeks with the metadata.
	const squadCurrentContextQuery = useQuery({
		queryKey: ["squadCurrentContext", meta.data?.next_gw],
		queryFn: fetchCurrentPlayerContext,
		placeholderData: keepPreviousData,
		enabled:
			analyticsReady && (isSquadViewActive || Boolean(options.isReplacing)),
	});
	const squadDefconProbabilityQuery = useQuery({
		queryKey: ["defconProb", asOfGw],
		queryFn: () =>
			fetchDefconProbability({
				position: "",
				minGames: 0,
				asOfGw,
			}),
		enabled: analyticsReady && isSquadViewActive,
	});

	const compareFormQuery = useQuery({
		queryKey: ["form", effectiveCompareWindow, 0, compareAsOfGw],
		queryFn: () =>
			fetchForm({
				window: effectiveCompareWindow,
				position: "",
				minMinutes: 0,
				asOfGw: compareAsOfGw,
			}),
		enabled: analyticsReady && compareOpen,
	});
	const compareDefconQuery = useQuery({
		queryKey: ["defcon", effectiveCompareWindow, 0, compareAsOfGw],
		queryFn: () =>
			fetchDefcon({
				window: effectiveCompareWindow,
				position: "",
				minMinutes: 0,
				minHitRate: 0,
				asOfGw: compareAsOfGw,
			}),
		enabled: analyticsReady && compareOpen,
	});
	const compareDefconProbabilityQuery = useQuery({
		queryKey: ["defconProb", compareAsOfGw],
		queryFn: () =>
			fetchDefconProbability({
				position: "",
				minGames: 0,
				asOfGw: compareAsOfGw,
			}),
		enabled: analyticsReady && compareOpen,
	});
	const compareClubQuery = useQuery({
		queryKey: [
			"clubs",
			liveSeason,
			effectiveCompareWindow,
			resolvedCompareAsOfGw,
		],
		queryFn: () =>
			fetchClubForm({
				window: effectiveCompareWindow,
				asOfGw: resolvedCompareAsOfGw,
			}),
		enabled: analyticsReady && compareOpen,
		...SNAPSHOT_QUERY_OPTIONS,
	});

	const comparePlayerOptions = useMemo(
		() =>
			[...(compareFormQuery.data ?? [])]
				.sort((left, right) => {
					const name = left.web_name.localeCompare(right.web_name);
					return name !== 0
						? name
						: (left.team_name ?? "").localeCompare(right.team_name ?? "");
				})
				.map((player) => ({
					element: player.element,
					web_name: player.web_name,
					position: player.position,
					team_name: player.team_name,
				})),
		[compareFormQuery.data],
	);
	const compareOptionElements = useMemo(
		() => new Set(comparePlayerOptions.map((player) => player.element)),
		[comparePlayerOptions],
	);

	const active =
		tab === "form"
			? formQuery
			: tab === "defcon"
				? defconQuery
				: tab === "defconProb"
					? defconProbQuery
					: tab === "clubs"
						? clubQuery
						: null;

	// Team dropdown options derived from the loaded players, independent of the
	// client-side player/team filters so the list stays stable.
	const teamOptions = useMemo(() => {
		const rows = (active?.data ?? []) as Array<{ team_name: string | null }>;
		const names = rows
			.map((row) => row.team_name)
			.filter((name): name is string => name !== null);
		return Array.from(new Set(names)).sort();
	}, [active?.data]);

	return {
		meta,
		analyticsReady,
		latestGw,
		liveSeason,
		evidenceSeason,
		gameweeksPlayed,
		maxWindow,
		windowSize,
		effectiveCompareWindow,
		minGames,
		isSquadViewActive,
		fplTeamQuery,
		importedTeam,
		teamImportIdentityError,
		ownedElements,
		ownedElementList,
		ownedCount,
		hasImportedTeam,
		importedTeamBank,
		squadPicks,
		formQuery,
		defconQuery,
		defconProbQuery,
		clubQuery,
		defconValidationQuery,
		formValidationQuery,
		clubValidationQuery,
		squadFormQuery,
		squadCurrentContextQuery,
		squadDefconProbabilityQuery,
		compareFormQuery,
		compareDefconQuery,
		compareDefconProbabilityQuery,
		compareClubQuery,
		comparePlayerOptions,
		compareOptionElements,
		active,
		teamOptions,
	};
}
