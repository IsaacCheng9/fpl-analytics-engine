import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
	CurrentPlayerContext,
	DefconProbabilityPlayer,
	FormPlayer,
	FplChipAvailability,
	FplTeamPick,
} from "../api";
import {
	fmtNum,
	fmtPct,
	fmtPctPoints,
	fmtPrice,
	fmtTransferPrices,
} from "../lib/format";
import { formatChipLabel, normaliseActiveChip } from "../lib/fplChip";
import { describePicksProvenance } from "../lib/picksProvenance";
import {
	availabilityTooltip,
	cardRiskBadge,
	isUnavailableStatus,
	statusLabel,
} from "../lib/playerStatus";
import { defaultSellingPrice } from "../lib/replacement";
import {
	type CaptainCandidate,
	effectiveProjection,
	findStartSitCues,
	hasBlankNextGw,
	isSeasonOver,
	rankCaptainCandidates,
	resolvePlanningGw,
	type SquadMetric,
	type StartSitCue,
	type StartSitPlayerRef,
	squadMetric,
} from "../lib/squadInsights";
import {
	actionableNextFdr,
	nextSquadSortState,
	type SquadFlag,
	type SquadOverviewRow,
	type SquadSortColumn,
	type SquadSortState,
	sortSquadOverviewSections,
	squadAriaSort,
	squadRowExpectedPoints,
	squadRowExpectedPointsPerMillion,
	squadRowHorizonExpectedPoints,
} from "../lib/squadOverviewSort";
import {
	formatExpectedPointsBreakdown,
	ZERO_EXPECTED_POINTS_BREAKDOWN,
} from "../lib/xptsBreakdown";
import {
	parseOptionalInputNumber,
	roundTo1Decimal,
	SQUAD_BANK_MAX,
	SQUAD_BANK_MIN,
} from "../state";
import { fieldClass } from "../styles";
import {
	DEFAULT_FIXTURE_HORIZON,
	FixtureStrip,
	MAX_GAMEWEEK,
} from "./FixtureStrip";
import { PlayerStatusBadges } from "./PlayerStatusBadges";
import { SquadStateBar } from "./SquadStateBar";
import {
	type PendingTransferRequest,
	TransferPlanner,
} from "./TransferPlanner";

// Carry player identity alongside position, club, and budget inputs so callers
// can enforce the 3-club limit and let users refine the selling price. Set
// exactSellingPrice only when it is known; sellingPrice is the applied one.
export type ReplacementRequest = {
	element: number;
	webName: string;
	position: string | null;
	teamName: string | null;
	marketPrice?: number;
	purchasePrice?: number;
	exactSellingPrice?: number;
	sellingPrice?: number;
	bank: number;
	maxPrice?: number;
};

type SquadInspectionRow = SquadOverviewRow;

type SquadSummary = {
	metric: SquadMetric;
	projectedTotal: number | null;
	projectedCount: number;
	startingCount: number;
	riskPlayers: number;
	watchPlayers: number;
	avgNextFdr: number | null;
	fdrCount: number;
};

type SquadTableColumnDef = {
	key: SquadSortColumn;
	label: string;
	align?: "right";
	title?: string;
};

