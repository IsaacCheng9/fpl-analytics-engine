import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { vi } from "vitest";
import type { CurrentPlayerContext } from "../api";
import { mockLocalStorage } from "./fixtures";

export const meta = {
	name: "fpl-analytics-engine",
	season: "2025-26",
	latest_gw: 38,
	data_status: "ready",
	next_deadline: null,
};
export const formRows = [
	{
		element: 1,
		web_name: "Mbeumo",
		position: "MID",
		team_name: "Man Utd",
		price: 8,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.5,
		window_xa90: 0.4,
		window_xgi90: 0.97,
		season_xg90: 0.3,
		season_xa90: 0.26,
		season_xgi90: 0.56,
		delta_xg90: 0.2,
		delta_xa90: 0.14,
		delta_xgi90: 0.41,
		window_xg90_per_million: 0.06,
		window_xa90_per_million: 0.05,
		window_xgi90_per_million: 0.12,
		season_points_per_million: 5.0,
		est_xg90: 0.32,
		est_xa90: 0.28,
		est_xgi90: 0.6,
		projected_minutes: 85,
		projected_xgi: 0.57,
		window_start_rate: 1.0,
		window_mins_per_appearance: 88,
		upcoming_fixtures: 5,
		avg_fdr: 2.6,
		next_fixture_gw: 39,
		next_opponent_name: "Everton",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [
			{
				gw: 39,
				opponent_name: "Everton",
				opponent_short_name: "EVE",
				was_home: true,
				fdr: 2,
			},
		],
		current_ownership: 25.5,
		as_of_gw: 38,
	},
	{
		element: 2,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.3,
		window_xa90: 0.5,
		window_xgi90: 0.8,
		season_xg90: 0.28,
		season_xa90: 0.34,
		season_xgi90: 0.62,
		delta_xg90: 0.02,
		delta_xa90: 0.16,
		delta_xgi90: 0.18,
		window_xg90_per_million: 0.03,
		window_xa90_per_million: 0.05,
		window_xgi90_per_million: 0.08,
		season_points_per_million: 4.2,
		est_xg90: 0.3,
		est_xa90: 0.33,
		est_xgi90: 0.63,
		projected_minutes: 76,
		projected_xgi: 0.53,
		window_start_rate: 0.8,
		window_mins_per_appearance: 79,
		upcoming_fixtures: 5,
		avg_fdr: 3.4,
		next_fixture_gw: 39,
		next_opponent_name: "Chelsea",
		next_was_home: false,
		next_fdr: 4,
		next_fixtures: [
			{
				gw: 39,
				opponent_name: "Chelsea",
				opponent_short_name: "CHE",
				was_home: false,
				fdr: 4,
			},
		],
		current_ownership: 40.1,
		as_of_gw: 38,
	},
];
export const broadFormRows = [
	...formRows,
	{
		element: 3,
		web_name: "Haaland",
		position: "FWD",
		team_name: "Man City",
		price: 14,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.7,
		window_xa90: 0.1,
		window_xgi90: 0.8,
		season_xg90: 0.8,
		season_xa90: 0.15,
		season_xgi90: 0.95,
		delta_xg90: -0.1,
		delta_xa90: -0.05,
		delta_xgi90: -0.15,
		window_xg90_per_million: 0.05,
		window_xa90_per_million: 0.01,
		window_xgi90_per_million: 0.06,
		season_points_per_million: 4.8,
		est_xg90: 0.78,
		est_xa90: 0.16,
		est_xgi90: 0.94,
		projected_minutes: 90,
		projected_xgi: 0.94,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 39,
		next_opponent_name: "Brighton",
		next_was_home: true,
		next_fdr: 3,
		next_fixtures: [
			{
				gw: 39,
				opponent_name: "Brighton",
				opponent_short_name: "BHA",
				was_home: true,
				fdr: 3,
			},
		],
		current_ownership: 55.2,
		as_of_gw: 38,
	},
];
export const withHistoricalFixtureContext = <T extends typeof broadFormRows>(
	rows: T,
): T =>
	rows.map((row) => ({
		...row,
		next_fixture_gw: 31,
		next_opponent_name: "Historical",
		next_was_home: true,
		next_fdr: 5,
		next_fixtures: [
			{
				gw: 31,
				opponent_name: "Historical",
				opponent_short_name: "HIS",
				was_home: true,
				fdr: 5,
			},
		],
	})) as T;
