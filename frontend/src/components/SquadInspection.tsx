import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	CurrentPlayerContext,
	DefconProbabilityPlayer,
	FormPlayer,
	FplChipAvailability,
	FplTeamPick,
} from "../api";
import { formatChipLabel, normaliseActiveChip } from "../lib/fplChip";
import { describePicksProvenance } from "../lib/picksProvenance";
import {
	availabilityTooltip,
	cardRiskBadge,
	isUnavailableStatus,
	statusLabel,
} from "../lib/playerStatus";
import {
	findStartSitCues,
	hasBlankNextGw,
	isSeasonOver,
	playerName,
	playerPosition,
	rankCaptainCandidates,
	resolvePlanningGw,
	squadMetric,
} from "../lib/squadInsights";
import {
	actionableNextFdr,
	type SquadFlag,
	type SquadOverviewRow,
} from "../lib/squadOverviewSort";
import {
	parseOptionalInputNumber,
	roundTo1Decimal,
	SQUAD_BANK_MAX,
	SQUAD_BANK_MIN,
} from "../state";
import { DEFAULT_FIXTURE_HORIZON, MAX_GAMEWEEK } from "./FixtureStrip";
import { SquadInsightsPanel } from "./SquadInsightsPanel";
import { SquadStateBar } from "./SquadStateBar";
import { SquadSummaryBar, summarizeSquad } from "./SquadSummaryBar";
import { type ReplacementRequest, SquadTable } from "./SquadTable";
import {
	type PendingTransferRequest,
	TransferPlanner,
} from "./TransferPlanner";

export type { ReplacementRequest } from "./SquadTable";

const positionOrder = new Map([
	["GK", 0],
	["DEF", 1],
	["MID", 2],
	["FWD", 3],
	["MNG", 4],
]);

function indexByElement<T extends { element: number }>(
	rows: T[],
): Map<number, T> {
	return new Map(rows.map((row) => [row.element, row]));
}

function compareSquadRows(left: SquadOverviewRow, right: SquadOverviewRow) {
	const leftPosition = positionOrder.get(playerPosition(left) ?? "") ?? 99;
	const rightPosition = positionOrder.get(playerPosition(right) ?? "") ?? 99;
	if (leftPosition !== rightPosition) {
		return leftPosition - rightPosition;
	}
	return playerName(left).localeCompare(playerName(right));
}

function compareBenchRows(left: SquadOverviewRow, right: SquadOverviewRow) {
	if (left.pick.squad_position !== right.pick.squad_position) {
		return left.pick.squad_position - right.pick.squad_position;
	}
	return compareSquadRows(left, right);
}

function currentWindowEndGw(
	players: readonly CurrentPlayerContext[],
	nextGw: number | null = null,
): number | undefined {
	let earliest: number | null = null;
	let latest: number | null = null;
	for (const player of players) {
		for (const fixture of player.next_fixtures ?? []) {
			if (earliest === null || fixture.gw < earliest) {
				earliest = fixture.gw;
			}
			if (latest === null || fixture.gw > latest) {
				latest = fixture.gw;
			}
		}
		for (const gw of player.scheduled_fixture_gws ?? []) {
			if (earliest === null || gw < earliest) {
				earliest = gw;
			}
			if (latest === null || gw > latest) {
				latest = gw;
			}
		}
	}
	const startGw = nextGw ?? earliest;
	if (startGw === null) {
		return undefined;
	}
	// Fixtures cached from before startGw do not reach the end of its window, so
	// stop at the last one they cover instead of showing false blanks.
	const isBehind = earliest !== null && earliest < startGw;
	const upperBound =
		latest === null
			? MAX_GAMEWEEK
			: isBehind
				? latest
				: Math.max(MAX_GAMEWEEK, latest);
	return Math.min(startGw + DEFAULT_FIXTURE_HORIZON - 1, upperBound);
}

