import {
	type Dispatch,
	type SetStateAction,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { Position } from "./api";
import { parseSortParam } from "./lib/tableSort";
import {
	ACTUAL_COMPARISONS,
	type ActualComparison,
	type ActualComparisonVisibility,
	ATTACKING_METRICS,
	ATTACKING_THREAT_PERIODS,
	ATTACKING_THREAT_QUERY_KEYS,
	type AttackingMetricVisibility,
	type AttackingThreatFilters,
	actualComparisonsMatchDefault,
	CLUB_COLUMN_GROUPS,
	type ClubColumnVisibility,
	clampWindowSize,
	clubColumnVisibilityMatchDefault,
	DEFAULT_ACTUAL_COMPARISONS,
	DEFAULT_AS_OF_GW,
	DEFAULT_ATTACKING_METRICS,
	DEFAULT_ATTACKING_THREAT_FILTERS,
	DEFAULT_CLUB_COLUMNS,
	DEFAULT_COMPARE_AS_OF_GW,
	DEFAULT_COMPARE_ELEMENT,
	DEFAULT_COMPARE_OPEN,
	DEFAULT_COMPARE_WINDOW,
	DEFAULT_FORM_TABLE_LENS,
	DEFAULT_FPL_TEAM_ID,
	DEFAULT_MIN_HIT_RATE,
	DEFAULT_OWNERSHIP_FILTER,
	DEFAULT_PLAYER_AS_OF_GW,
	DEFAULT_PLAYER_SEARCH,
	DEFAULT_PLAYER_SEASON,
	DEFAULT_PLAYER_WINDOW,
	DEFAULT_POSITION,
	DEFAULT_REPLACE_ELEMENT,
	DEFAULT_SELECTED_ELEMENT,
	DEFAULT_SELL_PRICE,
	DEFAULT_SHOW_SQUAD_VIEW,
	DEFAULT_SQUAD_BANK,
	DEFAULT_TAB,
	DEFAULT_TEAM_FILTER,
	DEFAULT_TRANSFER_FILTERS,
	type FormTableLens,
	isPlayerTab,
	metricsMatchDefault,
	type OwnershipFilter,
	PLAYER_WINDOW_MIN,
	type PlayerAsOfGw,
	POSITIONS,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
	SQUAD_BANK_MAX,
	SQUAD_BANK_MIN,
	type Tab,
	type TransferFilters,
	transferFiltersMatchDefault,
	visibleAttackingThreatFiltersMatchDefault,
	WINDOW_MAX,
} from "./state";

const TAB_QUERY_VALUES: Record<Tab, string> = {
	form: "form",
	defcon: "defcon",
	defconProb: "defcon-prob",
	clubs: "clubs",
	evidence: "evidence",
};
const QUERY_VALUE_TABS: Record<string, Tab> = {
	form: "form",
	defcon: "defcon",
	defconProb: "defconProb",
	"defcon-prob": "defconProb",
	clubs: "clubs",
	evidence: "evidence",
};

export type UrlState = {
	tab: Tab;
	playerSearch: string;
	teamFilter: string;
	windowSize: number | null;
	position: Position | "";
	minMinutes: number | null;
	minHitRate: number;
	minGames: number | null;
	asOfGw: number | null;
	selectedElement: number | null;
	playerWindow: number;
	playerSeason: string | null;
	playerAsOfGw: PlayerAsOfGw;
	fplTeamId: number | null;
	squadBank: number | null;
	ownershipFilter: OwnershipFilter;
	showSquadView: boolean;
	replaceElement: number | null;
	sellPrice: number | null;
	compareOpen: boolean;
	compareLeftElement: number | null;
	compareRightElement: number | null;
	compareWindow: number;
	compareAsOfGw: number | null;
	formLens: FormTableLens;
	attackingMetrics: AttackingMetricVisibility;
	actualComparisons: ActualComparisonVisibility;
	attackingThreatFilters: AttackingThreatFilters;
	clubColumnVisibility: ClubColumnVisibility;
	transferFilters: TransferFilters;
	shortlist: number[];
	showShortlistedOnly: boolean;
	evidenceSeason: string | null;
	sort: string | null;
};

export const DEFAULT_URL_STATE: UrlState = {
	tab: DEFAULT_TAB,
	playerSearch: DEFAULT_PLAYER_SEARCH,
	teamFilter: DEFAULT_TEAM_FILTER,
	windowSize: null,
	position: DEFAULT_POSITION,
	minMinutes: null,
	minHitRate: DEFAULT_MIN_HIT_RATE,
	minGames: null,
	asOfGw: DEFAULT_AS_OF_GW,
	selectedElement: DEFAULT_SELECTED_ELEMENT,
	playerWindow: DEFAULT_PLAYER_WINDOW,
	playerSeason: DEFAULT_PLAYER_SEASON,
	playerAsOfGw: DEFAULT_PLAYER_AS_OF_GW,
	fplTeamId: DEFAULT_FPL_TEAM_ID,
	squadBank: DEFAULT_SQUAD_BANK,
	ownershipFilter: DEFAULT_OWNERSHIP_FILTER,
	showSquadView: DEFAULT_SHOW_SQUAD_VIEW,
	replaceElement: DEFAULT_REPLACE_ELEMENT,
	sellPrice: DEFAULT_SELL_PRICE,
	compareOpen: DEFAULT_COMPARE_OPEN,
	compareLeftElement: DEFAULT_COMPARE_ELEMENT,
	compareRightElement: DEFAULT_COMPARE_ELEMENT,
	compareWindow: DEFAULT_COMPARE_WINDOW,
	compareAsOfGw: DEFAULT_COMPARE_AS_OF_GW,
	formLens: DEFAULT_FORM_TABLE_LENS,
	attackingMetrics: DEFAULT_ATTACKING_METRICS,
	actualComparisons: DEFAULT_ACTUAL_COMPARISONS,
	attackingThreatFilters: DEFAULT_ATTACKING_THREAT_FILTERS,
	clubColumnVisibility: DEFAULT_CLUB_COLUMNS,
	transferFilters: DEFAULT_TRANSFER_FILTERS,
	shortlist: [],
	showShortlistedOnly: false,
	evidenceSeason: null,
	sort: null,
};

const SEASON_PATTERN = /^(\d{4})-(\d{2})$/;
const MIN_EVIDENCE_SEASON_YEAR = 2023;
const HISTORY_STATE_KEY = "fplUrlState";
const SEARCH_URL_DEBOUNCE_MS = 150;
const URL_STATE_KEYS = Object.keys(DEFAULT_URL_STATE) as Array<keyof UrlState>;

function onlyPlayerSearchChanged(previous: UrlState, next: UrlState): boolean {
	if (previous.playerSearch === next.playerSearch) {
		return false;
	}
	for (const key of URL_STATE_KEYS) {
		if (key !== "playerSearch" && !Object.is(previous[key], next[key])) {
			return false;
		}
	}
	return true;
}

function isBrowser() {
	return typeof window !== "undefined";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isValidHistoryUrlState(value: unknown): value is UrlState {
	if (!isRecord(value)) {
		return false;
	}
	for (const key of Object.keys(DEFAULT_URL_STATE)) {
		if (!(key in value)) {
			return false;
		}
	}
	const {
		tab,
		formLens,
		shortlist,
		attackingMetrics,
		actualComparisons,
		attackingThreatFilters,
		clubColumnVisibility,
		transferFilters,
	} = value;
	if (
		typeof tab !== "string" ||
		!(tab in TAB_QUERY_VALUES) ||
		(formLens !== "overview" &&
			formLens !== "rates" &&
			formLens !== "actuals") ||
		!Array.isArray(shortlist) ||
		!shortlist.every(
			(element) =>
				typeof element === "number" && Number.isInteger(element) && element > 0,
		) ||
		!isRecord(attackingMetrics) ||
		!ATTACKING_METRICS.every(
			(metric) => typeof attackingMetrics[metric] === "boolean",
		) ||
		!isRecord(actualComparisons) ||
		!ACTUAL_COMPARISONS.every(
			(comparison) => typeof actualComparisons[comparison] === "boolean",
		) ||
		!isRecord(attackingThreatFilters) ||
		!ATTACKING_METRICS.every((metric) => {
			const group = attackingThreatFilters[metric];
			return (
				isRecord(group) &&
				ATTACKING_THREAT_PERIODS.every((period) => {
					const threshold = group[period];
					return (
						threshold === null ||
						(typeof threshold === "number" && Number.isFinite(threshold))
					);
				})
			);
		}) ||
		!isRecord(clubColumnVisibility) ||
		!CLUB_COLUMN_GROUPS.every(
			(group) => typeof clubColumnVisibility[group] === "boolean",
		) ||
		!isRecord(transferFilters) ||
		!Object.keys(DEFAULT_TRANSFER_FILTERS).every(
			(key) => key in transferFilters,
		)
	) {
		return false;
	}
	return true;
}

export function readHistoryUrlState(historyState: unknown): UrlState | null {
	if (!isRecord(historyState)) {
		return null;
	}
	const candidate = historyState[HISTORY_STATE_KEY];
	return isValidHistoryUrlState(candidate) ? candidate : null;
}

function parseNumber(
	value: string | null,
	fallback: number,
	{
		min,
		max,
		integer = false,
	}: { min?: number; max?: number; integer?: boolean } = {},
): number {
	if (value === null || value.trim() === "") {
		return fallback;
	}
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) {
		return fallback;
	}
	if (min !== undefined && parsed < min) {
		return fallback;
	}
	if (max !== undefined && parsed > max) {
		return fallback;
	}
	return parsed;
}

function parseOptionalNumber(
	value: string | null,
	{
		min,
		max,
		integer = false,
	}: { min?: number; max?: number; integer?: boolean } = {},
): number | null {
	if (value === null || value.trim() === "") {
		return null;
	}
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || (integer && !Number.isInteger(parsed))) {
		return null;
	}
	if (min !== undefined && parsed < min) {
		return null;
	}
	if (max !== undefined && parsed > max) {
		return null;
	}
	return parsed;
}

