import { X } from "lucide-react";
import type { ReactNode } from "react";
import { fmtPrice } from "../lib/format";
import { TAB_LABELS, TABS, type Tab } from "../state";
import { InfoTooltip } from "./InfoTooltip";

export function DashboardHeader({
	tab,
	isSquadViewActive,
	asOfGw,
	latestGw,
	fplTeamId,
	teamImportPending,
	teamImportError,
	hasImportedTeam,
	ownedCount,
	freeTransfers,
	effectiveBank,
	themeToggle,
	onSelectTab,
	onSelectMySquad,
	onClearFplTeam,
}: {
	tab: Tab;
	isSquadViewActive: boolean;
	asOfGw: number | null;
	latestGw: number;
	fplTeamId: number | null;
	teamImportPending: boolean;
	teamImportError: boolean;
	hasImportedTeam: boolean;
	ownedCount: number;
	freeTransfers: number | null;
	effectiveBank: number | null;
	themeToggle: ReactNode;
	onSelectTab: (value: Tab) => void;
	onSelectMySquad: () => void;
	onClearFplTeam: () => void;
}) {
	const displayedGw = asOfGw ?? latestGw;
	const isHistorical = asOfGw !== null;
	const methodologyNote =
		tab === "evidence"
			? "Surfaces backtested evidence for the scouting signals by replaying historic as-of gameweeks and scoring them against what happened next, with no look-ahead."
			: `Attacking Form ranks players by projected xGI per match - an estimated underlying rate, pulled towards last season's, times expected minutes. DefCon Form ranks recent hit rates, DefCon Probability ranks the calibrated chance of a hit given 60+ minutes, and Club Form shows whose attack or defence has shifted against its season baseline. Figures are point-in-time as of GW ${displayedGw}: only matches up to and including that gameweek are counted, with no look-ahead.`;

	const teamSummaryParts =
		fplTeamId !== null && hasImportedTeam
			? [
					`ID ${fplTeamId}`,
					...(freeTransfers !== null ? [`${freeTransfers} FT`] : []),
					...(effectiveBank !== null ? [fmtPrice(effectiveBank)] : []),
				]
			: [];

	const tabClass = (active: boolean) =>
		`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 font-medium text-xs sm:text-sm transition-colors ${
			active
				? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
				: "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
		}`;

	return (
		<header className="mb-2 border-zinc-200 border-b pb-2 dark:border-zinc-800">
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
				<div className="flex shrink-0 items-center gap-1.5">
					<h1 className="whitespace-nowrap font-semibold text-base tracking-tight sm:text-lg">
						FPL Analytics Engine
					</h1>
					<InfoTooltip
						text={methodologyNote}
						label="Methodology and point-in-time notes"
						maxWidthPx={360}
					/>
				</div>

				<div className="flex shrink-0 items-center gap-2 xl:order-3">
					{tab !== "evidence" ? (
						<span
							title={
								isHistorical
									? `Viewing point-in-time snapshot as of GW ${displayedGw} (no look-ahead)`
									: `Latest point-in-time snapshot: GW ${displayedGw}`
							}
							className={`inline-flex shrink-0 items-center rounded-md border px-2 py-1 font-medium text-xs tabular-nums ${
								isHistorical
									? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
									: "border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
							}`}
						>
							GW {displayedGw}
						</span>
					) : null}

					{fplTeamId !== null ? (
						teamImportError ? (
							<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-1 font-medium text-red-700 text-xs dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
								<span>Team Import Failed</span>
								<button
									type="button"
									aria-label="Clear imported team"
									title="Clear imported team"
									className="rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900/60"
									onClick={onClearFplTeam}
								>
									<X size={12} strokeWidth={2} aria-hidden="true" />
								</button>
							</span>
						) : teamImportPending ? (
							<span className="inline-flex shrink-0 items-center rounded-md border border-sky-200 bg-sky-50 px-2 py-1 font-medium text-sky-800 text-xs dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200">
								Loading Team...
							</span>
						) : hasImportedTeam ? (
							<span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-200 bg-sky-50 py-1 pr-1 pl-2 font-medium text-sky-900 text-xs dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200">
								<button
									type="button"
									className="cursor-pointer whitespace-nowrap hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500"
									title="Open My Squad"
									onClick={onSelectMySquad}
								>
									{teamSummaryParts.join(" \u00b7 ")}
								</button>
								<button
									type="button"
									aria-label="Clear imported team"
									title="Clear imported team"
									className="cursor-pointer rounded p-0.5 text-sky-700 hover:bg-sky-100 hover:text-sky-950 dark:text-sky-300 dark:hover:bg-sky-900/60 dark:hover:text-sky-100"
									onClick={onClearFplTeam}
								>
									<X size={12} strokeWidth={2} aria-hidden="true" />
								</button>
							</span>
						) : null
					) : null}

					{themeToggle}
				</div>

				{/* Scroll the tabs sideways on narrow screens rather than widening the page;
				    the padding keeps the focus rings from being clipped. */}
				<div
					role="tablist"
					aria-label="Dashboard Views"
					className="order-3 flex w-full items-center gap-1 overflow-x-auto p-px xl:order-2 xl:w-auto"
				>
					<button
						type="button"
						role="tab"
						aria-selected={isSquadViewActive}
						onClick={onSelectMySquad}
						className={tabClass(isSquadViewActive)}
					>
						{hasImportedTeam ? `My Squad (${ownedCount})` : "My Squad"}
					</button>
					{TABS.map((value) => {
						const isActive = !isSquadViewActive && tab === value;
						return (
							<button
								key={value}
								type="button"
								role="tab"
								aria-selected={isActive}
								onClick={() => onSelectTab(value)}
								className={tabClass(isActive)}
							>
								{TAB_LABELS[value]}
							</button>
						);
					})}
				</div>
			</div>
		</header>
	);
}
