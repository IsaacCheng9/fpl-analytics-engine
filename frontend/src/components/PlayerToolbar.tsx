import { normaliseActiveChip } from "../lib/fplChip";
import { describePicksProvenance } from "../lib/picksProvenance";
import type { OwnershipFilter } from "../state";
import { InfoTooltip } from "./InfoTooltip";

export function PlayerToolbar({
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
	isAllPlayersViewActive,
	isSquadViewActive,
	isShortlistViewActive,
	shortlistSummary,
	onSelectOwnershipFilter,
	onOpenCompare,
	onSelectAllPlayers,
	onSelectSquadView,
	onSelectShortlistView,
	onExitShortlistView,
	onClearShortlist,
}: {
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
	isAllPlayersViewActive: boolean;
	isSquadViewActive: boolean;
	isShortlistViewActive: boolean;
	shortlistSummary: string;
	onSelectOwnershipFilter: (value: OwnershipFilter) => void;
	onOpenCompare: () => void;
	onSelectAllPlayers: () => void;
	onSelectSquadView: () => void;
	onSelectShortlistView: () => void;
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

	return (
		<>
			<div className="mb-3 flex flex-wrap items-center justify-between gap-3">
				<p className="hidden text-sm text-zinc-500 sm:block dark:text-zinc-400">
					Click a player row to open the detailed stats view.
				</p>
				<div className="flex flex-wrap items-center gap-2">
					{fplTeamId !== null ? (
						<span
							title={
								teamImportError || teamImportPending
									? undefined
									: picksBadgeTitle
							}
							className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 font-medium text-xs ${
								teamImportError
									? "border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300"
									: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200"
							}`}
						>
							{teamImportError
								? "Team Import Failed"
								: teamImportPending
									? "Loading Team..."
									: picksBadgeLabel}
							{!teamImportError && !teamImportPending ? (
								<InfoTooltip text={picksBadgeTitle} />
							) : null}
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
							className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 text-xs dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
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
									className={`rounded px-3 py-1.5 font-medium text-sm ${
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
						className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 font-medium text-sm text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
						onClick={onOpenCompare}
					>
						Compare Players
					</button>
					<fieldset className="inline-flex min-w-0 rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
						<legend className="sr-only">Player View</legend>
						<button
							type="button"
							aria-pressed={isAllPlayersViewActive}
							className={`rounded px-3 py-1.5 font-medium text-sm ${
								isAllPlayersViewActive
									? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
									: "text-zinc-600 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800"
							}`}
							onClick={onSelectAllPlayers}
						>
							All Players
						</button>
						<button
							type="button"
							aria-pressed={isSquadViewActive}
							disabled={!hasImportedTeam}
							className={`rounded px-3 py-1.5 font-medium text-sm ${
								isSquadViewActive
									? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
									: "text-zinc-600 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600"
							}`}
							onClick={onSelectSquadView}
						>
							Squad View ({ownedCount})
						</button>
						<button
							type="button"
							aria-pressed={isShortlistViewActive}
							disabled={shortlistCount === 0}
							className={`rounded px-3 py-1.5 font-medium text-sm ${
								isShortlistViewActive
									? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
									: "text-zinc-600 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent dark:text-zinc-300 dark:hover:bg-zinc-800 dark:disabled:text-zinc-600"
							}`}
							onClick={onSelectShortlistView}
						>
							Shortlisted ({shortlistCount})
						</button>
					</fieldset>
				</div>
			</div>

			{isShortlistViewActive ? (
				<div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800/70 dark:bg-amber-950/50">
					<p className="font-medium text-amber-900 text-sm dark:text-amber-200">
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
