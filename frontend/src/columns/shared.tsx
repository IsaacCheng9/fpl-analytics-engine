import type { Cell, CellContext, ColumnDef } from "@tanstack/react-table";
import type { FormPlayer, PlayerContext } from "../api";
import { FixtureStrip } from "../components/FixtureStrip";
import { PlayerStatusBadges } from "../components/PlayerStatusBadges";
import { fmtNum, fmtPct, fmtPctPoints, fmtPrice } from "../lib/format";
import {
	divergingScale,
	FDR_SCALE,
	type HeatScale,
	heatColour,
	type Range,
	sequentialScale,
} from "../lib/heat";
import {
	defaultMinMinutes,
	MIN_MINUTES_PER_GAMEWEEK,
	type TransferFilterRow,
} from "../state";

// Sequential shades more-is-better metrics and diverging centres changes on
// zero. FDR uses fdrMeta's fixed 1-5 scale, and context columns skip heatMeta
// entirely and stay unshaded.
type HeatScaleKind = "sequential" | "diverging";
export type HeatCellOptions = {
	lowerIsBetter?: boolean;
	scale?: HeatScaleKind;
	format?: (value: number | null | undefined) => string;
};

type PlayerTrailingRow = TransferFilterRow &
	Pick<
		PlayerContext,
		| "season_points_per_million"
		| "window_mins_per_appearance"
		| "window_start_rate"
	> & {
		window_minutes: number | null;
	};

// Map nullable API numbers to undefined so TanStack Table always sorts missing
// values last in either direction rather than coercing null to 0.
export function nullableNumericColumn<T, K extends keyof T & string>(
	key: K,
): {
	id: K;
	accessorFn: (row: T) => T[K] | undefined;
	sortUndefined: "last";
} {
	return {
		id: key,
		accessorFn: (row) => row[key] ?? undefined,
		sortUndefined: "last",
	};
}

// Compute next-GW expected points per million, preferring an explicit API
// field when present and otherwise deriving it from expected_points / price.
export function expectedPointsPerMillion(
	row: Pick<FormPlayer, "expected_points" | "price"> & {
		expected_points_per_million?: number | null;
	},
): number | undefined {
	if (
		typeof row.expected_points_per_million === "number" &&
		Number.isFinite(row.expected_points_per_million)
	) {
		return row.expected_points_per_million;
	}
	if (
		typeof row.expected_points === "number" &&
		Number.isFinite(row.expected_points) &&
		typeof row.price === "number" &&
		Number.isFinite(row.price) &&
		row.price > 0
	) {
		return row.expected_points / row.price;
	}
	return undefined;
}

function readRangeValue(row: unknown, key: string): number | undefined {
	if (row === null || typeof row !== "object") {
		return undefined;
	}
	const record = row as Record<string, unknown>;
	const direct = record[key];
	if (typeof direct === "number" && Number.isFinite(direct)) {
		return direct;
	}
	if (key === "expected_points_per_million") {
		return expectedPointsPerMillion(
			record as Pick<FormPlayer, "expected_points" | "price"> & {
				expected_points_per_million?: number | null;
			},
		);
	}
	return undefined;
}

// Min/max per metric across the supplied (league-wide) rows.
export function computeRanges(
	rows: readonly unknown[],
	keys: string[],
): Record<string, Range> {
	const ranges: Record<string, Range> = {};
	for (const key of keys) {
		const values = rows
			.map((row) => readRangeValue(row, key))
			.filter((value): value is number => value !== undefined);
		ranges[key] =
			values.length > 0
				? { min: Math.min(...values), max: Math.max(...values) }
				: { min: 0, max: 0 };
	}
	return ranges;
}