export const currentPlayerContexts: CurrentPlayerContext[] = broadFormRows.map(
	(row) => ({
		element: row.element,
		web_name: row.web_name,
		position: row.position,
		team_name: row.team_name,
		price: row.price,
		current_ownership: row.current_ownership,
		upcoming_fixtures: row.upcoming_fixtures,
		avg_fdr: row.avg_fdr,
		next_fixture_gw: row.next_fixture_gw,
		next_opponent_name: row.next_opponent_name,
		next_was_home: row.next_was_home,
		next_fdr: row.next_fdr,
		next_fixtures: row.next_fixtures,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
	}),
);
export const clubRows = [
	{
		team: 1,
		team_name: "Arsenal",
		window_matches: 5,
		season_matches: 38,
		window_xg_per_match: 2.1,
		season_xg_per_match: 1.7,
		delta_xg_per_match: 0.4,
		window_goals_for_per_match: 2.4,
		season_goals_for_per_match: 1.9,
		delta_goals_for_per_match: 0.5,
		window_xgc_per_match: 0.8,
		season_xgc_per_match: 1.1,
		delta_xgc_per_match: -0.3,
		window_goals_against_per_match: 0.6,
		season_goals_against_per_match: 0.9,
		delta_goals_against_per_match: -0.3,
		window_finishing_delta: 0.3,
		window_concession_delta: -0.2,
		attack_form: 0.4,
		defence_form: 0.3,
		upcoming_fixtures: 5,
		avg_fdr: 2.4,
		as_of_gw: 38,
	},
	{
		team: 3,
		team_name: "Man Utd",
		window_matches: 5,
		season_matches: 38,
		window_xg_per_match: 1.8,
		season_xg_per_match: 1.5,
		delta_xg_per_match: 0.3,
		window_goals_for_per_match: 1.6,
		season_goals_for_per_match: 1.4,
		delta_goals_for_per_match: 0.2,
		window_xgc_per_match: 1.2,
		season_xgc_per_match: 1.3,
		delta_xgc_per_match: -0.1,
		window_goals_against_per_match: 1.0,
		season_goals_against_per_match: 1.2,
		delta_goals_against_per_match: -0.2,
		window_finishing_delta: -0.2,
		window_concession_delta: -0.2,
		attack_form: 0.3,
		defence_form: 0.1,
		upcoming_fixtures: 5,
		avg_fdr: 2.6,
		as_of_gw: 38,
	},
	{
		team: 2,
		team_name: "Chelsea",
		window_matches: 5,
		season_matches: 38,
		window_xg_per_match: 1.0,
		season_xg_per_match: 1.4,
		delta_xg_per_match: -0.4,
		window_goals_for_per_match: 0.8,
		season_goals_for_per_match: 1.5,
		delta_goals_for_per_match: -0.7,
		window_xgc_per_match: 1.7,
		season_xgc_per_match: 1.2,
		delta_xgc_per_match: 0.5,
		window_goals_against_per_match: 2.0,
		season_goals_against_per_match: 1.2,
		delta_goals_against_per_match: 0.8,
		window_finishing_delta: -0.2,
		window_concession_delta: 0.3,
		attack_form: -0.4,
		defence_form: -0.5,
		upcoming_fixtures: 5,
		avg_fdr: 3.2,
		as_of_gw: 38,
	},
].map((row) => ({
	...row,
	season_finishing_delta:
		row.season_goals_for_per_match - row.season_xg_per_match,
	season_concession_delta:
		row.season_goals_against_per_match - row.season_xgc_per_match,
	window_finishing_delta_total: row.window_finishing_delta * row.window_matches,
	season_finishing_delta_total:
		(row.season_goals_for_per_match - row.season_xg_per_match) *
		row.season_matches,
	window_concession_delta_total:
		row.window_concession_delta * row.window_matches,
	season_concession_delta_total:
		(row.season_goals_against_per_match - row.season_xgc_per_match) *
		row.season_matches,
	window_xgd_per_match: row.window_xg_per_match - row.window_xgc_per_match,
	season_xgd_per_match: row.season_xg_per_match - row.season_xgc_per_match,
	window_goal_difference_delta:
		row.window_finishing_delta - row.window_concession_delta,
	season_goal_difference_delta:
		row.season_goals_for_per_match -
		row.season_goals_against_per_match -
		(row.season_xg_per_match - row.season_xgc_per_match),
	window_goal_difference_delta_total:
		(row.window_finishing_delta - row.window_concession_delta) *
		row.window_matches,
	season_goal_difference_delta_total:
		(row.season_goals_for_per_match -
			row.season_goals_against_per_match -
			(row.season_xg_per_match - row.season_xgc_per_match)) *
		row.season_matches,
}));

