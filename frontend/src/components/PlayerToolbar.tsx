import { ChartScatter } from "lucide-react";
import { normaliseActiveChip } from "../lib/fplChip";
import { describePicksProvenance } from "../lib/picksProvenance";
import {
	ACTUAL_COMPARISON_LABELS,
	ACTUAL_COMPARISONS,
	type ActualComparison,
	type ActualComparisonVisibility,
	ATTACKING_METRIC_LABELS,
	ATTACKING_METRICS,
	type AttackingMetric,
	type AttackingMetricVisibility,
	FORM_TABLE_LENSES,
	type FormTableLens,
	type OwnershipFilter,
	type Tab,
} from "../state";
import { InfoTooltip } from "./InfoTooltip";

export function PlayerToolbar({
	tab,
	isSquadViewActive,
	formLens,
	attackingMetrics,
	enabledAttackingMetricCount,
	actualComparisons,
	enabledActualComparisonCount,
	isScatterOpen,
	fplTeamId,
	teamImportPending,
	teamImportError,
	ownedCount,
	hasImportedTeam,
	picksGw = null,
	freeHitGw = null,
	activeChip = null,
	autosubsReverted = 0,
	ownershipFilter,
	shortlistCount,
	isShortlistViewActive,
	shortlistSummary,
	onSelectFormLens,
	onToggleAttackingMetric,
	onToggleActualComparison,
	onToggleScatter,
	onSelectOwnershipFilter,
	onOpenCompare,
	onToggleShortlistView,
	onExitShortlistView,
	onClearShortlist,
}: {
	tab: Tab;
	isSquadViewActive: boolean;
	formLens: FormTableLens;
	attackingMetrics: AttackingMetricVisibility;
	enabledAttackingMetricCount: number;
	actualComparisons: ActualComparisonVisibility;
	enabledActualComparisonCount: number;
	isScatterOpen: boolean;
	fplTeamId: number | null;
	teamImportPending: boolean;
	teamImportError: boolean;
	ownedCount: number;
	hasImportedTeam: boolean;
	picksGw?: number | null;
	// Set when the picks are the permanent squad that returns after a Free Hit.
	freeHitGw?: number | null;
	activeChip?: string | null;
	autosubsReverted?: number;
	ownershipFilter: OwnershipFilter;
	shortlistCount: number;
	isShortlistViewActive: boolean;
	shortlistSummary: string;
	onSelectFormLens: (lens: FormTableLens) => void;
	onToggleAttackingMetric: (metric: AttackingMetric) => void;
	onToggleActualComparison: (comparison: ActualComparison) => void;
	onToggleScatter: () => void;
	onSelectOwnershipFilter: (value: OwnershipFilter) => void;
	onOpenCompare: () => void;
	onToggleShortlistView: () => void;
	onExitShortlistView: () => void;
	onClearShortlist: () => void;
}) {
	const isFreeHit = normaliseActiveChip(activeChip) === "freehit";
	const picksBadgeLabel =
		picksGw !== null
			? `GW${picksGw} Picks (${ownedCount})`
			: `Imported Picks (${ownedCount})`;
	const picksBadgeTitle = describePicksProvenance(
		picksGw !== null
			? freeHitGw !== null
				? `Imported GW${picksGw} permanent squad, which returns after the GW${freeHitGw} Free Hit.`
				: isFreeHit
					? `Imported GW${picksGw} Free Hit picks and bank reflect a temporary squad rather than the permanent squad.`
					: `Imported GW${picksGw} deadline snapshot.`
			: "Imported deadline snapshot.",
		autosubsReverted,
		picksGw,
	);
	const showFormLensControls = tab === "form" && !isSquadViewActive;

	return (
		<>
			<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					{showFormLensControls ? (
						<>
							<fieldset className="inline-flex min-w-0 rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
								<legend className="sr-only">Table Lens</legend>
								{FORM_TABLE_LENSES.map((lens) => (
									<button
										key={lens.id}
										type="button"
										aria-pressed={formLens === lens.id}
										className={`cursor-pointer rounded px-2.5 py-1 font-medium text-xs transition-colors ${
											formLens === lens.id
												? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
												: "text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
										}`}
										onClick={() => onSelectFormLens(lens.id)}
									>
										{lens.label}
									</button>
								))}
							</fieldset>

							{formLens === "rates" ? (
								<div className="inline-flex flex-wrap items-center gap-3 rounded-md border border-zinc-200 bg-white px-2.5 py-1 dark:border-zinc-800 dark:bg-zinc-900">
									{ATTACKING_METRICS.map((metric) => (
										<label
											key={metric}
											className="flex cursor-pointer items-center gap-1 text-xs text-zinc-800 dark:text-zinc-200"
										>
											<input
												type="checkbox"
												className="accent-blue-600 dark:accent-blue-400"
												checked={attackingMetrics[metric]}
												disabled={
													attackingMetrics[metric] &&
													enabledAttackingMetricCount === 1
												}
												onChange={() => onToggleAttackingMetric(metric)}
											/>
											{ATTACKING_METRIC_LABELS[metric]}
										</label>
									))}
								</div>
							) : null}

							{formLens === "actuals" ? (
								<div className="inline-flex flex-wrap items-center gap-3 rounded-md border border-zinc-200 bg-white px-2.5 py-1 dark:border-zinc-800 dark:bg-zinc-900">
									{ACTUAL_COMPARISONS.map((comparison) => (
										<label
											key={comparison}
											className="flex cursor-pointer items-center gap-1 text-xs text-zinc-800 dark:text-zinc-200"
										>
											<input
												type="checkbox"
												className="accent-blue-600 dark:accent-blue-400"
												checked={actualComparisons[comparison]}
												disabled={
													actualComparisons[comparison] &&
													enabledActualComparisonCount === 1
												}
												onChange={() => onToggleActualComparison(comparison)}
											/>
											{ACTUAL_COMPARISON_LABELS[comparison]}
										</label>
									))}
								</div>
							) : null}

							{/* A 200-point scatter is unreadable at phone widths. */}
							<button
								type="button"
								aria-controls="form-scatter-chart"
								aria-expanded={isScatterOpen}
								className={`hidden cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium text-xs transition-colors sm:inline-flex ${
									isScatterOpen
										? "border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
										: "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
								}`}
								onClick={onToggleScatter}
							>
								<ChartScatter size={14} strokeWidth={1.75} aria-hidden="true" />
								<span>{isScatterOpen ? "Hide Chart" : "Show Chart"}</span>
							</button>
						</>
					) : null}
				</div>

				<div className="ml-auto flex flex-wrap items-center gap-2">
					{fplTeamId !== null &&
					!teamImportError &&
					!teamImportPending &&
					hasImportedTeam ? (
						<span
							title={picksBadgeTitle}
							className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 font-medium text-sky-800 text-xs dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200"
						>
							{picksBadgeLabel}
							<InfoTooltip text={picksBadgeTitle} />
						</span>
					) : null}
					{fplTeamId !== null &&
					!teamImportError &&
					!teamImportPending &&
					hasImportedTeam &&
					isFreeHit ? (
						<span
							title={
								freeHitGw !== null
									? `GW${freeHitGw} used a Free Hit chip, so planning uses the permanent squad${picksGw !== null ? ` returning from GW${picksGw}` : ""}.`
									: picksGw !== null
										? `GW${picksGw} used a Free Hit chip; these picks and the imported bank reflect a temporary squad rather than the manager's permanent squad.`
										: "Free Hit chip played; these picks and the imported bank reflect a temporary squad rather than the manager's permanent squad."
							}
							className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 font-medium text-amber-800 text-xs dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
						>
							Free Hit
						</span>
					) : null}
					{fplTeamId !== null ? (
						<fieldset className="inline-flex min-w-0 rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
							<legend className="sr-only">Imported Team Filter</legend>
							{(
								[
									["all", "All"] as const,
									["owned", `In Picks (${ownedCount})`] as const,
									["not-owned", "Not in Picks"] as const,
								] satisfies Array<readonly [OwnershipFilter, string]>
							).map(([value, label]) => (
								<button
									key={value}
									type="button"
									aria-pressed={ownershipFilter === value}
									disabled={!hasImportedTeam && value !== "all"}
									className={`rounded px-2.5 py-1 font-medium text-xs ${
										ownershipFilter === value
											? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
											: "text-zinc-600 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600"
									}`}
									onClick={() => onSelectOwnershipFilter(value)}
								>
									{label}
								</button>
							))}
						</fieldset>
					) : null}
					<button
						type="button"
						aria-pressed={isShortlistViewActive}
						disabled={shortlistCount === 0}
						className={`rounded-md border px-2.5 py-1 font-medium text-xs transition-colors ${
							isShortlistViewActive
								? "border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
								: "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:border-zinc-200 disabled:text-zinc-300 disabled:hover:bg-white dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:disabled:border-zinc-800 dark:disabled:text-zinc-600 dark:disabled:hover:bg-zinc-900"
						}`}
						onClick={onToggleShortlistView}
					>
						Shortlisted ({shortlistCount})
					</button>
					<button
						type="button"
						className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
						onClick={onOpenCompare}
					>
						Compare Players
					</button>
				</div>
			</div>

			{isShortlistViewActive ? (
				<div className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-1.5 dark:border-amber-800/70 dark:bg-amber-950/50">
					<p className="font-medium text-amber-900 text-xs sm:text-sm dark:text-amber-200">
						{shortlistSummary}
					</p>
					<div className="flex gap-2">
						<button
							type="button"
							className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 text-xs hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200 dark:hover:bg-amber-900"
							onClick={onExitShortlistView}
						>
							Show All
						</button>
						<button
							type="button"
							className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 text-xs hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200 dark:hover:bg-amber-900"
							onClick={onClearShortlist}
						>
							Clear Shortlist
						</button>
					</div>
				</div>
			) : null}
		</>
	);
}
