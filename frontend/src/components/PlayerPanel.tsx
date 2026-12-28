import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
	CartesianGrid,
	Line,
	LineChart,
	ReferenceLine,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import {
	type ExpectedPointsBreakdown,
	fetchMeta,
	type PlayerDetail,
	type PlayerGameweek,
} from "../api";
import { useModalDialog } from "../hooks/useModalDialog";
import {
	fmtDelta,
	fmtNum,
	fmtPct,
	fmtPctPoints,
	fmtPrice,
} from "../lib/format";
import { playerDetailQuery } from "../lib/playerDetailQuery";
import {
	isCardRisk,
	isUnavailableStatus,
	setPieceDuties,
	statusLabel,
} from "../lib/playerStatus";
import {
	meanDefensiveContribution,
	rollingChartRows,
} from "../lib/playerTrends";
import {
	NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN,
	NO_PROJECTED_RETURNS_BREAKDOWN,
} from "../lib/xptsBreakdown";
import { clampPlayerWindow, PLAYER_WINDOW_MIN, WINDOW_MAX } from "../state";
import { FixtureStrip } from "./FixtureStrip";
import { PlayerStatusBadges } from "./PlayerStatusBadges";

const WINDOWS = Array.from(
	{ length: WINDOW_MAX - PLAYER_WINDOW_MIN + 1 },
	(_, index) => index + PLAYER_WINDOW_MIN,
);

// Expected stats only cover GW16-38 in the 2022-23 archive, so its attacking
// rates are scoped to that window rather than the full season.
const PARTIAL_SEASON = "2022-23";

const BREAKDOWN_COMPONENT_THRESHOLD = 0.05;
const BREAKDOWN_NON_ZERO_EPSILON = 1e-9;

const EXPECTED_POINTS_COMPONENTS: readonly {
	key: keyof ExpectedPointsBreakdown;
	label: string;
}[] = [
	{ key: "appearance", label: "Appearance" },
	{ key: "goals", label: "Goals" },
	{ key: "assists", label: "Assists" },
	{ key: "clean_sheet", label: "Clean Sheet" },
	{ key: "conceded", label: "Conceded" },
	{ key: "defcon", label: "DefCon" },
	{ key: "bonus", label: "Bonus" },
	{ key: "saves", label: "Saves" },
];

function isFiniteNumber(value: number | null | undefined): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function hasFiniteBreakdown(
	breakdown: ExpectedPointsBreakdown | null | undefined,
): breakdown is ExpectedPointsBreakdown {
	if (breakdown == null) {
		return false;
	}
	return EXPECTED_POINTS_COMPONENTS.some(({ key }) =>
		isFiniteNumber(breakdown[key]),
	);
}

function hasExpectedPointsProjection(detail: PlayerDetail): boolean {
	return (
		isFiniteNumber(detail.expected_points) ||
		isFiniteNumber(detail.expected_points_3gw) ||
		isFiniteNumber(detail.expected_points_5gw) ||
		hasFiniteBreakdown(detail.expected_points_breakdown)
	);
}

// Gameweeks arrive sorted chronologically, so scan from the end to find the
// player's most recent recorded price.
function latestPlayerPrice(gameweeks: PlayerGameweek[]): number | null {
	for (let index = gameweeks.length - 1; index >= 0; index -= 1) {
		const price = gameweeks[index].price;
		if (isFiniteNumber(price)) {
			return price;
		}
	}
	return null;
}

function expectedPointsAvailabilityNote(detail: PlayerDetail): string | null {
	if (
		isUnavailableStatus(detail.status) ||
		detail.chance_of_playing_next_round === 0
	) {
		return "Next-GW expected points are zeroed due to current unavailability.";
	}
	if (detail.status === "d") {
		const chance = isFiniteNumber(detail.chance_of_playing_next_round)
			? detail.chance_of_playing_next_round
			: 50;
		return `Next-GW expected points are scaled by ${chance}% chance of playing (only GW1 is discounted in 3-GW and 5-GW totals).`;
	}
	return null;
}

