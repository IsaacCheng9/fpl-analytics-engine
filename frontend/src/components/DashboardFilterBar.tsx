import { SlidersHorizontal } from "lucide-react";
import { type RefObject, useState } from "react";
import type { Position } from "../api";
import {
	ACTUAL_COMPARISON_LABELS,
	ACTUAL_COMPARISONS,
	type ActualComparison,
	type ActualComparisonVisibility,
	ATTACKING_METRIC_LABELS,
	ATTACKING_METRICS,
	type AttackingMetric,
	type AttackingMetricVisibility,
	type AttackingThreatFilters,
	type AttackingThreatPeriod,
	type ClubColumnGroup,
	type ClubColumnVisibility,
	FILTER_PRESETS,
	type FilterPreset,
	HIT_RATES,
	isPlayerTab,
	POSITIONS,
	type Tab,
	type TransferFilters,
} from "../state";
import { inputClass, labelClass } from "../styles";
import { AttackingThreatFilterFields } from "./AttackingThreatFilterFields";
import { ClubColumnChooser } from "./ClubColumnChooser";
import { InfoTooltip } from "./InfoTooltip";
import { TransferFilterFields } from "./TransferFilterFields";
import { WindowSizeControl } from "./WindowSizeControl";

export function DashboardFilterBar({
	tab,
	playerSearch,
	position,
	teamFilter,
	teamOptions,
	clubColumnVisibility,
	clubColumnCount,
	attackingMetrics,
	enabledAttackingMetricCount,
	actualComparisons,
	minHitRate,
	minGames,
	windowSize,
	maxWindow,
	asOfGw,
	latestGw,
	fplTeamId,
	fplTeamResetKey = 0,
	fplTeamInputRef,
	promptTeamImport = false,
	onDismissTeamImportPrompt,
	showMoreFilters,
	hasMoreFilters,
	moreFilterCount,
	attackingThreatFilters,
	hasActiveAttackingThreatFilters,
	transferFilters,
	minMinutes,
	hasActiveTransferFilters,
	onPlayerSearchChange,
	onPositionChange,
	onTeamFilterChange,
	onToggleClubColumnGroup,
	onResetClubColumns,
	onToggleAttackingMetric,
	onToggleActualComparison,
	onMinHitRateChange,
	onMinGamesChange,
	onWindowSizeChange,
	onAsOfGwChange,
	onImportFplTeam,
	onClearFplTeam,
	onToggleMoreFilters,
	onApplyFilterPreset,
	onAttackingThreatFilterChange,
	onResetAttackingThreatFilters,
	onTransferFilterChange,
	onMinMinutesChange,
	onResetTransferFilters,
}: {
	tab: Tab;
	playerSearch: string;
	position: Position | "";
	teamFilter: string;
	teamOptions: string[];
	clubColumnVisibility: ClubColumnVisibility;
	clubColumnCount: number;
	attackingMetrics: AttackingMetricVisibility;
	enabledAttackingMetricCount: number;
	actualComparisons: ActualComparisonVisibility;
	minHitRate: number;
	minGames: number;
	windowSize: number;
	maxWindow: number;
	asOfGw: number | null;
	latestGw: number;
	fplTeamId: number | null;
	fplTeamResetKey?: number;
	fplTeamInputRef?: RefObject<HTMLInputElement | null>;
	promptTeamImport?: boolean;
	onDismissTeamImportPrompt?: () => void;
	showMoreFilters: boolean;
	hasMoreFilters: boolean;
	moreFilterCount: number;
	attackingThreatFilters: AttackingThreatFilters;
	hasActiveAttackingThreatFilters: boolean;
	transferFilters: TransferFilters;
	minMinutes: number;
	hasActiveTransferFilters: boolean;
	onPlayerSearchChange: (value: string) => void;
	onPositionChange: (value: Position | "") => void;
	onTeamFilterChange: (value: string) => void;
	onToggleClubColumnGroup: (group: ClubColumnGroup) => void;
	onResetClubColumns: () => void;
	onToggleAttackingMetric: (metric: AttackingMetric) => void;
	onToggleActualComparison: (comparison: ActualComparison) => void;
	onMinHitRateChange: (value: number) => void;
	onMinGamesChange: (value: number | null) => void;
	onWindowSizeChange: (value: number | null) => void;
	onAsOfGwChange: (value: number | null) => void;
	onImportFplTeam: (teamId: number) => void;
	onClearFplTeam: () => void;
	onToggleMoreFilters: () => void;
	onApplyFilterPreset: (preset: FilterPreset) => void;
	onAttackingThreatFilterChange: (
		metric: AttackingMetric,
		period: AttackingThreatPeriod,
		value: number | null,
	) => void;
	onResetAttackingThreatFilters: () => void;
	onTransferFilterChange: <K extends keyof TransferFilters>(
		filter: K,
		value: TransferFilters[K],
	) => void;
	onMinMinutesChange: (value: number) => void;
	onResetTransferFilters: () => void;
}) {
	const showTransferFilters = isPlayerTab(tab);
	// Keep the team ID draft local so typing digits never re-renders App,
	// DataTable, or FormScatter; resync when fplTeamId or history state changes.
	const [fplTeamInput, setFplTeamInput] = useState(
		() => fplTeamId?.toString() ?? "",
	);
	const [prevTeamSync, setPrevTeamSync] = useState({
		fplTeamId,
		fplTeamResetKey,
	});
	if (
		prevTeamSync.fplTeamId !== fplTeamId ||
		prevTeamSync.fplTeamResetKey !== fplTeamResetKey
	) {
		setPrevTeamSync({ fplTeamId, fplTeamResetKey });
		setFplTeamInput(fplTeamId?.toString() ?? "");
	}
	const parsedFplTeamInput = Number(fplTeamInput);
	const canImportFplTeam =
		Number.isInteger(parsedFplTeamInput) && parsedFplTeamInput > 0;

	return (
		<div
			className={`mb-2.5 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900 ${
				tab === "evidence" ? "hidden" : ""
			}`}
		>
			<div className="flex flex-wrap items-end gap-x-3 gap-y-2">
				{isPlayerTab(tab) && (
					<>
						<label className={labelClass}>
							Player
							<input
								type="search"
								placeholder="e.g. Saka"
								className={`${inputClass} w-36`}
								value={playerSearch}
								onChange={(e) => onPlayerSearchChange(e.target.value)}
							/>
						</label>

						<label className={labelClass}>
							Position
							<select
								className={inputClass}
								value={position}
								onChange={(e) =>
									onPositionChange(e.target.value as Position | "")
								}
							>
								<option value="">All</option>
								{POSITIONS.map((p) => (
									<option key={p} value={p}>
										{p}
									</option>
								))}
							</select>
						</label>
					</>
				)}

				<label className={labelClass}>
					Team
					<select
						className={inputClass}
						value={teamFilter}
						onChange={(e) => onTeamFilterChange(e.target.value)}
					>
						<option value="">All</option>
						{teamOptions.map((team) => (
							<option key={team} value={team}>
								{team}
							</option>
						))}
					</select>
				</label>

				{tab === "clubs" && (
					<ClubColumnChooser
						visibility={clubColumnVisibility}
						columnCount={clubColumnCount}
						onToggle={onToggleClubColumnGroup}
						onReset={onResetClubColumns}
					/>
				)}

				{tab === "form" && (
					<div className={labelClass}>
						<span>Metrics</span>
						<div className="mt-1 flex min-h-[34px] flex-wrap items-center gap-x-4 gap-y-1.5">
							{ATTACKING_METRICS.map((metric) => (
								<label
									key={metric}
									className="flex items-center gap-1 text-xs text-zinc-900 dark:text-zinc-100"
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
							{ACTUAL_COMPARISONS.map((comparison) => (
								<label
									key={comparison}
									className="flex items-center gap-1 text-xs text-zinc-900 dark:text-zinc-100"
								>
									<input
										type="checkbox"
										className="accent-blue-600 dark:accent-blue-400"
										checked={actualComparisons[comparison]}
										onChange={() => onToggleActualComparison(comparison)}
									/>
									{ACTUAL_COMPARISON_LABELS[comparison]}
								</label>
							))}
						</div>
					</div>
				)}

				{tab === "defcon" && (
					<label className={labelClass}>
						Min Hit Rate
						<select
							className={inputClass}
							value={minHitRate}
							onChange={(e) => onMinHitRateChange(Number(e.target.value))}
						>
							{HIT_RATES.map((rate) => (
								<option key={rate} value={rate}>
									{Math.round(rate * 100)}%
								</option>
							))}
						</select>
					</label>
				)}

				{tab === "defconProb" && (
					<label className={labelClass}>
						Min Games
						<input
							type="number"
							min={0}
							className={`${inputClass} w-24`}
							value={minGames}
							onChange={(e) => onMinGamesChange(Number(e.target.value))}
						/>
					</label>
				)}

				{tab !== "defconProb" && (
					<WindowSizeControl
						value={windowSize}
						max={maxWindow}
						onChange={onWindowSizeChange}
					/>
				)}

				<div className={labelClass}>
					<span className="flex items-center gap-1">
						<label htmlFor="as-of-gw">As Of GW</label>
						<InfoTooltip text="Evaluate form as of this gameweek. Only matches up to and including it are counted, so there is no look-ahead. Current ownership, availability, yellow cards, and set-piece duties are excluded - they always use the present-day snapshot." />
					</span>
					<select
						id="as-of-gw"
						className={inputClass}
						value={asOfGw ?? ""}
						onChange={(e) =>
							onAsOfGwChange(
								e.target.value === "" ? null : Number(e.target.value),
							)
						}
					>
						<option value="">Latest ({latestGw})</option>
						{Array.from({ length: latestGw }, (_, i) => latestGw - i).map(
							(gw) => (
								<option key={gw} value={gw}>
									{gw}
								</option>
							),
						)}
					</select>
				</div>

				{isPlayerTab(tab) ? (
					<form
						// Phones keep team import with the folded filters to save vertical space.
						className={`items-end gap-2 sm:flex ${showMoreFilters || promptTeamImport ? "flex" : "hidden"}`}
						onSubmit={(event) => {
							event.preventDefault();
							if (canImportFplTeam) {
								onImportFplTeam(parsedFplTeamInput);
							}
						}}
					>
						<label className={labelClass}>
							FPL Team ID
							<input
								ref={fplTeamInputRef}
								type="number"
								min={1}
								inputMode="numeric"
								placeholder="e.g. 12345"
								className={`${inputClass} w-28 ${
									promptTeamImport
										? "ring-2 ring-sky-500 dark:ring-sky-400"
										: ""
								}`}
								value={fplTeamInput}
								onChange={(event) => {
									setFplTeamInput(event.target.value);
									if (promptTeamImport) {
										onDismissTeamImportPrompt?.();
									}
								}}
							/>
						</label>
						<button
							type="submit"
							disabled={!canImportFplTeam}
							className="rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-sm text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-white dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600 dark:disabled:hover:bg-zinc-900"
						>
							Import
						</button>
						{fplTeamId !== null ? (
							<button
								type="button"
								className="rounded-md px-2 py-1 font-medium text-sm text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
								onClick={() => {
									setFplTeamInput("");
									onClearFplTeam();
								}}
							>
								Clear
							</button>
						) : null}
					</form>
				) : null}

				{hasMoreFilters ? (
					<button
						type="button"
						aria-expanded={showMoreFilters}
						aria-controls="more-filters"
						className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium text-sm transition-colors ${
							showMoreFilters || moreFilterCount > 0
								? "border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
								: "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
						}`}
						onClick={onToggleMoreFilters}
					>
						<SlidersHorizontal
							size={14}
							strokeWidth={1.75}
							aria-hidden="true"
						/>
						<span>
							Filters
							{moreFilterCount > 0 ? ` (${moreFilterCount})` : ""}
						</span>
					</button>
				) : null}
			</div>
			{tab === "form" ? (
				<div className="mt-2 flex flex-wrap items-center gap-1.5 border-zinc-100 border-t pt-2 dark:border-zinc-800">
					<span className="mr-1 font-medium text-xs text-zinc-500 dark:text-zinc-400">
						Presets
					</span>
					{FILTER_PRESETS.map((preset) => (
						<button
							key={preset.id}
							type="button"
							className="cursor-pointer rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 font-medium text-xs text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
							onClick={() => onApplyFilterPreset(preset.id)}
						>
							{preset.label}
						</button>
					))}
				</div>
			) : null}
			{promptTeamImport && fplTeamId === null ? (
				<p
					role="status"
					className="mt-2 text-sky-700 text-xs dark:text-sky-300"
				>
					Enter your FPL Team ID and click Import to open My Squad.
				</p>
			) : null}
			{hasMoreFilters && showMoreFilters ? (
				<div id="more-filters">
					<div className="mt-3 grid gap-6 border-zinc-100 border-t pt-3 xl:grid-cols-[auto_1fr] dark:border-zinc-800">
						{tab === "form" ? (
							<AttackingThreatFilterFields
								filters={attackingThreatFilters}
								visibleMetrics={attackingMetrics}
								hasActiveFilters={hasActiveAttackingThreatFilters}
								onChange={onAttackingThreatFilterChange}
								onReset={onResetAttackingThreatFilters}
							/>
						) : null}
						{showTransferFilters ? (
							<TransferFilterFields
								filters={transferFilters}
								minMinutes={minMinutes}
								showMinMinutes={tab !== "defconProb"}
								hasActiveFilters={hasActiveTransferFilters}
								onFilterChange={onTransferFilterChange}
								onMinMinutesChange={onMinMinutesChange}
								onReset={onResetTransferFilters}
							/>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	);
}
