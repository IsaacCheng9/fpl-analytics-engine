import type { ColumnDef } from "@tanstack/react-table";
import type { ClubForm } from "../api";
import { FixtureStrip } from "../components/FixtureStrip";
import { fmtDelta, fmtNum } from "../lib/format";
import type { Range } from "../lib/heat";
import type { ClubColumnGroup, ClubColumnVisibility } from "../state";
import { fdrMeta, heatCell, heatMeta, nullableNumericColumn } from "./shared";

export const CLUB_HEAT_KEYS = [
	"window_xg_per_match",
	"season_xg_per_match",
	"delta_xg_per_match",
	"window_goals_for_per_match",
	"delta_goals_for_per_match",
	"window_xgc_per_match",
	"season_xgc_per_match",
	"delta_xgc_per_match",
	"window_xgd_per_match",
	"season_xgd_per_match",
	"window_goals_against_per_match",
	"delta_goals_against_per_match",
	"window_finishing_delta",
	"season_finishing_delta",
	"window_concession_delta",
	"season_concession_delta",
	"window_finishing_delta_total",
	"season_finishing_delta_total",
	"window_concession_delta_total",
	"season_concession_delta_total",
	"window_goal_difference_delta",
	"season_goal_difference_delta",
	"window_goal_difference_delta_total",
	"season_goal_difference_delta_total",
	"attack_form",
	"defence_form",
];

const CLUB_OVERPERFORMANCE_SPECS = {
	xG: {
		prefix: "finishing",
		definition: "goals scored minus xG",
		positive: "more goals scored",
	},
	xGC: {
		prefix: "concession",
		definition: "xGC minus goals conceded",
		positive: "fewer goals conceded",
	},
	xGD: {
		prefix: "goal_difference",
		definition: "goal difference minus xGD",
		positive: "a better goal difference",
	},
} as const;

const CLUB_COLUMN_GROUPS: Record<string, ClubColumnGroup> = {
	window_matches: "matches",
	window_xg_per_match: "xg",
	season_xg_per_match: "xg",
	delta_xg_per_match: "xg",
	window_xgc_per_match: "xgc",
	season_xgc_per_match: "xgc",
	delta_xgc_per_match: "xgc",
	attack_form: "form",
	defence_form: "form",
	window_xgd_per_match: "xgd",
	season_xgd_per_match: "xgd",
	avg_fdr: "fdr",
	next_fixtures: "fdr",
	window_finishing_delta_total: "finishing_total",
	season_finishing_delta_total: "finishing_total",
	window_finishing_delta: "finishing_rate",
	season_finishing_delta: "finishing_rate",
	window_concession_delta_total: "concession_total",
	season_concession_delta_total: "concession_total",
	window_concession_delta: "concession_rate",
	season_concession_delta: "concession_rate",
	window_goal_difference_delta_total: "goal_difference_total",
	season_goal_difference_delta_total: "goal_difference_total",
	window_goal_difference_delta: "goal_difference_rate",
	season_goal_difference_delta: "goal_difference_rate",
};

function clubColumnId(column: ColumnDef<ClubForm>): string {
	return (
		column.id ?? ("accessorKey" in column ? String(column.accessorKey) : "")
	);
}

function isClubColumnVisible(
	column: ColumnDef<ClubForm>,
	visibleColumns: ClubColumnVisibility,
): boolean {
	const group = CLUB_COLUMN_GROUPS[clubColumnId(column)];
	return group === undefined || visibleColumns[group];
}

function buildOverperformanceColumn(
	ranges: Record<string, Range>,
	period: "window" | "season",
	metric: keyof typeof CLUB_OVERPERFORMANCE_SPECS,
	total: boolean,
): ColumnDef<ClubForm> {
	const defensive = metric === "xGC";
	const { prefix, definition, positive } = CLUB_OVERPERFORMANCE_SPECS[metric];
	const key = `${period}_${prefix}_delta${total ? "_total" : ""}` as const;
	const range = ranges[key];
	const label = period === "window" ? "Window" : "Season";
	return {
		id: key,
		accessorFn: (row) => {
			const value = row[key];
			// Preserve the API's conceded-minus-expected sign; show favourable
			// values as positive.
			return value == null
				? undefined
				: defensive
					? value === 0
						? 0
						: -value
					: value;
		},
		sortUndefined: "last",
		header: `${label} ${metric} +/- ${total ? "Total" : "Per Match"}`,
		cell: heatCell<ClubForm>({ format: fmtDelta }),
		meta: heatMeta<ClubForm>(
			{
				tooltip: `${metric} over/underperformance: ${definition}${total ? " in total" : " per match"} ${period === "window" ? "over the recent window" : "over the season to date"}. Positive means ${positive} than expected; negative means underperformance. Descriptive, not a prediction.`,
			},
			range,
			// Centre on zero so underperformance is never shaded favourably.
			{ scale: "diverging" },
		),
	};
}