const SQUAD_TABLE_COLUMNS: readonly SquadTableColumnDef[] = [
	{ key: "player", label: "Player" },
	{ key: "position", label: "Pos" },
	{ key: "team", label: "Team" },
	{ key: "price", label: "Price" },
	{
		key: "fixtures",
		label: "Fixtures",
		title: "Upcoming fixture run, sorted by average FDR",
	},
	{ key: "fdr", label: "FDR", align: "right" },
	{
		key: "expected_points",
		label: "xPts",
		align: "right",
		title:
			"Expected FPL points for the next gameweek across scheduled fixtures, modelling goals, assists, appearance, clean sheets, goals conceded, DefCon, bonus, and saves (0 for blanks or ruled-out players)",
	},
	{
		key: "expected_points_per_million",
		label: "xPts/\u00a3m",
		align: "right",
		title:
			"Next-gameweek expected FPL points divided by price. Higher indicates stronger short-term value per million",
	},
	{
		key: "expected_points_3gw",
		label: "3-GW xPts",
		align: "right",
		title:
			"Sum of expected FPL points across the next 3 gameweeks' scheduled fixtures (0 when blanking across the window or ruled out)",
	},
	{
		key: "expected_points_5gw",
		label: "5-GW xPts",
		align: "right",
		title:
			"Sum of expected FPL points across the next 5 gameweeks' scheduled fixtures (0 when blanking across the window or ruled out)",
	},
	{
		key: "projected_xgi",
		label: "Projected xGI",
		title: "Expected xGI per match, before scaling for doubles or blanks",
	},
	{ key: "est_xgi90", label: "Est. xGI/90" },
	{ key: "window_xgi90", label: "Window xGI/90" },
	{ key: "season_xgi90", label: "Season xGI/90" },
	{ key: "window_xg90", label: "Window xG/90" },
	{ key: "window_xa90", label: "Window xA/90" },
	{ key: "mins_per_app", label: "Mins/App" },
	{ key: "start_rate", label: "Start %" },
	{ key: "defcon_prob", label: "P(Hit | 60+ Mins)" },
	{ key: "ownership", label: "Owned %" },
	{
		key: "flags",
		label: "Flags",
		title: "Squad risk and upside flags, sorted by severity",
	},
];

const TABLE_COLUMN_COUNT = SQUAD_TABLE_COLUMNS.length + 1;

const flagClass: Record<SquadFlag["tone"], string> = {
	good: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300",
	neutral:
		"border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300",
	risk: "border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300",
	watch:
		"border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300",
};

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

function playerName(row: Pick<SquadInspectionRow, "pick" | "current">): string {
	const name = row.current ? row.current.web_name : row.pick.web_name;
	return name ?? `#${row.pick.element}`;
}

function playerPosition(
	row: Pick<SquadInspectionRow, "pick" | "current">,
): string | null {
	return row.current ? row.current.position : row.pick.position;
}

function playerTeam(
	row: Pick<SquadInspectionRow, "pick" | "current">,
): string | null {
	return row.current ? row.current.team_name : row.pick.team_name;
}

function compareSquadRows(left: SquadInspectionRow, right: SquadInspectionRow) {
	const leftPosition = positionOrder.get(playerPosition(left) ?? "") ?? 99;
	const rightPosition = positionOrder.get(playerPosition(right) ?? "") ?? 99;
	if (leftPosition !== rightPosition) {
		return leftPosition - rightPosition;
	}
	return playerName(left).localeCompare(playerName(right));
}

function compareBenchRows(left: SquadInspectionRow, right: SquadInspectionRow) {
	if (left.pick.squad_position !== right.pick.squad_position) {
		return left.pick.squad_position - right.pick.squad_position;
	}
	return compareSquadRows(left, right);
}

function buildReplacementRequest(
	row: SquadInspectionRow,
	bank: number,
): ReplacementRequest {
	const normalizedBank = roundTo1Decimal(bank);
	const request: ReplacementRequest = {
		element: row.pick.element,
		webName: playerName(row),
		position: playerPosition(row),
		teamName: playerTeam(row),
		bank: normalizedBank,
	};
	const price = row.current?.price;
	if (typeof price === "number" && Number.isFinite(price) && price >= 0) {
		request.marketPrice = roundTo1Decimal(price);
	}
	if (row.pick.purchase_price != null && row.pick.selling_price != null) {
		request.purchasePrice = row.pick.purchase_price;
		request.exactSellingPrice = row.pick.selling_price;
	}
	const sellingPrice = defaultSellingPrice(request);
	if (sellingPrice !== undefined) {
		request.sellingPrice = sellingPrice;
		request.maxPrice = roundTo1Decimal(sellingPrice + normalizedBank);
	}
	return request;
}

