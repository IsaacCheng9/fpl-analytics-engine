import type { ColumnDef } from "@tanstack/react-table";
import type { DefconPlayer, DefconProbabilityPlayer } from "../api";
import { fmtNum, fmtPct } from "../lib/format";
import type { Range } from "../lib/heat";
import {
	buildPlayerIdentityColumns,
	buildPlayerTrailingColumns,
	heatCell,
	heatMeta,
	nullableNumericColumn,
} from "./shared";

export const DEFCON_HEAT_KEYS = [
	"window_defcon_hit_rate",
	"window_defcon",
	"season_points_per_million",
];

export const DEFCON_PROB_HEAT_KEYS = [
	"raw_rate",
	"prob",
	"window_defcon",
	"season_points_per_million",
];

export function buildDefconColumns(
	ranges: Record<string, Range>,
	currentPriceByElement?: ReadonlyMap<number, number | null>,
): ColumnDef<DefconPlayer>[] {
	return [
		...buildPlayerIdentityColumns<DefconPlayer>(currentPriceByElement),
		{
			...nullableNumericColumn<DefconPlayer, "window_defcon_hit_rate">(
				"window_defcon_hit_rate",
			),
			header: "Hit Rate",
			cell: heatCell<DefconPlayer>({
				format: fmtPct,
			}),
			meta: heatMeta<DefconPlayer>(
				{
					tooltip:
						"Share of window appearances clearing the DefCon threshold (0-minute games excluded)",
				},
				ranges.window_defcon_hit_rate,
			),
		},
		{
			...nullableNumericColumn<DefconPlayer, "window_defcon">("window_defcon"),
			header: "Avg DefCon",
			cell: heatCell<DefconPlayer>({
				format: (v) => fmtNum(v, 1),
			}),
			meta: heatMeta<DefconPlayer>(
				{
					tooltip:
						"Average defensive-contribution count per appearance over the window (0-minute games excluded)",
				},
				ranges.window_defcon,
			),
		},
		{
			...nullableNumericColumn<DefconPlayer, "window_defcon_hits">(
				"window_defcon_hits",
			),
			header: "Hits",
			cell: heatCell<DefconPlayer>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: {
				tooltip: "Window appearances clearing the DefCon threshold",
				numeric: true,
			},
		},
		{
			...nullableNumericColumn<DefconPlayer, "window_defcon_games">(
				"window_defcon_games",
			),
			header: "Games",
			cell: heatCell<DefconPlayer>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: { tooltip: "Eligible games in the window", numeric: true },
		},
		...buildPlayerTrailingColumns<DefconPlayer>(ranges),
	];
}

export function buildDefconProbColumns(
	ranges: Record<string, Range>,
	currentPriceByElement?: ReadonlyMap<number, number | null>,
): ColumnDef<DefconProbabilityPlayer>[] {
	return [
		...buildPlayerIdentityColumns<DefconProbabilityPlayer>(
			currentPriceByElement,
		),
		{
			...nullableNumericColumn<DefconProbabilityPlayer, "prob">("prob"),
			header: "P(Hit | 60+ Mins)",
			cell: heatCell<DefconProbabilityPlayer>({ format: fmtPct }),
			meta: heatMeta<DefconProbabilityPlayer>(
				{
					tooltip:
						"Modelled probability of clearing the DefCon threshold, conditional on playing 60+ minutes",
				},
				ranges.prob,
			),
		},
		{
			...nullableNumericColumn<DefconProbabilityPlayer, "raw_rate">("raw_rate"),
			header: "Raw Rate",
			cell: heatCell<DefconProbabilityPlayer>({
				format: fmtPct,
			}),
			meta: heatMeta<DefconProbabilityPlayer>(
				{ tooltip: "Observed DefCon hit rate (hits / games)" },
				ranges.raw_rate,
			),
		},
		{
			...nullableNumericColumn<DefconProbabilityPlayer, "window_defcon">(
				"window_defcon",
			),
			header: "Avg DefCon",
			cell: heatCell<DefconProbabilityPlayer>({
				format: (v) => fmtNum(v, 1),
			}),
			meta: heatMeta<DefconProbabilityPlayer>(
				{
					tooltip:
						"Average defensive-contribution count per appearance over the recent window (0-minute games excluded)",
				},
				ranges.window_defcon,
			),
		},
		{
			...nullableNumericColumn<DefconProbabilityPlayer, "games">("games"),
			header: "Games",
			cell: heatCell<DefconProbabilityPlayer>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: {
				tooltip: "Eligible appearances up to this gameweek",
				numeric: true,
			},
		},
		{
			...nullableNumericColumn<DefconProbabilityPlayer, "hits">("hits"),
			header: "Hits",
			cell: heatCell<DefconProbabilityPlayer>({
				format: (v) => fmtNum(v, 0),
			}),
			meta: {
				tooltip: "Appearances clearing the DefCon threshold",
				numeric: true,
			},
		},
		...buildPlayerTrailingColumns<DefconProbabilityPlayer>(
			ranges,
			"recent window",
		),
	];
}
