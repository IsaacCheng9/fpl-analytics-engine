import { ChevronDown, ChevronUp } from "lucide-react";
import { useDeferredValue, useId, useMemo, useState } from "react";
import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
} from "../api";
import { fmtDelta, fmtPrice } from "../lib/format";
import { formatChipLabel, normaliseActiveChip } from "../lib/fplChip";
import {
	isSeasonOver,
	type SquadInsightRow,
	squadMetric,
} from "../lib/squadInsights";
import {
	compareTransferScenarios,
	type MinutesOverrides,
	type PlannerChip,
	type PlannerHorizon,
} from "../lib/transferPlanner";
import {
	type SellingPriceOverrides,
	suggestTransfers,
	type TransferSuggestion,
	type TransferSuggestionCount,
} from "../lib/transferSuggestions";
import { MAX_GAMEWEEK } from "./FixtureStrip";

export type TransferSuggestionsProps = {
	squadRows: readonly SquadInsightRow[];
	currentPlayers: readonly CurrentPlayerContext[];
	formPlayers: readonly FormPlayer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
	chip: PlannerChip;
	chipsRemaining?: readonly FplChipAvailability[] | null;
	horizon: PlannerHorizon;
	sellingPriceOverrides?: SellingPriceOverrides | null;
	minutesOverrides?: MinutesOverrides | null;
	isLiveAvailabilityDiscounted?: boolean;
	onLoadSuggestion: (suggestion: TransferSuggestion) => void;
};

function chipAvailabilityNote(
	chip: PlannerChip,
	chipsRemaining: readonly FplChipAvailability[] | null | undefined,
	nextGw: number | null,
): string | null {
	if (chip === "none" || chipsRemaining == null) {
		return null;
	}
	const availability = chipsRemaining.find(
		(entry) => normaliseActiveChip(entry.name) === chip,
	);
	const label = availability?.label ?? formatChipLabel(chip) ?? chip;
	if (!availability) {
		return `${label} has already been used for this half of the season; showing what-if suggestions.`;
	}
	if (
		availability.available_from_gw != null &&
		nextGw !== null &&
		nextGw < availability.available_from_gw
	) {
		return `${label} is not yet available until GW${availability.available_from_gw}; showing what-if suggestions.`;
	}
	return null;
}

const TRANSFER_COUNT_OPTIONS: readonly {
	count: TransferSuggestionCount;
	label: string;
}[] = [
	{ count: 1, label: "1 Transfer" },
	{ count: 2, label: "2 Transfers" },
];

const toggleButtonClass =
	"inline-flex cursor-pointer items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

const loadButtonClass =
	"cursor-pointer rounded-md border border-sky-600 bg-sky-600 px-2.5 py-1 font-medium text-white text-xs hover:bg-sky-700 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-500 dark:bg-sky-500 dark:text-zinc-950 dark:hover:bg-sky-400";

function pillButtonClass(isActive: boolean): string {
	return isActive
		? "cursor-pointer rounded-full border border-sky-600 bg-sky-600 px-2.5 py-0.5 font-medium text-white text-xs focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-500 dark:bg-sky-500 dark:text-zinc-950"
		: "cursor-pointer rounded-full border border-zinc-300 bg-white px-2.5 py-0.5 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";
}