export const defconRows = [
	{
		element: 1,
		web_name: "Mbeumo",
		position: "MID",
		team_name: "Man Utd",
		price: 8,
		window_games: 5,
		window_minutes: 450,
		window_defcon_hits: 3,
		window_defcon_games: 5,
		window_defcon_hit_rate: 0.6,
		window_defcon: 8.2,
		window_xgi90_per_million: 0.12,
		season_points_per_million: 5.0,
		window_start_rate: 1.0,
		window_mins_per_appearance: 88,
		upcoming_fixtures: 5,
		avg_fdr: 2.6,
		current_ownership: 25.5,
		as_of_gw: 38,
	},
	{
		element: 2,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10,
		window_games: 5,
		window_minutes: 450,
		window_defcon_hits: 2,
		window_defcon_games: 5,
		window_defcon_hit_rate: 0.4,
		window_defcon: 7.1,
		window_xgi90_per_million: 0.08,
		season_points_per_million: 4.2,
		window_start_rate: 0.8,
		window_mins_per_appearance: 79,
		upcoming_fixtures: 5,
		avg_fdr: 3.4,
		current_ownership: 40.1,
		as_of_gw: 38,
	},
	{
		element: 3,
		web_name: "Haaland",
		position: "FWD",
		team_name: "Man City",
		price: 14,
		window_games: 5,
		window_minutes: 450,
		window_defcon_hits: 0,
		window_defcon_games: 5,
		window_defcon_hit_rate: 0,
		window_defcon: 1.2,
		window_xgi90_per_million: 0.06,
		season_points_per_million: 4.8,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		current_ownership: 55.2,
		as_of_gw: 38,
	},
];

