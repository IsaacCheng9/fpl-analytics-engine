import { fmtNum } from "../lib/format";
import {
	effectiveProjection,
	type SquadMetric,
	squadMetric,
} from "../lib/squadInsights";
import {
	actionableNextFdr,
	type SquadOverviewRow,
} from "../lib/squadOverviewSort";
import { SQUAD_BANK_MAX, SQUAD_BANK_MIN } from "../state";
import { fieldClass } from "../styles";
import { fixtureClass } from "./squadDisplay";

export type SquadSummary = {
	metric: SquadMetric;
	projectedTotal: number | null;
	projectedCount: number;
	startingCount: number;
	riskPlayers: number;
	watchPlayers: number;
	avgNextFdr: number | null;
	fdrCount: number;
};

export function summarizeSquad(
	startingRows: SquadOverviewRow[],
	benchRows: SquadOverviewRow[],
	nextGw: number | null,
	projectionGw: number | null,
): SquadSummary {
	const metric = squadMetric([...startingRows, ...benchRows], projectionGw);
	let projectedSum = 0;
	let projectedCount = 0;
	let fdrSum = 0;
	let fdrCount = 0;
	for (const row of startingRows) {
		const projection = effectiveProjection(row, projectionGw, metric);
		if (projection !== null) {
			projectedSum += projection;
			projectedCount += 1;
		}
		const nextFdr = actionableNextFdr(row.current, nextGw);
		if (nextFdr !== null) {
			fdrSum += nextFdr;
			fdrCount += 1;
		}
	}

	// Count each squad player once by highest severity (risk over watch).
	let riskPlayers = 0;
	let watchPlayers = 0;
	for (const row of [...startingRows, ...benchRows]) {
		if (row.flags.some((flag) => flag.tone === "risk")) {
			riskPlayers += 1;
		} else if (row.flags.some((flag) => flag.tone === "watch")) {
			watchPlayers += 1;
		}
	}

	return {
		metric,
		projectedTotal: projectedCount > 0 ? projectedSum : null,
		projectedCount,
		startingCount: startingRows.length,
		riskPlayers,
		watchPlayers,
		avgNextFdr: fdrCount > 0 ? fdrSum / fdrCount : null,
		fdrCount,
	};
}

export function SquadSummaryBar({
	summary,
	picksGw,
	bankInput,
	importedBank,
	showResetBank,
	onBankInputChange,
	onBankInputBlur,
	onResetBank,
}: {
	summary: SquadSummary;
	picksGw: number | null;
	bankInput: string;
	importedBank: number | null;
	showResetBank: boolean;
	onBankInputChange: (value: string) => void;
	onBankInputBlur: () => void;
	onResetBank: () => void;
}) {
	const usesPoints = summary.metric === "points";
	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-950/60">
			<div className="flex flex-wrap items-center gap-x-6 gap-y-2">
				<div>
					<div
						title={
							usesPoints
								? "Expected FPL points from goals, assists, minutes, clean sheets, DefCon, bonus, and saves, before captaincy. Totals every next-gameweek fixture, so doubles count twice and unavailable or blanking starters count as zero"
								: "Totals every next-gameweek fixture, so doubles count twice and unavailable or blanking starters count as zero. Shown because expected points do not cover this gameweek"
						}
						className="font-medium text-xs text-zinc-500 dark:text-zinc-400"
					>
						Starting XI Projected {usesPoints ? "Points" : "xGI"}
					</div>
					<div className="mt-0.5 flex items-baseline gap-1.5">
						<span className="font-semibold text-base text-zinc-900 dark:text-zinc-100">
							{fmtNum(summary.projectedTotal, usesPoints ? 1 : 2)}
						</span>
						{summary.startingCount > 0 &&
						summary.projectedCount < summary.startingCount ? (
							<span className="text-xs text-zinc-500 dark:text-zinc-400">
								({summary.projectedCount}/{summary.startingCount} with data)
							</span>
						) : null}
					</div>
				</div>

				<div>
					<div className="font-medium text-xs text-zinc-500 dark:text-zinc-400">
						Squad Flags
					</div>
					<div className="mt-0.5 text-sm">
						<span
							className={
								summary.riskPlayers > 0
									? "font-semibold text-red-700 dark:text-red-400"
									: "font-medium text-zinc-500 dark:text-zinc-400"
							}
						>
							{summary.riskPlayers} Risk
						</span>
						<span className="text-zinc-400 dark:text-zinc-500">, </span>
						<span
							className={
								summary.watchPlayers > 0
									? "font-semibold text-amber-700 dark:text-amber-400"
									: "font-medium text-zinc-500 dark:text-zinc-400"
							}
						>
							{summary.watchPlayers} Watch
						</span>
					</div>
				</div>

				<div>
					<div className="font-medium text-xs text-zinc-500 dark:text-zinc-400">
						Avg Next FDR (XI)
					</div>
					<div className="mt-0.5 flex items-baseline gap-1.5">
						<span
							className={`font-semibold text-base ${fixtureClass(summary.avgNextFdr)}`}
						>
							{fmtNum(summary.avgNextFdr, 1)}
						</span>
						{summary.startingCount > 0 &&
						summary.fdrCount < summary.startingCount ? (
							<span className="text-xs text-zinc-500 dark:text-zinc-400">
								({summary.fdrCount}/{summary.startingCount} with data)
							</span>
						) : null}
					</div>
				</div>
			</div>

			<div className="flex items-center gap-2">
				<label
					htmlFor="squad-bank-itb"
					title={
						picksGw !== null
							? `Money in the bank from the GW${picksGw} deadline snapshot, added to the outgoing player's selling price (estimated from the market price when unknown)`
							: "Money in the bank from the imported deadline snapshot, added to the outgoing player's selling price (estimated from the market price when unknown)"
					}
					className="font-medium text-xs text-zinc-600 dark:text-zinc-300"
				>
					Bank ({"\u00a3"}m){" "}
					<span className="font-normal text-zinc-400 dark:text-zinc-500">
						ITB
					</span>
				</label>
				<input
					id="squad-bank-itb"
					type="number"
					inputMode="decimal"
					step="0.1"
					min={SQUAD_BANK_MIN}
					max={SQUAD_BANK_MAX}
					placeholder="0.0"
					className={`${fieldClass} w-20`}
					value={bankInput}
					onChange={(event) => onBankInputChange(event.target.value)}
					onBlur={onBankInputBlur}
				/>
				{showResetBank && importedBank !== null ? (
					<button
						type="button"
						title={`Reset bank to imported \u00a3${importedBank.toFixed(1)}m`}
						className="cursor-pointer rounded-md border border-zinc-300 bg-white px-2 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
						onClick={onResetBank}
					>
						Reset
					</button>
				) : null}
			</div>
		</div>
	);
}