export function TransferSuggestions({
	squadRows,
	currentPlayers,
	formPlayers,
	bank,
	freeTransfers,
	nextGw,
	chip,
	chipsRemaining = null,
	horizon,
	sellingPriceOverrides = null,
	minutesOverrides = null,
	isLiveAvailabilityDiscounted = true,
	onLoadSuggestion,
}: TransferSuggestionsProps) {
	const panelId = useId();
	const [isOpen, setIsOpen] = useState(false);
	const [transferCount, setTransferCount] =
		useState<TransferSuggestionCount>(1);

	const isDisabled = squadRows.length === 0 || isSeasonOver(nextGw);
	const activeMinutesOverrides =
		minutesOverrides !== null && minutesOverrides.size > 0
			? minutesOverrides
			: undefined;

	// Defer heavy suggestion recomputation so typing in bank, selling price, or
	// xMins inputs echoes immediately without waiting on 2-transfer search.
	const searchInputs = useMemo(
		() => ({
			squadRows,
			currentPlayers,
			formPlayers,
			bank,
			freeTransfers,
			nextGw,
			chip,
			horizon,
			transferCount,
			sellingPriceOverrides,
			minutesOverrides: activeMinutesOverrides,
			isLiveAvailabilityDiscounted,
		}),
		[
			squadRows,
			currentPlayers,
			formPlayers,
			bank,
			freeTransfers,
			nextGw,
			chip,
			horizon,
			transferCount,
			sellingPriceOverrides,
			activeMinutesOverrides,
			isLiveAvailabilityDiscounted,
		],
	);
	const deferredSearchInputs = useDeferredValue(searchInputs);
	const isUpdatingSuggestions = isOpen && deferredSearchInputs !== searchInputs;

	const baseline = useMemo(() => {
		if (!isOpen || isDisabled) {
			return null;
		}
		return compareTransferScenarios({
			squadRows: deferredSearchInputs.squadRows,
			transfers: [],
			bank: deferredSearchInputs.bank,
			freeTransfers: deferredSearchInputs.freeTransfers,
			nextGw: deferredSearchInputs.nextGw,
			chip: deferredSearchInputs.chip,
			horizon: deferredSearchInputs.horizon,
			minutesOverrides: deferredSearchInputs.minutesOverrides,
			isLiveAvailabilityDiscounted:
				deferredSearchInputs.isLiveAvailabilityDiscounted,
		});
	}, [isOpen, isDisabled, deferredSearchInputs]);

	const suggestions = useMemo(() => {
		if (!isOpen || isDisabled) {
			return [];
		}
		return suggestTransfers(deferredSearchInputs);
	}, [isOpen, isDisabled, deferredSearchInputs]);

	if (isDisabled) {
		return null;
	}

	const activeMetric =
		suggestions[0]?.metric ??
		baseline?.metric ??
		squadMetric(squadRows, nextGw);
	const activeEffectiveHorizon: PlannerHorizon =
		suggestions[0]?.effectiveHorizon ??
		baseline?.effectiveHorizon ??
		(chip === "freehit" || (nextGw !== null && nextGw >= MAX_GAMEWEEK)
			? 1
			: horizon);
	const remainingGws =
		nextGw !== null
			? Math.max(1, MAX_GAMEWEEK - nextGw + 1)
			: activeEffectiveHorizon;
	const coveredGws = Math.min(activeEffectiveHorizon, remainingGws);
	const unit = activeMetric === "points" ? "xPts" : "xGI";
	const digits = activeMetric === "points" ? 1 : 2;
	const chipLabel = chip !== "none" ? formatChipLabel(chip) : null;
	const chipNote = chipAvailabilityNote(chip, chipsRemaining, nextGw);
	const rankingLabel = chipLabel
		? `Ranked by ${coveredGws}-GW Net ${unit} (${chipLabel})`
		: `Ranked by ${coveredGws}-GW Net ${unit}`;

	return (
		<div className="mt-3 border-zinc-200 border-t pt-2.5 dark:border-zinc-800">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-baseline gap-2">
					<h4 className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200">
						Suggested Transfers
					</h4>
					{isOpen ? (
						<span className="text-[11px] text-zinc-500 dark:text-zinc-400">
							{rankingLabel}
						</span>
					) : null}
				</div>
				<button
					type="button"
					aria-expanded={isOpen}
					aria-controls={panelId}
					className={toggleButtonClass}
					onClick={() => setIsOpen((open) => !open)}
				>
					{isOpen ? "Hide Suggestions" : "Suggest Transfers"}
					{isOpen ? (
						<ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
					) : (
						<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
					)}
				</button>
			</div>

			{isOpen ? (
				<div
					id={panelId}
					aria-busy={isUpdatingSuggestions || undefined}
					className={`mt-2.5 space-y-2.5${isUpdatingSuggestions ? " opacity-60 transition-opacity" : ""}`}
				>
					<fieldset className="flex flex-wrap items-center gap-1.5">
						<legend className="sr-only">Suggestion Transfer Count</legend>
						{TRANSFER_COUNT_OPTIONS.map(({ count, label }) => {
							const isActive = transferCount === count;
							return (
								<button
									key={count}
									type="button"
									aria-pressed={isActive}
									className={pillButtonClass(isActive)}
									onClick={() => setTransferCount(count)}
								>
									{label}
								</button>
							);
						})}
					</fieldset>

					{chipNote ? (
						<p className="text-[11px] text-zinc-500 dark:text-zinc-400">
							{chipNote}
						</p>
					) : null}

					{activeMinutesOverrides !== undefined ? (
						<p className="text-[11px] text-zinc-500 dark:text-zinc-400">
							Using {activeMinutesOverrides.size} xMins{" "}
							{activeMinutesOverrides.size === 1 ? "override" : "overrides"}.
						</p>
					) : null}

					{suggestions.length === 0 ? (
						<p className="text-xs text-zinc-500 dark:text-zinc-400">
							{transferCount === 1
								? `No improving transfer found among the options checked for net ${unit} over this horizon.`
								: `No improving 2-transfer move found among the options checked for net ${unit} over this horizon.`}
						</p>
					) : (
						<ol aria-label="Suggested transfers" className="space-y-1.5">
							{suggestions.map((suggestion) => {
								const moveSummary = suggestion.legs
									.map((leg) => `${leg.outName} to ${leg.inName}`)
									.join(" and ");
								return (
									<li
										key={suggestion.id}
										className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/70"
									>
										<div className="min-w-0 space-y-1">
											{suggestion.legs.map((leg) => (
												<div
													key={`${leg.outElement}-${leg.inElement}`}
													className="flex flex-wrap items-center gap-1.5"
												>
													<span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
														{leg.position}
													</span>
													<span className="font-medium text-zinc-900 dark:text-zinc-100">
														{leg.outName}
													</span>
													<span
														aria-hidden="true"
														className="text-zinc-400 dark:text-zinc-500"
													>
														{"\u2192"}
													</span>
													<span className="sr-only">to</span>
													<span className="font-medium text-zinc-900 dark:text-zinc-100">
														{leg.inName}
													</span>
													<span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
														({fmtPrice(leg.sellPrice)} {"\u2192"}{" "}
														{fmtPrice(leg.buyPrice)})
													</span>
												</div>
											))}
										</div>

										<div className="flex flex-wrap items-center gap-2 tabular-nums">
											<span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700 text-xs dark:bg-emerald-950/60 dark:text-emerald-300">
												{fmtDelta(suggestion.netDelta, digits)} {unit}
											</span>
											{suggestion.hitCost > 0 ? (
												<span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
													-{suggestion.hitCost} hit
												</span>
											) : null}
											<span className="text-[11px] text-zinc-500 dark:text-zinc-400">
												Bank {fmtPrice(suggestion.bankAfter)}
												{suggestion.estimatedBudget ? " (est.)" : ""}
											</span>
											<button
												type="button"
												title={`Load ${moveSummary}`}
												className={loadButtonClass}
												onClick={() => onLoadSuggestion(suggestion)}
											>
												Load
											</button>
										</div>
									</li>
								);
							})}
						</ol>
					)}
				</div>
			) : null}
		</div>
	);
}