// Deliberately omits the fixture/value context fields to mimic an older API
// payload; the view must degrade to dashes rather than crash on missing fields.
export const probRows = [
	{
		element: 1,
		web_name: "Mbeumo",
		position: "MID",
		team_name: "Man Utd",
		games: 10,
		hits: 6,
		raw_rate: 0.6,
		prob: 0.52,
		as_of_gw: 38,
	},
	{
		element: 2,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		games: 10,
		hits: 4,
		raw_rate: 0.4,
		prob: 0.45,
		as_of_gw: 38,
	},
	{
		element: 4,
		web_name: "Senesi",
		position: "DEF",
		team_name: "Bournemouth",
		games: 15,
		hits: 12,
		raw_rate: 0.8,
		prob: 0.52,
		as_of_gw: 38,
	},
];
export const defconValidation = {
	n_predictions: 100,
	model_brier: 0.139,
	binary_model_brier: 0.141,
	count_model_brier: 0.139,
	raw_rate_brier: 0.151,
	constant_brier: 0.162,
	model_ece: 0.007,
	binary_model_ece: 0.013,
	count_model_ece: 0.032,
	raw_rate_ece: 0.032,
	model_improvement_vs_raw: 0.073,
	model_improvement_vs_binary: 0.014,
	model_improvement_vs_count: 0.004,
	model_improvement_vs_constant: 0.136,
	calibration: [
		{
			bin: 2,
			n: 40,
			mean_predicted: 0.25,
			observed_rate: 0.27,
			abs_error: 0.02,
		},
		{
			bin: 5,
			n: 60,
			mean_predicted: 0.54,
			observed_rate: 0.53,
			abs_error: 0.01,
		},
	],
};
export const formValidation = {
	window: 5,
	horizon: 4,
	top_k: 20,
	n_predictions: 8028,
	n_gameweeks: 30,
	swing_persistence: 0.028,
	swing_persistence_low: -0.034,
	swing_persistence_high: 0.083,
	minutes_persistence: 0.428,
	minutes_forecast: [
		{ forecast: "season_mpg", mean_absolute_error: 22.8 },
		{ forecast: "projected_minutes", mean_absolute_error: 21.5 },
		{ forecast: "window_mpg", mean_absolute_error: 22.4 },
	],
	signals: [
		{
			signal: "projected_xgi",
			mean_rank_correlation: 0.566,
			top_future_xgi: 1.71,
			top_future_points: 14.75,
		},
		{
			signal: "projected_xgi_season_minutes",
			mean_rank_correlation: 0.549,
			top_future_xgi: 1.5,
			top_future_points: 14.52,
		},
		{
			signal: "delta_xgi90",
			mean_rank_correlation: 0.032,
			top_future_xgi: 1.02,
			top_future_points: 10.62,
		},
	],
};

export const expectedPointsValidation = {
	horizon: 1,
	top_k: 11,
	n_predictions: 9851,
	n_gameweeks: 32,
	signals: [
		{
			signal: "expected_points",
			rank_correlation: 0.4,
			top_points: 4.91,
			pair_accuracy: 0.677,
		},
		{
			signal: "projected_xgi",
			rank_correlation: 0.25,
			top_points: 4.26,
			pair_accuracy: 0.629,
		},
		{
			signal: "est_xgi90",
			rank_correlation: 0.082,
			top_points: 3.32,
			pair_accuracy: 0.549,
		},
	],
	ep_next_n_predictions: 0,
	ep_next_n_gameweeks: 0,
	ep_next_signals: [],
};

export const clubValidationRows = [
	{
		target: "future_xg_per_match",
		n_predictions: 48,
		baseline_mae: 0.42,
		baseline_plus_form_mae: 0.39,
		mae_improvement: 0.03,
		mae_improvement_pct: 0.071,
		baseline_rmse: 0.55,
		baseline_plus_form_rmse: 0.52,
		rmse_improvement: 0.03,
		rmse_improvement_pct: 0.055,
	},
	{
		target: "future_xgc_per_match",
		n_predictions: 48,
		baseline_mae: 0.44,
		baseline_plus_form_mae: 0.445,
		mae_improvement: -0.005,
		mae_improvement_pct: -0.011,
		baseline_rmse: 0.57,
		baseline_plus_form_rmse: 0.568,
		rmse_improvement: 0.002,
		rmse_improvement_pct: 0.004,
	},
];
export const importedTeam = {
	entry_id: 123,
	as_of_gw: 38,
	bank: null as number | null,
	owned_elements: [1, 2],
	picks: [
		{
			element: 1,
			web_name: "Mbeumo",
			position: "MID",
			team_name: "Man Utd",
			squad_position: 1,
			multiplier: 1,
			is_captain: false,
			is_vice_captain: true,
			is_starting: true,
		},
		{
			element: 2,
			web_name: "Saka",
			position: "MID",
			team_name: "Arsenal",
			squad_position: 2,
			multiplier: 2,
			is_captain: true,
			is_vice_captain: false,
			is_starting: true,
		},
	],
};

