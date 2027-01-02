import type { ColumnDef } from "@tanstack/react-table";
import type { FormPlayer } from "../api";
import { fmtDelta, fmtNum } from "../lib/format";
import type { Range } from "../lib/heat";
import { formatExpectedPointsBreakdown } from "../lib/xptsBreakdown";
import {
	ACTUAL_COMPARISONS,
	type ActualComparison,
	type ActualComparisonVisibility,
	ATTACKING_METRIC_COLUMN_ORDER,
	ATTACKING_METRIC_GROUP_LABELS,
	ATTACKING_METRIC_KEYS,
	ATTACKING_METRIC_LABELS,
	ATTACKING_METRIC_NOUNS,
	ATTACKING_METRIC_STYLES,
	type AttackingMetric,
	type AttackingMetricColumn,
	type AttackingMetricVisibility,
	DEFAULT_ACTUAL_COMPARISONS,
	type FormTableLens,
} from "../state";
import {
	buildPlayerIdentityColumns,
	buildPlayerNextFixturesColumn,
	buildPlayerPlayingTimeColumns,
	buildPlayerStartRateColumn,
	buildPlayerTrailingColumns,
	expectedPointsPerMillion,
	HeatCell,
	type HeatCellOptions,
	heatCell,
	heatMeta,
	nullableNumericColumn,
} from "./shared";

// Metric columns that get heat shading. The range is computed league-wide from
// an unfiltered query so a player's colour stays fixed as you filter.
export const FORM_HEAT_KEYS = [
	"projected_xgi",
	"expected_points",
	"expected_points_per_million",
	"expected_points_3gw",
	"expected_points_5gw",
	"est_xg90",
	"est_xa90",
	"est_xgi90",
	"window_xg90",
	"window_xa90",
	"window_xgi90",
	"season_xg90",
	"season_xa90",
	"season_xgi90",
	"window_xg90_per_million",
	"window_xa90_per_million",
	"window_xgi90_per_million",
	"season_points_per_million",
	"window_goals",
	"window_assists",
	"season_goals",
	"season_assists",
	"window_goals90",
	"window_assists90",
	"season_goals90",
	"season_assists90",
];

type ActualComparisonColumnSpec = {
	key: keyof FormPlayer & string;
	header: string;
	tooltip: string;
	kind: "count" | "rate" | "delta";
};

// Optional actual-versus-expected columns: the expected stats alone hide
// whether a player is finishing above or below what they create, so these
// expose the real goal/assist counts, per-90 rates, and surpluses against
// xG/xA (totals and per 90) over the same observed rows.
const ACTUAL_COMPARISON_SPECS: Record<
	ActualComparison,
	{ header: string; columns: ActualComparisonColumnSpec[] }