function ExpectedPointsCard({
	detail,
	applyLiveAvailabilityNote,
}: {
	detail: PlayerDetail;
	applyLiveAvailabilityNote: boolean;
}) {
	const hasGw = isFiniteNumber(detail.expected_points_gw);
	const oneGwLabel = hasGw ? `GW${detail.expected_points_gw}` : "1 GW";
	const latestPrice = latestPlayerPrice(detail.gameweeks);
	const perMillion =
		isFiniteNumber(detail.expected_points) &&
		latestPrice !== null &&
		latestPrice > 0
			? detail.expected_points / latestPrice
			: null;

	const tiles: { label: string; value: string; title?: string }[] = [
		{
			label: oneGwLabel,
			value: isFiniteNumber(detail.expected_points)
				? fmtNum(detail.expected_points, 1)
				: "-",
		},
		{
			label: "3 GW",
			value: isFiniteNumber(detail.expected_points_3gw)
				? fmtNum(detail.expected_points_3gw, 1)
				: "-",
		},
		{
			label: "5 GW",
			value: isFiniteNumber(detail.expected_points_5gw)
				? fmtNum(detail.expected_points_5gw, 1)
				: "-",
		},
		{
			label: "xPts/\u00a3m",
			value: perMillion === null ? "-" : fmtNum(perMillion, 2),
			title: "Next-gameweek expected points divided by latest price",
		},
	];

	const breakdown = hasFiniteBreakdown(detail.expected_points_breakdown)
		? detail.expected_points_breakdown
		: null;
	const breakdownRows: {
		key: keyof ExpectedPointsBreakdown;
		label: string;
		value: number;
	}[] = [];
	let hasNonZeroComponent = false;
	if (breakdown !== null) {
		for (const { key, label } of EXPECTED_POINTS_COMPONENTS) {
			const value = breakdown[key];
			if (!isFiniteNumber(value)) {
				continue;
			}
			if (Math.abs(value) >= BREAKDOWN_NON_ZERO_EPSILON) {
				hasNonZeroComponent = true;
			}
			if (Math.abs(value) < BREAKDOWN_COMPONENT_THRESHOLD) {
				continue;
			}
			breakdownRows.push({ key, label, value });
		}
	}
	const maxMagnitude =
		breakdownRows.length > 0
			? Math.max(...breakdownRows.map((row) => Math.abs(row.value)))
			: 0;
	const availabilityNote = applyLiveAvailabilityNote
		? expectedPointsAvailabilityNote(detail)
		: null;

	return (
		<section
			aria-labelledby="player-panel-xpts-heading"
			className="mb-5 rounded-md border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-800/40"
		>
			<h3
				id="player-panel-xpts-heading"
				className="mb-2.5 font-medium text-sm text-zinc-700 dark:text-zinc-200"
			>
				Expected Points
			</h3>

			<dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
				{tiles.map((tile) => (
					<div
						key={tile.label}
						title={tile.title}
						className="rounded-md border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-700/80 dark:bg-zinc-900/80"
					>
						<dt className="font-medium text-xs text-zinc-500 dark:text-zinc-400">
							{tile.label}
						</dt>
						<dd className="mt-0.5 font-semibold text-lg tabular-nums text-zinc-900 dark:text-zinc-100">
							{tile.value}
						</dd>
					</div>
				))}
			</dl>

			{breakdown !== null ? (
				<div className="mt-3.5">
					<h4 className="mb-2 font-medium text-xs text-zinc-600 dark:text-zinc-300">
						{hasGw
							? `GW${detail.expected_points_gw} Breakdown`
							: "1-GW Breakdown"}
					</h4>
					{breakdownRows.length > 0 ? (
						<ul className="space-y-1.5">
							{breakdownRows.map((row) => {
								const isNegative = row.value < 0;
								const widthPct =
									maxMagnitude > 0
										? Math.min(
												100,
												Math.round(
													(Math.abs(row.value) / maxMagnitude) * 1000,
												) / 10,
											)
										: 0;
								return (
									<li
										key={row.key}
										className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-2.5 text-xs"
									>
										<span className="text-zinc-600 dark:text-zinc-300">
											{row.label}
										</span>
										<div
											aria-hidden="true"
											className="h-2 overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800"
										>
											<div
												data-component={row.key}
												data-sign={isNegative ? "negative" : "positive"}
												className={`h-full rounded-full ${
													isNegative
														? "bg-rose-500/80 dark:bg-rose-400/80"
														: "bg-emerald-500 dark:bg-emerald-400"
												}`}
												style={{ width: `${widthPct}%` }}
											/>
										</div>
										<span
											className={`text-right font-medium tabular-nums ${
												isNegative
													? "text-rose-700 dark:text-rose-400"
													: "text-zinc-800 dark:text-zinc-200"
											}`}
										>
											{fmtDelta(row.value, 1)}
										</span>
									</li>
								);
							})}
						</ul>
					) : (
						<p className="text-xs text-zinc-500 dark:text-zinc-400">
							{hasNonZeroComponent
								? NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN
								: NO_PROJECTED_RETURNS_BREAKDOWN}
						</p>
					)}
				</div>
			) : null}

			{availabilityNote ? (
				<p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
					{availabilityNote}
				</p>
			) : null}
		</section>
	);
}