// Pick the league-wide rows that set the heat ranges. Per-90 rates from a
// one-minute cameo can dwarf every regular starter's, so require at least one
// half of football (45 minutes at GW1, scaling with the automatic floor up to
// 180 by GW5) unless the user raised the floor higher. If a stricter floor
// matches nobody, fall back to the regular floor, then the chosen floor, then
// every row.
export function heatReferenceRows<T extends { window_minutes: number | null }>(
	rows: T[],
	minMinutes: number,
	gameweeksPlayed: number,
): T[] {
	const regularFloor = Math.max(
		defaultMinMinutes(gameweeksPlayed),
		MIN_MINUTES_PER_GAMEWEEK,
	);
	const floors = [Math.max(minMinutes, regularFloor), regularFloor, minMinutes];
	for (const floor of floors) {
		const cohort = rows.filter((row) => (row.window_minutes ?? 0) >= floor);
		if (cohort.length > 0) {
			return cohort;
		}
	}
	return rows;
}

// Render the cell text; the table cell owns the background fill.
export function HeatCell({
	value,
	text,
}: {
	value: number | null | undefined;
	text: string;
}) {
	if (value == null) {
		return <span className="text-zinc-400 dark:text-zinc-500">-</span>;
	}
	return <span>{text}</span>;
}

// Build the text renderer for a numeric cell; heatMeta owns any shading.
export function heatCell<T>(opts: HeatCellOptions = {}) {
	const format =
		opts.format ?? ((value: number | null | undefined) => fmtNum(value));
	return (info: CellContext<T, unknown>) => {
		const value = info.getValue<number | null | undefined>();
		return <HeatCell value={value} text={format(value)} />;
	};
}

function heatScale(range: Range, opts: HeatCellOptions): HeatScale {
	const lowerIsBetter = opts.lowerIsBetter ?? false;
	switch (opts.scale ?? "sequential") {
		case "sequential":
			return sequentialScale(range, lowerIsBetter);
		case "diverging":
			return divergingScale(range, lowerIsBetter);
	}
}

function heatCellStyle<T>(
	scale: HeatScale,
): (cell: Cell<T, unknown>) => { backgroundColor: string } | undefined {
	return (cell) => {
		const backgroundColor = heatColour(cell.getValue<number | null>(), scale);
		return backgroundColor ? { backgroundColor } : undefined;
	};
}

export function heatMeta<T>(
	meta: ColumnDef<T>["meta"],
	range: Range,
	opts: HeatCellOptions = {},
): ColumnDef<T>["meta"] {
	return {
		...meta,
		numeric: true,
		cellStyle: heatCellStyle<T>(heatScale(range, opts)),
	};
}

// FDR is a fixed 1-5 rating, so it needs no league-wide range.
export function fdrMeta<T>(meta: ColumnDef<T>["meta"]): ColumnDef<T>["meta"] {
	return { ...meta, numeric: true, cellStyle: heatCellStyle<T>(FDR_SCALE) };
}

// Player, position, team and price stay pinned on the left of every player table.
export function buildPlayerIdentityColumns<
	T extends TransferFilterRow & { element: number },
>(currentPriceByElement?: ReadonlyMap<number, number | null>): ColumnDef<T>[] {
	return [
		{
			accessorKey: "web_name",
			header: "Player",
			cell: (info) => {
				const name = info.getValue<string>();
				return (
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="min-w-0 truncate" title={name}>
							{name}
						</span>
						<PlayerStatusBadges player={info.row.original} mode="compact" />
					</span>
				);
			},
		},
		{ accessorKey: "position", header: "Pos" },
		{ accessorKey: "team_name", header: "Team" },
		{
			...nullableNumericColumn<T, "price">("price"),
			header: "Price",
			cell: (info) => {
				const historical = info.getValue<number | null | undefined>();
				const current = currentPriceByElement?.get(info.row.original.element);
				if (
					current !== undefined &&
					current !== null &&
					(historical === null ||
						historical === undefined ||
						Math.abs(current - historical) > 1e-6)
				) {
					return (
						<span className="inline-flex flex-col items-end leading-tight">
							<span>{fmtPrice(historical)}</span>
							<span className="text-[11px] text-sky-700 dark:text-sky-300">
								Now {fmtPrice(current)}
							</span>
						</span>
					);
				}
				return fmtPrice(historical);
			},
			meta: { numeric: true },
		},
	];
}