function squadFlags(
	row: Pick<SquadOverviewRow, "pick" | "form" | "current" | "defcon">,
	nextGw: number | null,
): SquadFlag[] {
	const { form, defcon, current } = row;
	const live = current ?? form;
	const position = playerPosition(row);
	const startRate = form?.window_start_rate;
	const minsPerApp = form?.window_mins_per_appearance;
	// The estimated rate is the best per-90 predictor in the form backtest;
	// playing time is judged separately by the minutes flags.
	const estXgi = form?.est_xgi90;
	const nextFdr = actionableNextFdr(current, nextGw);
	const avgFdr = isSeasonOver(nextGw) ? null : current?.avg_fdr;
	const flags: SquadFlag[] = [];

	if (live && isUnavailableStatus(live.status)) {
		const label = statusLabel(live.status);
		if (label) {
			flags.push({
				label,
				tone: "risk",
				title: availabilityTooltip(live) ?? undefined,
			});
		}
	} else if (live?.status === "d") {
		flags.push({
			label: "Doubtful",
			tone: "watch",
			title: availabilityTooltip(live) ?? undefined,
		});
	}

	const cardRisk = cardRiskBadge(live);
	if (cardRisk) {
		flags.push({
			label: "Card Risk",
			tone: "watch",
			title: cardRisk.tooltip,
		});
	}

	if (
		(typeof startRate === "number" && startRate < 0.6) ||
		(typeof minsPerApp === "number" && minsPerApp < 60)
	) {
		flags.push({ label: "Minutes Risk", tone: "risk" });
	} else if (
		(typeof startRate === "number" && startRate < 0.8) ||
		(typeof minsPerApp === "number" && minsPerApp < 75)
	) {
		flags.push({ label: "Minutes Watch", tone: "watch" });
	}

	if (
		(typeof nextFdr === "number" && nextFdr >= 4) ||
		(typeof avgFdr === "number" && avgFdr >= 3.5)
	) {
		flags.push({ label: "Fixture Risk", tone: "watch" });
	}

	// Defenders rarely clear this threshold, so only judge attacking positions.
	if (
		(position === "MID" || position === "FWD") &&
		typeof estXgi === "number" &&
		estXgi < 0.2
	) {
		flags.push({ label: "Low Threat", tone: "watch" });
	} else if (position !== "GK" && typeof estXgi !== "number") {
		flags.push({ label: "No Form Data", tone: "neutral" });
	}

	if (typeof defcon?.prob === "number" && defcon.prob >= 0.45) {
		flags.push({ label: "DefCon Upside", tone: "good" });
	}

	if (flags.length === 0) {
		const stableMinutes =
			(typeof startRate === "number" && startRate >= 0.8) ||
			(typeof minsPerApp === "number" && minsPerApp >= 75);
		flags.push(
			stableMinutes && !hasBlankNextGw(row, nextGw)
				? { label: "Good Hold", tone: "good" }
				: { label: "Review", tone: "neutral" },
		);
	}

	return flags;
}