export const playerDetail = {
	element: 1,
	code: 9999,
	as_of_gw: 38,
	web_name: "Mbeumo",
	position: "MID",
	team_name: "Man Utd",
	rolling_window: 5,
	selected_season: "2025-26",
	available_seasons: ["2022-23", "2023-24", "2024-25", "2025-26"],
	gameweeks: [
		{
			round: 1,
			kickoff_time: null,
			minutes: 90,
			total_points: 6,
			price: 8,
			expected_goals: 0.5,
			expected_assists: 0.4,
			expected_goal_involvements: 0.9,
			defensive_contribution: 11,
			defcon_hit: false,
			rolling_xg90: 0.5,
			rolling_xa90: 0.4,
			rolling_xgi90: 0.9,
			rolling_defcon: 1.5,
		},
		{
			round: 2,
			kickoff_time: null,
			minutes: 70,
			total_points: 4,
			price: 8,
			expected_goals: 0.2,
			expected_assists: 0.1,
			expected_goal_involvements: 0.3,
			defensive_contribution: 6,
			defcon_hit: false,
			rolling_xg90: 0.39,
			rolling_xa90: 0.28,
			rolling_xgi90: 0.68,
			rolling_defcon: 1.2,
		},
	],
	seasons: [
		{
			season: "2025-26",
			games: 1,
			appearances: 1,
			minutes: 90,
			points: 6,
			xg90: 0.5,
			xa90: 0.4,
			xgi90: 0.9,
			points_per_million: 0.75,
			defcon_hit_rate: 0,
		},
		{
			season: "2024-25",
			games: 38,
			appearances: 38,
			minutes: 3000,
			points: 200,
			xg90: 0.4,
			xa90: 0.3,
			xgi90: 0.7,
			points_per_million: 30,
			defcon_hit_rate: null,
		},
	],
};

export const playerDetails = {
	1: playerDetail,
	2: {
		...playerDetail,
		element: 2,
		code: 8888,
		web_name: "Saka",
		team_name: "Arsenal",
		gameweeks: [
			{
				round: 1,
				kickoff_time: null,
				minutes: 80,
				total_points: 5,
				price: 10,
				expected_goals: 0.3,
				expected_assists: 0.5,
				expected_goal_involvements: 0.8,
				defensive_contribution: 8,
				defcon_hit: true,
				rolling_xg90: 0.3,
				rolling_xa90: 0.5,
				rolling_xgi90: 0.8,
				rolling_defcon: 1.8,
			},
			{
				round: 2,
				kickoff_time: null,
				minutes: 90,
				total_points: 8,
				price: 10,
				expected_goals: 0.6,
				expected_assists: 0.2,
				expected_goal_involvements: 0.8,
				defensive_contribution: 9,
				defcon_hit: true,
				rolling_xg90: 0.45,
				rolling_xa90: 0.35,
				rolling_xgi90: 0.8,
				rolling_defcon: 1.6,
			},
		],
		seasons: [
			{
				season: "2025-26",
				games: 1,
				appearances: 1,
				minutes: 80,
				points: 5,
				xg90: 0.3,
				xa90: 0.5,
				xgi90: 0.8,
				points_per_million: 0.5,
				defcon_hit_rate: 1,
			},
			{
				season: "2024-25",
				games: 35,
				appearances: 35,
				minutes: 2900,
				points: 190,
				xg90: 0.35,
				xa90: 0.34,
				xgi90: 0.69,
				points_per_million: 19,
				defcon_hit_rate: null,
			},
		],
	},
	3: {
		...playerDetail,
		element: 3,
		code: 7777,
		web_name: "Haaland",
		position: "FWD",
		team_name: "Man City",
		gameweeks: [
			{
				round: 1,
				kickoff_time: null,
				minutes: 90,
				total_points: 7,
				price: 14,
				expected_goals: 0.7,
				expected_assists: 0.1,
				expected_goal_involvements: 0.8,
				defensive_contribution: 1,
				defcon_hit: false,
				rolling_xg90: 0.7,
				rolling_xa90: 0.1,
				rolling_xgi90: 0.8,
				rolling_defcon: 0.4,
			},
		],
		seasons: [
			{
				season: "2025-26",
				games: 1,
				appearances: 1,
				minutes: 90,
				points: 7,
				xg90: 0.7,
				xa90: 0.1,
				xgi90: 0.8,
				points_per_million: 0.5,
				defcon_hit_rate: 0,
			},
		],
	},
};

