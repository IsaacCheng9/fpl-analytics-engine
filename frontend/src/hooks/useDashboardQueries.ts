import {
	keepPreviousData,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import {
	fetchClubForm,
	fetchClubFormValidation,
	fetchCurrentPlayerContext,
	fetchDefcon,
	fetchDefconProbability,
	fetchDefconProbabilityValidation,
	fetchExpectedPointsValidation,
	fetchForm,
	fetchFormValidation,
	fetchFplTeam,
	fetchMeta,
} from "../api";
import {
	DEFAULT_EXPECTED_POINTS_HORIZON,
	DEFAULT_FORM_HORIZON,
	defaultEvidenceSeason,
	evidenceSeasons,
	seasonHasDefcon,
	seasonHasMatchContext,
} from "../lib/evidenceSeason";
import { resolvePlanningSquad } from "../lib/planningSquad";
import {
	LIVE_TEAM_STALE_TIME_MS,
	SNAPSHOT_QUERY_OPTIONS,
} from "../queryClient";
import {
	clampWindowSize,
	defaultMinGames,
	defaultMinMinutes,
	defaultWindowSize,
	isPlayerTab,
	maxWindowSize,
} from "../state";
import type { UrlState } from "../urlState";

// Preserve previous table rows while only the window changes, but clear them
// whenever the snapshot or asOfGw changes so rows never mix.
function keepSameAsOfGwData(
	asOfGw: number | null,
	snapshot: { season: string; latestGw?: number },
) {
	return <T>(
		previousData: T | undefined,
		previousQuery: { queryKey: readonly unknown[] } | undefined,
	): T | undefined => {
		if (previousData === undefined || previousQuery === undefined) {
			return undefined;
		}
		const { queryKey } = previousQuery;
		if (queryKey[1] !== snapshot.season) {
			return undefined;
		}
		if (snapshot.latestGw !== undefined && queryKey[2] !== snapshot.latestGw) {
			return undefined;
		}
		const previousAsOfGw = queryKey[queryKey.length - 1];
		return previousAsOfGw === asOfGw ? previousData : undefined;
	};
}

// Keep previous live-context rows across gameweek advances within the same
// season, but clear them across a season rollover when element IDs change.
function keepSameSeasonData(liveSeason: string) {
	return <T>(
		previousData: T | undefined,
		previousQuery: { queryKey: readonly unknown[] } | undefined,
	): T | undefined => {
		if (previousData === undefined || previousQuery === undefined) {
			return undefined;
		}
		return previousQuery.queryKey[1] === liveSeason ? previousData : undefined;
	};
}

export function useDashboardQueries(
	urlState: UrlState,
	options: {
		isReplacing?: boolean;
		formHorizon?: number;
		expectedPointsHorizon?: number;
	} = {},
) {
	const {
		tab,
		windowSize: windowSizeChoice,
		minMinutes: minMinutesChoice,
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
	const meta = useQuery({
		queryKey: ["meta"],
		queryFn: ({ signal }) => fetchMeta(signal),
	});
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
	const minMinutes = minMinutesChoice ?? defaultMinMinutes(gameweeksPlayed);
	const minGames = minGamesChoice ?? defaultMinGames(gameweeksPlayed);
	const resolvedCompareAsOfGw = compareAsOfGw ?? latestGw;
	const compareGameweeksPlayed = resolvedCompareAsOfGw;
	const effectiveCompareWindow = clampWindowSize(
		compareWindow,
		maxWindowSize(compareGameweeksPlayed),
	);
	const isSquadViewActive =
		isPlayerTab(tab) && showSquadView && fplTeamId !== null;

	const nextGw = meta.data?.next_gw ?? null;
	// Leave the gameweek out of the key so a failed refetch at the deadline
	// keeps the cached squad visible instead of switching to an empty entry.
	const fplTeamQuery = useQuery({
		queryKey: ["fplTeam", liveSeason, fplTeamId],
		queryFn: ({ signal }) => fetchFplTeam(fplTeamId as number, null, signal),
		enabled: analyticsReady && fplTeamId !== null,
		staleTime: LIVE_TEAM_STALE_TIME_MS,
		refetchOnWindowFocus: true,
	});
	// Invalidate cached picks for the live season when metadata advances the
	// gameweek, plus live form and DefCon probability queries when nextGw
	// advances within the same snapshot. Skip the first observation and season
	// rollovers, which already fetch afresh.
	const queryClient = useQueryClient();
	const observedGameweek = useRef<{
		season: string;
		latestGw: number;
		nextGw: number | null;
	} | null>(null);
	useEffect(() => {
		if (!analyticsReady) {
			return;
		}
		const previous = observedGameweek.current;
		observedGameweek.current = { season: liveSeason, latestGw, nextGw };
		if (
			previous === null ||
			previous.season !== liveSeason ||
			(previous.latestGw === latestGw && previous.nextGw === nextGw)
		) {
			return;
		}
		void queryClient.invalidateQueries({
			queryKey: ["fplTeam", liveSeason],
		});
		if (previous.latestGw === latestGw) {
			void queryClient.invalidateQueries({
				queryKey: ["form", liveSeason, latestGw],
			});
			void queryClient.invalidateQueries({
				queryKey: ["defconProb", liveSeason, latestGw],
			});
		}
	}, [analyticsReady, latestGw, liveSeason, nextGw, queryClient]);
	const importedTeam =
		fplTeamQuery.data?.entry_id === fplTeamId ? fplTeamQuery.data : undefined;
	const teamImportIdentityError =
		fplTeamQuery.data !== undefined && importedTeam === undefined;
	const planningSquad = useMemo(
		() => resolvePlanningSquad(importedTeam),
		[importedTeam],
	);
	const ownedElementList = planningSquad.ownedElements;
	const ownedElements = useMemo(
		() => new Set(ownedElementList),
		[ownedElementList],
	);
	const ownedCount = ownedElementList.length;
	const hasImportedTeam = importedTeam !== undefined;

	// Fetch each table league-wide so heat ranges stay fixed as filters change;
	// position, minutes, hit-rate and games filters then apply client-side. The
	// tables, Squad View and Compare share query keys, so matching windows and
	// cutoffs reuse one response.
	const base = {
		window: windowSize,
		position: "" as const,
		minMinutes: 0,
		asOfGw,
	};
	const liveSnapshot = { season: liveSeason, latestGw };
	const formQuery = useQuery({
		queryKey: ["form", liveSeason, latestGw, windowSize, asOfGw],
		queryFn: ({ signal }) => fetchForm(base, signal),
		enabled: analyticsReady && tab === "form",
		placeholderData: keepSameAsOfGwData(asOfGw, liveSnapshot),
	});
	const defconQuery = useQuery({
		queryKey: ["defcon", liveSeason, latestGw, windowSize, asOfGw],
		queryFn: ({ signal }) => fetchDefcon({ ...base, minHitRate: 0 }, signal),
		enabled: analyticsReady && tab === "defcon",
		placeholderData: keepSameAsOfGwData(asOfGw, liveSnapshot),
	});
	const defconProbQuery = useQuery({
		queryKey: ["defconProb", liveSeason, latestGw, asOfGw],
		queryFn: ({ signal }) =>
			fetchDefconProbability({ position: "", minGames: 0, asOfGw }, signal),
		enabled: analyticsReady && tab === "defconProb",
	});
	// Club form reads only archived snapshots with no live bootstrap overlay.
	// Key by season and resolved gameweek, and send the same explicit cutoff
	// so a mid-deployment refresh never stores a newer GW under an older key.
	const clubQuery = useQuery({
		queryKey: ["clubs", liveSeason, windowSize, resolvedAsOfGw],
		queryFn: ({ signal }) =>
			fetchClubForm({ window: windowSize, asOfGw: resolvedAsOfGw }, signal),
		enabled: analyticsReady && tab === "clubs",
		placeholderData: keepSameAsOfGwData(resolvedAsOfGw, {
			season: liveSeason,
		}),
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
	const hasDefcon = seasonHasDefcon(evidenceSeason);
	const hasMatchContext = seasonHasMatchContext(evidenceSeason);
	const formHorizon = options.formHorizon ?? DEFAULT_FORM_HORIZON;
	const expectedPointsHorizon =
		options.expectedPointsHorizon ?? DEFAULT_EXPECTED_POINTS_HORIZON;
	// Keep the previous season on screen while a newly selected one loads, so
	// the season selector stays put. Validation endpoints read archived
	// snapshots only and never carry live bootstrap overlays; include latestGw
	// only for the live season so archived seasons stay cached while active.
	const defconValidationQuery = useQuery({
		queryKey: ["defconValidation", evidenceSeason, validationSnapshotGw],
		queryFn: ({ signal }) =>
			fetchDefconProbabilityValidation({ season: evidenceSeason }, signal),
		enabled: analyticsReady && tab === "evidence" && hasDefcon,
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});
	const formValidationQuery = useQuery({
		queryKey: [
			"formValidation",
			evidenceSeason,
			validationSnapshotGw,
			formHorizon,
		],
		queryFn: ({ signal }) =>
			fetchFormValidation(
				{ season: evidenceSeason, horizon: formHorizon },
				signal,
			),
		enabled: analyticsReady && tab === "evidence",
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});
	const clubValidationQuery = useQuery({
		queryKey: ["clubValidation", evidenceSeason, validationSnapshotGw],
		queryFn: ({ signal }) =>
			fetchClubFormValidation({ season: evidenceSeason }, signal),
		enabled: analyticsReady && tab === "evidence" && hasMatchContext,
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});
	const expectedPointsValidationQuery = useQuery({
		queryKey: [
			"expectedPointsValidation",
			evidenceSeason,
			validationSnapshotGw,
			expectedPointsHorizon,
		],
		queryFn: ({ signal }) =>
			fetchExpectedPointsValidation(
				{ season: evidenceSeason, horizon: expectedPointsHorizon },
				signal,
			),
		enabled: analyticsReady && tab === "evidence" && hasMatchContext,
		placeholderData: keepPreviousData,
		...SNAPSHOT_QUERY_OPTIONS,
	});

	const squadFormQuery = useQuery({
		queryKey: ["form", liveSeason, latestGw, windowSize, asOfGw],
		queryFn: ({ signal }) => fetchForm(base, signal),
		enabled: analyticsReady && isSquadViewActive,
		placeholderData: keepSameAsOfGwData(asOfGw, liveSnapshot),
	});
	// Key by snapshot and next gameweek so advancing metadata refetches fixtures
	// cached before the deadline or deploy. Keep previous rows within the same
	// season meanwhile, since SquadInspection reconciles their gameweeks with
	// metadata.
	const squadCurrentContextQuery = useQuery({
		queryKey: ["squadCurrentContext", liveSeason, latestGw, nextGw],
		queryFn: ({ signal }) => fetchCurrentPlayerContext(signal),
		placeholderData: keepSameSeasonData(liveSeason),
		enabled:
			analyticsReady && (isSquadViewActive || Boolean(options.isReplacing)),
	});
	const squadDefconProbabilityQuery = useQuery({
		queryKey: ["defconProb", liveSeason, latestGw, asOfGw],
		queryFn: ({ signal }) =>
			fetchDefconProbability(
				{
					position: "",
					minGames: 0,
					asOfGw,
				},
				signal,
			),
		enabled: analyticsReady && isSquadViewActive,
	});

	const compareFormQuery = useQuery({
		queryKey: [
			"form",
			liveSeason,
			latestGw,
			effectiveCompareWindow,
			compareAsOfGw,
		],
		queryFn: ({ signal }) =>
			fetchForm(
				{
					window: effectiveCompareWindow,
					position: "",
					minMinutes: 0,
					asOfGw: compareAsOfGw,
				},
				signal,
			),
		enabled: analyticsReady && compareOpen,
	});
	const compareDefconQuery = useQuery({
		queryKey: [
			"defcon",
			liveSeason,
			latestGw,
			effectiveCompareWindow,
			compareAsOfGw,
		],
		queryFn: ({ signal }) =>
			fetchDefcon(
				{
					window: effectiveCompareWindow,
					position: "",
					minMinutes: 0,
					minHitRate: 0,
					asOfGw: compareAsOfGw,
				},
				signal,
			),
		enabled: analyticsReady && compareOpen,
	});
	const compareDefconProbabilityQuery = useQuery({
		queryKey: ["defconProb", liveSeason, latestGw, compareAsOfGw],
		queryFn: ({ signal }) =>
			fetchDefconProbability(
				{
					position: "",
					minGames: 0,
					asOfGw: compareAsOfGw,
				},
				signal,
			),
		enabled: analyticsReady && compareOpen,
	});
	const compareClubQuery = useQuery({
		queryKey: [
			"clubs",
			liveSeason,
			effectiveCompareWindow,
			resolvedCompareAsOfGw,
		],
		queryFn: ({ signal }) =>
			fetchClubForm(
				{
					window: effectiveCompareWindow,
					asOfGw: resolvedCompareAsOfGw,
				},
				signal,
			),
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
		minMinutes,
		minGames,
		isSquadViewActive,
		fplTeamQuery,
		importedTeam,
		teamImportIdentityError,
		ownedElements,
		ownedElementList,
		ownedCount,
		hasImportedTeam,
		planningSquad,
		formQuery,
		defconQuery,
		defconProbQuery,
		clubQuery,
		defconValidationQuery,
		formValidationQuery,
		clubValidationQuery,
		expectedPointsValidationQuery,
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