export function SquadInspection({
	entryId = null,
	season = null,
	picks,
	formPlayers,
	currentPlayers,
	defconPlayers,
	window,
	asOfGw,
	latestGw,
	picksGw = null,
	freeHitGw = null,
	activeChip = null,
	autosubsReverted = 0,
	freeTransfers = null,
	chipsRemaining = null,
	nextGw,
	importedBank = null,
	bankOverride = null,
	onBankOverrideChange,
	pendingTransfer = null,
	onPendingTransferHandled,
	loading,
	error,
	onRetry,
	onPlayerClick,
	onFindReplacement,
}: {
	entryId?: number | null;
	season?: string | null;
	picks: FplTeamPick[];
	formPlayers: FormPlayer[];
	currentPlayers: CurrentPlayerContext[];
	defconPlayers: DefconProbabilityPlayer[];
	window: number;
	asOfGw: number | null;
	latestGw: number;
	picksGw?: number | null;
	// Set when picks are the permanent squad that returns after a Free Hit.
	freeHitGw?: number | null;
	activeChip?: string | null;
	autosubsReverted?: number;
	freeTransfers?: number | null;
	chipsRemaining?: FplChipAvailability[] | null;
	nextGw?: number | null;
	importedBank?: number | null;
	bankOverride?: number | null;
	onBankOverrideChange?: (value: number | null) => void;
	pendingTransfer?: PendingTransferRequest | null;
	onPendingTransferHandled?: () => void;
	loading: boolean;
	error: boolean;
	onRetry?: () => void;
	onPlayerClick: (element: number) => void;
	onFindReplacement: (request: ReplacementRequest) => void;
}) {
	const isControlledBank = onBankOverrideChange !== undefined;
	const fallbackBank = importedBank ?? 0;
	const externalBank = bankOverride ?? fallbackBank;
	const [bankInput, setBankInput] = useState(() => externalBank.toFixed(1));
	const lastExternalBankRef = useRef(externalBank);
	const plannerRef = useRef<HTMLDivElement | null>(null);
	const localNonceRef = useRef(0);
	const lastScrolledNonceRef = useRef<number | null>(null);
	const [localPendingTransfer, setLocalPendingTransfer] =
		useState<PendingTransferRequest | null>(null);

	const activePendingTransfer = pendingTransfer ?? localPendingTransfer;
	const handlePlannerPendingTransferHandled = useCallback(() => {
		if (pendingTransfer !== null) {
			onPendingTransferHandled?.();
		} else {
			setLocalPendingTransfer(null);
		}
	}, [pendingTransfer, onPendingTransferHandled]);

	function handlePlanTransferOut(element: number) {
		// Use negative local nonces so they stay disjoint from positive external nonces.
		localNonceRef.current -= 1;
		setLocalPendingTransfer({
			outElement: element,
			inElement: null,
			nonce: localNonceRef.current,
		});
	}

	// Sync the local text draft when imported or URL-persisted bank changes
	// externally, without clobbering in-progress decimal typing.
	useEffect(() => {
		if (lastExternalBankRef.current === externalBank) {
			return;
		}
		lastExternalBankRef.current = externalBank;
		setBankInput((current) => {
			const trimmed = current.trim();
			if (trimmed !== "") {
				const parsed = Number(trimmed);
				if (
					Number.isFinite(parsed) &&
					parsed >= SQUAD_BANK_MIN &&
					parsed <= SQUAD_BANK_MAX &&
					roundTo1Decimal(parsed) === roundTo1Decimal(externalBank)
				) {
					return current;
				}
			}
			return externalBank.toFixed(1);
		});
	}, [externalBank]);

	const bank = isControlledBank
		? externalBank
		: (parseOptionalInputNumber(bankInput, {
				min: SQUAD_BANK_MIN,
				max: SQUAD_BANK_MAX,
			}) ?? (bankInput.trim() === "" ? 0 : fallbackBank));
	const showResetBank =
		bankOverride !== null &&
		importedBank !== null &&
		bankOverride !== importedBank;

	const formByElement = useMemo(
		() => indexByElement(formPlayers),
		[formPlayers],
	);
	const currentByElement = useMemo(
		() => indexByElement(currentPlayers),
		[currentPlayers],
	);
	const defconByElement = useMemo(
		() => indexByElement(defconPlayers),
		[defconPlayers],
	);
	const planningGw = useMemo(
		() => resolvePlanningGw(nextGw, currentPlayers),
		[nextGw, currentPlayers],
	);
	// Without metadata, let each strip and FDR start from the player's own next
	// fixture rather than the inferred gameweek.
	const anchorGw = nextGw === undefined ? null : planningGw;
	const stripStartGw = anchorGw ?? undefined;
	const stripEndGw = useMemo(
		() => currentWindowEndGw(currentPlayers, anchorGw),
		[currentPlayers, anchorGw],
	);
	const allRows: SquadOverviewRow[] = useMemo(
		() =>
			picks.map((pick) => {
				const baseRow = {
					pick,
					form: formByElement.get(pick.element),
					current: currentByElement.get(pick.element),
					defcon: defconByElement.get(pick.element),
				};
				return {
					...baseRow,
					flags: squadFlags(baseRow, planningGw),
				};
			}),
		[picks, formByElement, currentByElement, defconByElement, planningGw],
	);
	const startingRows = useMemo(
		() => allRows.filter((row) => row.pick.is_starting).sort(compareSquadRows),
		[allRows],
	);
	const benchRows = useMemo(
		() => allRows.filter((row) => !row.pick.is_starting).sort(compareBenchRows),
		[allRows],
	);
	const summary = useMemo(
		() => summarizeSquad(startingRows, benchRows, anchorGw, planningGw),
		[startingRows, benchRows, anchorGw, planningGw],
	);
	const captainMetric = useMemo(
		() => squadMetric(startingRows, planningGw),
		[startingRows, planningGw],
	);
	const captainCandidates = useMemo(
		() =>
			rankCaptainCandidates(startingRows, 3, {
				nextGw: planningGw,
			}),
		[startingRows, planningGw],
	);
	const startSitCues = useMemo(
		() =>
			findStartSitCues(startingRows, benchRows, {
				nextGw: planningGw,
			}),
		[startingRows, benchRows, planningGw],
	);
	const seasonOver = isSeasonOver(planningGw);
	const plannerVisible =
		!loading && !error && allRows.length > 0 && !seasonOver;
	const plannerStorageKey =
		entryId != null && season ? `fpl-transfer-plan:${season}:${entryId}` : null;

	useEffect(() => {
		if (
			!plannerVisible ||
			activePendingTransfer === null ||
			lastScrolledNonceRef.current === activePendingTransfer.nonce
		) {
			return;
		}
		lastScrolledNonceRef.current = activePendingTransfer.nonce;
		plannerRef.current?.scrollIntoView?.({
			behavior: "smooth",
			block: "nearest",
		});
	}, [plannerVisible, activePendingTransfer]);

	function handleBankInputChange(value: string) {
		setBankInput(value);
		if (!onBankOverrideChange) {
			return;
		}
		const trimmed = value.trim();
		if (trimmed === "") {
			return;
		}
		const parsed = Number(trimmed);
		if (
			Number.isFinite(parsed) &&
			parsed >= SQUAD_BANK_MIN &&
			parsed <= SQUAD_BANK_MAX
		) {
			const rounded = roundTo1Decimal(parsed);
			onBankOverrideChange(
				importedBank !== null && rounded === importedBank ? null : rounded,
			);
		}
	}

	function normaliseBankInput() {
		const trimmed = bankInput.trim();
		if (trimmed === "") {
			setBankInput(fallbackBank.toFixed(1));
			if (bankOverride !== null) {
				onBankOverrideChange?.(null);
			}
			return;
		}
		const parsed = parseOptionalInputNumber(trimmed, {
			min: SQUAD_BANK_MIN,
			max: SQUAD_BANK_MAX,
		});
		if (parsed === null) {
			setBankInput(fallbackBank.toFixed(1));
			if (bankOverride !== null) {
				onBankOverrideChange?.(null);
			}
			return;
		}
		const rounded = roundTo1Decimal(parsed);
		setBankInput(rounded.toFixed(1));
		if (importedBank !== null && rounded === importedBank) {
			if (bankOverride !== null) {
				onBankOverrideChange?.(null);
			}
			return;
		}
		if (bankOverride === null && rounded === fallbackBank) {
			return;
		}
		onBankOverrideChange?.(rounded);
	}

	function handleResetBank() {
		setBankInput(fallbackBank.toFixed(1));
		onBankOverrideChange?.(null);
	}

	const effectiveAsOfGw = asOfGw ?? latestGw;
	// A recovered permanent squad predates the imported gameweek by design.
	const importedGw = freeHitGw ?? picksGw;
	const hasGwMismatch =
		picksGw !== null &&
		effectiveAsOfGw > 0 &&
		effectiveAsOfGw !== picksGw &&
		effectiveAsOfGw !== importedGw;
	const normalisedChip = normaliseActiveChip(activeChip);
	const isFreeHit = normalisedChip === "freehit";
	const chipLabel = formatChipLabel(normalisedChip);
	const picksCountPhrase =
		picks.length === 1
			? "this 1 pick"
			: picks.length > 0
				? `these ${picks.length} picks`
				: "these picks";

	return (
		<section className="mb-4 space-y-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="font-semibold text-lg text-zinc-900 dark:text-zinc-100">
						Next-GW Squad Inspection
					</h2>
					<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
						{picksGw !== null
							? hasGwMismatch
								? `GW${picksGw} squad picks scored with point-in-time metrics as of GW${effectiveAsOfGw}.`
								: `GW${picksGw} squad picks scored with the same point-in-time metrics as the main tables.`
							: "Imported squad picks scored with the same point-in-time metrics as the main tables."}
					</p>
					<p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
						{describePicksProvenance(
							picksGw !== null
								? `Picks and bank reflect the GW${picksGw} deadline snapshot.`
								: "Picks and bank reflect the imported deadline snapshot.",
							autosubsReverted,
							picksGw,
						)}
					</p>
				</div>
				<div className="flex flex-wrap gap-2 text-xs">
					<span
						title={
							picksGw !== null
								? `Imported squad picks from the GW${picksGw} deadline snapshot`
								: "Imported squad picks from the latest visible deadline snapshot"
						}
						className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-sky-800 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200"
					>
						{picksGw !== null
							? `Picks GW ${picksGw} (${picks.length})`
							: `Imported Picks (${picks.length})`}
					</span>
					<span
						title={
							hasGwMismatch
								? `Analytical metrics use GW${effectiveAsOfGw}, while imported squad picks are from GW${picksGw}.`
								: undefined
						}
						className={
							hasGwMismatch
								? "rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
								: "rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
						}
					>
						{hasGwMismatch
							? `Metrics As Of GW ${effectiveAsOfGw}`
							: `As Of GW ${effectiveAsOfGw}`}
					</span>
					<span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300">
						Window {window}
					</span>
					{isFreeHit ? (
						<span
							title={
								importedGw !== null
									? `Free Hit chip played in GW${importedGw}`
									: "Free Hit chip played"
							}
							className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
						>
							Free Hit
						</span>
					) : chipLabel !== null ? (
						<span
							title={
								picksGw !== null
									? `${chipLabel} chip played in GW${picksGw}`
									: `${chipLabel} chip played`
							}
							className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
						>
							{chipLabel}
						</span>
					) : null}
				</div>
			</div>

			{freeHitGw !== null ? (
				<div
					role="status"
					className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sky-900 text-xs dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200"
				>
					<strong className="font-semibold">
						Free Hit played in GW{freeHitGw}:
					</strong>{" "}
					that squad lasted one gameweek, so planning uses the permanent squad
					{picksGw !== null ? ` returning from GW${picksGw}` : ""}.
				</div>
			) : isFreeHit ? (
				<div
					role="status"
					className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 text-xs dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-200"
				>
					<strong className="font-semibold">
						Free Hit played{picksGw !== null ? ` in GW${picksGw}` : ""}:
					</strong>{" "}
					{picksGw !== null ? `GW${picksGw}` : "This gameweek"} used a Free Hit
					chip, so {picksCountPhrase} and the imported bank reflect the
					temporary Free Hit squad rather than the manager's permanent squad.
				</div>
			) : null}

			{loading ? (
				<p className="text-sm text-zinc-500 dark:text-zinc-400">
					Loading squad context...
				</p>
			) : error ? (
				<div className="flex items-center gap-3">
					<p className="text-red-600 text-sm dark:text-red-400">
						Failed to load squad context.
					</p>
					{onRetry ? (
						<button
							type="button"
							className="rounded-md px-2.5 py-1 text-sm text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
							onClick={onRetry}
						>
							Retry
						</button>
					) : null}
				</div>
			) : allRows.length === 0 ? (
				<p className="text-sm text-zinc-500 dark:text-zinc-400">
					No imported squad players found.
				</p>
			) : (
				<>
					<SquadSummaryBar
						summary={summary}
						picksGw={picksGw}
						bankInput={bankInput}
						importedBank={importedBank}
						showResetBank={showResetBank}
						onBankInputChange={handleBankInputChange}
						onBankInputBlur={normaliseBankInput}
						onResetBank={handleResetBank}
					/>
					{isSeasonOver(planningGw) ? null : (
						<SquadStateBar
							freeTransfers={freeTransfers}
							chipsRemaining={chipsRemaining}
						/>
					)}
					<SquadInsightsPanel
						captainCandidates={captainCandidates}
						captainMetric={captainMetric}
						startSitCues={startSitCues}
						metric={summary.metric}
						seasonOver={isSeasonOver(planningGw)}
						onPlayerClick={onPlayerClick}
					/>
					{seasonOver ? null : (
						<div ref={plannerRef}>
							<TransferPlanner
								squadRows={allRows}
								currentPlayers={currentPlayers}
								formPlayers={formPlayers}
								bank={bank}
								freeTransfers={freeTransfers}
								nextGw={planningGw}
								chipsRemaining={chipsRemaining}
								storageKey={plannerStorageKey}
								pendingTransfer={activePendingTransfer}
								isLiveAvailabilityDiscounted={asOfGw === null}
								onPendingTransferHandled={handlePlannerPendingTransferHandled}
							/>
						</div>
					)}
					<SquadTable
						startingRows={startingRows}
						benchRows={benchRows}
						bank={bank}
						nextGw={anchorGw}
						projectionGw={planningGw}
						stripStartGw={stripStartGw}
						stripEndGw={stripEndGw}
						onPlayerClick={onPlayerClick}
						onFindReplacement={onFindReplacement}
						onPlanTransferOut={seasonOver ? undefined : handlePlanTransferOut}
					/>
				</>
			)}
		</section>
	);
}
