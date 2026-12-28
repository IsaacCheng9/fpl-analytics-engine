import { useId } from "react";
import { fmtNum } from "../lib/format";
import type {
	CaptainCandidate,
	SquadMetric,
	StartSitCue,
	StartSitPlayerRef,
} from "../lib/squadInsights";
import { fixtureClass, flagClass, formatFdrValue } from "./squadDisplay";

// Label a cue's projection in the squad's unit. Goalkeepers have no meaningful
// xGI, so only show theirs in points.
function cueProjection(player: StartSitPlayerRef, metric: SquadMetric): string {
	if (
		player.projection === null ||
		(metric === "xgi" && player.position === "GK")
	) {
		return "";
	}
	return metric === "points"
		? ` (${fmtNum(player.projection, 1)} xPts)`
		: ` (${fmtNum(player.projection)} xGI)`;
}

export function SquadInsightsPanel({
	captainCandidates,
	captainMetric,
	startSitCues,
	metric,
	seasonOver,
	onPlayerClick,
}: {
	captainCandidates: CaptainCandidate[];
	captainMetric: SquadMetric;
	startSitCues: StartSitCue[];
	metric: SquadMetric;
	seasonOver: boolean;
	onPlayerClick: (element: number) => void;
}) {
	const captaincyHeadingId = useId();
	const startSitHeadingId = useId();
	const captainUsesPoints = captainMetric === "points";

	return (
		<div className="grid gap-3 md:grid-cols-2">
			<section
				aria-labelledby={captaincyHeadingId}
				className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-950/60"
			>
				<div className="flex items-baseline justify-between gap-2">
					<h3
						id={captaincyHeadingId}
						className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200"
					>
						Captaincy Shortlist
					</h3>
					<span
						title={
							captainUsesPoints
								? "Expected FPL points for the next gameweek, accounting for double gameweeks, opponent and venue adjustments, appearance, clean sheets, DefCon, and bonus"
								: "Projected xGI across next-gameweek fixtures. Shown because expected points do not cover this gameweek"
						}
						className="text-[11px] text-zinc-500 dark:text-zinc-400"
					>
						{captainUsesPoints
							? "Starting XI by Next-GW Expected Points"
							: "Starting XI by Next-GW Projected xGI"}
					</span>
				</div>
				{captainCandidates.length === 0 ? (
					<p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
						{seasonOver
							? "No gameweeks remain to pick a captain for this season."
							: captainUsesPoints
								? "No eligible Starting XI captaincy candidates with expected points."
								: "No eligible Starting XI captaincy candidates with projected xGI."}
					</p>
				) : (
					<ol className="mt-2 space-y-1.5 text-sm">
						{captainCandidates.map((candidate, index) => (
							<li
								key={candidate.element}
								className="flex flex-wrap items-center justify-between gap-2"
							>
								<span className="inline-flex items-center gap-1.5">
									<button
										type="button"
										className="cursor-pointer text-left font-medium text-zinc-900 tabular-nums hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-zinc-100"
										onClick={() => onPlayerClick(candidate.element)}
									>
										{`${index + 1}. ${candidate.webName}`}
									</button>
									{candidate.isCurrentCaptain ? (
										<span
											title="Current captain"
											className="rounded bg-zinc-900 px-1.5 py-0.5 font-semibold text-[10px] text-white dark:bg-zinc-100 dark:text-zinc-900"
										>
											<span aria-hidden="true">C</span>
											<span className="sr-only">Current captain</span>
										</span>
									) : null}
									{candidate.isDoubtful ? (
										<span
											className={`rounded-full border px-1.5 py-0.5 font-medium text-[11px] ${flagClass.watch}`}
										>
											Doubtful
										</span>
									) : null}
								</span>
								<span className="inline-flex items-center gap-2 text-xs tabular-nums">
									{candidate.nextFixtureLabel ? (
										<span className={fixtureClass(candidate.nextFdr)}>
											{candidate.nextFixtureLabel}
											{candidate.nextFdr != null
												? ` (FDR ${formatFdrValue(candidate.nextFdr)})`
												: ""}
										</span>
									) : candidate.nextFdr != null ? (
										<span className={fixtureClass(candidate.nextFdr)}>
											FDR {formatFdrValue(candidate.nextFdr)}
										</span>
									) : null}
									<span className="font-semibold text-zinc-900 dark:text-zinc-100">
										{candidate.metric === "points"
											? `${fmtNum(candidate.projection, 1)} xPts`
											: `${fmtNum(candidate.projection)} xGI`}
									</span>
								</span>
							</li>
						))}
					</ol>
				)}
			</section>

			<section
				aria-labelledby={startSitHeadingId}
				className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-950/60"
			>
				<div className="flex items-baseline justify-between gap-2">
					<h3
						id={startSitHeadingId}
						className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200"
					>
						Start / Sit Watch
					</h3>
					<span
						title={
							metric === "points"
								? "Expected FPL points (xPts) compare defenders and attackers fairly. Swaps need a gain of at least 0.5"
								: "Swaps need a gain of at least 0.10 projected xGI. Shown because expected points do not cover this gameweek"
						}
						className="text-[11px] text-zinc-500 dark:text-zinc-400"
					>
						Bench vs Starting XI by{" "}
						{metric === "points" ? "Expected Points" : "Projected xGI"}
					</span>
				</div>
				{startSitCues.length === 0 ? (
					<p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
						{seasonOver
							? "No gameweeks remain to pick a team for this season."
							: "Starting XI aligns with current projections and availability."}
					</p>
				) : (
					<ul className="mt-2 space-y-1.5 text-xs text-zinc-700 dark:text-zinc-300">
						{startSitCues.map((cue) => {
							const key = `${cue.reason}-${cue.bench.element}-${cue.starter.element}`;

							if (cue.reason === "unavailable") {
								return (
									<li key={key} className="flex items-baseline gap-1.5">
										<span
											className={`shrink-0 rounded-full border px-1.5 py-0.5 font-medium text-[10px] ${flagClass.risk}`}
										>
											Cover
										</span>
										<span>
											Cover for{" "}
											<button
												type="button"
												aria-label={`Inspect ${cue.starter.webName}`}
												className="cursor-pointer font-medium text-zinc-900 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-zinc-100"
												onClick={() => onPlayerClick(cue.starter.element)}
											>
												{cue.starter.webName}
											</button>
											{cue.starterIssue ? ` (${cue.starterIssue})` : ""}: start{" "}
											<button
												type="button"
												aria-label={`Inspect ${cue.bench.webName}`}
												className="cursor-pointer font-medium text-zinc-900 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-zinc-100"
												onClick={() => onPlayerClick(cue.bench.element)}
											>
												{cue.bench.webName}
											</button>
											{cueProjection(cue.bench, cue.metric)}
											{cue.bench.isDoubtful ? (
												<span
													className={`ml-1.5 inline-flex rounded-full border px-1.5 py-0.5 font-medium text-[10px] ${flagClass.watch}`}
												>
													Doubtful
												</span>
											) : null}
										</span>
									</li>
								);
							}

							return (
								<li key={key} className="flex items-baseline gap-1.5">
									<span
										className={`shrink-0 rounded-full border px-1.5 py-0.5 font-medium text-[10px] ${flagClass.good}`}
									>
										Swap
									</span>
									<span>
										Start{" "}
										<button
											type="button"
											aria-label={`Inspect ${cue.bench.webName}`}
											className="cursor-pointer font-medium text-zinc-900 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-zinc-100"
											onClick={() => onPlayerClick(cue.bench.element)}
										>
											{cue.bench.webName}
										</button>
										{cueProjection(cue.bench, cue.metric)} over{" "}
										<button
											type="button"
											aria-label={`Inspect ${cue.starter.webName}`}
											className="cursor-pointer font-medium text-zinc-900 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500 dark:text-zinc-100"
											onClick={() => onPlayerClick(cue.starter.element)}
										>
											{cue.starter.webName}
										</button>
										{cueProjection(cue.starter, cue.metric)}
									</span>
								</li>
							);
						})}
					</ul>
				)}
			</section>
		</div>
	);
}