function parseSeason(value: string | null): string | null {
	if (value === null) {
		return null;
	}
	const match = SEASON_PATTERN.exec(value);
	if (!match) {
		return null;
	}
	const start = Number(match[1]);
	const end = Number(match[2]);
	if (start < MIN_EVIDENCE_SEASON_YEAR || (start + 1) % 100 !== end) {
		return null;
	}
	return value;
}

function parseTab(value: string | null): Tab {
	return value === null
		? DEFAULT_TAB
		: (QUERY_VALUE_TABS[value] ?? DEFAULT_TAB);
}

function parsePosition(value: string | null): Position | "" {
	return POSITIONS.includes(value as Position) ? (value as Position) : "";
}

function parseFormLens(value: string | null): FormTableLens | null {
	return value === "overview" || value === "rates" || value === "actuals"
		? value
		: null;
}

function parseAttackingMetrics(
	value: string | null,
): AttackingMetricVisibility {
	if (value === null) {
		return { ...DEFAULT_ATTACKING_METRICS };
	}
	const visible = new Set(value.split(","));
	const parsed = Object.fromEntries(
		ATTACKING_METRICS.map((metric) => [metric, visible.has(metric)]),
	) as AttackingMetricVisibility;
	return Object.values(parsed).some(Boolean)
		? parsed
		: { ...DEFAULT_ATTACKING_METRICS };
}