function formatMatchOpponent(gameweek: PlayerGameweek): {
	text: string;
	title?: string;
} | null {
	const label = gameweek.opponent_short_name || gameweek.opponent_name;
	if (!label) {
		return null;
	}
	const venue =
		gameweek.was_home === true
			? " (H)"
			: gameweek.was_home === false
				? " (A)"
				: "";
	const fullName = gameweek.opponent_name || label;
	return {
		text: `${label}${venue}`,
		title: `${fullName}${venue}`,
	};
}

function Chart({
	data,
	dataKey,
	title,
	seasonAverage,
}: {
	data: PlayerGameweek[];
	dataKey: keyof PlayerGameweek;
	title: string;
	seasonAverage: number | null | undefined;
}) {
	return (
		<div>
			<div className="mb-1 flex items-baseline justify-between gap-2">
				<h4 className="font-medium text-sm text-zinc-700 dark:text-zinc-200">
					{title}
				</h4>
				{/* Label the reference line outside the plot so data never covers it. */}
				{seasonAverage == null ? null : (
					<span className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
						<span
							aria-hidden="true"
							className="w-4 border-zinc-400 border-t border-dashed dark:border-zinc-500"
						/>
						Season {seasonAverage.toFixed(2)}
					</span>
				)}
			</div>
			<ResponsiveContainer width="100%" height={180}>
				<LineChart
					data={data}
					margin={{ top: 4, right: 8, bottom: 4, left: -8 }}
				>
					<CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
					{/* A numeric axis keeps blank gameweeks as visible gaps. */}
					<XAxis
						dataKey="round"
						type="number"
						domain={["dataMin", "dataMax"]}
						allowDecimals={false}
						stroke="var(--chart-axis)"
						tick={{ fontSize: 11, fill: "var(--chart-axis)" }}
					/>
					<YAxis
						stroke="var(--chart-axis)"
						tick={{ fontSize: 11, fill: "var(--chart-axis)" }}
					/>
					<Tooltip
						labelFormatter={(round) => `GW ${round}`}
						formatter={(value) =>
							typeof value === "number" ? value.toFixed(2) : value
						}
						cursor={{ stroke: "var(--chart-ref)", strokeDasharray: "3 3" }}
						contentStyle={{
							backgroundColor: "var(--chart-tooltip-bg)",
							borderColor: "var(--chart-tooltip-border)",
							borderRadius: "0.375rem",
							color: "var(--chart-tooltip-text)",
							fontSize: "0.75rem",
						}}
						labelStyle={{
							color: "var(--chart-tooltip-text)",
							fontWeight: 500,
						}}
						itemStyle={{
							color: "var(--chart-line)",
						}}
					/>
					{seasonAverage == null ? null : (
						<ReferenceLine
							y={seasonAverage}
							stroke="var(--chart-ref)"
							strokeDasharray="4 4"
							ifOverflow="extendDomain"
						/>
					)}
					{/* Straight segments avoid implying trends between gameweeks. */}
					<Line
						type="linear"
						dataKey={dataKey}
						name="Rolling"
						stroke="var(--chart-line)"
						dot={{ r: 2.5, fill: "var(--chart-line)" }}
						activeDot={{
							r: 4,
							fill: "var(--chart-line)",
							stroke: "var(--chart-tooltip-bg)",
						}}
						connectNulls
						isAnimationActive={false}
					/>
				</LineChart>
			</ResponsiveContainer>
		</div>
	);
}