export function buildClubColumns(
	ranges: Record<string, Range>,
	visibleColumns: ClubColumnVisibility,
): ColumnDef<ClubForm>[] {
	const columns: ColumnDef<ClubForm>[] = [
		{ accessorKey: "team_name", header: "Club" },
		{
			...nullableNumericColumn<ClubForm, "window_matches">("window_matches"),
			header: "Matches",
			cell: heatCell<ClubForm>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: { tooltip: "Club matches in the recent window", numeric: true },
		},
		{
			...nullableNumericColumn<ClubForm, "window_xg_per_match">(
				"window_xg_per_match",
			),
			header: "Window xG",
			cell: heatCell<ClubForm>(),
			meta: heatMeta<ClubForm>(
				{ tooltip: "Expected goals per match over the recent window" },
				ranges.window_xg_per_match,
			),
		},
		{
			...nullableNumericColumn<ClubForm, "season_xg_per_match">(
				"season_xg_per_match",
			),
			header: "Season xG",
			cell: heatCell<ClubForm>(),
			meta: heatMeta<ClubForm>(
				{ tooltip: "Expected goals per match, season to date" },
				ranges.season_xg_per_match,
			),
		},
		{
			...nullableNumericColumn<ClubForm, "delta_xg_per_match">(
				"delta_xg_per_match",
			),
			header: "Delta xG",
			cell: heatCell<ClubForm>({
				format: fmtDelta,
			}),
			meta: heatMeta<ClubForm>(
				{
					tooltip:
						"Window xG per match minus season xG per match; positive means the attack is creating more",
				},
				ranges.delta_xg_per_match,
				{ scale: "diverging" },
			),
		},
		buildOverperformanceColumn(ranges, "window", "xG", true),
		buildOverperformanceColumn(ranges, "window", "xG", false),
		buildOverperformanceColumn(ranges, "season", "xG", true),
		buildOverperformanceColumn(ranges, "season", "xG", false),
		...(visibleColumns.goals
			? [
					{
						...nullableNumericColumn<ClubForm, "window_goals_for_per_match">(
							"window_goals_for_per_match",
						),
						header: "Window Goals",
						cell: heatCell<ClubForm>(),
						meta: heatMeta<ClubForm>(
							{
								tooltip: "Goals scored per match over the recent window",
							},
							ranges.window_goals_for_per_match,
						),
					},
					{
						...nullableNumericColumn<ClubForm, "delta_goals_for_per_match">(
							"delta_goals_for_per_match",
						),
						header: "Delta Goals",
						cell: heatCell<ClubForm>({
							format: fmtDelta,
						}),
						meta: heatMeta<ClubForm>(
							{
								tooltip:
									"Window goals per match minus season goals per match; useful context for finishing variance",
							},
							ranges.delta_goals_for_per_match,
							{ scale: "diverging" },
						),
					},
				]
			: []),
		{
			...nullableNumericColumn<ClubForm, "attack_form">("attack_form"),
			header: "Attack Form",
			cell: heatCell<ClubForm>({ format: fmtDelta }),
			meta: heatMeta<ClubForm>(
				{
					tooltip: "Recent xG per match improvement versus the season baseline",
				},
				ranges.attack_form,
				{ scale: "diverging" },
			),
		},
		{
			...nullableNumericColumn<ClubForm, "window_xgc_per_match">(
				"window_xgc_per_match",
			),
			header: "Window xGC",
			cell: heatCell<ClubForm>({
				lowerIsBetter: true,
			}),
			meta: heatMeta<ClubForm>(
				{
					tooltip: "Expected goals conceded per match over the recent window",
				},
				ranges.window_xgc_per_match,
				{ lowerIsBetter: true },
			),
		},
		{
			...nullableNumericColumn<ClubForm, "season_xgc_per_match">(
				"season_xgc_per_match",
			),
			header: "Season xGC",
			cell: heatCell<ClubForm>({
				lowerIsBetter: true,
			}),
			meta: heatMeta<ClubForm>(
				{ tooltip: "Expected goals conceded per match, season to date" },
				ranges.season_xgc_per_match,
				{ lowerIsBetter: true },
			),
		},
		{
			...nullableNumericColumn<ClubForm, "delta_xgc_per_match">(
				"delta_xgc_per_match",
			),
			header: "Delta xGC",
			cell: heatCell<ClubForm>({
				lowerIsBetter: true,
				format: fmtDelta,
			}),
			meta: heatMeta<ClubForm>(
				{
					tooltip:
						"Window xGC per match minus season xGC per match; negative means the defence is allowing less",
				},
				ranges.delta_xgc_per_match,
				{ lowerIsBetter: true, scale: "diverging" },
			),
		},
		buildOverperformanceColumn(ranges, "window", "xGC", true),
		buildOverperformanceColumn(ranges, "window", "xGC", false),
		buildOverperformanceColumn(ranges, "season", "xGC", true),
		buildOverperformanceColumn(ranges, "season", "xGC", false),
		...(visibleColumns.ga
			? [
					{
						...nullableNumericColumn<
							ClubForm,
							"window_goals_against_per_match"
						>("window_goals_against_per_match"),
						header: "Window Goals Conceded",
						cell: heatCell<ClubForm>({
							lowerIsBetter: true,
						}),
						meta: heatMeta<ClubForm>(
							{
								tooltip: "Goals conceded per match over the recent window",
							},
							ranges.window_goals_against_per_match,
							{ lowerIsBetter: true },
						),
					},
					{
						...nullableNumericColumn<ClubForm, "delta_goals_against_per_match">(
							"delta_goals_against_per_match",
						),
						header: "Delta Goals Conceded",
						cell: heatCell<ClubForm>({
							lowerIsBetter: true,
							format: fmtDelta,
						}),
						meta: heatMeta<ClubForm>(
							{
								tooltip:
									"Window goals conceded per match minus season goals conceded per match",
							},
							ranges.delta_goals_against_per_match,
							{ lowerIsBetter: true, scale: "diverging" },
						),
					},
				]
			: []),
		{
			...nullableNumericColumn<ClubForm, "defence_form">("defence_form"),
			header: "Defence Form",
			cell: heatCell<ClubForm>({ format: fmtDelta }),
			meta: heatMeta<ClubForm>(
				{
					tooltip:
						"Recent xGC per match improvement versus the season baseline; positive is better",
				},
				ranges.defence_form,
				{ scale: "diverging" },
			),
		},
		{
			...nullableNumericColumn<ClubForm, "window_xgd_per_match">(
				"window_xgd_per_match",
			),
			header: "Window xGD",
			cell: heatCell<ClubForm>({ format: fmtDelta }),
			meta: heatMeta<ClubForm>(
				{
					tooltip:
						"xG minus xGC per match over the recent window; positive means the club is out-creating opponents",
				},
				ranges.window_xgd_per_match,
				{ scale: "diverging" },
			),
		},
		{
			...nullableNumericColumn<ClubForm, "season_xgd_per_match">(
				"season_xgd_per_match",
			),
			header: "Season xGD",
			cell: heatCell<ClubForm>({ format: fmtDelta }),
			meta: heatMeta<ClubForm>(
				{ tooltip: "xG minus xGC per match, season to date" },
				ranges.season_xgd_per_match,
				{ scale: "diverging" },
			),
		},
		buildOverperformanceColumn(ranges, "window", "xGD", true),
		buildOverperformanceColumn(ranges, "window", "xGD", false),
		buildOverperformanceColumn(ranges, "season", "xGD", true),
		buildOverperformanceColumn(ranges, "season", "xGD", false),
		{
			...nullableNumericColumn<ClubForm, "avg_fdr">("avg_fdr"),
			header: "FDR (Next 5)",
			cell: heatCell<ClubForm>({
				lowerIsBetter: true,
				format: (v) => fmtNum(v, 1),
			}),
			meta: fdrMeta<ClubForm>({
				tooltip:
					"Average fixture difficulty over the next 5 gameweeks; lower is easier",
			}),
		},
		{
			id: "next_fixtures",
			accessorKey: "next_fixtures",
			enableSorting: false,
			header: "Next 5",
			cell: ({ row }) => (
				<FixtureStrip
					fixtures={row.original.next_fixtures ?? []}
					startGw={row.original.as_of_gw + 1}
				/>
			),
			meta: {
				tooltip:
					"Upcoming 5-gameweek fixture run, colour-coded by fixture difficulty",
			},
		},
	];
	return columns.filter((column) =>
		isClubColumnVisible(column, visibleColumns),
	);
}