function parseActualComparisons(
	value: string | null,
): ActualComparisonVisibility {
	if (value === null) {
		return { ...DEFAULT_ACTUAL_COMPARISONS };
	}
	const enabled = new Set(value.split(",") as ActualComparison[]);
	return Object.fromEntries(
		ACTUAL_COMPARISONS.map((comparison) => [
			comparison,
			enabled.has(comparison),
		]),
	) as ActualComparisonVisibility;
}

function parseClubColumnGroups(value: string | null): ClubColumnVisibility {
	if (value === null) {
		return { ...DEFAULT_CLUB_COLUMNS };
	}
	const visible = new Set(value.split(","));
	return Object.fromEntries(
		CLUB_COLUMN_GROUPS.map((metric) => [metric, visible.has(metric)]),
	) as ClubColumnVisibility;
}

function parseAttackingThreatFilters(
	params: URLSearchParams,
): AttackingThreatFilters {
	return Object.fromEntries(
		ATTACKING_METRICS.map((metric) => [
			metric,
			Object.fromEntries(
				ATTACKING_THREAT_PERIODS.map((period) => [
					period,
					parseOptionalNumber(
						params.get(ATTACKING_THREAT_QUERY_KEYS[metric][period]),
						{ min: 0 },
					),
				]),
			),
		]),
	) as AttackingThreatFilters;
}