export function mockApiFetch(input: RequestInfo | URL): Promise<Response> {
	const url = String(input);
	let body: unknown = meta;
	if (url.includes("/players/form-validation")) {
		body = formValidation;
	} else if (url.includes("/players/expected-points-validation")) {
		body = expectedPointsValidation;
	} else if (url.includes("/players/form")) {
		const params = new URL(url, "http://test").searchParams;
		body =
			params.get("as_of_gw") === "30"
				? withHistoricalFixtureContext(broadFormRows)
				: broadFormRows;
	} else if (url.includes("/players/current-context")) {
		body = currentPlayerContexts;
	} else if (url.includes("/fpl-team/")) {
		body = importedTeam;
	} else if (url.includes("/clubs/form-validation")) {
		body = clubValidationRows;
	} else if (url.includes("/clubs/form")) {
		body = clubRows;
	} else if (url.includes("/players/defcon-probability-validation")) {
		body = defconValidation;
	} else if (url.includes("/players/defcon-probability")) {
		body = probRows;
	} else if (url.includes("/players/defcon?")) {
		body = defconRows;
	} else if (/\/players\/\d+/.test(url)) {
		const element = Number(url.match(/\/players\/(\d+)/)?.[1]);
		body = playerDetails[element as keyof typeof playerDetails] ?? playerDetail;
	} else if (url.includes("/players/")) {
		body = [];
	}
	return Promise.resolve(
		new Response(JSON.stringify(body), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		}),
	);
}

export function mockEarlySeasonFetch(
	overrides: (url: string) => unknown = () => undefined,
) {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		const body = url === "/api/" ? { ...meta, latest_gw: 4 } : overrides(url);
		if (body === undefined) {
			return mockApiFetch(input);
		}
		return Promise.resolve(
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
	});
}

// Pair a full-minutes starter with players below the default 180-minute floor.
export function mockLowMinutesFetch(latestGw = 38) {
	const lowMinutes = [
		{ element: 11, web_name: "Calafiori", window_minutes: 175 },
		{ element: 12, web_name: "João Pedro", window_minutes: 28 },
	];
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		let body: unknown;
		if (url === "/api/") {
			body = { ...meta, latest_gw: latestGw };
		} else if (url.includes("/players/form?")) {
			body = [
				broadFormRows[0],
				...lowMinutes.map((row) => ({
					...broadFormRows[1],
					...row,
					team_name: "Chelsea",
				})),
			];
		} else if (url.includes("/players/defcon?")) {
			body = [
				defconRows[0],
				...lowMinutes.map((row) => ({
					...defconRows[1],
					...row,
					team_name: "Chelsea",
				})),
			];
		} else {
			return mockApiFetch(input);
		}
		return Promise.resolve(
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
	});
}

export function setupAppTestEnvironment() {
	mockLocalStorage();
	window.history.replaceState(null, "", "/");
	window.localStorage.clear();
	document.documentElement.classList.remove("dark");
	vi.stubGlobal("fetch", vi.fn(mockApiFetch));
}

// Presets, threat and transfer filters sit behind the 'More Filters' toggle.
export function openMoreFilters() {
	fireEvent.click(screen.getByRole("button", { name: /More Filters/ }));
}

export function withProviders(children: ReactNode) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return createElement(QueryClientProvider, { client }, children);
}
