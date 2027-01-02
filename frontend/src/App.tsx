import type { ColumnDef, SortingState } from "@tanstack/react-table";
import {
	lazy,
	Suspense,
	useCallback,
	useDeferredValue,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { buildFormColumns, computeRanges, FORM_HEAT_KEYS } from "./columns";
import { ActiveFilterChips } from "./components/ActiveFilterChips";
import { DashboardFilterBar } from "./components/DashboardFilterBar";
import { DashboardHeader } from "./components/DashboardHeader";
import { DashboardModals } from "./components/DashboardModals";
import { DataTable } from "./components/DataTable";
import { ErrorBoundary } from "./components/ErrorBoundary";
import {
	FormScatter,
	readStoredScatterCollapsedPreference,
	writeStoredScatterCollapsedPreference,
} from "./components/FormScatter";
import {
	PlayerRowActions,
	playerRowClassName,
	playerStickyClassName,
} from "./components/PlayerRowActions";
import { PlayerToolbar } from "./components/PlayerToolbar";
import { PresentDayFilterNotice } from "./components/PresentDayFilterNotice";
import { ReplacementBanner } from "./components/ReplacementBanner";
import { SeasonStatus } from "./components/SeasonStatus";
import { ThemeToggle } from "./components/ThemeToggle";
import { useCompareFlow } from "./hooks/useCompareFlow";
import { useDashboardQueries } from "./hooks/useDashboardQueries";
import { useDashboardTableData } from "./hooks/useDashboardTableData";
import { useReplacementFlow } from "./hooks/useReplacementFlow";
import { useTheme } from "./hooks/useTheme";
import {
	buildActiveFilterChips,
	countMoreFilters,
} from "./lib/activeFilterChips";
import {
	DEFAULT_EXPECTED_POINTS_HORIZON,
	DEFAULT_FORM_HORIZON,
	evidenceSeasons,
	seasonHasDefcon,
	seasonHasMatchContext,
} from "./lib/evidenceSeason";
import { formatPlayerCount, presentDayFilterLabels } from "./lib/filters";
import { isSeasonOver, resolvePlanningGw } from "./lib/planningGw";
import { sortingFromParam, sortingToParam } from "./lib/tableSort";
import {
	type ActualComparison,
	type AttackingMetric,
	type AttackingThreatPeriod,
	type ClubColumnGroup,
	DEFAULT_ACTUAL_COMPARISONS,
	DEFAULT_AS_OF_GW,
	DEFAULT_ATTACKING_METRICS,
	DEFAULT_CLUB_COLUMNS,
	DEFAULT_FORM_TABLE_LENS,
	DEFAULT_FPL_TEAM_ID,
	DEFAULT_MIN_HIT_RATE,
	DEFAULT_OWNERSHIP_FILTER,
	DEFAULT_PLAYER_AS_OF_GW,
	DEFAULT_PLAYER_SEARCH,
	DEFAULT_PLAYER_SEASON,
	DEFAULT_PLAYER_WINDOW,
	DEFAULT_POSITION,
	DEFAULT_SHOW_SQUAD_VIEW,
	DEFAULT_SQUAD_BANK,
	DEFAULT_TEAM_FILTER,
	defaultAttackingThreatFilters,
	defaultTransferFilters,
	type FilterPreset,
	type FormTableLens,
	isPlayerTab,
	nailedMinMinutes,
	type ShortlistablePlayer,
	type Tab,
	type TransferFilters,
	transferFiltersMatchDefault,
	visibleAttackingThreatFiltersMatchDefault,
	WINDOW_MIN,
} from "./state";
import { useUrlState } from "./urlState";

// Load secondary views and charts on demand to keep Recharts and the planner
// out of the initial bundle.
const ModelEvidence = lazy(() =>
	import("./components/ModelEvidence").then((m) => ({
		default: m.ModelEvidence,
	})),
);
const SquadInspection = lazy(() =>
	import("./components/SquadInspection").then((m) => ({
		default: m.SquadInspection,
	})),
);

export default function App() {
	const { theme, setTheme } = useTheme();
	const [tablePageSize, setTablePageSize] = useState(25);
	const [showMoreFilters, setShowMoreFilters] = useState(false);
	const [isScatterOpen, setIsScatterOpen] = useState(
		() => !readStoredScatterCollapsedPreference(),
	);
	const [promptTeamImport, setPromptTeamImport] = useState(false);
	const [teamImportFocusNonce, setTeamImportFocusNonce] = useState(0);
	const [fplTeamResetKey, setFplTeamResetKey] = useState(0);
	const fplTeamInputRef = useRef<HTMLInputElement>(null);
	const resetReplacementRef = useRef<() => void>(() => {});
	const [urlState, setUrlState] = useUrlState(() => {
		setFplTeamResetKey((current) => current + 1);
		resetReplacementRef.current();
	});
	const {
		tab,
		playerSearch,
		teamFilter,
		position,
		minMinutes: minMinutesChoice,
		minHitRate,
		asOfGw,
		fplTeamId,
		squadBank,
		ownershipFilter,
		showSquadView,
		replaceElement,
		formLens,
		attackingMetrics,
		actualComparisons,
		attackingThreatFilters,
		clubColumnVisibility,
		transferFilters,
		shortlist,
		showShortlistedOnly,
		sort,
	} = urlState;
	const {
		tab: setTab,
		playerSearch: setPlayerSearch,
		teamFilter: setTeamFilter,
		windowSize: setWindowSize,
		position: setPosition,
		minMinutes: setMinMinutes,
		minHitRate: setMinHitRate,
		minGames: setMinGames,
		asOfGw: setAsOfGw,
		selectedElement: setSelectedElement,
		playerWindow: setPlayerWindow,
		playerSeason: setPlayerSeason,
		playerAsOfGw: setPlayerAsOfGw,
		fplTeamId: setFplTeamId,
		squadBank: setSquadBank,
		ownershipFilter: setOwnershipFilter,
		showSquadView: setShowSquadView,
		formLens: setFormLens,
		attackingMetrics: setAttackingMetrics,
		actualComparisons: setActualComparisons,
		attackingThreatFilters: setAttackingThreatFilters,
		clubColumnVisibility: setClubColumnGroups,
		transferFilters: setTransferFilters,
		shortlist: setShortlist,
		showShortlistedOnly: setShowShortlistedOnly,
		evidenceSeason: setEvidenceSeasonChoice,
		sort: setSort,
	} = setUrlState;

	const [formHorizon, setFormHorizon] = useState(DEFAULT_FORM_HORIZON);
	const [expectedPointsHorizon, setExpectedPointsHorizon] = useState<number>(
		DEFAULT_EXPECTED_POINTS_HORIZON,
	);

	const queries = useDashboardQueries(urlState, {
		isReplacing: replaceElement !== null,
		formHorizon,
		expectedPointsHorizon,
	});
	const {
		meta,
		analyticsReady,
		latestGw,
		liveSeason,
		evidenceSeason,
		gameweeksPlayed,
		maxWindow,
		windowSize,
		minMinutes,
		minGames,
		isSquadViewActive,
		fplTeamQuery,
		importedTeam,
		teamImportIdentityError,
		ownedElements,
		ownedCount,
		hasImportedTeam,
		planningSquad,
		defconValidationQuery,
		formValidationQuery,
		clubValidationQuery,
		expectedPointsValidationQuery,
		squadFormQuery,
		squadCurrentContextQuery,
		squadDefconProbabilityQuery,
		active,
		teamOptions,
	} = queries;
	const { picks: squadPicks, bank: importedTeamBank } = planningSquad;
	// DefCon scoring starts in 2025-26; earlier seasons still run form,
	// expected points, and club backtests when match context is available.
	const evidenceQueries = [
		...(seasonHasDefcon(evidenceSeason) ? [defconValidationQuery] : []),
		...(seasonHasMatchContext(evidenceSeason)
			? [expectedPointsValidationQuery, clubValidationQuery]
			: []),
		formValidationQuery,
	];

	const replacement = useReplacementFlow(urlState, setUrlState, queries);
	const { replacingPlayer, clearReplacingPlayer } = replacement;
	resetReplacementRef.current = replacement.resetTransientState;

	useEffect(() => {
		if (shortlist.length === 0 && showShortlistedOnly) {
			setShowShortlistedOnly(false);
		}
	}, [shortlist.length, showShortlistedOnly, setShowShortlistedOnly]);

	useEffect(() => {
		writeStoredScatterCollapsedPreference(!isScatterOpen);
	}, [isScatterOpen]);

	useEffect(() => {
		if (fplTeamId !== null && promptTeamImport) {
			setPromptTeamImport(false);
		}
	}, [fplTeamId, promptTeamImport]);

	useEffect(() => {
		if (promptTeamImport && teamImportFocusNonce > 0 && isPlayerTab(tab)) {
			fplTeamInputRef.current?.focus();
		}
	}, [promptTeamImport, teamImportFocusNonce, tab]);

	useEffect(() => {
		if (fplTeamId === null && ownershipFilter !== "all") {
			setOwnershipFilter("all");
		}
		if (fplTeamId === null && showSquadView) {
			setShowSquadView(false);
		}
		if (fplTeamId === null && squadBank !== DEFAULT_SQUAD_BANK) {
			setSquadBank(DEFAULT_SQUAD_BANK);
		}
	}, [
		fplTeamId,
		ownershipFilter,
		showSquadView,
		squadBank,
		setOwnershipFilter,
		setShowSquadView,
		setSquadBank,
	]);

	const closePlayerDetail = useCallback(() => {
		setSelectedElement(null);
		setPlayerWindow(DEFAULT_PLAYER_WINDOW);
		setPlayerSeason(DEFAULT_PLAYER_SEASON);
		setPlayerAsOfGw(DEFAULT_PLAYER_AS_OF_GW);
	}, [setSelectedElement, setPlayerWindow, setPlayerSeason, setPlayerAsOfGw]);

	const openPlayerDetail = useCallback(
		(element: number) => {
			setSelectedElement(element);
			setPlayerWindow(DEFAULT_PLAYER_WINDOW);
			setPlayerSeason(DEFAULT_PLAYER_SEASON);
			setPlayerAsOfGw(DEFAULT_PLAYER_AS_OF_GW);
		},
		[setSelectedElement, setPlayerWindow, setPlayerSeason, setPlayerAsOfGw],
	);

	const compare = useCompareFlow(
		urlState,
		setUrlState,
		queries,
		replacingPlayer,
		openPlayerDetail,
	);

	const clearReplacingPlayerRef = useRef(clearReplacingPlayer);
	clearReplacingPlayerRef.current = clearReplacingPlayer;

	const compareOpenWithPlayersRef = useRef(compare.openCompareWithPlayers);
	compareOpenWithPlayersRef.current = compare.openCompareWithPlayers;
	const handleCompareFromRow = useCallback((left: number, right: number) => {
		compareOpenWithPlayersRef.current(left, right);
	}, []);

	const planTransferFromReplaceRef = useRef(
		replacement.planTransferFromReplace,
	);
	planTransferFromReplaceRef.current = replacement.planTransferFromReplace;
	const handlePlanTransferFromRow = useCallback((inElement: number) => {
		planTransferFromReplaceRef.current(inElement);
	}, []);

	function updateTransferFilter<K extends keyof TransferFilters>(
		filter: K,
		value: TransferFilters[K],
	) {
		setTransferFilters((current) => ({ ...current, [filter]: value }));
	}

	function resetTransferFilters() {
		setMinMinutes(null);
		setTransferFilters(defaultTransferFilters());
	}

	function updateAttackingThreatFilter(
		metric: AttackingMetric,
		period: AttackingThreatPeriod,
		value: number | null,
	) {
		setAttackingThreatFilters((current) => ({
			...current,
			[metric]: { ...current[metric], [period]: value },
		}));
	}

	function resetAttackingThreatFilters() {
		setAttackingThreatFilters(defaultAttackingThreatFilters());
	}

	const handleSelectFormLens = useCallback(
		(nextLens: FormTableLens) => {
			const nextActuals =
				nextLens === "actuals"
					? Object.values(actualComparisons).some(Boolean)
						? actualComparisons
						: { goals: true, assists: true }
					: { ...DEFAULT_ACTUAL_COMPARISONS };
			setFormLens(nextLens);
			setActualComparisons(nextActuals);
			if (tab !== "form") {
				return;
			}
			const activeSortId = sortingFromParam(sort)[0]?.id;
			if (activeSortId !== undefined) {
				const nextColumns = buildFormColumns(
					computeRanges([], FORM_HEAT_KEYS),
					attackingMetrics,
					undefined,
					nextActuals,
					nextLens,
				);
				const hasSortColumn = nextColumns.some(
					(column) =>
						column.id === activeSortId ||
						("accessorKey" in column && column.accessorKey === activeSortId),
				);
				if (!hasSortColumn) {
					setSort(null);
				}
			}
		},
		[
			actualComparisons,
			attackingMetrics,
			setActualComparisons,
			setFormLens,
			setSort,
			sort,
			tab,
		],
	);

	const clearActiveFilters = useCallback(() => {
		setPlayerSearch(DEFAULT_PLAYER_SEARCH);
		setTeamFilter(DEFAULT_TEAM_FILTER);
		setWindowSize(null);
		setPosition(DEFAULT_POSITION);
		setMinMinutes(null);
		setMinHitRate(DEFAULT_MIN_HIT_RATE);
		setMinGames(null);
		setAsOfGw(DEFAULT_AS_OF_GW);
		handleSelectFormLens(DEFAULT_FORM_TABLE_LENS);
		setAttackingMetrics({ ...DEFAULT_ATTACKING_METRICS });
		setAttackingThreatFilters(defaultAttackingThreatFilters());
		setClubColumnGroups({ ...DEFAULT_CLUB_COLUMNS });
		setTransferFilters(defaultTransferFilters());
		setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
		setShowSquadView(DEFAULT_SHOW_SQUAD_VIEW);
		setShowShortlistedOnly(false);
		clearReplacingPlayerRef.current();
	}, [
		setPlayerSearch,
		setTeamFilter,
		setWindowSize,
		setPosition,
		setMinMinutes,
		setMinHitRate,
		setMinGames,
		setAsOfGw,
		handleSelectFormLens,
		setAttackingMetrics,
		setAttackingThreatFilters,
		setClubColumnGroups,
		setTransferFilters,
		setOwnershipFilter,
		setShowSquadView,
		setShowShortlistedOnly,
	]);

	function importFplTeam(parsed: number) {
		if (!Number.isInteger(parsed) || parsed <= 0) {
			return;
		}
		const openSquadView = promptTeamImport;
		if (parsed !== fplTeamId) {
			setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
			setShowSquadView(openSquadView);
			setSquadBank(DEFAULT_SQUAD_BANK);
			clearReplacingPlayer();
		} else if (openSquadView) {
			setShowSquadView(true);
		}
		if (openSquadView) {
			setShowShortlistedOnly(false);
		}
		setPromptTeamImport(false);
		setFplTeamId(parsed);
	}

	function clearFplTeam() {
		setFplTeamId(DEFAULT_FPL_TEAM_ID);
		setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
		setShowSquadView(DEFAULT_SHOW_SQUAD_VIEW);
		setSquadBank(DEFAULT_SQUAD_BANK);
		clearReplacingPlayer();
	}

	function applyFilterPreset(preset: FilterPreset) {
		setTab("form");
		setShowSquadView(false);
		setAttackingMetrics({ ...DEFAULT_ATTACKING_METRICS });
		if (formLens === "actuals") {
			handleSelectFormLens(DEFAULT_FORM_TABLE_LENS);
		} else {
			setActualComparisons({ ...DEFAULT_ACTUAL_COMPARISONS });
		}
		// Start each preset from clean filters so presets never stack, but keep an
		// active replacement search within its budget.
		const threats = defaultAttackingThreatFilters();
		const transfers = defaultTransferFilters();
		const budget =
			replacingPlayer !== null
				? (replacingPlayer.maxPrice ?? null)
				: replaceElement !== null && !replacement.isReplacementAbandoned
					? transferFilters.maxPrice
					: null;
		transfers.maxPrice = budget;
		if (preset === "nailed") {
			transfers.minMinsPerAppearance = 70;
			transfers.minStartPct = 80;
		} else if (preset === "value") {
			threats.xgi = { window: 0.35, season: 0.25 };
			transfers.maxPrice = Math.min(7.5, budget ?? 7.5);
		} else if (preset === "differential") {
			threats.xgi.window = 0.3;
			transfers.maxOwnership = 10;
		} else {
			threats.xgi.window = 0.25;
			transfers.maxFdr = 3;
		}
		setAttackingThreatFilters(threats);
		setTransferFilters(transfers);
		setMinMinutes(
			preset === "nailed"
				? nailedMinMinutes(gameweeksPlayed, windowSize)
				: null,
		);
	}

	function handleSelectTab(value: Tab) {
		setPromptTeamImport(false);
		if (showSquadView) {
			setShowSquadView(false);
		}
		// Each tab has different columns, so a sort does not carry over.
		if (value !== tab) {
			setTab(value);
			setSort(null);
			if (!isPlayerTab(value)) {
				clearReplacingPlayer();
			}
		}
	}

	function handleSelectMySquad() {
		if (fplTeamId !== null) {
			setPromptTeamImport(false);
			if (!isPlayerTab(tab)) {
				setTab("form");
				setSort(null);
			}
			replacement.returnToSquadView();
			return;
		}
		if (!isPlayerTab(tab)) {
			setTab("form");
			setSort(null);
		}
		setPromptTeamImport(true);
		setTeamImportFocusNonce((current) => current + 1);
	}

	const toggleShortlist = useCallback(
		(element: number) => {
			setShortlist((current) =>
				current.includes(element)
					? current.filter((value) => value !== element)
					: [...current, element],
			);
		},
		[setShortlist],
	);

	function toggleAttackingMetric(metric: AttackingMetric) {
		setAttackingMetrics((current) => {
			const enabledCount = Object.values(current).filter(Boolean).length;
			if (current[metric] && enabledCount === 1) {
				return current;
			}
			return { ...current, [metric]: !current[metric] };
		});
	}

	function toggleActualComparison(comparison: ActualComparison) {
		setActualComparisons((current) => {
			const enabledCount = Object.values(current).filter(Boolean).length;
			if (current[comparison] && enabledCount === 1) {
				return current;
			}
			return { ...current, [comparison]: !current[comparison] };
		});
	}

	function toggleClubColumnGroup(metric: ClubColumnGroup) {
		setClubColumnGroups((current) => ({
			...current,
			[metric]: !current[metric],
		}));
	}

	const deferredPlayerSearch = useDeferredValue(playerSearch);
	const tableUrlState = useMemo(
		() =>
			deferredPlayerSearch === urlState.playerSearch
				? urlState
				: { ...urlState, playerSearch: deferredPlayerSearch },
		[urlState, deferredPlayerSearch],
	);

	const {
		formColumns,
		defconColumns,
		defconProbColumns,
		clubColumns,
		visibleFormRows,
		visibleDefconRows,
		visibleDefconProbRows,
		filteredClubs,
	} = useDashboardTableData(tableUrlState, queries, replacement);

	const enabledAttackingMetricCount =
		Object.values(attackingMetrics).filter(Boolean).length;
	const enabledActualComparisonCount =
		Object.values(actualComparisons).filter(Boolean).length;
	const showTransferFilters = isPlayerTab(tab);
	const isShortlistViewActive =
		isPlayerTab(tab) &&
		!isSquadViewActive &&
		showShortlistedOnly &&
		shortlist.length > 0;
	const hasActiveTransferFilters =
		isPlayerTab(tab) &&
		((tab !== "defconProb" && minMinutesChoice !== null) ||
			!transferFiltersMatchDefault(transferFilters));
	const hasActiveAttackingThreatFilters =
		tab === "form" &&
		!visibleAttackingThreatFiltersMatchDefault(
			attackingThreatFilters,
			attackingMetrics,
		);
	const tableSorting = useMemo(() => sortingFromParam(sort), [sort]);
	const updateTableSorting = useCallback(
		(next: SortingState) => {
			setSort(sortingToParam(next));
		},
		[setSort],
	);

	const hasMoreFilters = tab === "form" || showTransferFilters;
	const moreFilterCount = countMoreFilters({
		tab,
		attackingMetrics,
		attackingThreatFilters,
		transferFilters,
		minMinutes: minMinutesChoice,
	});
	const visiblePlayerRowCount =
		tab === "form"
			? visibleFormRows.length
			: tab === "defcon"
				? visibleDefconRows.length
				: tab === "defconProb"
					? visibleDefconProbRows.length
					: 0;
	const shortlistSummary =
		visiblePlayerRowCount === shortlist.length
			? `Showing ${visiblePlayerRowCount} shortlisted ${visiblePlayerRowCount === 1 ? "player" : "players"}`
			: `Showing ${visiblePlayerRowCount} of ${formatPlayerCount(shortlist.length)} shortlisted`;

	const shortlistSet = useMemo(() => new Set(shortlist), [shortlist]);
	const seasonOver = isSeasonOver(
		resolvePlanningGw(meta.data?.next_gw, squadCurrentContextQuery.data ?? []),
	);
	const showCompareFromReplace =
		isPlayerTab(tab) && !isSquadViewActive && replacingPlayer !== null;
	const showPlanFromReplace =
		showCompareFromReplace &&
		!seasonOver &&
		replacement.currentContextByElement.size > 0;
	const renderPlayerRowActions = useCallback(
		(row: ShortlistablePlayer) => (
			<PlayerRowActions
				row={row}
				isShortlisted={shortlistSet.has(row.element)}
				showCompareFromReplace={showCompareFromReplace}
				replacingPlayer={replacingPlayer}
				seasonOver={seasonOver}
				currentCandidate={replacement.currentContextByElement.get(row.element)}
				isOwned={ownedElements.has(row.element)}
				onToggleShortlist={toggleShortlist}
				onCompare={handleCompareFromRow}
				onPlanTransfer={handlePlanTransferFromRow}
			/>
		),
		[
			shortlistSet,
			showCompareFromReplace,
			replacingPlayer,
			seasonOver,
			replacement.currentContextByElement,
			ownedElements,
			toggleShortlist,
			handleCompareFromRow,
			handlePlanTransferFromRow,
		],
	);
	const handlePlayerRowClick = useCallback(
		(row: ShortlistablePlayer) => openPlayerDetail(row.element),
		[openPlayerDetail],
	);
	const getPlayerRowClassName = useCallback(
		(row: ShortlistablePlayer) =>
			playerRowClassName(row, shortlistSet, ownedElements),
		[shortlistSet, ownedElements],
	);
	const getPlayerRowStickyClassName = useCallback(
		(row: ShortlistablePlayer) =>
			playerStickyClassName(row, shortlistSet, ownedElements),
		[shortlistSet, ownedElements],
	);

	const activeFilterChips = buildActiveFilterChips({
		state: urlState,
		effectiveWindowSize: windowSize,
		setters: setUrlState,
		isShortlistViewActive,
		isSquadViewActive,
		onSelectFormLens: handleSelectFormLens,
		updateAttackingThreatFilter,
		updateTransferFilter,
	});
	const hasActiveFilters = activeFilterChips.length > 0;
	const clearActiveFiltersButton = useMemo(
		() =>
			hasActiveFilters ? (
				<button
					type="button"
					className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
					onClick={clearActiveFilters}
				>
					Clear Active Filters
				</button>
			) : null,
		[hasActiveFilters, clearActiveFilters],
	);
	const playerEmptyTitle = hasActiveFilters
		? "No Players Match These Filters"
		: "No Players Available";
	const playerEmptyDescription =
		tab === "defconProb" && minGames > gameweeksPlayed
			? `Min Games ${minGames} exceeds the ${gameweeksPlayed} gameweeks played up to GW${gameweeksPlayed}. Lower it to see players.`
			: hasActiveFilters
				? "Try clearing active filters or lowering the strongest thresholds"
				: undefined;
	// Squad View lists every pick, so these filters only matter in the tables.
	const presentDayFilters =
		isPlayerTab(tab) && !isSquadViewActive
			? presentDayFilterLabels(transferFilters, ownershipFilter)
			: [];
	// A window spanning every gameweek played makes recent form identical to the
	// season baseline, so every delta is zero.
	const windowCoversSeason =
		tab !== "evidence" &&
		tab !== "defconProb" &&
		gameweeksPlayed > 0 &&
		windowSize >= gameweeksPlayed;
	const clubEmptyTitle = hasActiveFilters
		? "No Clubs Match These Filters"
		: "No Clubs Available";

	// The player tabs share every table behaviour except their rows and columns.
	function renderPlayerTable<T extends ShortlistablePlayer>(
		rows: T[],
		columns: ColumnDef<T>[],
	) {
		return (
			<DataTable
				data={rows}
				paginate
				initialPageSize={tablePageSize}
				onPageSizeChange={setTablePageSize}
				sorting={tableSorting}
				onSortingChange={updateTableSorting}
				columns={columns}
				onRowClick={handlePlayerRowClick}
				rowClassName={getPlayerRowClassName}
				rowStickyClassName={getPlayerRowStickyClassName}
				renderRowActions={renderPlayerRowActions}
				rowActionsWidth={
					showPlanFromReplace ? 208 : showCompareFromReplace ? 144 : 48
				}
				rowActionsHeader={"\u2605"}
				rowActionsHeaderLabel="Shortlist"
				rowActionsHeaderTooltip="Add or remove players from the shortlist"
				stickyDataColumns={4}
				emptyTitle={playerEmptyTitle}
				emptyDescription={playerEmptyDescription}
				emptyAction={clearActiveFiltersButton}
			/>
		);
	}

	const themeToggle = <ThemeToggle theme={theme} onChange={setTheme} />;

	if (meta.isPending) {
		return <SeasonStatus state="loading" headerAction={themeToggle} />;
	}
	if (meta.data === undefined) {
		return (
			<SeasonStatus
				state="error"
				headerAction={themeToggle}
				onRetry={() => {
					void meta.refetch();
				}}
			/>
		);
	}
	if (!analyticsReady) {
		return (
			<SeasonStatus
				meta={meta.data}
				state="preseason"
				headerAction={themeToggle}
			/>
		);
	}

	const teamImportError =
		(fplTeamQuery.isError && fplTeamQuery.data === undefined) ||
		teamImportIdentityError;

	return (
		<div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
			<div className="app-shell mx-auto px-4 py-3 sm:px-6">
				<DashboardHeader
					tab={tab}
					isSquadViewActive={isSquadViewActive}
					asOfGw={asOfGw}
					latestGw={latestGw}
					fplTeamId={fplTeamId}
					teamImportPending={fplTeamQuery.isPending}
					teamImportError={teamImportError}
					hasImportedTeam={hasImportedTeam}
					ownedCount={ownedCount}
					freeTransfers={importedTeam?.free_transfers ?? null}
					effectiveBank={squadBank ?? importedTeamBank ?? null}
					themeToggle={themeToggle}
					onSelectTab={handleSelectTab}
					onSelectMySquad={handleSelectMySquad}
					onClearFplTeam={clearFplTeam}
				/>

				<DashboardFilterBar
					tab={tab}
					isSquadViewActive={isSquadViewActive}
					playerSearch={playerSearch}
					position={position}
					teamFilter={teamFilter}
					teamOptions={teamOptions}
					clubColumnVisibility={clubColumnVisibility}
					clubColumnCount={clubColumns.length}
					attackingMetrics={attackingMetrics}
					minHitRate={minHitRate}
					minGames={minGames}
					windowSize={windowSize}
					maxWindow={maxWindow}
					asOfGw={asOfGw}
					latestGw={latestGw}
					fplTeamId={fplTeamId}
					fplTeamResetKey={fplTeamResetKey}
					fplTeamInputRef={fplTeamInputRef}
					promptTeamImport={promptTeamImport}
					showMoreFilters={showMoreFilters}
					hasMoreFilters={hasMoreFilters}
					moreFilterCount={moreFilterCount}
					attackingThreatFilters={attackingThreatFilters}
					hasActiveAttackingThreatFilters={hasActiveAttackingThreatFilters}
					transferFilters={transferFilters}
					minMinutes={minMinutes}
					hasActiveTransferFilters={hasActiveTransferFilters}
					onPlayerSearchChange={setPlayerSearch}
					onPositionChange={setPosition}
					onTeamFilterChange={setTeamFilter}
					onToggleClubColumnGroup={toggleClubColumnGroup}
					onResetClubColumns={() =>
						setClubColumnGroups({ ...DEFAULT_CLUB_COLUMNS })
					}
					onMinHitRateChange={setMinHitRate}
					onMinGamesChange={setMinGames}
					onWindowSizeChange={setWindowSize}
					onAsOfGwChange={setAsOfGw}
					onImportFplTeam={importFplTeam}
					onClearFplTeam={clearFplTeam}
					onToggleMoreFilters={() => setShowMoreFilters((current) => !current)}
					onApplyFilterPreset={applyFilterPreset}
					onAttackingThreatFilterChange={updateAttackingThreatFilter}
					onResetAttackingThreatFilters={resetAttackingThreatFilters}
					onTransferFilterChange={updateTransferFilter}
					onMinMinutesChange={setMinMinutes}
					onResetTransferFilters={resetTransferFilters}
				/>

				{hasActiveFilters ? (
					<ActiveFilterChips
						chips={activeFilterChips}
						clearAllButton={clearActiveFiltersButton}
					/>
				) : null}

				{asOfGw !== null && presentDayFilters.length > 0 ? (
					<PresentDayFilterNotice labels={presentDayFilters} asOfGw={asOfGw} />
				) : null}

				{windowCoversSeason ? (
					<p className="mb-3 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-900 text-sm dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200">
						The {windowSize}-gameweek window covers every gameweek up to GW
						{gameweeksPlayed}, so recent and season figures match and deltas are
						zero.{" "}
						{gameweeksPlayed - 1 >= WINDOW_MIN
							? `Use a window of ${gameweeksPlayed - 1} or fewer to compare them.`
							: `Deltas become meaningful after GW${WINDOW_MIN}.`}
					</p>
				) : null}

				{isPlayerTab(tab) ? (
					<PlayerToolbar
						tab={tab}
						isSquadViewActive={isSquadViewActive}
						formLens={formLens}
						attackingMetrics={attackingMetrics}
						enabledAttackingMetricCount={enabledAttackingMetricCount}
						actualComparisons={actualComparisons}
						enabledActualComparisonCount={enabledActualComparisonCount}
						isScatterOpen={isScatterOpen}
						fplTeamId={fplTeamId}
						teamImportPending={fplTeamQuery.isPending}
						teamImportError={teamImportError}
						ownedCount={ownedCount}
						hasImportedTeam={hasImportedTeam}
						picksGw={planningSquad.picksGw}
						freeHitGw={planningSquad.freeHitGw}
						activeChip={importedTeam?.active_chip ?? null}
						autosubsReverted={planningSquad.autosubsReverted}
						ownershipFilter={ownershipFilter}
						shortlistCount={shortlist.length}
						isShortlistViewActive={isShortlistViewActive}
						shortlistSummary={shortlistSummary}
						onSelectFormLens={handleSelectFormLens}
						onToggleAttackingMetric={toggleAttackingMetric}
						onToggleActualComparison={toggleActualComparison}
						onToggleScatter={() => setIsScatterOpen((current) => !current)}
						onSelectOwnershipFilter={(value) => {
							setOwnershipFilter(value);
							setShowSquadView(false);
							setShowShortlistedOnly(false);
						}}
						onOpenCompare={compare.openComparePanel}
						onToggleShortlistView={() => {
							setShowSquadView(false);
							setShowShortlistedOnly(!isShortlistViewActive);
						}}
						onExitShortlistView={() => setShowShortlistedOnly(false)}
						onClearShortlist={() => {
							setShortlist([]);
							setShowShortlistedOnly(false);
						}}
					/>
				) : null}

				{tab === "evidence" ? (
					evidenceQueries.some((query) => query.isPending) ? (
						<p className="text-sm text-zinc-500 dark:text-zinc-400">
							Loading...
						</p>
					) : evidenceQueries.some((query) => query.isError) ? (
						<div className="flex items-center gap-3">
							<p className="text-red-600 text-sm dark:text-red-400">
								Failed to load research data. Try again in a moment.
							</p>
							<button
								type="button"
								className="rounded-md px-2.5 py-1 text-sm text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
								onClick={() => {
									for (const query of evidenceQueries) {
										if (query.isError) {
											void query.refetch();
										}
									}
								}}
							>
								Retry
							</button>
						</div>
					) : (
						<ErrorBoundary
							resetKey={`evidence-${evidenceSeason}`}
							title="Unable to load Model Evidence"
						>
							<Suspense
								fallback={
									<p className="text-sm text-zinc-500 dark:text-zinc-400">
										Loading...
									</p>
								}
							>
								<ModelEvidence
									formValidation={formValidationQuery.data}
									expectedPointsValidation={expectedPointsValidationQuery.data}
									defconValidation={defconValidationQuery.data}
									clubValidation={clubValidationQuery.data ?? []}
									season={evidenceSeason}
									seasons={evidenceSeasons(liveSeason)}
									liveSeason={liveSeason}
									isLoadingSeason={evidenceQueries.some(
										(query) => query.isPlaceholderData,
									)}
									onSeasonChange={setEvidenceSeasonChoice}
									formHorizon={formHorizon}
									onFormHorizonChange={setFormHorizon}
									expectedPointsHorizon={expectedPointsHorizon}
									onExpectedPointsHorizonChange={setExpectedPointsHorizon}
								/>
							</Suspense>
						</ErrorBoundary>
					)
				) : isSquadViewActive ? (
					<div
						aria-busy={squadFormQuery.isPlaceholderData}
						className={
							squadFormQuery.isPlaceholderData
								? "opacity-60 transition-opacity"
								: undefined
						}
					>
						<ErrorBoundary
							resetKey={`squad-${fplTeamId ?? "none"}`}
							title="Unable to load Squad Inspection"
						>
							<Suspense
								fallback={
									<p className="text-sm text-zinc-500 dark:text-zinc-400">
										Loading...
									</p>
								}
							>
								<SquadInspection
									key={fplTeamId}
									entryId={fplTeamId}
									season={liveSeason}
									picks={squadPicks}
									formPlayers={squadFormQuery.data ?? []}
									currentPlayers={squadCurrentContextQuery.data ?? []}
									defconPlayers={squadDefconProbabilityQuery.data ?? []}
									window={windowSize}
									asOfGw={asOfGw}
									latestGw={latestGw}
									picksGw={planningSquad.picksGw}
									freeHitGw={planningSquad.freeHitGw}
									activeChip={importedTeam?.active_chip ?? null}
									autosubsReverted={planningSquad.autosubsReverted}
									freeTransfers={importedTeam?.free_transfers ?? null}
									chipsRemaining={importedTeam?.chips_remaining ?? null}
									nextGw={meta.data.next_gw}
									importedBank={importedTeamBank}
									bankOverride={squadBank}
									onBankOverrideChange={setSquadBank}
									pendingTransfer={replacement.pendingTransfer}
									onPendingTransferHandled={
										replacement.handlePendingTransferHandled
									}
									loading={
										fplTeamQuery.isPending ||
										squadFormQuery.isPending ||
										squadCurrentContextQuery.isPending ||
										squadDefconProbabilityQuery.isPending
									}
									error={
										(fplTeamQuery.isError && fplTeamQuery.data === undefined) ||
										teamImportIdentityError ||
										(squadFormQuery.isError &&
											squadFormQuery.data === undefined) ||
										(squadCurrentContextQuery.isError &&
											squadCurrentContextQuery.data === undefined) ||
										(squadDefconProbabilityQuery.isError &&
											squadDefconProbabilityQuery.data === undefined)
									}
									onRetry={() => {
										if (fplTeamQuery.isError || teamImportIdentityError) {
											void fplTeamQuery.refetch();
										}
										if (squadFormQuery.isError) {
											void squadFormQuery.refetch();
										}
										if (squadCurrentContextQuery.isError) {
											void squadCurrentContextQuery.refetch();
										}
										if (squadDefconProbabilityQuery.isError) {
											void squadDefconProbabilityQuery.refetch();
										}
									}}
									onPlayerClick={openPlayerDetail}
									onFindReplacement={replacement.findReplacement}
								/>
							</Suspense>
						</ErrorBoundary>
					</div>
				) : active?.isPending ? (
					<p className="text-sm text-zinc-500 dark:text-zinc-400">Loading...</p>
				) : active?.isError && active.data === undefined ? (
					<div className="flex items-center gap-3">
						<p className="text-red-600 text-sm dark:text-red-400">
							Failed to load data. Try again in a moment.
						</p>
						<button
							type="button"
							className="rounded-md px-2.5 py-1 text-sm text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
							onClick={() => {
								void active.refetch();
							}}
						>
							Retry
						</button>
					</div>
				) : (
					<div
						aria-busy={active?.isPlaceholderData ?? false}
						className={
							active?.isPlaceholderData
								? "opacity-60 transition-opacity"
								: undefined
						}
					>
						{isPlayerTab(tab) && replacingPlayer !== null ? (
							<ReplacementBanner
								replacingPlayer={replacingPlayer}
								sellingPriceInput={
									replacement.sellingPriceDraft ??
									replacingPlayer.sellingPrice?.toFixed(1) ??
									""
								}
								activeMaxPrice={transferFilters.maxPrice}
								blockedClubs={replacement.blockedClubs}
								enforceClubLimit={replacement.enforceClubLimit}
								asOfGw={asOfGw}
								onSellingPriceChange={replacement.handleSellingPriceChange}
								onSellingPriceBlur={replacement.handleSellingPriceBlur}
								onResetSellingPrice={replacement.handleResetSellingPrice}
								onToggleClubLimit={replacement.toggleClubLimit}
								onBackToSquad={replacement.returnToSquadView}
								onDismiss={clearReplacingPlayer}
							/>
						) : null}
						{tab === "form" ? (
							<>
								{/* A 200-point scatter is unreadable at phone widths. */}
								<div className="hidden sm:block">
									<FormScatter
										players={visibleFormRows}
										onPlayerClick={openPlayerDetail}
										ownedElements={ownedElements}
										shortlist={shortlist}
										open={isScatterOpen}
										onOpenChange={setIsScatterOpen}
										hideCollapsedCard
										hideInlineCollapseButton
									/>
								</div>
								{renderPlayerTable(visibleFormRows, formColumns)}
							</>
						) : tab === "defcon" ? (
							renderPlayerTable(visibleDefconRows, defconColumns)
						) : tab === "defconProb" ? (
							renderPlayerTable(visibleDefconProbRows, defconProbColumns)
						) : (
							<>
								<p className="mb-2 text-sm text-zinc-500 dark:text-zinc-400">
									Club form compares recent per-match output with the season
									baseline, then shows the next fixture run alongside it.
								</p>
								<DataTable
									data={filteredClubs}
									paginate
									initialPageSize={tablePageSize}
									onPageSizeChange={setTablePageSize}
									sorting={tableSorting}
									onSortingChange={updateTableSorting}
									columns={clubColumns}
									stickyDataColumns={1}
									emptyTitle={clubEmptyTitle}
									emptyDescription={
										hasActiveFilters
											? "Try clearing active filters or selecting a different team"
											: undefined
									}
									emptyAction={clearActiveFiltersButton}
								/>
							</>
						)}
					</div>
				)}
			</div>

			<DashboardModals
				urlState={urlState}
				setUrlState={setUrlState}
				queries={queries}
				compare={compare}
				onClosePlayerDetail={closePlayerDetail}
			/>
		</div>
	);
}