function summarizeSquad(
	startingRows: SquadInspectionRow[],
	benchRows: SquadInspectionRow[],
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

function fixtureClass(fdr: number | null | undefined): string {
	if (fdr == null) {
		return "text-zinc-400 dark:text-zinc-500";
	}
	if (fdr >= 4) {
		return "font-medium text-red-700 dark:text-red-400";
	}
	if (fdr >= 3) {
		return "font-medium text-amber-700 dark:text-amber-400";
	}
	return "font-medium text-emerald-700 dark:text-emerald-400";
}

function squadFlags(
	row: Pick<SquadInspectionRow, "pick" | "form" | "current" | "defcon">,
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

function SquadSummaryBar({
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

function formatFdrValue(fdr: number): string {
	return Number.isInteger(fdr) ? String(fdr) : fdr.toFixed(1);
}

function SquadInsightsPanel({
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

function SquadSectionBody({
	title,
	rows,
	isBench,
	benchSlots,
	bank,
	nextGw,
	projectionGw,
	stripStartGw,
	stripEndGw,
	onPlayerClick,
	onFindReplacement,
	onPlanTransferOut,
}: {
	title: string;
	rows: SquadInspectionRow[];
	isBench: boolean;
	benchSlots?: ReadonlyMap<number, number>;
	bank: number;
	nextGw: number | null;
	projectionGw: number | null;
	stripStartGw: number | undefined;
	stripEndGw: number | undefined;
	onPlayerClick: (element: number) => void;
	onFindReplacement: (request: ReplacementRequest) => void;
	onPlanTransferOut?: (element: number) => void;
}) {
	if (rows.length === 0) {
		return null;
	}

	return (
		<tbody aria-label={title}>
			<tr
				className={
					isBench
						? "border-zinc-200 border-t-2 bg-zinc-100/80 dark:border-zinc-700 dark:bg-zinc-800/80"
						: "border-zinc-200 border-t bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-800/50"
				}
			>
				<th
					colSpan={TABLE_COLUMN_COUNT}
					scope="rowgroup"
					className="px-3 py-1.5 text-left font-semibold text-xs text-zinc-600 uppercase tracking-wide dark:text-zinc-300"
				>
					<span className="inline-flex items-center gap-2">
						<span>{title}</span>
						<span className="rounded-full bg-zinc-200/80 px-1.5 py-0.5 font-medium text-[11px] text-zinc-700 normal-case tracking-normal dark:bg-zinc-700 dark:text-zinc-200">
							{rows.length}
						</span>
					</span>
				</th>
			</tr>
			{rows.map((row, index) => {
				const { form, current, flags } = row;
				const name = playerName(row);
				const nextFdr = actionableNextFdr(current, nextGw);
				const rowExpectedPoints = squadRowExpectedPoints(row, projectionGw);
				const rowExpectedPointsTitle =
					rowExpectedPoints !== null && form?.expected_points_breakdown != null
						? isUnavailableStatus((current ?? form)?.status ?? null) ||
							hasBlankNextGw(row, projectionGw)
							? ZERO_EXPECTED_POINTS_BREAKDOWN
							: (formatExpectedPointsBreakdown(
									form.expected_points_breakdown,
								) ?? undefined)
						: undefined;
				const rowExpectedPointsPerMillion = squadRowExpectedPointsPerMillion(
					row,
					projectionGw,
				);
				const rowExpectedPoints3gw = squadRowHorizonExpectedPoints(
					row,
					projectionGw,
					3,
				);
				const rowExpectedPoints5gw = squadRowHorizonExpectedPoints(
					row,
					projectionGw,
					5,
				);
				const transferPrices = fmtTransferPrices(
					row.pick.purchase_price,
					row.pick.selling_price,
				);
				// Derive bench slot from FPL's 12-15 squad_position so partial benches
				// and sorted views preserve true auto-sub slots.
				const benchSlot =
					benchSlots?.get(row.pick.element) ??
					(row.pick.squad_position >= 12
						? row.pick.squad_position - 11
						: index + 1);
				return (
					<tr
						key={row.pick.element}
						tabIndex={0}
						className={`cursor-pointer border-zinc-100 border-t hover:bg-sky-50 focus-visible:bg-sky-50 focus-visible:outline-2 focus-visible:outline-sky-500 focus-visible:-outline-offset-2 dark:border-zinc-800 dark:hover:bg-sky-950/50 dark:focus-visible:bg-sky-950/50 ${
							isBench
								? "bg-zinc-50/50 dark:bg-zinc-950/40"
								: "bg-white dark:bg-zinc-900"
						}`}
						onClick={() => onPlayerClick(row.pick.element)}
						onKeyDown={(event) => {
							if (
								event.target === event.currentTarget &&
								(event.key === "Enter" || event.key === " ")
							) {
								event.preventDefault();
								onPlayerClick(row.pick.element);
							}
						}}
					>
						<td className="px-3 py-2 font-medium text-zinc-900 dark:text-zinc-100">
							<span className="inline-flex items-center gap-1.5">
								{isBench ? (
									<span
										title={`Bench order ${benchSlot}`}
										className="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-semibold text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
									>
										B{benchSlot}
									</span>
								) : null}
								<button
									type="button"
									className="cursor-pointer text-left hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-500"
									onClick={(event) => {
										event.stopPropagation();
										onPlayerClick(row.pick.element);
									}}
								>
									{name}
								</button>
								<PlayerStatusBadges player={current ?? form} mode="compact" />
								{row.pick.is_captain ? (
									<span
										title="Captain"
										className="rounded bg-zinc-900 px-1.5 py-0.5 font-semibold text-[10px] text-white dark:bg-zinc-100 dark:text-zinc-900"
									>
										<span aria-hidden="true">C</span>
										<span className="sr-only">Captain</span>
									</span>
								) : row.pick.is_vice_captain ? (
									<span
										title="Vice-captain"
										className="rounded border border-zinc-300 bg-zinc-100 px-1 py-0.5 font-semibold text-[10px] text-zinc-700 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200"
									>
										<span aria-hidden="true">VC</span>
										<span className="sr-only">Vice-captain</span>
									</span>
								) : null}
							</span>
						</td>
						<td className="px-3 py-2">{playerPosition(row) ?? "-"}</td>
						<td className="px-3 py-2">{playerTeam(row) ?? "-"}</td>
						<td className="px-3 py-2">
							{fmtPrice(current?.price ?? null)}
							{transferPrices !== null ? (
								<div className="whitespace-nowrap text-[11px] text-zinc-500 dark:text-zinc-400">
									{transferPrices}
								</div>
							) : null}
						</td>
						<td className="px-3 py-2">
							<FixtureStrip
								fixtures={current?.next_fixtures ?? []}
								startGw={stripStartGw}
								maxGw={stripEndGw}
								scheduledGws={current?.scheduled_fixture_gws}
								scheduledFallbackGw={
									nextGw !== null && current?.next_fixture_gw === nextGw
										? nextGw
										: null
								}
								scheduledFallbackLabel={
									current?.next_fixture_gw === nextGw &&
									current?.next_opponent_name
										? typeof current.next_was_home === "boolean"
											? `${current.next_opponent_name} (${current.next_was_home ? "H" : "A"})`
											: current.next_opponent_name
										: null
								}
							/>
						</td>
						<td
							className={`px-3 py-2 text-right tabular-nums ${fixtureClass(nextFdr)}`}
						>
							{nextFdr == null ? "-" : formatFdrValue(nextFdr)}
						</td>
						<td
							title={rowExpectedPointsTitle}
							className="px-3 py-2 text-right tabular-nums"
						>
							{fmtNum(rowExpectedPoints, 1)}
						</td>
						<td className="px-3 py-2 text-right tabular-nums">
							{fmtNum(rowExpectedPointsPerMillion, 2)}
						</td>
						<td className="px-3 py-2 text-right tabular-nums">
							{fmtNum(rowExpectedPoints3gw, 1)}
						</td>
						<td className="px-3 py-2 text-right tabular-nums">
							{fmtNum(rowExpectedPoints5gw, 1)}
						</td>
						<td className="px-3 py-2">{fmtNum(form?.projected_xgi ?? null)}</td>
						<td className="px-3 py-2">{fmtNum(form?.est_xgi90 ?? null)}</td>
						<td className="px-3 py-2">{fmtNum(form?.window_xgi90 ?? null)}</td>
						<td className="px-3 py-2">{fmtNum(form?.season_xgi90 ?? null)}</td>
						<td className="px-3 py-2">{fmtNum(form?.window_xg90 ?? null)}</td>
						<td className="px-3 py-2">{fmtNum(form?.window_xa90 ?? null)}</td>
						<td className="px-3 py-2">
							{fmtNum(form?.window_mins_per_appearance ?? null, 0)}
						</td>
						<td className="px-3 py-2">
							{fmtPct(form?.window_start_rate ?? null)}
						</td>
						<td className="px-3 py-2">{fmtPct(row.defcon?.prob ?? null)}</td>
						<td className="px-3 py-2">
							{fmtPctPoints(current?.current_ownership ?? null, 1)}
						</td>
						<td className="px-3 py-2">
							<div className="flex flex-wrap gap-1">
								{flags.map((flag) => (
									<span
										key={flag.label}
										title={flag.title}
										className={`rounded-full border px-2 py-0.5 font-medium text-xs ${flagClass[flag.tone]}`}
									>
										{flag.label}
									</span>
								))}
							</div>
						</td>
						<td className="px-3 py-2">
							<div className="flex items-center gap-1.5">
								<button
									type="button"
									aria-label={`Find replacement for ${name}`}
									className="cursor-pointer rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:border-sky-300 hover:bg-sky-50 hover:text-sky-800 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-sky-700 dark:hover:bg-sky-950/60 dark:hover:text-sky-200"
									onClick={(event) => {
										event.stopPropagation();
										onFindReplacement(buildReplacementRequest(row, bank));
									}}
								>
									Replace
								</button>
								{onPlanTransferOut ? (
									<button
										type="button"
										aria-label={`Plan transfer out for ${name}`}
										title="Pre-fill outgoing player in Transfer Planner"
										className="cursor-pointer rounded-md border border-sky-300 bg-sky-50 px-2.5 py-1 font-medium text-xs text-sky-800 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200 dark:hover:bg-sky-950"
										onClick={(event) => {
											event.stopPropagation();
											onPlanTransferOut(row.pick.element);
										}}
									>
										Plan
									</button>
								) : null}
							</div>
						</td>
					</tr>
				);
			})}
		</tbody>
	);
}

function SquadTable({
	startingRows,
	benchRows,
	bank,
	nextGw,
	projectionGw,
	stripStartGw,
	stripEndGw,
	onPlayerClick,
	onFindReplacement,
	onPlanTransferOut,
}: {
	startingRows: SquadInspectionRow[];
	benchRows: SquadInspectionRow[];
	bank: number;
	nextGw: number | null;
	projectionGw: number | null;
	stripStartGw: number | undefined;
	stripEndGw: number | undefined;
	onPlayerClick: (element: number) => void;
	onFindReplacement: (request: ReplacementRequest) => void;
	onPlanTransferOut?: (element: number) => void;
}) {
	const [sort, setSort] = useState<SquadSortState>(null);

	if (startingRows.length === 0 && benchRows.length === 0) {
		return null;
	}

	const benchSlots = new Map<number, number>(
		benchRows.map((row, index) => [
			row.pick.element,
			row.pick.squad_position >= 12 ? row.pick.squad_position - 11 : index + 1,
		]),
	);
	const { startingRows: displayedStartingRows, benchRows: displayedBenchRows } =
		sortSquadOverviewSections(startingRows, benchRows, sort, {
			nextGw,
			projectionGw,
			stripStartGw,
			stripEndGw,
		});
	const activeColumn =
		sort !== null
			? SQUAD_TABLE_COLUMNS.find((column) => column.key === sort.column)
			: undefined;

	return (
		<div className="space-y-2">
			<div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
				<h3 className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200">
					Squad Overview
				</h3>
				{sort !== null ? (
					<div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
						<span>
							Sorted by{" "}
							<span className="font-medium text-zinc-700 dark:text-zinc-200">
								{activeColumn?.label ?? sort.column}
							</span>{" "}
							({sort.direction === "asc" ? "ascending" : "descending"})
						</span>
						<button
							type="button"
							className="cursor-pointer rounded-md border border-zinc-300 bg-white px-2 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
							onClick={() => setSort(null)}
						>
							Reset order
						</button>
					</div>
				) : null}
			</div>
			<div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
				<table className="w-full min-w-max border-collapse text-sm">
					<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
						<tr>
							{SQUAD_TABLE_COLUMNS.map((column) => {
								const ariaSort = squadAriaSort(sort, column.key);
								const activeDirection =
									sort !== null && sort.column === column.key
										? sort.direction
										: null;
								return (
									<th
										key={column.key}
										scope="col"
										aria-sort={ariaSort}
										title={column.title}
										className={`p-0 font-medium ${column.align === "right" ? "text-right" : ""}`}
									>
										<button
											type="button"
											className={`flex w-full cursor-pointer select-none items-center gap-1 px-3 py-2 font-medium hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-sky-500 focus-visible:-outline-offset-2 dark:hover:text-zinc-100 ${
												column.align === "right"
													? "justify-end text-right"
													: "text-left"
											}`}
											onClick={() =>
												setSort((current) =>
													nextSquadSortState(current, column.key),
												)
											}
										>
											<span>{column.label}</span>
											{activeDirection !== null ? (
												<span
													aria-hidden="true"
													className="text-zinc-400 dark:text-zinc-500"
												>
													{activeDirection === "asc" ? "^" : "v"}
												</span>
											) : null}
										</button>
									</th>
								);
							})}
							<th scope="col" className="px-3 py-2 font-medium">
								Action
							</th>
						</tr>
					</thead>
					<SquadSectionBody
						title="Starting XI"
						rows={displayedStartingRows}
						isBench={false}
						bank={bank}
						nextGw={nextGw}
						projectionGw={projectionGw}
						stripStartGw={stripStartGw}
						stripEndGw={stripEndGw}
						onPlayerClick={onPlayerClick}
						onFindReplacement={onFindReplacement}
						onPlanTransferOut={onPlanTransferOut}
					/>
					<SquadSectionBody
						title="Bench"
						rows={displayedBenchRows}
						isBench={true}
						benchSlots={benchSlots}
						bank={bank}
						nextGw={nextGw}
						projectionGw={projectionGw}
						stripStartGw={stripStartGw}
						stripEndGw={stripEndGw}
						onPlayerClick={onPlayerClick}
						onFindReplacement={onFindReplacement}
						onPlanTransferOut={onPlanTransferOut}
					/>
				</table>
			</div>
		</div>
	);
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

	const formByElement = indexByElement(formPlayers);
	const currentByElement = indexByElement(currentPlayers);
	const defconByElement = indexByElement(defconPlayers);
	const planningGw = resolvePlanningGw(nextGw, currentPlayers);
	// Without metadata, let each strip and FDR start from the player's own next
	// fixture rather than the inferred gameweek.
	const anchorGw = nextGw === undefined ? null : planningGw;
	const stripStartGw = anchorGw ?? undefined;
	const stripEndGw = currentWindowEndGw(currentPlayers, anchorGw);
	const allRows: SquadInspectionRow[] = picks.map((pick) => {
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
	});
	const startingRows = allRows
		.filter((row) => row.pick.is_starting)
		.sort(compareSquadRows);
	const benchRows = allRows
		.filter((row) => !row.pick.is_starting)
		.sort(compareBenchRows);
	const summary = summarizeSquad(startingRows, benchRows, anchorGw, planningGw);
	const captainMetric = squadMetric(startingRows, planningGw);
	const captainCandidates = rankCaptainCandidates(startingRows, 3, {
		nextGw: planningGw,
	});
	const startSitCues = findStartSitCues(startingRows, benchRows, {
		nextGw: planningGw,
	});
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
