import type { ColumnDef, SortingState } from "@tanstack/react-table";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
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
} from "./columns";
import { ActiveFilterChips } from "./components/ActiveFilterChips";
import { DashboardFilterBar } from "./components/DashboardFilterBar";
import { DataTable } from "./components/DataTable";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FormScatter } from "./components/FormScatter";
import { PlayerToolbar } from "./components/PlayerToolbar";
import { PresentDayFilterNotice } from "./components/PresentDayFilterNotice";
import { ReplacementBanner } from "./components/ReplacementBanner";
import { SeasonStatus } from "./components/SeasonStatus";
import {
	type ReplacementRequest,
	SquadInspection,
} from "./components/SquadInspection";
import { ThemeToggle } from "./components/ThemeToggle";
import type { PendingTransferRequest } from "./components/TransferPlanner";
import { useDashboardQueries } from "./hooks/useDashboardQueries";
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
import {
	computeBlockedClubs,
	filterAttackingThreatCandidates,
	filterBlockedClubPlayers,
	filterMinMinutes,
	filterOwnedPlayers,
	filterPlayers,
	filterShortlistedPlayers,
	filterTransferCandidates,
	formatPlayerCount,
	presentDayFilterLabels,
} from "./lib/filters";
import {
	defaultSellingPrice,
	matchesReplacementPosition,
	resolveReplacement,
} from "./lib/replacement";
import { isSeasonOver, resolvePlanningGw } from "./lib/squadInsights";
import { sortingFromParam, sortingToParam } from "./lib/tableSort";
import {
	type AttackingMetric,
	type AttackingThreatPeriod,
	type ClubColumnGroup,
	DEFAULT_AS_OF_GW,
	DEFAULT_ATTACKING_METRICS,
	DEFAULT_CLUB_COLUMNS,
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
	isPlayerTab,
	nailedMinMinutes,
	POSITIONS,
	parseOptionalInputNumber,
	roundTo1Decimal,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
	type ShortlistablePlayer,
	TAB_LABELS,
	TABS,
	type TransferFilters,
	transferFiltersMatchDefault,
	visibleAttackingThreatFiltersMatchDefault,
	WINDOW_MIN,
} from "./state";
import { useUrlState } from "./urlState";

// Load secondary views and charts on demand to keep Recharts out of the initial bundle.
const ModelEvidence = lazy(() =>
	import("./components/ModelEvidence").then((m) => ({
		default: m.ModelEvidence,
	})),
);
const PlayerPanel = lazy(() =>
	import("./components/PlayerPanel").then((m) => ({ default: m.PlayerPanel })),
);
const PlayerComparePanel = lazy(() =>
	import("./components/PlayerComparePanel").then((m) => ({
		default: m.PlayerComparePanel,
	})),
);

function PanelFallback() {
	return (
		<div className="fixed inset-0 z-40 overflow-y-auto p-4">
			<div className="fixed inset-0 bg-black/40 dark:bg-black/70" />
			<div className="relative mx-auto mt-8 w-full max-w-4xl rounded-lg bg-white p-5 shadow-xl dark:border dark:border-zinc-800 dark:bg-zinc-900">
				<p className="text-sm text-zinc-500 dark:text-zinc-400">Loading...</p>
			</div>
		</div>
	);
}

