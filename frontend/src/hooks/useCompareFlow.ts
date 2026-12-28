import { useEffect, useMemo } from "react";
import type { ReplacementRequest } from "../components/SquadInspection";
import type { UrlState, UrlStateSetters } from "../urlState";
import type { useDashboardQueries } from "./useDashboardQueries";

type DashboardQueries = ReturnType<typeof useDashboardQueries>;

export function useCompareFlow(
	urlState: UrlState,
	setUrlState: UrlStateSetters,
	queries: Pick<
		DashboardQueries,
		| "windowSize"
		| "effectiveCompareWindow"
		| "comparePlayerOptions"
		| "compareOptionElements"
		| "ownedElementList"
		| "planningSquad"
		| "squadCurrentContextQuery"
	>,
	replacingPlayer: ReplacementRequest | null,
	onOpenPlayerDetail: (element: number) => void,
) {
	const {
		asOfGw,
		compareOpen,
		compareLeftElement,
		compareRightElement,
		compareAsOfGw,
		shortlist,
	} = urlState;
	const {
		playerWindow: setPlayerWindow,
		playerAsOfGw: setPlayerAsOfGw,
		compareOpen: setCompareOpen,
		compareLeftElement: setCompareLeftElement,
		compareRightElement: setCompareRightElement,
		compareWindow: setCompareWindow,
		compareAsOfGw: setCompareAsOfGw,
	} = setUrlState;
	const {
		windowSize,
		effectiveCompareWindow,
		comparePlayerOptions,
		compareOptionElements,
		ownedElementList,
		planningSquad: { picks: squadPicks },
		squadCurrentContextQuery: { data: squadCurrentContextData },
	} = queries;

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
		const currentContext = squadCurrentContextData?.find(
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
		squadCurrentContextData,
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
		onOpenPlayerDetail(element);
		// Keep Compare's window and cutoff so Detail shows the same figures and
		// reuses the cached response.
		setPlayerWindow(effectiveCompareWindow);
		if (compareAsOfGw !== asOfGw) {
			setPlayerAsOfGw(compareAsOfGw ?? "latest");
		}
	}

	return {
		effectiveComparePlayerOptions,
		openCompareWithPlayers,
		openComparePanel,
		updateCompareLeft,
		updateCompareRight,
		clearInvalidComparePlayer,
		swapComparePlayers,
		openPlayerFromCompare,
	};
}