export function PlayerPanel({
	element,
	window,
	season,
	asOfGw,
	onWindowChange,
	onSeasonChange,
	onClose,
}: {
	element: number;
	window: number;
	season: string | null;
	asOfGw: number | null;
	onWindowChange: (window: number) => void;
	onSeasonChange: (season: string) => void;
	onClose: () => void;
}) {
	const rollingWindow = clampPlayerWindow(window);
	const meta = useQuery({
		queryKey: ["meta"],
		queryFn: ({ signal }) => fetchMeta(signal),
	});
	const needsMetadata = season !== null && !meta.data;
	const waitingForMetadata = needsMetadata || meta.isPending;
	const requestAsOfGw =
		season === null || season === meta.data?.season ? asOfGw : null;
	const query = useQuery({
		...playerDetailQuery({
			element,
			window: rollingWindow,
			season,
			asOfGw: requestAsOfGw,
			liveSeason: meta.data?.season ?? null,
			latestGw: meta.data?.latest_gw ?? null,
		}),
		enabled: !waitingForMetadata,
	});
	const detail = query.data;
	const [availableSeasons, setAvailableSeasons] = useState<string[]>([]);
	useEffect(() => {
		if (detail) setAvailableSeasons(detail.available_seasons);
	}, [detail]);
	const selectedSeason =
		season ?? meta.data?.season ?? detail?.selected_season ?? "";
	const seasonOptions = Array.from(
		new Set([
			...(detail?.available_seasons ?? availableSeasons),
			...(meta.data ? [meta.data.season] : []),
			...(selectedSeason ? [selectedSeason] : []),
		]),
	)
		.sort()
		.reverse();
	const chartRows = detail ? rollingChartRows(detail.gameweeks) : [];
	const seasonSummary = detail?.seasons.find(
		(summary) => summary.season === detail.selected_season,
	);
	const isLiveSeason =
		detail !== undefined &&
		(meta.data ? detail.selected_season === meta.data.season : season === null);
	const liveDetail = isLiveSeason ? detail : undefined;
	const duties = liveDetail ? setPieceDuties(liveDetail) : [];
	const statusText =
		liveDetail?.status && liveDetail.status !== "a"
			? statusLabel(liveDetail.status)
			: null;
	const showLiveMeta =
		liveDetail !== undefined &&
		(duties.length > 0 || liveDetail.yellow_cards !== null);

	const dialogRef = useModalDialog(onClose);

	return (
		<div className="fixed inset-0 z-40 overflow-y-auto p-4">
			<button
				type="button"
				aria-label="Close player detail"
				className="fixed inset-0 cursor-default bg-black/40 dark:bg-black/70"
				onClick={onClose}
			/>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="player-panel-title"
				tabIndex={-1}
				className="relative mx-auto mt-8 w-full max-w-4xl rounded-lg bg-white p-5 shadow-xl outline-none dark:border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
			>
				<div className="mb-4 flex items-start justify-between gap-4">
					<div>
						<div className="flex flex-wrap items-center gap-2">
							<h2 id="player-panel-title" className="font-semibold text-xl">
								{detail?.web_name ?? "Player"}
							</h2>
							<PlayerStatusBadges player={liveDetail} mode="full" />
						</div>
						{detail ? (
							<p className="text-sm text-zinc-500 dark:text-zinc-400">
								{[
									detail.position,
									detail.team_name,
									`As Of GW ${detail.as_of_gw}`,
								]
									.filter(Boolean)
									.join(" - ")}
							</p>
						) : null}
						{showLiveMeta && liveDetail ? (
							<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
								<span className="font-medium text-zinc-500 dark:text-zinc-400">
									Live snapshot:
								</span>
								{duties.length > 0 ? (
									<span>
										Set Pieces: {duties.map((duty) => duty.label).join(", ")}
									</span>
								) : null}
								{liveDetail.yellow_cards !== null ? (
									<span
										className={
											isCardRisk(
												liveDetail.yellow_cards,
												liveDetail.club_matches_played,
											)
												? "font-medium text-amber-800 dark:text-amber-300"
												: undefined
										}
									>
										Yellow Cards: {liveDetail.yellow_cards}
										{isCardRisk(
											liveDetail.yellow_cards,
											liveDetail.club_matches_played,
										)
											? " (suspension watch)"
											: ""}
									</span>
								) : null}
							</div>
						) : null}
					</div>
					<button
						type="button"
						onClick={onClose}
						className="rounded-md px-2 py-1 text-sm text-zinc-500 ring-1 ring-zinc-200 hover:bg-zinc-50 dark:text-zinc-400 dark:ring-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
					>
						Close
					</button>
				</div>

				{liveDetail && statusText ? (
					<div
						role="status"
						className={`mb-4 rounded-md border px-3 py-2 text-sm ${
							isUnavailableStatus(liveDetail.status)
								? "border-red-200 bg-red-50 text-red-900 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-200"
								: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
						}`}
					>
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<span className="font-semibold">
								{statusText}
								{liveDetail.chance_of_playing_next_round !== null
									? ` - ${liveDetail.chance_of_playing_next_round}% chance of playing`
									: ""}
							</span>
							<span className="text-xs opacity-75">Live snapshot</span>
						</div>
						{liveDetail.news ? (
							<p className="mt-0.5 text-xs">{liveDetail.news}</p>
						) : null}
					</div>
				) : null}

				<div className="mb-3 flex flex-wrap gap-3">
					<label className="flex w-40 flex-col text-xs font-medium text-zinc-600 dark:text-zinc-300">
						Season
						<select
							className="mt-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
							value={selectedSeason}
							onChange={(e) => onSeasonChange(e.target.value)}
						>
							{seasonOptions.map((season) => (
								<option key={season} value={season}>
									{season}
								</option>
							))}
						</select>
					</label>

					<label className="flex w-40 flex-col text-xs font-medium text-zinc-600 dark:text-zinc-300">
						Rolling Window (Gameweeks)
						<select
							className="mt-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
							value={rollingWindow}
							onChange={(e) => onWindowChange(Number(e.target.value))}
						>
							{WINDOWS.map((n) => (
								<option key={n} value={n}>
									{n}
								</option>
							))}
						</select>
					</label>
				</div>

				{(query.isError && query.data === undefined) ||
				(needsMetadata && meta.isError && meta.data === undefined) ? (
					<div className="flex items-center gap-3">
						<p className="text-red-600 text-sm dark:text-red-400">
							Failed to load player.
						</p>
						<button
							type="button"
							className="rounded-md px-2 py-1 text-sm text-zinc-600 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
							onClick={() => {
								if (needsMetadata) void meta.refetch();
								else void query.refetch();
							}}
						>
							Retry
						</button>
					</div>
				) : query.isPending || !detail ? (
					<p className="text-sm text-zinc-500 dark:text-zinc-400">Loading...</p>
				) : (
					<>
						{(!meta.data || detail.selected_season === meta.data.season) &&
						(detail.next_fixtures?.length ?? 0) > 0 ? (
							<div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-800/50">
								<span className="font-medium text-xs text-zinc-600 dark:text-zinc-300">
									Upcoming Fixtures (Next 5)
								</span>
								<FixtureStrip
									fixtures={detail.next_fixtures}
									startGw={detail.as_of_gw + 1}
								/>
							</div>
						) : null}

						{liveDetail && hasExpectedPointsProjection(liveDetail) ? (
							<ExpectedPointsCard
								detail={liveDetail}
								applyLiveAvailabilityNote={requestAsOfGw === null}
							/>
						) : null}

						<div className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
							<Chart
								data={chartRows}
								dataKey="rolling_xg90"
								seasonAverage={seasonSummary?.xg90}
								title="Rolling xG Per 90"
							/>
							<Chart
								data={chartRows}
								dataKey="rolling_xa90"
								seasonAverage={seasonSummary?.xa90}
								title="Rolling xA Per 90"
							/>
							<Chart
								data={chartRows}
								dataKey="rolling_xgi90"
								seasonAverage={seasonSummary?.xgi90}
								title="Rolling xGI Per 90"
							/>
							<Chart
								data={chartRows}
								dataKey="rolling_defcon"
								seasonAverage={meanDefensiveContribution(detail.gameweeks)}
								title="Rolling DefCon (Mean Per Game)"
							/>
						</div>

						<h3 className="mb-2 font-medium text-sm text-zinc-700 dark:text-zinc-200">
							Season History
						</h3>
						<div className="mb-5 overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
							<table className="w-full text-sm">
								<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
									<tr>
										<th className="px-3 py-2 font-medium">Season</th>
										<th
											className="cursor-help px-3 py-2 font-medium"
											title="Appearances: fixtures with at least one minute played, not every club fixture"
										>
											Apps
										</th>
										<th className="px-3 py-2 font-medium">xG/90</th>
										<th className="px-3 py-2 font-medium">xA/90</th>
										<th className="px-3 py-2 font-medium">xGI/90</th>
										<th className="px-3 py-2 font-medium">Points</th>
										<th className="px-3 py-2 font-medium">Points Per £m</th>
										<th className="px-3 py-2 font-medium">DefCon Hit Rate</th>
									</tr>
								</thead>
								<tbody>
									{detail.seasons.map((s) => (
										<tr
											key={s.season}
											className="border-zinc-100 border-t dark:border-zinc-800"
										>
											<td className="px-3 py-2">
												{s.season}
												{s.season === PARTIAL_SEASON ? (
													<span
														className="ml-1 cursor-help text-zinc-400 dark:text-zinc-500"
														title="2022-23 expected-stat rates use GW16-38 only; apps, minutes, and points remain full-season."
													>
														*
													</span>
												) : null}
											</td>
											<td className="px-3 py-2">{s.appearances}</td>
											<td className="px-3 py-2">{fmtNum(s.xg90)}</td>
											<td className="px-3 py-2">{fmtNum(s.xa90)}</td>
											<td className="px-3 py-2">{fmtNum(s.xgi90)}</td>
											<td className="px-3 py-2">{s.points}</td>
											<td className="px-3 py-2">
												{fmtNum(s.points_per_million, 1)}
											</td>
											<td className="px-3 py-2">
												{s.defcon_hit_rate === null ? (
													<span
														className="text-zinc-300 dark:text-zinc-600"
														title="DefCon data does not exist before 2025-26."
													>
														n/a
													</span>
												) : (
													fmtPct(s.defcon_hit_rate)
												)}
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>

						<h3 className="mb-2 font-medium text-sm text-zinc-700 dark:text-zinc-200">
							{detail.selected_season} by Gameweek
						</h3>
						{/* Browsers that focus scroll containers would otherwise treat this as
						    a tab stop beyond the dialog's last control. */}
						<section
							aria-label={`${detail.selected_season} Gameweek Table`}
							// biome-ignore lint/a11y/noNoninteractiveTabindex: Allow keyboard scrolling.
							tabIndex={0}
							className="max-h-64 overflow-auto rounded-md border border-zinc-200 focus-visible:outline-2 focus-visible:outline-blue-600 dark:border-zinc-800 dark:focus-visible:outline-blue-400"
						>
							<table className="w-full min-w-max text-sm">
								<thead className="sticky top-0 bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
									<tr>
										<th className="px-3 py-2 font-medium">GW</th>
										<th className="px-3 py-2 font-medium">Opp</th>
										<th className="px-3 py-2 font-medium">Mins</th>
										<th className="px-3 py-2 font-medium">Pts</th>
										<th className="px-3 py-2 font-medium">G</th>
										<th className="px-3 py-2 font-medium">A</th>
										<th className="px-3 py-2 font-medium">Bonus</th>
										<th className="px-3 py-2 font-medium">xG</th>
										<th className="px-3 py-2 font-medium">xA</th>
										<th className="px-3 py-2 font-medium">xGI</th>
										<th className="px-3 py-2 font-medium">Price</th>
										<th className="px-3 py-2 font-medium">DefCon</th>
									</tr>
								</thead>
								<tbody>
									{detail.gameweeks.map((g, index) => {
										const opponent = formatMatchOpponent(g);
										return (
											<tr
												key={`${g.round}-${g.kickoff_time ?? index}`}
												className="border-zinc-100 border-t dark:border-zinc-800"
											>
												<td className="px-3 py-2">{g.round}</td>
												<td className="px-3 py-2 whitespace-nowrap">
													{opponent ? (
														<span title={opponent.title}>{opponent.text}</span>
													) : (
														<span className="text-zinc-400 dark:text-zinc-500">
															-
														</span>
													)}
												</td>
												<td className="px-3 py-2">{g.minutes}</td>
												<td className="px-3 py-2">{g.total_points}</td>
												<td className="px-3 py-2">
													{fmtNum(g.goals_scored, 0)}
												</td>
												<td className="px-3 py-2">{fmtNum(g.assists, 0)}</td>
												<td className="px-3 py-2">{fmtNum(g.bonus, 0)}</td>
												<td className="px-3 py-2">
													{fmtNum(g.expected_goals)}
												</td>
												<td className="px-3 py-2">
													{fmtNum(g.expected_assists)}
												</td>
												<td className="px-3 py-2">
													{fmtNum(g.expected_goal_involvements)}
												</td>
												<td className="px-3 py-2">{fmtPrice(g.price)}</td>
												<td className="px-3 py-2">
													{g.defensive_contribution === null
														? fmtPctPoints(null)
														: fmtNum(g.defensive_contribution, 0)}
												</td>
											</tr>
										);
									})}
								</tbody>
							</table>
						</section>
					</>
				)}
			</div>
		</div>
	);
}
