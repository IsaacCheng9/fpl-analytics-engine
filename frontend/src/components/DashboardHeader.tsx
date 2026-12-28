import type { ReactNode } from "react";
import { TAB_LABELS, TABS, type Tab } from "../state";

export function DashboardHeader({
	tab,
	asOfGw,
	latestGw,
	themeToggle,
	onSelectTab,
}: {
	tab: Tab;
	asOfGw: number | null;
	latestGw: number;
	themeToggle: ReactNode;
	onSelectTab: (value: Tab) => void;
}) {
	return (
		<>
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
							Surfaces backtested evidence for the scouting signals by replaying
							historic as-of gameweeks and scoring them against what happened
							next, with no look-ahead.
						</>
					) : (
						<>
							Attacking Form ranks players by projected xGI per match {"\u2013"}{" "}
							an estimated underlying rate, pulled towards last season's, times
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
						onClick={() => onSelectTab(value)}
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
		</>
	);
}