function parseShortlist(value: string | null): number[] {
	if (value === null || value.trim() === "") {
		return [];
	}
	const elements = value
		.split(",")
		.map((part) => Number(part))
		.filter((element) => Number.isInteger(element) && element > 0);
	return Array.from(new Set(elements));
}

function parseOwnershipFilter(value: string | null): OwnershipFilter {
	return value === "owned" || value === "not-owned"
		? value
		: DEFAULT_OWNERSHIP_FILTER;
}

export function readUrlState(): UrlState {
	if (!isBrowser()) {
		return { ...DEFAULT_URL_STATE };
	}
	const params = new URLSearchParams(window.location.search);
	const shortlist = parseShortlist(params.get("shortlist"));
	const fplTeamId = parseOptionalNumber(params.get("fpl_team"), {
		min: 1,
		integer: true,
	});
	const squadBank =
		fplTeamId !== null
			? parseOptionalNumber(params.get("bank"), {
					min: SQUAD_BANK_MIN,
					max: SQUAD_BANK_MAX,
				})
			: DEFAULT_SQUAD_BANK;
	const tab = parseTab(params.get("tab"));
	const showSquadView =
		fplTeamId !== null &&
		isPlayerTab(tab) &&
		(params.get("squad_view") === "1" || params.get("view") === "squad");
	// Replacement mode searches the player tables for an imported squad's pick.
	const replaceElement =
		fplTeamId !== null && isPlayerTab(tab) && !showSquadView
			? parseOptionalNumber(params.get("replace"), { min: 1, integer: true })
			: DEFAULT_REPLACE_ELEMENT;
	const windowSize = parseOptionalNumber(params.get("window"), {
		integer: true,
	});
	const compareLeftElement = parseOptionalNumber(params.get("compare_a"), {
		min: 1,
		integer: true,
	});
	const compareRightElement = parseOptionalNumber(params.get("compare_b"), {
		min: 1,
		integer: true,
	});
	const rawMetrics = params.get("metrics");
	const rawActuals = params.get("form_actuals") ?? params.get("actual");
	const explicitLens = parseFormLens(params.get("lens"));
	const attackingMetrics = parseAttackingMetrics(rawMetrics);
	let actualComparisons = parseActualComparisons(rawActuals);
	const hasEnabledActuals = Object.values(actualComparisons).some(Boolean);
	const formLens: FormTableLens =
		explicitLens ??
		(hasEnabledActuals
			? "actuals"
			: rawMetrics !== null
				? "rates"
				: DEFAULT_FORM_TABLE_LENS);
	if (formLens === "actuals" && !hasEnabledActuals) {
		actualComparisons = { goals: true, assists: true };
	} else if (formLens !== "actuals" && hasEnabledActuals) {
		actualComparisons = { ...DEFAULT_ACTUAL_COMPARISONS };
	}
	return {
		tab,
		playerSearch: params.get("q") ?? DEFAULT_PLAYER_SEARCH,
		teamFilter: params.get("team") ?? DEFAULT_TEAM_FILTER,
		windowSize: windowSize === null ? null : clampWindowSize(windowSize),
		position: parsePosition(params.get("position")),
		minMinutes: parseOptionalNumber(params.get("min_minutes"), {
			min: 0,
			integer: true,
		}),
		minHitRate: parseNumber(params.get("min_hit_rate"), DEFAULT_MIN_HIT_RATE, {
			min: 0,
			max: 1,
		}),
		minGames: parseOptionalNumber(params.get("min_games"), {
			min: 0,
			integer: true,
		}),
		asOfGw: parseOptionalNumber(params.get("as_of_gw"), {
			min: 1,
			integer: true,
		}),
		selectedElement: parseOptionalNumber(params.get("player"), {
			min: 1,
			integer: true,
		}),
		fplTeamId,
		squadBank,
		ownershipFilter: showSquadView
			? DEFAULT_OWNERSHIP_FILTER
			: parseOwnershipFilter(params.get("squad")),
		showSquadView,
		replaceElement,
		sellPrice:
			replaceElement !== null
				? parseOptionalNumber(params.get("sell"), {
						min: SELLING_PRICE_MIN,
						max: SELLING_PRICE_MAX,
					})
				: DEFAULT_SELL_PRICE,
		compareOpen:
			params.get("compare") === "1" ||
			compareLeftElement !== null ||
			compareRightElement !== null,
		compareLeftElement,
		compareRightElement,
		compareWindow: clampWindowSize(
			parseNumber(params.get("compare_window"), DEFAULT_COMPARE_WINDOW, {
				integer: true,
			}),
		),
		compareAsOfGw: parseOptionalNumber(params.get("compare_as_of_gw"), {
			min: 1,
			integer: true,
		}),
		transferFilters: {
			maxPrice: parseOptionalNumber(params.get("max_price"), { min: 0 }),
			maxFdr: parseOptionalNumber(params.get("max_fdr"), { min: 1, max: 5 }),
			minStartPct: parseOptionalNumber(params.get("min_start_pct"), {
				min: 0,
				max: 100,
			}),
			minMinsPerAppearance: parseOptionalNumber(params.get("min_mins_app"), {
				min: 0,
			}),
			minOwnership: parseOptionalNumber(params.get("min_owned"), { min: 0 }),
			maxOwnership: parseOptionalNumber(params.get("max_owned"), { min: 0 }),
			excludeUnavailable: params.get("exclude_unavailable") === "1",
			penaltiesOnly: params.get("penalties_only") === "1",
		},
		playerWindow: parseNumber(
			params.get("player_window"),
			DEFAULT_PLAYER_WINDOW,
			{ min: PLAYER_WINDOW_MIN, max: WINDOW_MAX, integer: true },
		),
		playerSeason: params.get("season") ?? DEFAULT_PLAYER_SEASON,
		playerAsOfGw:
			params.get("player_as_of_gw") === "latest"
				? "latest"
				: parseOptionalNumber(params.get("player_as_of_gw"), {
						min: 1,
						integer: true,
					}),
		formLens,
		attackingMetrics,
		actualComparisons,
		attackingThreatFilters: parseAttackingThreatFilters(params),
		clubColumnVisibility: params.has("club_columns")
			? parseClubColumnGroups(params.get("club_columns"))
			: {
					...DEFAULT_CLUB_COLUMNS,
					goals:
						params.get("club_actuals")?.split(",").includes("goals") ?? false,
					ga: params.get("club_actuals")?.split(",").includes("ga") ?? false,
				},
		shortlist,
		showShortlistedOnly:
			!showSquadView &&
			shortlist.length > 0 &&
			params.get("shortlist_only") === "1",
		evidenceSeason: parseSeason(params.get("evidence_season")),
		sort: parseSortParam(params.get("sort")),
	};
}

