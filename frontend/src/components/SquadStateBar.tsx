import type { FplChipAvailability } from "../api";

// Show the transfers and chips available next gameweek. Render nothing when
// FPL's entry history is unavailable, rather than implying that none remain.
export function SquadStateBar({
	freeTransfers,
	chipsRemaining,
}: {
	freeTransfers: number | null;
	chipsRemaining: FplChipAvailability[] | null;
}) {
	if (freeTransfers === null && chipsRemaining === null) {
		return null;
	}
	const expiryGw = chipsRemaining?.find(
		(chip) => chip.expires_gw !== null,
	)?.expires_gw;

	return (
		<div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
			{freeTransfers !== null ? (
				<div
					title="Estimated from past transfers and chips, before any transfers already made for the next gameweek"
					className="flex items-center gap-2"
				>
					<span className="font-medium text-zinc-500 dark:text-zinc-400">
						Free Transfers (Est.)
					</span>
					<span className="font-semibold text-sm text-zinc-900 dark:text-zinc-100">
						{freeTransfers} FT
					</span>
				</div>
			) : null}
			{chipsRemaining !== null ? (
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-medium text-zinc-500 dark:text-zinc-400">
						Chips Remaining
					</span>
					{chipsRemaining.length === 0 ? (
						<span className="text-zinc-700 dark:text-zinc-300">None</span>
					) : (
						chipsRemaining.map((chip) => {
							const isDeferred = chip.available_from_gw != null;
							return (
								<span
									key={chip.name}
									title={
										isDeferred
											? `${chip.label} cannot be played in consecutive gameweeks. Available again from GW${chip.available_from_gw}`
											: undefined
									}
									className={
										isDeferred
											? "rounded-full border border-dashed border-zinc-300 bg-zinc-100 px-2 py-0.5 font-medium text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
											: "rounded-full border border-zinc-200 bg-white px-2 py-0.5 font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
									}
								>
									{isDeferred
										? `${chip.label} (from GW${chip.available_from_gw})`
										: chip.label}
								</span>
							);
						})
					)}
					{expiryGw != null ? (
						<span
							title={`Chips not played by the GW${expiryGw} deadline are lost. A new set follows for the rest of the season`}
							className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
						>
							Expires GW{expiryGw}
						</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}