export default function App() {
	const { theme, setTheme } = useTheme();
	const [tablePageSize, setTablePageSize] = useState(25);
	const [showMoreFilters, setShowMoreFilters] = useState(false);
	// Hold in-progress typing only; the applied selling price lives in the URL.
	const [sellingPriceDraft, setSellingPriceDraft] = useState<string | null>(
		null,
	);
	const [enforceClubLimit, setEnforceClubLimit] = useState(true);
	const [pendingTransfer, setPendingTransfer] =
		useState<PendingTransferRequest | null>(null);
	const pendingTransferNonceRef = useRef(0);
	const [urlState, setUrlState] = useUrlState((restored) => {
		setFplTeamInput(restored.fplTeamId?.toString() ?? "");
		setSellingPriceDraft(null);
		setEnforceClubLimit(true);
		setPendingTransfer(null);
	});
	const {
		tab,
		playerSearch,
		teamFilter,
		position,
		minMinutes: minMinutesChoice,
		minHitRate,
		asOfGw,
		selectedElement,
		playerWindow,
		playerSeason,
		playerAsOfGw,
		fplTeamId,
		squadBank,
		ownershipFilter,
		showSquadView,
		replaceElement,
		sellPrice,
		compareOpen,
		compareLeftElement,
		compareRightElement,
		compareAsOfGw,
		attackingMetrics,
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
		replaceElement: setReplaceElement,
		sellPrice: setSellPrice,
		compareOpen: setCompareOpen,
		compareLeftElement: setCompareLeftElement,
		compareRightElement: setCompareRightElement,
		compareWindow: setCompareWindow,
		compareAsOfGw: setCompareAsOfGw,
		attackingMetrics: setAttackingMetrics,
		attackingThreatFilters: setAttackingThreatFilters,
		clubColumnVisibility: setClubColumnGroups,
		transferFilters: setTransferFilters,
		shortlist: setShortlist,
		showShortlistedOnly: setShowShortlistedOnly,
		evidenceSeason: setEvidenceSeasonChoice,
		sort: setSort,
	} = setUrlState;
	function clearReplacingPlayer() {
		setReplaceElement(null);
		setSellPrice(null);
		setSellingPriceDraft(null);
		setEnforceClubLimit(true);
	}
	// The team ID input is a draft until imported, so it stays out of the URL.
	const [fplTeamInput, setFplTeamInput] = useState(
		urlState.fplTeamId?.toString() ?? "",
	);

	const [formHorizon, setFormHorizon] = useState(DEFAULT_FORM_HORIZON);
	const [expectedPointsHorizon, setExpectedPointsHorizon] = useState<number>(
		DEFAULT_EXPECTED_POINTS_HORIZON,
	);

	const {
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
	} = useDashboardQueries(urlState, {
		isReplacing: replaceElement !== null,
		formHorizon,
		expectedPointsHorizon,
	});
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

	// Resolve the outgoing player once the squad and live prices load, so a
	// refreshed or shared URL restores replacement mode without a stale price.
	const replacementRequest = useMemo(() => {
		const pick = squadPicks.find((item) => item.element === replaceElement);
		if (pick === undefined || squadCurrentContextQuery.isPending) {
			return null;
		}
		return resolveReplacement({
			pick,
			current: squadCurrentContextQuery.data?.find(
				(item) => item.element === replaceElement,
			),
			bank: squadBank ?? importedTeamBank ?? 0,
			sellPrice,
		});
	}, [
		replaceElement,
		sellPrice,
		squadPicks,
		squadBank,
		importedTeamBank,
		squadCurrentContextQuery.data,
		squadCurrentContextQuery.isPending,
	]);
	// Leave replacement mode when the filters stop describing it, or when the
	// imported squad no longer contains the outgoing player.
	const isReplacementAbandoned =
		replaceElement !== null &&
		(ownershipFilter !== "not-owned" ||
			(hasImportedTeam &&
				!squadPicks.some((item) => item.element === replaceElement)) ||
			(replacementRequest !== null &&
				!matchesReplacementPosition(replacementRequest, position)));
	const replacingPlayer = isReplacementAbandoned ? null : replacementRequest;

	useEffect(() => {
		if (isReplacementAbandoned) {
			setReplaceElement(null);
			setSellPrice(null);
		}
	}, [isReplacementAbandoned, setReplaceElement, setSellPrice]);

	useEffect(() => {
		if (shortlist.length === 0 && showShortlistedOnly) {
			setShowShortlistedOnly(false);
		}
	}, [shortlist.length, showShortlistedOnly, setShowShortlistedOnly]);

	const prevFplTeamIdRef = useRef(fplTeamId);
	useEffect(() => {
		if (prevFplTeamIdRef.current !== fplTeamId) {
			prevFplTeamIdRef.current = fplTeamId;
			setPendingTransfer(null);
		}
	}, [fplTeamId]);

	const handlePendingTransferHandled = useCallback(() => {
		setPendingTransfer(null);
	}, []);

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

	// Include an outgoing squad player without form history in the compare
	// combobox so Compare-from-Replace never silently drops them.
	const effectiveComparePlayerOptions = useMemo(() => {
		if (
			replacingPlayer === null ||
			compareOptionElements.has(replacingPlayer.element)
		) {
			return comparePlayerOptions;
		}
		const pick = squadPicks.find(
			(item) => item.element === replacingPlayer.element,
		);
		const currentContext = squadCurrentContextQuery.data?.find(
			(item) => item.element === replacingPlayer.element,
		);
		const fallbackOption = {
			element: replacingPlayer.element,
			web_name: replacingPlayer.webName,
			position: replacingPlayer.position,
			team_name: currentContext?.team_name ?? pick?.team_name ?? null,
		};
		return [...comparePlayerOptions, fallbackOption].sort((left, right) => {
			const name = left.web_name.localeCompare(right.web_name);
			return name !== 0
				? name
				: (left.team_name ?? "").localeCompare(right.team_name ?? "");
		});
	}, [
		compareOptionElements,
		comparePlayerOptions,
		replacingPlayer,
		squadCurrentContextQuery.data,
		squadPicks,
	]);
	const effectiveCompareOptionElements = useMemo(
		() =>
			new Set(effectiveComparePlayerOptions.map((player) => player.element)),
		[effectiveComparePlayerOptions],
	);

	// Fill empty Compare sides only. A selected player can be missing from the
	// options because they have no appearances by the Compare cutoff, so absence
	// alone must not clear the selection; PlayerComparePanel clears unknown IDs
	// once their detail returns 404.
	useEffect(() => {
		if (!compareOpen || comparePlayerOptions.length === 0) {
			return;
		}
		const defaults = shortlist.length > 0 ? shortlist : ownedElementList;
		const defaultElement = defaults.find((element) =>
			effectiveCompareOptionElements.has(element),
		);
		setCompareLeftElement((current) => current ?? defaultElement ?? null);
	}, [
		compareOpen,
		comparePlayerOptions.length,
		effectiveCompareOptionElements,
		ownedElementList,
		shortlist,
		setCompareLeftElement,
	]);

	useEffect(() => {
		if (!compareOpen || comparePlayerOptions.length === 0) {
			return;
		}
		setCompareRightElement((current) => {
			if (current !== null && current !== compareLeftElement) {
				return current;
			}
			const defaults = shortlist.length > 0 ? shortlist : ownedElementList;
			const defaultElement = defaults.find(
				(element) =>
					element !== compareLeftElement &&
					effectiveCompareOptionElements.has(element),
			);
			return defaultElement ?? null;
		});
	}, [
		compareLeftElement,
		compareOpen,
		comparePlayerOptions.length,
		effectiveCompareOptionElements,
		ownedElementList,
		shortlist,
		setCompareRightElement,
	]);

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

	function clearActiveFilters() {
		setPlayerSearch(DEFAULT_PLAYER_SEARCH);
		setTeamFilter(DEFAULT_TEAM_FILTER);
		setWindowSize(null);
		setPosition(DEFAULT_POSITION);
		setMinMinutes(null);
		setMinHitRate(DEFAULT_MIN_HIT_RATE);
		setMinGames(null);
		setAsOfGw(DEFAULT_AS_OF_GW);
		setAttackingMetrics({ ...DEFAULT_ATTACKING_METRICS });
		setAttackingThreatFilters(defaultAttackingThreatFilters());
		setClubColumnGroups({ ...DEFAULT_CLUB_COLUMNS });
		setTransferFilters(defaultTransferFilters());
		setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
		setShowSquadView(DEFAULT_SHOW_SQUAD_VIEW);
		setShowShortlistedOnly(false);
		clearReplacingPlayer();
	}

	function importFplTeam() {
		const parsed = Number(fplTeamInput);
		if (!Number.isInteger(parsed) || parsed <= 0) {
			return;
		}
		if (parsed !== fplTeamId) {
			setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
			setShowSquadView(DEFAULT_SHOW_SQUAD_VIEW);
			setSquadBank(DEFAULT_SQUAD_BANK);
			clearReplacingPlayer();
		}
		setFplTeamId(parsed);
	}

	function clearFplTeam() {
		setFplTeamId(DEFAULT_FPL_TEAM_ID);
		setFplTeamInput("");
		setOwnershipFilter(DEFAULT_OWNERSHIP_FILTER);
		setShowSquadView(DEFAULT_SHOW_SQUAD_VIEW);
		setSquadBank(DEFAULT_SQUAD_BANK);
		clearReplacingPlayer();
	}

	function applyFilterPreset(preset: FilterPreset) {
		setTab("form");
		setAttackingMetrics({ ...DEFAULT_ATTACKING_METRICS });
		// Start each preset from clean filters so presets never stack, but keep an
		// active replacement search within its budget.
		const threats = defaultAttackingThreatFilters();
		const transfers = defaultTransferFilters();
		const budget =
			replacingPlayer !== null
				? (replacingPlayer.maxPrice ?? null)
				: replaceElement !== null && !isReplacementAbandoned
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

	function closePlayerDetail() {
		setSelectedElement(null);
		setPlayerWindow(DEFAULT_PLAYER_WINDOW);
		setPlayerSeason(DEFAULT_PLAYER_SEASON);
		setPlayerAsOfGw(DEFAULT_PLAYER_AS_OF_GW);
	}

	function openPlayerDetail(element: number) {
		setSelectedElement(element);
		setPlayerWindow(DEFAULT_PLAYER_WINDOW);
		setPlayerSeason(DEFAULT_PLAYER_SEASON);
		setPlayerAsOfGw(DEFAULT_PLAYER_AS_OF_GW);
	}

	function findReplacement(request: ReplacementRequest) {
		setReplaceElement(request.element);
		setSellPrice(null);
		setSellingPriceDraft(null);
		setEnforceClubLimit(true);
		if (tab !== "form") {
			setTab("form");
			setSort(null);
		}
		setShowSquadView(false);
		const nextPosition = POSITIONS.find((value) => value === request.position);
		setPosition(nextPosition ?? DEFAULT_POSITION);
		setTransferFilters((current) => ({
			...current,
			maxPrice: request.maxPrice ?? null,
		}));
		setOwnershipFilter("not-owned");
		setPlayerSearch(DEFAULT_PLAYER_SEARCH);
		setTeamFilter(DEFAULT_TEAM_FILTER);
		setShowShortlistedOnly(false);
	}

	function applySellingPrice(sellingPrice: number) {
		if (replacingPlayer === null) {
			return;
		}
		const nextMaxPrice = roundTo1Decimal(sellingPrice + replacingPlayer.bank);
		setSellPrice(
			sellingPrice === defaultSellingPrice(replacingPlayer)
				? null
				: sellingPrice,
		);
		setTransferFilters((current) => ({ ...current, maxPrice: nextMaxPrice }));
	}

	function handleSellingPriceChange(value: string) {
		setSellingPriceDraft(value);
		if (replacingPlayer === null) {
			return;
		}
		const trimmed = value.trim();
		if (trimmed === "") {
			if (defaultSellingPrice(replacingPlayer) === undefined) {
				setSellPrice(null);
				setTransferFilters((current) => ({ ...current, maxPrice: null }));
			}
			return;
		}
		const parsed = parseOptionalInputNumber(trimmed, {
			min: SELLING_PRICE_MIN,
			max: SELLING_PRICE_MAX,
		});
		if (parsed === null) {
			return;
		}
		applySellingPrice(roundTo1Decimal(parsed));
	}

	function handleSellingPriceBlur() {
		// Drop the draft so the input shows the applied price again.
		setSellingPriceDraft(null);
		if (replacingPlayer === null || sellingPriceDraft === null) {
			return;
		}
		const parsed = parseOptionalInputNumber(sellingPriceDraft.trim(), {
			min: SELLING_PRICE_MIN,
			max: SELLING_PRICE_MAX,
		});
		const next =
			parsed === null
				? defaultSellingPrice(replacingPlayer)
				: roundTo1Decimal(parsed);
		if (next !== undefined && next !== replacingPlayer.sellingPrice) {
			applySellingPrice(next);
		}
	}

	function handleResetSellingPrice() {
		const sellingPrice =
			replacingPlayer === null
				? undefined
				: defaultSellingPrice(replacingPlayer);
		if (sellingPrice === undefined) {
			return;
		}
		setSellingPriceDraft(null);
		applySellingPrice(sellingPrice);
	}

	function returnToSquadView() {
		setShowSquadView(true);
		setShowShortlistedOnly(false);
		setOwnershipFilter("all");
		clearReplacingPlayer();
	}

	function planTransferFromReplace(inElement: number) {
		if (replacingPlayer === null) {
			return;
		}
		const sellingPriceOverride =
			replacingPlayer.sellingPrice !== undefined &&
			replacingPlayer.sellingPrice !== defaultSellingPrice(replacingPlayer)
				? replacingPlayer.sellingPrice
				: null;
		pendingTransferNonceRef.current += 1;
		setPendingTransfer({
			outElement: replacingPlayer.element,
			inElement,
			sellingPriceOverride,
			nonce: pendingTransferNonceRef.current,
		});
		returnToSquadView();
	}

	function openCompareWithPlayers(left: number, right: number) {
		setCompareLeftElement(left);
		setCompareRightElement(right);
		setCompareWindow(windowSize);
		setCompareAsOfGw(asOfGw);
		setCompareOpen(true);
	}

	function openComparePanel() {
		setCompareOpen(true);
		setCompareWindow(windowSize);
		setCompareAsOfGw(asOfGw);
		const defaults = shortlist.length > 0 ? shortlist : ownedElementList;
		if (defaults.length > 0) {
			setCompareLeftElement((current) => current ?? defaults[0] ?? null);
			setCompareRightElement((current) => current ?? defaults[1] ?? null);
		}
	}

	function updateCompareLeft(element: number | null) {
		setCompareLeftElement(element);
		if (element !== null && element === compareRightElement) {
			setCompareRightElement(null);
		}
	}

	function updateCompareRight(element: number | null) {
		setCompareRightElement(element);
		if (element !== null && element === compareLeftElement) {
			setCompareLeftElement(null);
		}
	}

	function clearInvalidComparePlayer(side: "left" | "right") {
		const other = side === "left" ? compareRightElement : compareLeftElement;
		const defaults = shortlist.length > 0 ? shortlist : ownedElementList;
		const replacement =
			defaults.find(
				(element) =>
					element !== other && effectiveCompareOptionElements.has(element),
			) ?? null;
		if (side === "left") {
			setCompareLeftElement(replacement);
		} else {
			setCompareRightElement(replacement);
		}
	}

	function swapComparePlayers() {
		setCompareLeftElement(compareRightElement);
		setCompareRightElement(compareLeftElement);
	}

	function openPlayerFromCompare(element: number) {
		setCompareOpen(false);
		openPlayerDetail(element);
		// Keep Compare's window and cutoff so Detail shows the same figures and
		// reuses the cached response.
		setPlayerWindow(effectiveCompareWindow);
		if (compareAsOfGw !== asOfGw) {
			setPlayerAsOfGw(compareAsOfGw ?? "latest");
		}
	}

	function toggleShortlist(element: number) {
		setShortlist((current) =>
			current.includes(element)
				? current.filter((value) => value !== element)
				: [...current, element],
		);
	}

	function toggleAttackingMetric(metric: AttackingMetric) {
		setAttackingMetrics((current) => {
			const enabledCount = Object.values(current).filter(Boolean).length;
			if (current[metric] && enabledCount === 1) {
				return current;
			}
			return { ...current, [metric]: !current[metric] };
		});
	}

	function toggleClubColumnGroup(metric: ClubColumnGroup) {
		setClubColumnGroups((current) => ({
			...current,
			[metric]: !current[metric],
		}));
	}

	const detailAsOfGw =
		playerAsOfGw === "latest" ? null : (playerAsOfGw ?? asOfGw);
	const hasPlayerSearch = playerSearch.trim() !== "";
	const parsedFplTeamInput = Number(fplTeamInput);
	const canImportFplTeam =
		Number.isInteger(parsedFplTeamInput) && parsedFplTeamInput > 0;

	const currentContextByElement = useMemo(
		() =>
			new Map(
				(squadCurrentContextQuery.data ?? []).map((player) => [
					player.element,
					player,
				]),
			),
		[squadCurrentContextQuery.data],
	);
	const currentPriceByElement = useMemo(
		() =>
			new Map(
				(squadCurrentContextQuery.data ?? []).map((player) => [
					player.element,
					player.price,
				]),
			),
		[squadCurrentContextQuery.data],
	);
	// In replacement mode, evaluate maxPrice against live market prices rather
	// than historical point-in-time prices when asOfGw is in the past.
	const replacementPriceByElement =
		replacingPlayer !== null && currentPriceByElement.size > 0
			? currentPriceByElement
			: undefined;
	const historicalReplacementPriceByElement =
		asOfGw !== null ? replacementPriceByElement : undefined;

	const formHeatRows = useMemo(
		() => heatReferenceRows(formQuery.data ?? [], minMinutes, gameweeksPlayed),
		[formQuery.data, minMinutes, gameweeksPlayed],
	);
	const defconHeatRows = useMemo(
		() =>
			heatReferenceRows(defconQuery.data ?? [], minMinutes, gameweeksPlayed),
		[defconQuery.data, minMinutes, gameweeksPlayed],
	);
	const formColumns = useMemo(
		() =>
			buildFormColumns(
				computeRanges(formHeatRows, FORM_HEAT_KEYS),
				attackingMetrics,
				historicalReplacementPriceByElement,
			),
		[formHeatRows, attackingMetrics, historicalReplacementPriceByElement],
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
				computeRanges(defconProbQuery.data ?? [], DEFCON_PROB_HEAT_KEYS),
				historicalReplacementPriceByElement,
			),
		[defconProbQuery.data, historicalReplacementPriceByElement],
	);
	const clubColumns = useMemo(
		() =>
			buildClubColumns(
				computeRanges(clubQuery.data ?? [], CLUB_HEAT_KEYS),
				clubColumnVisibility,
			),
		[clubQuery.data, clubColumnVisibility],
	);

	// Keep table pages stable when shortlist or ownership changes only affect styling.
	const shortlistFilter = showShortlistedOnly ? shortlist : null;
	const ownedFilter = ownershipFilter === "all" ? null : ownedElements;
	const blockedClubs = useMemo(() => {
		if (replacingPlayer === null) {
			return [];
		}
		return computeBlockedClubs(
			squadPicks,
			replacingPlayer.element,
			currentContextByElement,
		);
	}, [replacingPlayer, squadPicks, currentContextByElement]);
	const activeBlockedClubs = useMemo(
		() =>
			replacingPlayer !== null && enforceClubLimit && blockedClubs.length > 0
				? new Set(blockedClubs)
				: null,
		[replacingPlayer, enforceClubLimit, blockedClubs],
	);
	const visibleFormRows = useMemo(() => {
		const players = filterPlayers(
			filterMinMinutes(formQuery.data ?? [], minMinutes, playerSearch),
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
		const owned = ownedFilter
			? filterOwnedPlayers(threats, ownedFilter, ownershipFilter)
			: threats;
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
	}, [
		formQuery.data,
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
			filterMinMinutes(defconQuery.data ?? [], minMinutes, playerSearch),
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
		const owned = ownedFilter
			? filterOwnedPlayers(transfers, ownedFilter, ownershipFilter)
			: transfers;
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
	}, [
		defconQuery.data,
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
			defconProbQuery.data ?? [],
			playerSearch,
			teamFilter,
			position,
		).filter((row) => hasPlayerSearch || row.games >= minGames);
		const transfers = filterTransferCandidates(players, transferFilters, {
			priceByElement: replacementPriceByElement,
		});
		const owned = ownedFilter
			? filterOwnedPlayers(transfers, ownedFilter, ownershipFilter)
			: transfers;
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
	}, [
		defconProbQuery.data,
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
			(clubQuery.data ?? []).filter(
				(row) => teamFilter === "" || row.team_name === teamFilter,
			),
		[clubQuery.data, teamFilter],
	);

	const enabledAttackingMetricCount =
		Object.values(attackingMetrics).filter(Boolean).length;
	const showTransferFilters = isPlayerTab(tab);
	const isShortlistViewActive =
		isPlayerTab(tab) &&
		!isSquadViewActive &&
		showShortlistedOnly &&
		shortlist.length > 0;
	const isAllPlayersViewActive =
		isPlayerTab(tab) && !isSquadViewActive && !isShortlistViewActive;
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
	function updateTableSorting(next: SortingState) {
		setSort(sortingToParam(next));
	}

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
	const playerRowClassName = (row: ShortlistablePlayer) => {
		const isShortlisted = shortlistSet.has(row.element);
		const isOwned = ownedElements.has(row.element);
		if (isShortlisted && isOwned) {
			return "bg-teal-50/60 dark:bg-teal-950/40";
		}
		if (isShortlisted) {
			return "bg-amber-50/50 dark:bg-amber-950/35";
		}
		return isOwned ? "bg-sky-50/50 dark:bg-sky-950/35" : "";
	};
	const playerStickyClassName = (row: ShortlistablePlayer) => {
		const isShortlisted = shortlistSet.has(row.element);
		const isOwned = ownedElements.has(row.element);
		if (isShortlisted && isOwned) {
			return "bg-teal-50 group-hover:bg-teal-100/70 dark:bg-teal-950 dark:group-hover:bg-teal-900";
		}
		if (isShortlisted) {
			return "bg-amber-50 group-hover:bg-amber-100/70 dark:bg-amber-950 dark:group-hover:bg-amber-900";
		}
		return isOwned
			? "bg-sky-100 group-hover:bg-sky-100 dark:bg-sky-950 dark:group-hover:bg-sky-900"
			: "bg-white group-hover:bg-zinc-50 dark:bg-zinc-900 dark:group-hover:bg-zinc-800";
	};
	const renderShortlistAction = (row: ShortlistablePlayer) => {
		const isShortlisted = shortlistSet.has(row.element);
		return (
			<button
				type="button"
				aria-pressed={isShortlisted}
				aria-label={
					isShortlisted
						? `Remove ${row.web_name} from shortlist`
						: `Add ${row.web_name} to shortlist`
				}
				title={isShortlisted ? "Remove from shortlist" : "Add to shortlist"}
				className={`flex h-7 w-7 items-center justify-center rounded-md border text-base leading-none ${
					isShortlisted
						? "border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300"
						: "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
				}`}
				onClick={(event) => {
					event.stopPropagation();
					toggleShortlist(row.element);
				}}
			>
				<span aria-hidden="true">{isShortlisted ? "\u2605" : "\u2606"}</span>
			</button>
		);
	};

	const seasonOver = isSeasonOver(
		resolvePlanningGw(meta.data?.next_gw, squadCurrentContextQuery.data ?? []),
	);
	const showCompareFromReplace =
		isPlayerTab(tab) && !isSquadViewActive && replacingPlayer !== null;
	const showPlanFromReplace =
		showCompareFromReplace && !seasonOver && currentContextByElement.size > 0;
	const renderPlayerRowActions = (row: ShortlistablePlayer) => {
		const shortlistButton = renderShortlistAction(row);
		if (
			!showCompareFromReplace ||
			replacingPlayer === null ||
			row.element === replacingPlayer.element
		) {
			return shortlistButton;
		}
		const currentCandidate = currentContextByElement.get(row.element);
		const canPlanCandidate =
			!seasonOver &&
			currentCandidate !== undefined &&
			currentCandidate.position === replacingPlayer.position &&
			!ownedElements.has(row.element);
		return (
			<div className="flex items-center gap-1.5">
				{shortlistButton}
				<button
					type="button"
					aria-label={`Compare ${replacingPlayer.webName} with ${row.web_name}`}
					title={`Compare ${replacingPlayer.webName} vs ${row.web_name}`}
					className="cursor-pointer rounded-md border border-sky-300 bg-sky-50 px-2 py-1 font-medium text-xs text-sky-800 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200 dark:hover:bg-sky-950"
					onClick={(event) => {
						event.stopPropagation();
						openCompareWithPlayers(replacingPlayer.element, row.element);
					}}
				>
					Compare
				</button>
				{canPlanCandidate ? (
					<button
						type="button"
						aria-label={`Plan transfer: ${replacingPlayer.webName} to ${row.web_name}`}
						title={`Draft ${replacingPlayer.webName} -> ${row.web_name} in Transfer Planner`}
						className="cursor-pointer rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 font-medium text-xs text-emerald-800 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-emerald-500 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200 dark:hover:bg-emerald-950"
						onClick={(event) => {
							event.stopPropagation();
							planTransferFromReplace(row.element);
						}}
					>
						Plan
					</button>
				) : null}
			</div>
		);
	};

	const activeFilterChips = buildActiveFilterChips({
		state: urlState,
		effectiveWindowSize: windowSize,
		setters: setUrlState,
		isShortlistViewActive,
		isSquadViewActive,
		updateAttackingThreatFilter,
		updateTransferFilter,
	});
	const hasActiveFilters = activeFilterChips.length > 0;
	const clearActiveFiltersButton = hasActiveFilters ? (
		<button
			type="button"
			className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
			onClick={clearActiveFilters}
		>
			Clear Active Filters
		</button>
	) : null;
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
				onRowClick={(row) => openPlayerDetail(row.element)}
				rowClassName={playerRowClassName}
				rowStickyClassName={playerStickyClassName}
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

	return (
		<div className="min-h-screen bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
			<div className="app-shell mx-auto px-6 py-8">
				<header className="mb-6">
					<div className="flex items-start justify-between gap-4">
						<h1 className="font-semibold text-2xl">FPL Analytics Engine</h1>
						{themeToggle}
					</div>
					{/* Phones get a one-line summary so the table starts nearer the top. */}
					<p className="mt-1 text-sm text-zinc-500 sm:hidden dark:text-zinc-400">
						{tab === "evidence"
							? "Backtested evidence, replayed with no look-ahead."
							: `Point-in-time form as of GW ${asOfGw ?? latestGw}, with no look-ahead.`}
					</p>
					<p className="mt-1 hidden max-w-3xl text-sm text-zinc-500 sm:block dark:text-zinc-400">
						{tab === "evidence" ? (
							<>
								Surfaces backtested evidence for the scouting signals by
								replaying historic as-of gameweeks and scoring them against what
								happened next, with no look-ahead.
							</>
						) : (
							<>
								Attacking Form ranks players by projected xGI per match – an
								estimated underlying rate, pulled towards last season's, times
								expected minutes. DefCon Form ranks recent hit rates, DefCon
								Probability ranks the calibrated chance of a hit given 60+
								minutes, and Club Form shows whose attack or defence has shifted
								against its season baseline. Figures are point-in-time as of GW{" "}
								{asOfGw ?? latestGw}: only matches up to and including that
								gameweek are counted, with no look-ahead.
							</>
						)}
					</p>
				</header>

				{/* Scroll the tabs sideways on narrow screens rather than widening the page;
				    the padding keeps the focus rings from being clipped. */}
				<div
					role="tablist"
					aria-label="Dashboard Views"
					className="mb-4 flex gap-2 overflow-x-auto p-px"
				>
					{TABS.map((value) => (
						<button
							key={value}
							type="button"
							role="tab"
							aria-selected={tab === value}
							onClick={() => {
								// Each tab has different columns, so a sort does not carry over.
								if (value !== tab) {
									setTab(value);
									setSort(null);
									if (!isPlayerTab(value)) {
										clearReplacingPlayer();
									}
								}
							}}
							className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 font-medium text-sm ${
								tab === value
									? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
									: "bg-white text-zinc-700 ring-1 ring-zinc-200 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-800 dark:hover:bg-zinc-800"
							}`}
						>
							{TAB_LABELS[value]}
						</button>
					))}
				</div>

				<DashboardFilterBar
					tab={tab}
					playerSearch={playerSearch}
					position={position}
					teamFilter={teamFilter}
					teamOptions={teamOptions}
					clubColumnVisibility={clubColumnVisibility}
					clubColumnCount={clubColumns.length}
					attackingMetrics={attackingMetrics}
					enabledAttackingMetricCount={enabledAttackingMetricCount}
					minHitRate={minHitRate}
					minGames={minGames}
					windowSize={windowSize}
					maxWindow={maxWindow}
					asOfGw={asOfGw}
					latestGw={latestGw}
					fplTeamId={fplTeamId}
					fplTeamInput={fplTeamInput}
					canImportFplTeam={canImportFplTeam}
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
					onToggleAttackingMetric={toggleAttackingMetric}
					onMinHitRateChange={setMinHitRate}
					onMinGamesChange={setMinGames}
					onWindowSizeChange={setWindowSize}
					onAsOfGwChange={setAsOfGw}
					onFplTeamInputChange={setFplTeamInput}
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
						fplTeamId={fplTeamId}
						teamImportPending={fplTeamQuery.isPending}
						teamImportError={
							(fplTeamQuery.isError && fplTeamQuery.data === undefined) ||
							teamImportIdentityError
						}
						ownedCount={ownedCount}
						hasImportedTeam={hasImportedTeam}
						picksGw={planningSquad.picksGw}
						freeHitGw={planningSquad.freeHitGw}
						activeChip={importedTeam?.active_chip ?? null}
						autosubsReverted={planningSquad.autosubsReverted}
						ownershipFilter={ownershipFilter}
						shortlistCount={shortlist.length}
						isAllPlayersViewActive={isAllPlayersViewActive}
						isSquadViewActive={isSquadViewActive}
						isShortlistViewActive={isShortlistViewActive}
						shortlistSummary={shortlistSummary}
						onSelectOwnershipFilter={(value) => {
							setOwnershipFilter(value);
							setShowSquadView(false);
							setShowShortlistedOnly(false);
						}}
						onOpenCompare={openComparePanel}
						onSelectAllPlayers={() => {
							setShowSquadView(false);
							setShowShortlistedOnly(false);
						}}
						onSelectSquadView={returnToSquadView}
						onSelectShortlistView={() => {
							setShowSquadView(false);
							setShowShortlistedOnly(true);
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
							pendingTransfer={pendingTransfer}
							onPendingTransferHandled={handlePendingTransferHandled}
							loading={
								fplTeamQuery.isPending ||
								squadFormQuery.isPending ||
								squadCurrentContextQuery.isPending ||
								squadDefconProbabilityQuery.isPending
							}
							error={
								(fplTeamQuery.isError && fplTeamQuery.data === undefined) ||
								teamImportIdentityError ||
								(squadFormQuery.isError && squadFormQuery.data === undefined) ||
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
							onFindReplacement={findReplacement}
						/>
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
									sellingPriceDraft ??
									replacingPlayer.sellingPrice?.toFixed(1) ??
									""
								}
								activeMaxPrice={transferFilters.maxPrice}
								blockedClubs={blockedClubs}
								enforceClubLimit={enforceClubLimit}
								asOfGw={asOfGw}
								onSellingPriceChange={handleSellingPriceChange}
								onSellingPriceBlur={handleSellingPriceBlur}
								onResetSellingPrice={handleResetSellingPrice}
								onToggleClubLimit={() =>
									setEnforceClubLimit((current) => !current)
								}
								onBackToSquad={returnToSquadView}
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

			{selectedElement !== null ? (
				<ErrorBoundary
					variant="modal"
					resetKey={`player-${selectedElement}-${playerSeason ?? "live"}-${detailAsOfGw ?? "latest"}`}
					title="Unable to load Player Detail"
					onClose={closePlayerDetail}
				>
					<Suspense fallback={<PanelFallback />}>
						<PlayerPanel
							key={selectedElement}
							element={selectedElement}
							window={playerWindow}
							season={playerSeason}
							asOfGw={detailAsOfGw}
							onWindowChange={setPlayerWindow}
							onSeasonChange={setPlayerSeason}
							onClose={closePlayerDetail}
						/>
					</Suspense>
				</ErrorBoundary>
			) : null}

			{compareOpen ? (
				<ErrorBoundary
					variant="modal"
					resetKey={`compare-${compareLeftElement ?? "none"}-${compareRightElement ?? "none"}-${compareAsOfGw ?? "latest"}`}
					title="Unable to load Compare Players"
					onClose={() => setCompareOpen(false)}
				>
					<Suspense fallback={<PanelFallback />}>
						<PlayerComparePanel
							playerOptions={effectiveComparePlayerOptions}
							formPlayers={compareFormQuery.data ?? []}
							defconPlayers={compareDefconQuery.data ?? []}
							defconProbabilityPlayers={
								compareDefconProbabilityQuery.data ?? []
							}
							clubForms={compareClubQuery.data ?? []}
							contextLoading={
								compareFormQuery.isPending ||
								compareDefconQuery.isPending ||
								compareDefconProbabilityQuery.isPending ||
								compareClubQuery.isPending
							}
							contextError={
								(compareFormQuery.isError &&
									compareFormQuery.data === undefined) ||
								(compareDefconQuery.isError &&
									compareDefconQuery.data === undefined) ||
								(compareDefconProbabilityQuery.isError &&
									compareDefconProbabilityQuery.data === undefined) ||
								(compareClubQuery.isError &&
									compareClubQuery.data === undefined)
							}
							leftElement={compareLeftElement}
							rightElement={compareRightElement}
							window={effectiveCompareWindow}
							asOfGw={compareAsOfGw}
							latestGw={latestGw}
							liveSeason={liveSeason}
							onWindowChange={setCompareWindow}
							onAsOfGwChange={setCompareAsOfGw}
							onLeftChange={updateCompareLeft}
							onRightChange={updateCompareRight}
							onInvalidElement={clearInvalidComparePlayer}
							onSwap={swapComparePlayers}
							onOpenPlayer={openPlayerFromCompare}
							onRetryContext={() => {
								if (compareFormQuery.isError) {
									void compareFormQuery.refetch();
								}
								if (compareDefconQuery.isError) {
									void compareDefconQuery.refetch();
								}
								if (compareDefconProbabilityQuery.isError) {
									void compareDefconProbabilityQuery.refetch();
								}
								if (compareClubQuery.isError) {
									void compareClubQuery.refetch();
								}
							}}
							onClose={() => setCompareOpen(false)}
						/>
					</Suspense>
				</ErrorBoundary>
			) : null}
		</div>
	);
}