> = {
	goals: {
		header: ATTACKING_METRIC_STYLES.xg.header,
		columns: [
			{
				key: "window_goals",
				header: "Window Goals",
				tooltip:
					"Actual goals scored across the recent window; check the Mins column for the sample size",
				kind: "count",
			},
			{
				key: "window_goals_minus_xg",
				header: "Window Goals +/- xG",
				tooltip:
					"Actual goals minus expected goals summed over the window's matches with observed xG. Positive means finishing overperformance, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "window_goals90",
				header: "Window Goals Per 90",
				tooltip: "Actual goals per 90 minutes across the recent window",
				kind: "rate",
			},
			{
				key: "window_goals_minus_xg90",
				header: "Window Goals +/- xG Per 90",
				tooltip:
					"Actual goals per 90 minus expected goals per 90 over the window's matches with observed xG. Positive means finishing overperformance per 90, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "season_goals",
				header: "Season Goals",
				tooltip: "Actual goals scored season to date",
				kind: "count",
			},
			{
				key: "season_goals_minus_xg",
				header: "Season Goals +/- xG",
				tooltip:
					"Actual goals minus expected goals summed over the season-to-date matches with observed xG. Positive means finishing overperformance, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "season_goals90",
				header: "Season Goals Per 90",
				tooltip: "Actual goals per 90 minutes season to date",
				kind: "rate",
			},
			{
				key: "season_goals_minus_xg90",
				header: "Season Goals +/- xG Per 90",
				tooltip:
					"Actual goals per 90 minus expected goals per 90 over the season-to-date matches with observed xG. Positive means finishing overperformance per 90, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
		],
	},
	assists: {
		header: ATTACKING_METRIC_STYLES.xa.header,
		columns: [
			{
				key: "window_assists",
				header: "Window Assists",
				tooltip:
					"Actual assists recorded across the recent window; check the Mins column for the sample size",
				kind: "count",
			},
			{
				key: "window_assists_minus_xa",
				header: "Window Assists +/- xA",
				tooltip:
					"Actual assists minus expected assists summed over the window's matches with observed xA. Positive means assist overperformance, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "window_assists90",
				header: "Window Assists Per 90",
				tooltip: "Actual assists per 90 minutes across the recent window",
				kind: "rate",
			},
			{
				key: "window_assists_minus_xa90",
				header: "Window Assists +/- xA Per 90",
				tooltip:
					"Actual assists per 90 minus expected assists per 90 over the window's matches with observed xA. Positive means assist overperformance per 90, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "season_assists",
				header: "Season Assists",
				tooltip: "Actual assists recorded season to date",
				kind: "count",
			},
			{
				key: "season_assists_minus_xa",
				header: "Season Assists +/- xA",
				tooltip:
					"Actual assists minus expected assists summed over the season-to-date matches with observed xA. Positive means assist overperformance, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
			{
				key: "season_assists90",
				header: "Season Assists Per 90",
				tooltip: "Actual assists per 90 minutes season to date",
				kind: "rate",
			},
			{
				key: "season_assists_minus_xa90",
				header: "Season Assists +/- xA Per 90",
				tooltip:
					"Actual assists per 90 minus expected assists per 90 over the season-to-date matches with observed xA. Positive means assist overperformance per 90, which tends to regress; negative means underperformance. Descriptive, not a prediction.",
				kind: "delta",
			},
		],
	},
};

function buildFormMetricColumns(
	ranges: Record<string, Range>,
	metric: AttackingMetric,
): ColumnDef<FormPlayer>[] {
	const label = ATTACKING_METRIC_LABELS[metric];
	const noun = ATTACKING_METRIC_NOUNS[metric];
	const styles = ATTACKING_METRIC_STYLES[metric];
	return (
		[
			"est",
			"window",
			"season",
			"delta",
			"value",
		] satisfies AttackingMetricColumn[]
	).map((group) => {
		const groupLabel = ATTACKING_METRIC_GROUP_LABELS[group];
		const key = ATTACKING_METRIC_KEYS[metric][group];
		const formatter: HeatCellOptions =
			group === "delta" ? { format: fmtDelta } : {};
		const tooltip =
			group === "est"
				? `Estimated underlying ${noun} per 90: season to date, pulled towards last season's rate (worth 900 minutes) for players with 900+ minutes last season`
				: group === "window"
					? `Expected ${noun} per 90 minutes over the recent window`
					: group === "season"
						? `Expected ${noun} per 90 minutes, season to date`
						: group === "delta"
							? `Window ${label} per 90 minus season ${label} per 90. Descriptive only: backtests found recent swings revert to the season rate (see Research)`
							: `Window ${label} per 90 divided by price`;
		const header =
			group === "value"
				? `${label} Per 90 Per \u00a3m`
				: `${groupLabel} ${label} Per 90`;
		return {
			id: key,
			// Players without window minutes have no window rate or delta; read
			// them as undefined so they sort last in either direction rather
			// than as zero in the middle of a signed column.
			accessorFn: (row) => row[key] ?? undefined,
			sortUndefined: "last",
			header,
			cell: heatCell<FormPlayer>(formatter),
			// The delta is descriptive, so it is left unshaded rather than
			// coloured as favourable or unfavourable.
			meta:
				group === "delta"
					? { tooltip, headerClassName: styles.header, numeric: true }
					: heatMeta<FormPlayer>(
							{
								tooltip,
								headerClassName: styles.header,
							},
							ranges[key],
							formatter,
						),
		} satisfies ColumnDef<FormPlayer>;
	});
}

function buildActualComparisonColumns(
	ranges: Record<string, Range>,
	comparison: ActualComparison,
): ColumnDef<FormPlayer>[] {
	const spec = ACTUAL_COMPARISON_SPECS[comparison];
	return spec.columns.map((column) => {
		const format =
			column.kind === "delta"
				? fmtDelta
				: column.kind === "count"
					? (v: number | null | undefined) => fmtNum(v, 0)
					: fmtNum;
		return {
			...nullableNumericColumn<FormPlayer, keyof FormPlayer & string>(
				column.key,
			),
			header: column.header,
			cell: heatCell<FormPlayer>({ format }),
			// Finishing deltas are descriptive variance that tends to regress,
			// so leave them unshaded like delta_xgi90 instead of colouring
			// hot streaks green and buy-low underperformers red.
			meta:
				column.kind === "delta"
					? {
							tooltip: column.tooltip,
							headerClassName: spec.header,
							numeric: true,
						}
					: heatMeta<FormPlayer>(
							{ tooltip: column.tooltip, headerClassName: spec.header },
							ranges[column.key] ?? { min: 0, max: 0 },
						),
		} satisfies ColumnDef<FormPlayer>;
	});
}

export function buildFormColumns(
	ranges: Record<string, Range>,
	visibleMetrics: AttackingMetricVisibility,
	currentPriceByElement?: ReadonlyMap<number, number | null>,
	visibleActuals: ActualComparisonVisibility = DEFAULT_ACTUAL_COMPARISONS,
	lens: FormTableLens = "rates",
): ColumnDef<FormPlayer>[] {
	const identityColumns = buildPlayerIdentityColumns<FormPlayer>(
		currentPriceByElement,
	);
	const projectedXgiColumn: ColumnDef<FormPlayer> = {
		...nullableNumericColumn<FormPlayer, "projected_xgi">("projected_xgi"),
		header: "Projected xGI",
		cell: heatCell<FormPlayer>(),
		meta: heatMeta<FormPlayer>(
			{
				tooltip:
					"Expected xGI per match: estimated xGI per 90 times projected minutes. The default ranking, because it ranked future xGI best in backtests (see Research)",
			},
			ranges.projected_xgi,
		),
	};
	const projectedMinutesColumn: ColumnDef<FormPlayer> = {
		...nullableNumericColumn<FormPlayer, "projected_minutes">(
			"projected_minutes",
		),
		header: "Projected Mins",
		cell: heatCell<FormPlayer>({ format: (v) => fmtNum(v, 0) }),
		meta: {
			tooltip:
				"Expected minutes per match: a season-anchored recency blend (20% last match, 55% EWMA, 25% season average) per club match, because recent playing-time changes partly persist",
			numeric: true,
		},
	};
	const expectedPointsColumn: ColumnDef<FormPlayer> = {
		id: "expected_points",
		accessorFn: (row) =>
			typeof row.expected_points === "number" &&
			Number.isFinite(row.expected_points)
				? row.expected_points
				: undefined,
		sortUndefined: "last",
		header: "xPts",
		cell: (info) => {
			const value = info.getValue<number | null | undefined>();
			const text = fmtNum(value, 1);
			if (value == null) {
				return <HeatCell value={value} text={text} />;
			}
			const title = formatExpectedPointsBreakdown(
				info.row.original.expected_points_breakdown,
			);
			return <span title={title ?? undefined}>{text}</span>;
		},
		meta: heatMeta<FormPlayer>(
			{
				tooltip:
					"Expected FPL points for the next gameweek, modelling goals, assists, appearance, clean sheets, goals conceded, DefCon, bonus, and saves summed across the next gameweek's fixtures; 0 for blanks or ruled-out players",
			},
			ranges.expected_points ?? { min: 0, max: 0 },
		),
	};
	const expectedPointsPerMillionColumn: ColumnDef<FormPlayer> = {
		id: "expected_points_per_million",
		accessorFn: (row) => expectedPointsPerMillion(row),
		sortUndefined: "last",
		header: "xPts Per \u00a3m",
		cell: heatCell<FormPlayer>({ format: (v) => fmtNum(v, 2) }),
		meta: heatMeta<FormPlayer>(
			{
				tooltip:
					"Next-gameweek expected FPL points divided by price. Higher indicates stronger short-term value per million",
			},
			ranges.expected_points_per_million ?? { min: 0, max: 0 },
		),
	};
	const expectedPoints3gwColumn: ColumnDef<FormPlayer> = {
		id: "expected_points_3gw",
		accessorFn: (row) =>
			typeof row.expected_points_3gw === "number" &&
			Number.isFinite(row.expected_points_3gw)
				? row.expected_points_3gw
				: undefined,
		sortUndefined: "last",
		header: "xPts (3 GW)",
		cell: heatCell<FormPlayer>({ format: (v) => fmtNum(v, 1) }),
		meta: heatMeta<FormPlayer>(
			{
				tooltip:
					"Sum of expected FPL points across the next 3 gameweeks' scheduled fixtures; 0 when blanking across the window or ruled out on live view, and missing when no fixtures are scheduled",
			},
			ranges.expected_points_3gw ?? { min: 0, max: 0 },
		),
	};
	const expectedPoints5gwColumn: ColumnDef<FormPlayer> = {
		id: "expected_points_5gw",
		accessorFn: (row) =>
			typeof row.expected_points_5gw === "number" &&
			Number.isFinite(row.expected_points_5gw)
				? row.expected_points_5gw
				: undefined,
		sortUndefined: "last",
		header: "xPts (5 GW)",
		cell: heatCell<FormPlayer>({ format: (v) => fmtNum(v, 1) }),
		meta: heatMeta<FormPlayer>(
			{
				tooltip:
					"Sum of expected FPL points across the next 5 gameweeks' scheduled fixtures; 0 when blanking across the window or ruled out on live view, and missing when no fixtures are scheduled",
			},
			ranges.expected_points_5gw ?? { min: 0, max: 0 },
		),
	};

	if (lens === "overview") {
		return [
			...identityColumns,
			projectedXgiColumn,
			projectedMinutesColumn,
			expectedPointsColumn,
			expectedPoints3gwColumn,
			expectedPoints5gwColumn,
			buildPlayerNextFixturesColumn<FormPlayer>(),
			buildPlayerStartRateColumn<FormPlayer>(),
		];
	}

	if (lens === "actuals") {
		return [
			...identityColumns,
			projectedXgiColumn,
			projectedMinutesColumn,
			expectedPointsColumn,
			...ACTUAL_COMPARISONS.filter(
				(comparison) => visibleActuals[comparison],
			).flatMap((comparison) =>
				buildActualComparisonColumns(ranges, comparison),
			),
			buildPlayerNextFixturesColumn<FormPlayer>(),
			...buildPlayerPlayingTimeColumns<FormPlayer>(),
		];
	}

	return [
		...identityColumns,
		projectedXgiColumn,
		projectedMinutesColumn,
		expectedPointsColumn,
		expectedPointsPerMillionColumn,
		expectedPoints3gwColumn,
		expectedPoints5gwColumn,
		...ATTACKING_METRIC_COLUMN_ORDER.filter(
			(metric) => visibleMetrics[metric],
		).flatMap((metric) => buildFormMetricColumns(ranges, metric)),
		...ACTUAL_COMPARISONS.filter(
			(comparison) => visibleActuals[comparison],
		).flatMap((comparison) => buildActualComparisonColumns(ranges, comparison)),
		...buildPlayerTrailingColumns<FormPlayer>(ranges),
	];
}
