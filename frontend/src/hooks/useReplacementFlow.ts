import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReplacementRequest } from "../components/SquadInspection";
import type { PendingTransferRequest } from "../components/TransferPlanner";
import { computeBlockedClubs } from "../lib/filters";
import {
	defaultSellingPrice,
	matchesReplacementPosition,
	resolveReplacement,
} from "../lib/replacement";
import {
	DEFAULT_PLAYER_SEARCH,
	DEFAULT_POSITION,
	DEFAULT_TEAM_FILTER,
	POSITIONS,
	parseOptionalInputNumber,
	roundTo1Decimal,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
} from "../state";
import type { UrlState, UrlStateSetters } from "../urlState";
import type { useDashboardQueries } from "./useDashboardQueries";

type DashboardQueries = ReturnType<typeof useDashboardQueries>;

export function useReplacementFlow(
	urlState: UrlState,
	setUrlState: UrlStateSetters,
	queries: Pick<
		DashboardQueries,
		"planningSquad" | "hasImportedTeam" | "squadCurrentContextQuery"
	>,
) {
	const {
		tab,
		position,
		asOfGw,
		fplTeamId,
		squadBank,
		ownershipFilter,
		replaceElement,
		sellPrice,
	} = urlState;
	const {
		tab: setTab,
		playerSearch: setPlayerSearch,
		teamFilter: setTeamFilter,
		position: setPosition,
		ownershipFilter: setOwnershipFilter,
		showSquadView: setShowSquadView,
		replaceElement: setReplaceElement,
		sellPrice: setSellPrice,
		transferFilters: setTransferFilters,
		showShortlistedOnly: setShowShortlistedOnly,
		sort: setSort,
	} = setUrlState;
	const {
		planningSquad: { picks: squadPicks, bank: importedTeamBank },
		hasImportedTeam,
		squadCurrentContextQuery,
	} = queries;
	const squadCurrentContextData = squadCurrentContextQuery.data;
	const squadCurrentContextPending = squadCurrentContextQuery.isPending;

	// Hold in-progress typing only; the applied selling price lives in the URL.
	const [sellingPriceDraft, setSellingPriceDraft] = useState<string | null>(
		null,
	);
	const [enforceClubLimit, setEnforceClubLimit] = useState(true);
	const [pendingTransfer, setPendingTransfer] =
		useState<PendingTransferRequest | null>(null);
	const pendingTransferNonceRef = useRef(0);

	const resetTransientState = useCallback(() => {
		setSellingPriceDraft(null);
		setEnforceClubLimit(true);
		setPendingTransfer(null);
	}, []);

	function clearReplacingPlayer() {
		setReplaceElement(null);
		setSellPrice(null);
		setSellingPriceDraft(null);
		setEnforceClubLimit(true);
	}

	// Resolve the outgoing player once the squad and live prices load, so a
	// refreshed or shared URL restores replacement mode without a stale price.
	const replacementRequest = useMemo(() => {
		const pick = squadPicks.find((item) => item.element === replaceElement);
		if (pick === undefined || squadCurrentContextPending) {
			return null;
		}
		return resolveReplacement({
			pick,
			current: squadCurrentContextData?.find(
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
		squadCurrentContextData,
		squadCurrentContextPending,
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

	const currentContextByElement = useMemo(
		() =>
			new Map(
				(squadCurrentContextData ?? []).map((player) => [
					player.element,
					player,
				]),
			),
		[squadCurrentContextData],
	);
	const currentPriceByElement = useMemo(
		() =>
			new Map(
				(squadCurrentContextData ?? []).map((player) => [
					player.element,
					player.price,
				]),
			),
		[squadCurrentContextData],
	);
	// In replacement mode, evaluate maxPrice against live market prices rather
	// than historical point-in-time prices when asOfGw is in the past.
	const replacementPriceByElement =
		replacingPlayer !== null && currentPriceByElement.size > 0
			? currentPriceByElement
			: undefined;
	const historicalReplacementPriceByElement =
		asOfGw !== null ? replacementPriceByElement : undefined;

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

	return {
		sellingPriceDraft,
		enforceClubLimit,
		pendingTransfer,
		isReplacementAbandoned,
		replacingPlayer,
		currentContextByElement,
		replacementPriceByElement,
		historicalReplacementPriceByElement,
		blockedClubs,
		activeBlockedClubs,
		resetTransientState,
		clearReplacingPlayer,
		findReplacement,
		handleSellingPriceChange,
		handleSellingPriceBlur,
		handleResetSellingPrice,
		returnToSquadView,
		planTransferFromReplace,
		handlePendingTransferHandled,
		toggleClubLimit: () => setEnforceClubLimit((current) => !current),
	};
}