// Identify the view a user navigates between, as opposed to the filters they
// adjust within it.
function navigationKey(state: UrlState): string {
	return [
		state.tab,
		state.showSquadView,
		state.selectedElement,
		state.compareOpen,
	].join("|");
}

export function writeUrlState(
	state: UrlState,
	{ push = false }: { push?: boolean } = {},
) {
	if (!isBrowser()) {
		return;
	}
	const params = new URLSearchParams();
	if (state.tab !== DEFAULT_TAB) {
		params.set("tab", TAB_QUERY_VALUES[state.tab]);
	}
	if (isPlayerTab(state.tab) && state.playerSearch !== DEFAULT_PLAYER_SEARCH) {
		params.set("q", state.playerSearch);
	}
	if (state.tab !== "evidence" && state.teamFilter !== DEFAULT_TEAM_FILTER) {
		params.set("team", state.teamFilter);
	}
	if (state.tab !== "evidence" && state.windowSize !== null) {
		params.set("window", String(state.windowSize));
	}
	if (isPlayerTab(state.tab) && state.position !== DEFAULT_POSITION) {
		params.set("position", state.position);
	}
	if (
		isPlayerTab(state.tab) &&
		state.tab !== "defconProb" &&
		state.minMinutes !== null
	) {
		params.set("min_minutes", String(state.minMinutes));
	}
	if (state.tab === "defcon" && state.minHitRate !== DEFAULT_MIN_HIT_RATE) {
		params.set("min_hit_rate", String(state.minHitRate));
	}
	if (state.tab === "defconProb" && state.minGames !== null) {
		params.set("min_games", String(state.minGames));
	}
	if (state.tab !== "evidence" && state.asOfGw !== DEFAULT_AS_OF_GW) {
		params.set("as_of_gw", String(state.asOfGw));
	}
	if (
		(state.tab === "form" && state.formLens !== DEFAULT_FORM_TABLE_LENS) ||
		!metricsMatchDefault(state.attackingMetrics) ||
		!actualComparisonsMatchDefault(state.actualComparisons)
	) {
		params.set("lens", state.formLens);
	}
	if (!metricsMatchDefault(state.attackingMetrics)) {
		params.set(
			"metrics",
			ATTACKING_METRICS.filter((metric) => state.attackingMetrics[metric]).join(
				",",
			),
		);
	}
	if (!actualComparisonsMatchDefault(state.actualComparisons)) {
		params.set(
			"form_actuals",
			ACTUAL_COMPARISONS.filter(
				(comparison) => state.actualComparisons[comparison],
			).join(","),
		);
	}
	if (
		state.tab === "form" &&
		!visibleAttackingThreatFiltersMatchDefault(
			state.attackingThreatFilters,
			state.attackingMetrics,
		)
	) {
		for (const metric of ATTACKING_METRICS) {
			if (!state.attackingMetrics[metric]) {
				continue;
			}
			for (const period of ATTACKING_THREAT_PERIODS) {
				const value = state.attackingThreatFilters[metric][period];
				if (value !== null) {
					params.set(
						ATTACKING_THREAT_QUERY_KEYS[metric][period],
						String(value),
					);
				}
			}
		}
	}
	if (!clubColumnVisibilityMatchDefault(state.clubColumnVisibility)) {
		params.set(
			"club_columns",
			CLUB_COLUMN_GROUPS.filter(
				(metric) => state.clubColumnVisibility[metric],
			).join(","),
		);
	}
	if (state.shortlist.length > 0) {
		params.set("shortlist", state.shortlist.join(","));
		if (isPlayerTab(state.tab) && state.showShortlistedOnly) {
			params.set("shortlist_only", "1");
		}
	}
	if (
		isPlayerTab(state.tab) &&
		!transferFiltersMatchDefault(state.transferFilters)
	) {
		if (state.transferFilters.maxPrice !== null) {
			params.set("max_price", String(state.transferFilters.maxPrice));
		}
		if (state.transferFilters.maxFdr !== null) {
			params.set("max_fdr", String(state.transferFilters.maxFdr));
		}
		if (state.transferFilters.minStartPct !== null) {
			params.set("min_start_pct", String(state.transferFilters.minStartPct));
		}
		if (state.transferFilters.minMinsPerAppearance !== null) {
			params.set(
				"min_mins_app",
				String(state.transferFilters.minMinsPerAppearance),
			);
		}
		if (state.transferFilters.minOwnership !== null) {
			params.set("min_owned", String(state.transferFilters.minOwnership));
		}
		if (state.transferFilters.maxOwnership !== null) {
			params.set("max_owned", String(state.transferFilters.maxOwnership));
		}
		if (state.transferFilters.excludeUnavailable) {
			params.set("exclude_unavailable", "1");
		}
		if (state.transferFilters.penaltiesOnly) {
			params.set("penalties_only", "1");
		}
	}
	if (
		isPlayerTab(state.tab) &&
		state.selectedElement !== DEFAULT_SELECTED_ELEMENT
	) {
		params.set("player", String(state.selectedElement));
		if (state.playerWindow !== DEFAULT_PLAYER_WINDOW) {
			params.set("player_window", String(state.playerWindow));
		}
		if (state.playerSeason !== null) {
			params.set("season", state.playerSeason);
		}
		if (state.playerAsOfGw !== DEFAULT_PLAYER_AS_OF_GW) {
			params.set("player_as_of_gw", String(state.playerAsOfGw));
		}
	}
	if (state.fplTeamId !== DEFAULT_FPL_TEAM_ID) {
		params.set("fpl_team", String(state.fplTeamId));
		if (state.squadBank !== DEFAULT_SQUAD_BANK) {
			params.set("bank", String(state.squadBank));
		}
		if (isPlayerTab(state.tab) && state.ownershipFilter !== "all") {
			params.set("squad", state.ownershipFilter);
		}
		if (isPlayerTab(state.tab) && state.showSquadView) {
			params.set("squad_view", "1");
		} else if (
			isPlayerTab(state.tab) &&
			state.replaceElement !== DEFAULT_REPLACE_ELEMENT
		) {
			params.set("replace", String(state.replaceElement));
			if (state.sellPrice !== DEFAULT_SELL_PRICE) {
				params.set("sell", String(state.sellPrice));
			}
		}
	}
	if (state.compareOpen) {
		params.set("compare", "1");
		if (state.compareLeftElement !== DEFAULT_COMPARE_ELEMENT) {
			params.set("compare_a", String(state.compareLeftElement));
		}
		if (state.compareRightElement !== DEFAULT_COMPARE_ELEMENT) {
			params.set("compare_b", String(state.compareRightElement));
		}
		if (state.compareWindow !== DEFAULT_COMPARE_WINDOW) {
			params.set("compare_window", String(state.compareWindow));
		}
		if (state.compareAsOfGw !== DEFAULT_COMPARE_AS_OF_GW) {
			params.set("compare_as_of_gw", String(state.compareAsOfGw));
		}
	}

	if (state.tab === "evidence" && state.evidenceSeason !== null) {
		params.set("evidence_season", state.evidenceSeason);
	}
	if (state.tab !== "evidence" && state.sort !== null) {
		params.set("sort", state.sort);
	}

	const search = params.toString();
	const nextUrl = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
	const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
	const historyState = { [HISTORY_STATE_KEY]: state };
	if (push && nextUrl !== currentUrl) {
		window.history.pushState(historyState, "", nextUrl);
	} else {
		window.history.replaceState(historyState, "", nextUrl);
	}
}