export function buildPlayerNextFixturesColumn<
	T extends TransferFilterRow,
>(): ColumnDef<T> {
	return {
		id: "next_fixtures",
		accessorKey: "next_fixtures",
		enableSorting: false,
		header: "Next 5",
		cell: ({ row }) => (
			<FixtureStrip
				fixtures={row.original.next_fixtures ?? []}
				startGw={
					row.original.as_of_gw != null ? row.original.as_of_gw + 1 : undefined
				}
			/>
		),
		meta: {
			tooltip:
				"Upcoming 5-gameweek fixture run, colour-coded by fixture difficulty",
		},
	};
}

export function buildPlayerPlayingTimeColumns<T extends PlayerTrailingRow>(
	windowLabel: "window" | "recent window" = "window",
): ColumnDef<T>[] {
	return [
		{
			...nullableNumericColumn<T, "window_minutes">("window_minutes"),
			header: "Mins",
			cell: heatCell<T>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: {
				tooltip: `Total minutes played across the ${windowLabel}`,
				numeric: true,
			},
		},
		{
			...nullableNumericColumn<T, "window_mins_per_appearance">(
				"window_mins_per_appearance",
			),
			header: "Mins Per App",
			cell: heatCell<T>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: {
				tooltip: `Average minutes per appearance in the ${windowLabel}; 0-minute games are excluded`,
				numeric: true,
			},
		},
		buildPlayerStartRateColumn<T>(windowLabel),
	];
}

export function buildPlayerStartRateColumn<T extends PlayerTrailingRow>(
	windowLabel: "window" | "recent window" = "window",
): ColumnDef<T> {
	return {
		...nullableNumericColumn<T, "window_start_rate">("window_start_rate"),
		header: "Start %",
		cell: heatCell<T>({ format: fmtPct }),
		meta: {
			tooltip: `Share of ${windowLabel} games the player started`,
			numeric: true,
		},
	};
}

// Fixture and ownership context follows each table's signal columns.
function buildPlayerContextColumns<
	T extends TransferFilterRow,
>(): ColumnDef<T>[] {
	return [
		{
			...nullableNumericColumn<T, "avg_fdr">("avg_fdr"),
			header: "FDR (Next 5)",
			cell: heatCell<T>({
				lowerIsBetter: true,
				format: (v) => fmtNum(v, 1),
			}),
			meta: fdrMeta<T>({
				tooltip:
					"Average fixture difficulty over the next 5 gameweeks; lower is easier",
			}),
		},
		buildPlayerNextFixturesColumn<T>(),
		{
			...nullableNumericColumn<T, "current_ownership">("current_ownership"),
			header: "Owned %",
			cell: heatCell<T>({
				lowerIsBetter: true,
				format: (v) => fmtPctPoints(v, 1),
			}),
			meta: {
				tooltip:
					"Current ownership percentage; a live snapshot, not point-in-time",
				numeric: true,
			},
		},
	];
}

// Trailing value, fixture context, and playing-time columns shared by every
// player table. Pass "recent window" when the table's primary metric spans a
// different horizon from the playing-time window.
export function buildPlayerTrailingColumns<T extends PlayerTrailingRow>(
	ranges: Record<string, Range>,
	windowLabel: "window" | "recent window" = "window",
): ColumnDef<T>[] {
	return [
		{
			...nullableNumericColumn<T, "season_points_per_million">(
				"season_points_per_million",
			),
			header: "Points Per \u00a3m",
			cell: heatCell<T>({
				format: (v) => fmtNum(v, 1),
			}),
			meta: heatMeta<T>(
				{ tooltip: "Total season points divided by price" },
				ranges.season_points_per_million,
			),
		},
		...buildPlayerContextColumns<T>(),
		...buildPlayerPlayingTimeColumns<T>(windowLabel),
	];
}
