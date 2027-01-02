import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useState } from "react";
import {
	fmtNum,
	fmtPct,
	fmtPctPoints,
	fmtPrice,
	fmtTransferPrices,
} from "../lib/format";
import { isUnavailableStatus } from "../lib/playerStatus";
import { defaultSellingPrice } from "../lib/replacement";
import {
	hasBlankNextGw,
	playerName,
	playerPosition,
	playerTeam,
} from "../lib/squadInsights";
import {
	actionableNextFdr,
	nextSquadSortState,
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
import { roundTo1Decimal } from "../state";
import { FixtureStrip } from "./FixtureStrip";
import { PlayerStatusBadges } from "./PlayerStatusBadges";
import { fixtureClass, flagClass, formatFdrValue } from "./squadDisplay";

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

function buildReplacementRequest(
	row: SquadOverviewRow,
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
	rows: SquadOverviewRow[];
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

export function SquadTable({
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
	startingRows: SquadOverviewRow[];
	benchRows: SquadOverviewRow[];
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
											className={`group/sort flex w-full cursor-pointer select-none items-center gap-1 px-3 py-2 font-medium hover:text-zinc-900 focus-visible:outline-2 focus-visible:outline-sky-500 focus-visible:-outline-offset-2 dark:hover:text-zinc-100 ${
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
											{activeDirection === "asc" ? (
												<ArrowUp
													size={14}
													strokeWidth={1.75}
													aria-hidden="true"
													className="shrink-0 text-zinc-700 dark:text-zinc-200"
												/>
											) : activeDirection === "desc" ? (
												<ArrowDown
													size={14}
													strokeWidth={1.75}
													aria-hidden="true"
													className="shrink-0 text-zinc-700 dark:text-zinc-200"
												/>
											) : (
												<ArrowUpDown
													size={14}
													strokeWidth={1.75}
													aria-hidden="true"
													className="shrink-0 text-zinc-400 opacity-0 transition-opacity group-hover/sort:opacity-70 group-focus-visible/sort:opacity-70 dark:text-zinc-500"
												/>
											)}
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