export type UrlStateSetters = {
	[Key in keyof UrlState]: Dispatch<SetStateAction<UrlState[Key]>>;
};

// Hold the shareable dashboard state, mirror it into the query string, and
// restore it on back/forward navigation. Moving between views adds a history
// entry, while filter edits update the current one. Each field gets a stable setter with
// useState semantics, so call sites read like ordinary component state.
export function useUrlState(
	onRestore?: (state: UrlState) => void,
): [UrlState, UrlStateSetters] {
	const [state, setState] = useState(readUrlState);
	const onRestoreRef = useRef(onRestore);
	onRestoreRef.current = onRestore;
	const navigationRef = useRef(navigationKey(state));
	const lastWrittenStateRef = useRef<UrlState | null>(null);
	const pendingSearchWriteRef = useRef<{
		state: UrlState;
		timerId: ReturnType<typeof setTimeout>;
	} | null>(null);

	useEffect(() => {
		function restore(event: PopStateEvent) {
			if (pendingSearchWriteRef.current !== null) {
				clearTimeout(pendingSearchWriteRef.current.timerId);
				pendingSearchWriteRef.current = null;
			}
			const next =
				readHistoryUrlState(event.state) ??
				readHistoryUrlState(window.history.state) ??
				readUrlState();
			// Mark the restored view as current so normalising its URL never pushes
			// an entry and discards the forward history.
			navigationRef.current = navigationKey(next);
			lastWrittenStateRef.current = null;
			setState(next);
			onRestoreRef.current?.(next);
		}
		window.addEventListener("popstate", restore);
		return () => {
			window.removeEventListener("popstate", restore);
			if (pendingSearchWriteRef.current !== null) {
				clearTimeout(pendingSearchWriteRef.current.timerId);
				pendingSearchWriteRef.current = null;
			}
		};
	}, []);

	useEffect(() => {
		const navigation = navigationKey(state);
		const isNavigation = navigation !== navigationRef.current;
		if (isNavigation) {
			if (pendingSearchWriteRef.current !== null) {
				clearTimeout(pendingSearchWriteRef.current.timerId);
				// Persist any pending search query onto the departing history entry
				// before pushing the new view.
				writeUrlState(pendingSearchWriteRef.current.state, { push: false });
				pendingSearchWriteRef.current = null;
			}
			writeUrlState(state, { push: true });
			lastWrittenStateRef.current = state;
			navigationRef.current = navigation;
			return;
		}

		if (
			lastWrittenStateRef.current !== null &&
			onlyPlayerSearchChanged(lastWrittenStateRef.current, state)
		) {
			if (pendingSearchWriteRef.current !== null) {
				clearTimeout(pendingSearchWriteRef.current.timerId);
			}
			const timerId = setTimeout(() => {
				pendingSearchWriteRef.current = null;
				writeUrlState(state, { push: false });
				lastWrittenStateRef.current = state;
			}, SEARCH_URL_DEBOUNCE_MS);
			pendingSearchWriteRef.current = { state, timerId };
			return;
		}

		if (pendingSearchWriteRef.current !== null) {
			clearTimeout(pendingSearchWriteRef.current.timerId);
			pendingSearchWriteRef.current = null;
		}
		writeUrlState(state, { push: false });
		lastWrittenStateRef.current = state;
		navigationRef.current = navigation;
	}, [state]);

	const setters = useMemo(() => {
		function setterFor<Key extends keyof UrlState>(key: Key) {
			return (value: SetStateAction<UrlState[Key]>) =>
				setState((current) => {
					const next =
						typeof value === "function"
							? (value as (previous: UrlState[Key]) => UrlState[Key])(
									current[key],
								)
							: value;
					// Keep the same object when nothing changed so React can skip renders.
					return Object.is(next, current[key])
						? current
						: { ...current, [key]: next };
				});
		}
		const keys = Object.keys(DEFAULT_URL_STATE) as Array<keyof UrlState>;
		return Object.fromEntries(
			keys.map((key) => [key, setterFor(key)]),
		) as UrlStateSetters;
	}, []);

	return [state, setters];
}
