import {
	focusManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import type { CurrentPlayerContext } from "./api";
import { createQueryClient, LIVE_OVERLAY_STALE_TIME_MS } from "./queryClient";

const playerPanelFailure = vi.hoisted(() => ({ enabled: false }));

vi.mock("./components/PlayerPanel", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("./components/PlayerPanel")>();
	return {
		...actual,
		PlayerPanel: (props: ComponentProps<typeof actual.PlayerPanel>) => {
			if (playerPanelFailure.enabled) {
				throw new Error("Simulated panel failure");
			}
			return <actual.PlayerPanel {...props} />;
		},
	};
});

const meta = {
	name: "fpl-analytics-engine",
	season: "2025-26",
	latest_gw: 38,
	data_status: "ready",
	next_deadline: null,
};
const formRows = [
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
const broadFormRows = [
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
const withHistoricalFixtureContext = <T extends typeof broadFormRows>(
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
const currentPlayerContexts: CurrentPlayerContext[] = broadFormRows.map(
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
const clubRows = [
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

const defconRows = [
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
const probRows = [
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
const defconValidation = {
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
const formValidation = {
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

const expectedPointsValidation = {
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

const clubValidationRows = [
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
const importedTeam = {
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

const playerDetail = {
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

const playerDetails = {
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

function mockLocalStorage() {
	const storage = new Map<string, string>();
	const localStorageMock: Storage = {
		get length() {
			return storage.size;
		},
		clear: () => storage.clear(),
		getItem: (key) => storage.get(key) ?? null,
		key: (index) => Array.from(storage.keys())[index] ?? null,
		removeItem: (key) => {
			storage.delete(key);
		},
		setItem: (key, value) => {
			storage.set(key, value);
		},
	};
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
}

function mockApiFetch(input: RequestInfo | URL): Promise<Response> {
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

beforeEach(() => {
	mockLocalStorage();
	window.history.replaceState(null, "", "/");
	window.localStorage.clear();
	document.documentElement.classList.remove("dark");
	vi.stubGlobal("fetch", vi.fn(mockApiFetch));
});

// Presets, threat and transfer filters sit behind the 'More Filters' toggle.
function openMoreFilters() {
	fireEvent.click(screen.getByRole("button", { name: /More Filters/ }));
}

function withProviders(children: ReactNode) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

test("renders the attacking form table with flagged players", async () => {
	render(withProviders(<App />));
	expect(screen.getByText("FPL Analytics Engine")).toBeInTheDocument();
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
});

test("shows the live preseason status without requesting analytics", async () => {
	const preseason = {
		name: "fpl-analytics-engine",
		season: "2026-27",
		latest_gw: 0,
		data_status: "preseason",
		next_deadline: "2026-08-21T17:30:00Z",
	};
	const fetchMock = vi.mocked(fetch);
	fetchMock.mockResolvedValue(
		new Response(JSON.stringify(preseason), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		}),
	);

	render(withProviders(<App />));

	expect(
		await screen.findByRole("heading", { name: "Waiting For GW1 Data" }),
	).toBeInTheDocument();
	expect(screen.getByText("2026-27")).toBeInTheDocument();
	expect(screen.getByText(/Friday 21 August/)).toBeInTheDocument();
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(fetchMock).toHaveBeenCalledWith(
		"/api/",
		expect.objectContaining({ signal: expect.any(AbortSignal) }),
	);
});

test("starts the attacking form chart collapsed and remembers opening it", async () => {
	const firstRender = render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	expect(
		screen.queryByRole("region", { name: "Attacking Form Scatter Chart" }),
	).not.toBeInTheDocument();

	const showButton = screen.getByRole("button", { name: "Show Chart" });
	expect(showButton).toHaveAttribute("aria-expanded", "false");
	fireEvent.click(showButton);

	expect(
		screen.getByRole("region", { name: "Attacking Form Scatter Chart" }),
	).toBeInTheDocument();
	expect(screen.getByRole("button", { name: "Hide Chart" })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(window.localStorage.getItem("fpl-form-scatter-collapsed")).toBe(
		"false",
	);

	firstRender.unmount();
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	expect(
		screen.getByRole("button", { name: "Hide Chart" }),
	).toBeInTheDocument();
});

test("filters the table by the player search box", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Saka")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByPlaceholderText("e.g. Saka"), {
		target: { value: "Mbe" },
	});

	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	expect(screen.queryByText("Saka")).not.toBeInTheDocument();
});

test("filters attacking form candidates by explicit threat thresholds", async () => {
	render(withProviders(<App />));
	// No threat threshold by default, so even a recently declining player is present.
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	openMoreFilters();
	expect(screen.getByLabelText("Min Window xGI/90")).toBeInTheDocument();
	expect(screen.getByLabelText("Min Season xGI/90")).toBeInTheDocument();
	expect(screen.getByLabelText("Min Window xG/90")).toBeInTheDocument();
	expect(screen.getByLabelText("Min Season xG/90")).toBeInTheDocument();
	expect(screen.queryByLabelText("Min Window xA/90")).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Min Window xGI/90"), {
		target: { value: "0.9" },
	});
	await waitFor(() => {
		expect(screen.queryByText("Haaland")).not.toBeInTheDocument();
	});
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.queryByText("Saka")).not.toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("min_window_xgi90"),
	).toBe("0.9");

	// Threat filters are hard candidate constraints, so search does not bypass them.
	fireEvent.change(screen.getByPlaceholderText("e.g. Saka"), {
		target: { value: "Haaland" },
	});
	await waitFor(() => {
		expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
	});
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();

	fireEvent.click(screen.getByLabelText("xA"));
	expect(screen.getByLabelText("Min Window xA/90")).toBeInTheDocument();
	expect(screen.getByLabelText("Min Season xA/90")).toBeInTheDocument();
});

test("filters player tables with transfer candidate controls", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	openMoreFilters();
	fireEvent.change(screen.getByLabelText("Max Price"), {
		target: { value: "9" },
	});
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	expect(screen.queryByText("Saka")).not.toBeInTheDocument();
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Max Price"), {
		target: { value: "" },
	});
	await waitFor(() => {
		expect(screen.getByText("Saka")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText("Max FDR"), {
		target: { value: "3" },
	});
	await waitFor(() => {
		expect(screen.queryByText("Saka")).not.toBeInTheDocument();
	});
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.getByText("Haaland")).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Max FDR"), {
		target: { value: "" },
	});
	fireEvent.change(screen.getByLabelText("Min Start %"), {
		target: { value: "90" },
	});
	await waitFor(() => {
		expect(screen.queryByText("Saka")).not.toBeInTheDocument();
	});
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.getByText("Haaland")).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Min Start %"), {
		target: { value: "" },
	});
	fireEvent.change(screen.getByLabelText("Min Owned %"), {
		target: { value: "50" },
	});
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
	expect(screen.queryByText("Saka")).not.toBeInTheDocument();
});

test("surfaces active filters with reset controls and presets", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	expect(
		screen.getByRole("columnheader", { name: /Shortlist/ }),
	).toBeInTheDocument();

	openMoreFilters();
	fireEvent.click(screen.getByRole("button", { name: "Value Attack" }));
	expect(screen.getByLabelText("Max Price")).toHaveValue(7.5);
	expect(screen.getByLabelText("Min Window xGI/90")).toHaveValue(0.35);
	expect(screen.getByLabelText("Min Season xGI/90")).toHaveValue(0.25);
	expect(
		screen.getByRole("button", { name: /Price <= £7.5m/ }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: /Min Window xGI\/90 >= 0.35/ }),
	).toBeInTheDocument();

	fireEvent.click(
		screen.getByRole("button", { name: "Reset Transfer Filters" }),
	);
	expect(screen.getByLabelText("Max Price")).toHaveValue(null);
	expect(
		screen.queryByRole("button", { name: /Price <= £7.5m/ }),
	).not.toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: /Min Window xGI\/90 >= 0.35/ }),
	).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Min Window xGI/90"), {
		target: { value: "99" },
	});
	await waitFor(() => {
		expect(
			screen.getByText("No Players Match These Filters"),
		).toBeInTheDocument();
	});

	fireEvent.click(
		screen.getAllByRole("button", { name: "Clear Active Filters" })[0],
	);
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	expect(
		screen.queryByText("No Players Match These Filters"),
	).not.toBeInTheDocument();
	expect(screen.queryByText("Active Filters")).not.toBeInTheDocument();
});

test("applies each filter preset from a clean slate", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");
	openMoreFilters();

	const presetParams = (name: string) => {
		fireEvent.click(screen.getByRole("button", { name }));
		return Object.fromEntries(new URLSearchParams(window.location.search));
	};
	const nailed = {
		min_minutes: "270",
		min_mins_app: "70",
		min_start_pct: "80",
	};
	expect(presetParams("Nailed Starters")).toEqual(nailed);
	fireEvent.click(screen.getByLabelText("Penalties Only"));
	expect(presetParams("Value Attack")).toEqual({
		max_price: "7.5",
		min_window_xgi90: "0.35",
		min_season_xgi90: "0.25",
	});
	expect(presetParams("Differentials")).toEqual({
		max_owned: "10",
		min_window_xgi90: "0.3",
	});
	expect(presetParams("Fixture Swing")).toEqual({
		max_fdr: "3",
		min_window_xgi90: "0.25",
	});
	expect(presetParams("Nailed Starters")).toEqual(nailed);
});

test("keeps the current page when shortlisting and resets it when searching", async () => {
	const manyPlayers = Array.from({ length: 60 }, (_, index) => ({
		...formRows[0],
		element: index + 1,
		web_name: `Candidate ${index + 1}`,
	}));
	vi.mocked(fetch).mockImplementation((input) =>
		String(input).includes("/players/form")
			? Promise.resolve(new Response(JSON.stringify(manyPlayers)))
			: mockApiFetch(input),
	);
	render(withProviders(<App />));
	await screen.findByText("Candidate 1");
	fireEvent.click(screen.getAllByRole("button", { name: "Next Page" })[0]);
	fireEvent.click(
		screen.getByRole("button", { name: "Add Candidate 26 to shortlist" }),
	);
	await screen.findByRole("button", {
		name: "Remove Candidate 26 from shortlist",
	});
	expect(screen.getAllByText("Page 2 of 3")).toHaveLength(2);
	fireEvent.change(screen.getByPlaceholderText("e.g. Saka"), {
		target: { value: "Candidate 60" },
	});
	await screen.findByText("Candidate 60");
	expect(screen.getAllByText("1-1 of 1 rows")).toHaveLength(2);
	expect(screen.getAllByText("Page 1 of 1")).toHaveLength(2);
});

test("retains the page-size choice across filters and table remounts", async () => {
	render(withProviders(<App />));
	await screen.findByText("Mbeumo");
	fireEvent.change(
		screen.getAllByRole("combobox", { name: "Rows Per Page" })[0],
		{
			target: { value: "10" },
		},
	);
	fireEvent.change(screen.getByRole("combobox", { name: "Position" }), {
		target: { value: "MID" },
	});
	await waitFor(() =>
		expect(
			screen.getAllByRole("combobox", { name: "Rows Per Page" })[0],
		).toHaveValue("10"),
	);
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	await waitFor(() =>
		expect(
			screen.getAllByRole("combobox", { name: "Rows Per Page" })[0],
		).toHaveValue("10"),
	);
	fireEvent.change(
		screen.getAllByRole("combobox", { name: "Rows Per Page" })[0],
		{
			target: { value: "all" },
		},
	);
	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await waitFor(() =>
		expect(
			screen.getAllByRole("combobox", { name: "Rows Per Page" })[0],
		).toHaveValue("all"),
	);
});

test("shortlists players and filters the interactive table", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	expect(
		screen.getByRole("button", { name: "Shortlisted (0)" }),
	).toBeDisabled();

	fireEvent.click(
		screen.getByRole("button", { name: "Add Mbeumo to shortlist" }),
	);

	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Shortlisted (1)" }),
		).toBeEnabled();
	});
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("shortlist")).toBe(
			"1",
		);
	});
	expect(screen.queryByText("Season History")).not.toBeInTheDocument();

	fireEvent.click(
		screen.getByRole("button", { name: "Add Saka to shortlist" }),
	);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("shortlist")).toBe(
			"1,2",
		);
	});
	expect(screen.getByRole("button", { name: "Shortlisted (2)" })).toBeEnabled();

	fireEvent.click(screen.getByRole("button", { name: "Shortlisted (2)" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("shortlist")).toBe("1,2");
		expect(params.get("shortlist_only")).toBe("1");
	});
	expect(screen.getByText("Showing 2 shortlisted players")).toBeInTheDocument();
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.getByText("Saka")).toBeInTheDocument();
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();

	fireEvent.click(screen.getByText("Mbeumo"));
	await waitFor(() => {
		expect(screen.getByText("Season History")).toBeInTheDocument();
	});
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	await waitFor(() => {
		expect(screen.queryByText("Season History")).not.toBeInTheDocument();
	});

	fireEvent.click(
		screen.getByRole("button", { name: "Remove Mbeumo from shortlist" }),
	);
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("shortlist")).toBe("2");
		expect(params.get("shortlist_only")).toBe("1");
	});
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
	expect(screen.getByText("Saka")).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Clear Shortlist" }));
	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Shortlisted (0)" }),
		).toBeDisabled();
	});
	const params = new URLSearchParams(window.location.search);
	expect(params.get("shortlist")).toBeNull();
	expect(params.get("shortlist_only")).toBeNull();
});

test("imports an FPL team and filters owned players", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));

	await waitFor(() => {
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
	});
	expect(screen.queryByText(/Currently Owned/)).not.toBeInTheDocument();
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBe("123");
	});
	const mbeumoRow = screen.getByText("Mbeumo").closest("tr");
	expect(mbeumoRow).not.toBeNull();
	const mbeumoElement = mbeumoRow as HTMLElement;
	expect(mbeumoElement).toHaveClass("bg-sky-50/50");
	const mbeumoCells = within(mbeumoElement).getAllByRole("cell");
	for (const cell of mbeumoCells.slice(0, 5)) {
		expect(cell).toHaveClass("bg-sky-100");
	}
	expect(mbeumoCells[5]).not.toHaveClass("bg-sky-100");

	fireEvent.click(screen.getByRole("button", { name: "In Picks (2)" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBe("123");
		expect(params.get("squad")).toBe("owned");
	});
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.getByText("Saka")).toBeInTheDocument();
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Not in Picks" }));
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("squad")).toBe(
			"not-owned",
		);
	});
	expect(screen.getByText("Haaland")).toBeInTheDocument();
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Clear" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBeNull();
		expect(params.get("squad")).toBeNull();
	});
});

test("does not render previous rows while a new gameweek is loading", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form") && url.includes("as_of_gw=30")) {
			return new Promise<Response>(() => {});
		}
		return mockApiFetch(input);
	});

	fireEvent.change(screen.getByLabelText(/As Of GW/), {
		target: { value: "30" },
	});

	await waitFor(() => {
		expect(screen.getByText("Loading...")).toBeInTheDocument();
	});
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
});

test("rejects imported-team data whose returned entry ID does not match", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));
	await waitFor(() => {
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
	});

	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/fpl-team/456")) {
			return Promise.resolve(
				new Response(JSON.stringify(importedTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "456" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));

	await waitFor(() => {
		expect(screen.getByText("Team Import Failed")).toBeInTheDocument();
	});
	expect(screen.queryByText("GW38 Picks (2)")).not.toBeInTheDocument();
	expect(screen.getByRole("button", { name: "In Picks (0)" })).toBeDisabled();
});

test("opens a current squad inspection view from an imported FPL team", async () => {
	window.history.replaceState(null, "", "/?as_of_gw=30");
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));
	await waitFor(() => {
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
	});

	fireEvent.click(screen.getByRole("button", { name: "Squad View (2)" }));

	await waitFor(() => {
		expect(screen.getByText("Next-GW Squad Inspection")).toBeInTheDocument();
	});
	await waitFor(() => {
		expect(screen.getByText("EVE (H)")).toHaveAttribute(
			"title",
			"GW39: Everton (H) - FDR 2",
		);
	});
	expect(screen.getByText("CHE (A)")).toHaveAttribute(
		"title",
		"GW39: Chelsea (A) - FDR 4",
	);
	expect(screen.queryByText("HIS (H)")).not.toBeInTheDocument();
	expect(screen.getByText("Starting XI")).toBeInTheDocument();
	expect(screen.queryByText("Bench")).not.toBeInTheDocument();
	expect(screen.queryByText("Slot")).not.toBeInTheDocument();
	expect(screen.getByText("Fixture Risk")).toBeInTheDocument();
	expect(screen.getAllByText("DefCon Upside").length).toBeGreaterThan(0);
	expect(
		screen.getByRole("columnheader", { name: "P(Hit | 60+ Mins)" }),
	).toBeInTheDocument();
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("as_of_gw")).toBe("30");
		expect(params.get("fpl_team")).toBe("123");
		expect(params.get("squad_view")).toBe("1");
		expect(params.get("squad")).toBeNull();
	});

	fireEvent.click(screen.getByRole("button", { name: "Not in Picks" }));
	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	const params = new URLSearchParams(window.location.search);
	expect(params.get("squad_view")).toBeNull();
	expect(params.get("squad")).toBe("not-owned");
});

test("keeps the snapshot club and fixture when the analytical gameweek changes", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(
					JSON.stringify(
						currentPlayerContexts.map((row) => ({
							...row,
							team_name: "New Club",
							price: 9.5,
							next_fixture_gw: 7,
							next_opponent_name: "New Opponent",
							next_fixtures: [
								{
									gw: 7,
									opponent_name: "New Opponent",
									opponent_short_name: "NEW",
									was_home: true,
									fdr: 2,
								},
							],
						})),
					),
				),
			);
		}
		if (url.includes("/players/form")) {
			const historical = url.includes("as_of_gw=30");
			return Promise.resolve(
				new Response(
					JSON.stringify(
						broadFormRows.map((row) => ({
							...row,
							team_name: "Old Club",
							next_opponent_name: "Old Opponent",
							next_fixtures: [
								{
									gw: 31,
									opponent_name: "Old Opponent",
									opponent_short_name: "OLD",
									was_home: true,
									fdr: 4,
								},
							],
							window_xgi90: historical ? 0.11 : 0.97,
						})),
					),
				),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	const player = await screen.findByText("Mbeumo");
	let row = within(player.closest("tr") as HTMLElement);
	expect(row.getByText("New Club")).toBeInTheDocument();
	expect(row.getByText("\u00a39.5m")).toBeInTheDocument();
	expect(row.getByText("NEW (H)")).toHaveAttribute(
		"title",
		"GW7: New Opponent (H) - FDR 2",
	);
	expect(row.getByText("0.97")).toBeInTheDocument();
	expect(row.queryByText("Old Club")).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText(/As Of GW/), {
		target: { value: "30" },
	});
	await waitFor(() => {
		row = within(screen.getByText("Mbeumo").closest("tr") as HTMLElement);
		expect(row.getByText("0.11")).toBeInTheDocument();
	});
	expect(row.getByText("New Club")).toBeInTheDocument();
	expect(row.getByText("NEW (H)")).toHaveAttribute(
		"title",
		"GW7: New Opponent (H) - FDR 2",
	);
	expect(screen.queryByText("OLD (H)")).not.toBeInTheDocument();
	const contextCalls = vi
		.mocked(fetch)
		.mock.calls.map(([input]) => String(input))
		.filter((url) => url.includes("/players/current-context"));
	expect(contextCalls).toEqual(["/api/players/current-context"]);
});

test.each([
	false,
	true,
])("does not fall back to historical fixtures when current context is missing: %s", async (missingPlayer) => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/current-context")) {
			const rows = currentPlayerContexts
				.filter((row) => !missingPlayer || row.element !== 1)
				.map((row) => ({
					...row,
					upcoming_fixtures: null,
					avg_fdr: null,
					next_fixture_gw: null,
					next_opponent_name: null,
					next_was_home: null,
					next_fdr: null,
					next_fixtures: [],
				}));
			return Promise.resolve(new Response(JSON.stringify(rows)));
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?as_of_gw=30&fpl_team=123&squad_view=1",
	);
	render(withProviders(<App />));

	const player = await screen.findByText("Mbeumo");
	const row = within(player.closest("tr") as HTMLElement);
	expect(row.getByText("Man Utd")).toBeInTheDocument();
	expect(row.getAllByRole("cell")[4]).toHaveTextContent("-");
	expect(row.getAllByRole("cell")[5]).toHaveTextContent("-");
	expect(screen.queryByText("Fixture Risk")).not.toBeInTheDocument();
	expect(screen.queryByText(/Historical/)).not.toBeInTheDocument();
});

test("reports a failed current-context request instead of using old fixtures", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/current-context")) {
			return Promise.resolve(new Response(null, { status: 500 }));
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	expect(
		await screen.findByText("Failed to load squad context."),
	).toBeInTheDocument();
	expect(screen.queryByText("EVE (H)")).not.toBeInTheDocument();
});

test("preserves unknown snapshot labels instead of guessing", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/current-context")) {
			return Promise.resolve(
				new Response(
					JSON.stringify(
						currentPlayerContexts.map((row) => ({
							...row,
							web_name: null,
							position: null,
							team_name: null,
							price: null,
							current_ownership: null,
							next_was_home: null,
							next_fixtures: [],
						})),
					),
				),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	const player = await screen.findByText("#1");
	const rowElement = player.closest("tr") as HTMLElement;
	const squadHeaders = within(rowElement.closest("table") as HTMLElement)
		.getAllByRole("columnheader")
		.map((header) => header.textContent ?? "");
	const cells = within(rowElement).getAllByRole("cell");
	for (const label of ["Pos", "Team", "Price", "Fixtures", "Owned %"]) {
		const index = squadHeaders.indexOf(label);
		expect(index, label).toBeGreaterThanOrEqual(0);
		expect(cells[index], label).toHaveTextContent(/^-$/);
	}
});

test("shows no-form state instead of low threat for missing historical data", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form") && url.includes("as_of_gw=30")) {
			const body = withHistoricalFixtureContext(
				broadFormRows.filter((row) => row.element !== 2),
			);
			return Promise.resolve(
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?as_of_gw=30&fpl_team=123&squad_view=1",
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Next-GW Squad Inspection")).toBeInTheDocument();
	});
	const noFormFlag = await screen.findByText("No Form Data");
	const sakaRow = noFormFlag.closest("tr");
	expect(sakaRow).not.toBeNull();
	expect(within(sakaRow as HTMLElement).getByText("Saka")).toBeInTheDocument();
	expect(
		within(sakaRow as HTMLElement).getByText("No Form Data"),
	).toBeInTheDocument();
	expect(
		within(sakaRow as HTMLElement).queryByText("Low Threat"),
	).not.toBeInTheDocument();
});

test("flags low threat on the estimated rate, not recent form", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/form?")) {
			const body = broadFormRows.map((row) =>
				row.element === 1
					? // A quiet spell, but last season's rate keeps the estimate up.
						{ ...row, window_xgi90: 0.1, season_xgi90: 0.15, est_xgi90: 0.35 }
					: row.element === 2
						? // A hot spell that the estimate does not believe.
							{ ...row, window_xgi90: 0.5, season_xgi90: 0.3, est_xgi90: 0.15 }
						: row,
			);
			return Promise.resolve(
				new Response(JSON.stringify(body), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Next-GW Squad Inspection")).toBeInTheDocument();
	});
	const squadRow = async (name: string) =>
		(await screen.findByText(name)).closest("tr") as HTMLElement;
	const mbeumoRow = await squadRow("Mbeumo");
	const mbeumo = within(mbeumoRow);
	expect(mbeumo.queryByText("Low Threat")).not.toBeInTheDocument();
	const squadHeaders = within(mbeumoRow.closest("table") as HTMLElement)
		.getAllByRole("columnheader")
		.map((header) => header.textContent ?? "");
	const projectedXgiIndex = squadHeaders.indexOf("Projected xGI");
	const estXgiIndex = squadHeaders.indexOf("Est. xGI/90");
	expect(projectedXgiIndex).toBeGreaterThanOrEqual(0);
	expect(estXgiIndex).toBe(projectedXgiIndex + 1);
	expect(mbeumo.getAllByRole("cell")[projectedXgiIndex]).toHaveTextContent(
		/^0\.57$/,
	);
	expect(mbeumo.getAllByRole("cell")[estXgiIndex]).toHaveTextContent(/^0\.35$/);
	expect(
		within(await squadRow("Saka")).getByText("Low Threat"),
	).toBeInTheDocument();
});

test("hides stale squad rows while historical context is loading", async () => {
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Next-GW Squad Inspection")).toBeInTheDocument();
	});
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (
			url.includes("as_of_gw=30") &&
			(url.includes("/players/form") ||
				url.includes("/players/defcon-probability"))
		) {
			return new Promise<Response>(() => {});
		}
		return mockApiFetch(input);
	});
	fireEvent.change(screen.getByLabelText(/As Of GW/), {
		target: { value: "30" },
	});

	await waitFor(() => {
		expect(screen.getByText("Loading squad context...")).toBeInTheDocument();
	});
	expect(screen.queryByText("Mbeumo")).not.toBeInTheDocument();
});

test("normalises contradictory squad, ownership and shortlist URL state", async () => {
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&squad_view=1&squad=not-owned&shortlist=1&shortlist_only=1",
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Next-GW Squad Inspection")).toBeInTheDocument();
	});
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("squad")).toBeNull();
		expect(params.get("shortlist_only")).toBeNull();
	});

	fireEvent.click(screen.getByRole("button", { name: "Shortlisted (1)" }));
	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	const params = new URLSearchParams(window.location.search);
	expect(params.get("squad_view")).toBeNull();
	expect(params.get("shortlist_only")).toBe("1");
});

test("finds replacements from squad inspection with position, price plus bank, and not-owned filters", async () => {
	const unownedMidUnderBudget = {
		...formRows[0],
		element: 4,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
		price: 9.5,
	};
	const unownedMidOverBudget = {
		...formRows[0],
		element: 5,
		web_name: "Salah",
		position: "MID",
		team_name: "Liverpool",
		price: 12.5,
	};
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form?")) {
			return Promise.resolve(
				new Response(
					JSON.stringify([
						...broadFormRows,
						unownedMidUnderBudget,
						unownedMidOverBudget,
					]),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?tab=defcon&fpl_team=123&squad_view=1&q=OldSearch&team=Arsenal&shortlist=1&sort=window_defcon:desc",
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Find replacement for Saka" }),
		).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText(/Bank/), {
		target: { value: "1.5" },
	});
	fireEvent.click(
		screen.getByRole("button", { name: "Find replacement for Saka" }),
	);

	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
	});
	const table = screen.getByRole("table");
	// Owned MIDs (Mbeumo, Saka), over-budget MID (Salah), and FWD (Haaland) are filtered out.
	expect(within(table).queryByText("Mbeumo")).not.toBeInTheDocument();
	expect(within(table).queryByText("Saka")).not.toBeInTheDocument();
	expect(within(table).queryByText("Salah")).not.toBeInTheDocument();
	expect(within(table).queryByText("Haaland")).not.toBeInTheDocument();

	expect(screen.getByRole("tab", { name: "Attacking Form" })).toHaveClass(
		"bg-zinc-900",
	);
	expect(screen.getByLabelText("Position")).toHaveValue("MID");
	expect(screen.getByPlaceholderText("e.g. Saka")).toHaveValue("");
	expect(screen.getByLabelText("Team")).toHaveValue("");
	expect(screen.getByRole("button", { name: "Not in Picks" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.queryByText("Season History")).not.toBeInTheDocument();

	const params = new URLSearchParams(window.location.search);
	expect(params.get("tab")).toBeNull();
	expect(params.get("squad_view")).toBeNull();
	expect(params.get("position")).toBe("MID");
	expect(params.get("max_price")).toBe("11.5");
	expect(params.get("squad")).toBe("not-owned");
	expect(params.get("q")).toBeNull();
	expect(params.get("team")).toBeNull();
	expect(params.get("shortlist_only")).toBeNull();
	expect(params.get("sort")).toBeNull();
});

test("clears invalid position and omits null price when finding replacement for a manager pick", async () => {
	const teamWithManager = {
		...importedTeam,
		owned_elements: [1, 99],
		picks: [
			importedTeam.picks[0],
			{
				element: 99,
				web_name: "Arteta",
				position: "MNG",
				team_name: "Arsenal",
				squad_position: 12,
				multiplier: 0,
				is_captain: false,
				is_vice_captain: false,
				is_starting: false,
			},
		],
	};
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/")) {
			return Promise.resolve(
				new Response(JSON.stringify(teamWithManager), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(
					JSON.stringify([
						...currentPlayerContexts,
						{
							...currentPlayerContexts[0],
							element: 99,
							web_name: "Arteta",
							position: "MNG",
							price: null,
						},
					]),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&squad_view=1&position=DEF&max_price=7",
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Find replacement for Arteta" }),
		).toBeInTheDocument();
	});

	fireEvent.click(
		screen.getByRole("button", { name: "Find replacement for Arteta" }),
	);

	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	const params = new URLSearchParams(window.location.search);
	expect(params.get("position")).toBeNull();
	expect(params.get("max_price")).toBeNull();
	expect(params.get("squad")).toBe("not-owned");
});

test.each([
	["doubles", [26, 27, 28, 29, 30, 30]],
	["blanks", [26, 28, 29]],
])("compares GW26-30 without backfilling across %s", async (_label, rounds) => {
	const gameweeks = [25, ...rounds, 31].map((round) => ({
		...playerDetail.gameweeks[0],
		round,
		minutes: 90,
		expected_goal_involvements: round === 25 || round === 31 ? 10 : 0.6,
	}));
	vi.mocked(fetch).mockImplementation((input) => {
		if (/\/players\/[12]\?/.test(String(input))) {
			return Promise.resolve(
				new Response(JSON.stringify({ ...playerDetail, gameweeks }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?compare=1&compare_a=1&compare_b=2&compare_window=5&compare_as_of_gw=30",
	);
	render(withProviders(<App />));
	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(within(dialog).getAllByText("GW26-GW30")).toHaveLength(2);
	});
	expect(within(dialog).getByLabelText("Window (Gameweeks)")).toHaveValue("5");
	for (const [label, expected] of [
		["Window Minutes", String(rounds.length * 90)],
		["Window xGI", (rounds.length * 0.6).toFixed(2)],
		["Window xGI Per 90", "0.60"],
	]) {
		const row = within(dialog).getByText(label).closest("tr");
		expect(row).not.toBeNull();
		for (const cell of within(row as HTMLElement).getAllByRole("cell")) {
			expect(cell).toHaveTextContent(expected);
		}
	}
});

test("opens the compare panel without arbitrary default players", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.click(screen.getByRole("button", { name: "Compare Players" }));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(within(dialog).getByLabelText("First Player")).toHaveValue("");
		expect(within(dialog).getByLabelText("Second Player")).toHaveValue("");
	});
	expect(
		within(dialog).getByText("Select two players to compare."),
	).toBeInTheDocument();
});

test("defaults player comparison to imported owned players", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));
	await waitFor(() => {
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
	});

	fireEvent.click(screen.getByRole("button", { name: "Compare Players" }));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(
			within(dialog).getByDisplayValue("Mbeumo - Man Utd - MID"),
		).toBeInTheDocument();
		expect(
			within(dialog).getByDisplayValue("Saka - Arsenal - MID"),
		).toBeInTheDocument();
	});
});

test("compares two shortlisted players in a side-by-side panel", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});

	fireEvent.click(
		screen.getByRole("button", { name: "Add Mbeumo to shortlist" }),
	);
	fireEvent.click(
		screen.getByRole("button", { name: "Add Saka to shortlist" }),
	);
	fireEvent.click(screen.getByRole("button", { name: "Compare Players" }));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(
			within(dialog).getByDisplayValue("Mbeumo - Man Utd - MID"),
		).toBeInTheDocument();
		expect(
			within(dialog).getByDisplayValue("Saka - Arsenal - MID"),
		).toBeInTheDocument();
	});
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("compare")).toBe("1");
		expect(params.get("compare_a")).toBe("1");
		expect(params.get("compare_b")).toBe("2");
	});

	fireEvent.change(within(dialog).getByLabelText("Window (Gameweeks)"), {
		target: { value: "2" },
	});
	fireEvent.change(within(dialog).getByLabelText("As Of GW"), {
		target: { value: "2" },
	});
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("compare_window")).toBe("2");
		expect(params.get("compare_as_of_gw")).toBe("2");
	});
	await waitFor(() => {
		expect(
			within(dialog).queryByText("Loading comparison..."),
		).not.toBeInTheDocument();
	});

	function expectCompareRow(label: string, left: string, right: string) {
		const row = within(dialog).getByText(label).closest("tr");
		expect(row).not.toBeNull();
		const cells = within(row as HTMLElement).getAllByRole("cell");
		expect(cells[0]).toHaveTextContent(left);
		expect(cells[1]).toHaveTextContent(right);
		return { row: row as HTMLElement, cells };
	}

	expectCompareRow("Price", "£8.0m", "£10.0m");
	expectCompareRow("Window Range", "GW1-GW2", "GW1-GW2");
	const xgiRow = expectCompareRow("Window xGI", "1.20", "1.60");
	expect(xgiRow.cells[0]).not.toHaveClass("bg-emerald-50");
	expect(xgiRow.cells[1]).toHaveClass("bg-emerald-50");
	expectCompareRow("Window xGI Per 90", "0.67", "0.85");
	expectCompareRow("Window DefCon Hit Rate", "0%", "100%");
	expectCompareRow("Season Range", "GW1-GW2", "GW1-GW2");
	expectCompareRow("Season Points", "10", "13");
	expectCompareRow("Season xGI", "1.20", "1.60");
	expectCompareRow("P(Hit | 60+ Mins)", "52%", "45%");
	const projectedRow = expectCompareRow("Projected xGI", "0.57", "0.53");
	expect(projectedRow.cells[0]).toHaveClass("bg-emerald-50");
	expectCompareRow("Projected Mins", "85", "76");
	const deltaRow = expectCompareRow("Delta xGI Per 90", "+0.41", "+0.18");
	expect(deltaRow.cells[0]).not.toHaveClass("bg-emerald-50");
	expect(deltaRow.cells[1]).not.toHaveClass("bg-emerald-50");
	const attackFormRow = expectCompareRow("Attack Form", "+0.30", "+0.40");
	expect(attackFormRow.cells[0]).not.toHaveClass("bg-emerald-50");
	expect(attackFormRow.cells[1]).toHaveClass("bg-emerald-50");
	expect(within(dialog).queryByText("Gameweek Detail")).not.toBeInTheDocument();
	expect(within(dialog).queryByText("GW1 xGI")).not.toBeInTheDocument();
	expect(within(dialog).queryByText("GW2 xGI")).not.toBeInTheDocument();

	fireEvent.change(within(dialog).getByLabelText("Second Player"), {
		target: { value: "Haaland - Man City - FWD" },
	});
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("compare_b")).toBe(
			"3",
		);
	});
	await waitFor(() => {
		expect(
			within(dialog).getByRole("columnheader", { name: "Haaland" }),
		).toBeInTheDocument();
	});

	fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
	await waitFor(() => {
		expect(
			new URLSearchParams(window.location.search).get("compare"),
		).toBeNull();
	});
});

test("swaps compared players and opens player detail from a compare column header", async () => {
	window.history.replaceState(
		null,
		"",
		"/?compare=1&compare_a=1&compare_b=2&compare_window=2&compare_as_of_gw=2",
	);

	render(withProviders(<App />));

	const compareDialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	await within(compareDialog).findByRole("button", { name: "Mbeumo" });

	fireEvent.click(within(compareDialog).getByRole("button", { name: "Swap" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("compare_a")).toBe("2");
		expect(params.get("compare_b")).toBe("1");
	});
	const headers = within(compareDialog).getAllByRole("columnheader");
	expect(headers[1]).toHaveTextContent("Saka");
	expect(headers[2]).toHaveTextContent("Mbeumo");

	fireEvent.click(within(compareDialog).getByRole("button", { name: "Saka" }));

	await waitFor(() => {
		expect(
			screen.queryByRole("dialog", { name: "Compare Players" }),
		).not.toBeInTheDocument();
	});
	const playerDialog = await screen.findByRole("dialog", { name: "Saka" });
	expect(playerDialog).toBeInTheDocument();
	const params = new URLSearchParams(window.location.search);
	expect(params.get("compare")).toBeNull();
	expect(params.get("player")).toBe("2");
});

test.each([
	["a historical cutoff", "&compare_as_of_gw=20", "20", "20"],
	["the latest gameweek over a historical table", "&as_of_gw=30", "latest", ""],
])("carries Compare's window and cutoff into Player Detail for %s", async (_label, query, urlCutoff, selectedCutoff) => {
	window.history.replaceState(
		null,
		"",
		`/?compare=1&compare_a=1&compare_b=2&compare_window=12${query}`,
	);
	render(
		<QueryClientProvider client={createQueryClient()}>
			<App />
		</QueryClientProvider>,
	);

	const compareDialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	expect(within(compareDialog).getByLabelText("As Of GW")).toHaveValue(
		selectedCutoff,
	);
	const saka = await within(compareDialog).findByRole("button", {
		name: "Saka",
	});
	const detailRequests = () =>
		vi
			.mocked(fetch)
			.mock.calls.map(([input]) => String(input))
			.filter((url) => url.includes("/players/2?"));
	expect(detailRequests()).toHaveLength(1);
	fireEvent.click(saka);

	const detail = await screen.findByRole("dialog", { name: "Saka" });
	expect(
		within(detail).getByLabelText("Rolling Window (Gameweeks)"),
	).toHaveValue("12");
	const params = new URLSearchParams(window.location.search);
	expect(params.get("player_window")).toBe("12");
	expect(params.get("player_as_of_gw")).toBe(urlCutoff);
	expect(detailRequests()).toHaveLength(1);

	fireEvent.click(within(detail).getByRole("button", { name: "Close" }));
	await waitFor(() => {
		expect(window.location.search).not.toContain("player");
	});
});

test("hides stale comparison rows while a new as-of context is loading", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Haaland")).toBeInTheDocument();
	});
	fireEvent.click(
		screen.getByRole("button", { name: "Add Mbeumo to shortlist" }),
	);
	fireEvent.click(
		screen.getByRole("button", { name: "Add Saka to shortlist" }),
	);
	fireEvent.click(screen.getByRole("button", { name: "Compare Players" }));
	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(within(dialog).getByText("Window xGI")).toBeInTheDocument();
	});

	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("as_of_gw=20")) {
			return new Promise<Response>(() => {});
		}
		return mockApiFetch(input);
	});
	fireEvent.change(within(dialog).getByLabelText("As Of GW"), {
		target: { value: "20" },
	});

	await waitFor(() => {
		expect(
			within(dialog).getByText("Loading comparison..."),
		).toBeInTheDocument();
	});
	expect(within(dialog).queryByText("Window xGI")).not.toBeInTheDocument();
});

test("keeps a selected Compare player whose first appearance is after the cutoff", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const params = new URL(String(input), "http://test").searchParams;
		const url = String(input);
		const beforeDebut = params.get("as_of_gw") === "3";
		if (beforeDebut && url.includes("/players/form?")) {
			return Promise.resolve(
				Response.json(broadFormRows.filter((row) => row.element !== 3)),
			);
		}
		if (beforeDebut && url.includes("/players/3?")) {
			return Promise.resolve(
				Response.json({
					...playerDetails[3],
					team_name: null,
					gameweeks: [],
					seasons: [],
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?compare=1&compare_a=3&compare_b=2");
	render(withProviders(<App />));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await within(dialog).findByRole("button", { name: "Haaland" });
	fireEvent.change(within(dialog).getByLabelText("As Of GW"), {
		target: { value: "3" },
	});

	expect(
		await within(dialog).findByText("No gameweek data by GW 3"),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("First Player")).toHaveValue(
		"Haaland - No Team - FWD",
	);
	const params = new URLSearchParams(window.location.search);
	expect(params.get("compare_a")).toBe("3");
	expect(params.get("compare_b")).toBe("2");
});

test("clears an invalid Compare URL player ID on 404 and fills from defaults when available", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/999999?")) {
			return Promise.resolve(
				new Response(JSON.stringify({ detail: "Player not found" }), {
					status: 404,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?compare=1&compare_a=999999&compare_b=2",
	);
	const view = render(withProviders(<App />));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	expect(
		await within(dialog).findByText("Select two players to compare."),
	).toBeInTheDocument();
	expect(within(dialog).getByLabelText("First Player")).toHaveValue("");
	expect(within(dialog).getByLabelText("Second Player")).toHaveValue(
		"Saka - Arsenal - MID",
	);
	let params = new URLSearchParams(window.location.search);
	expect(params.get("compare_a")).toBeNull();
	expect(params.get("compare_b")).toBe("2");

	view.unmount();

	window.history.replaceState(
		null,
		"",
		"/?compare=1&compare_a=999999&compare_b=2&shortlist=1,2",
	);
	render(withProviders(<App />));

	const reloaded = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	await within(reloaded).findByRole("button", { name: "Mbeumo" });
	expect(within(reloaded).getByLabelText("First Player")).toHaveValue(
		"Mbeumo - Man Utd - MID",
	);
	expect(within(reloaded).getByLabelText("Second Player")).toHaveValue(
		"Saka - Arsenal - MID",
	);
	params = new URLSearchParams(window.location.search);
	expect(params.get("compare_a")).toBe("1");
	expect(params.get("compare_b")).toBe("2");
});

test("initialises the player compare panel from the URL", async () => {
	window.history.replaceState(
		null,
		"",
		"/?compare=1&compare_a=2&compare_b=3&compare_window=3&compare_as_of_gw=20",
	);

	render(withProviders(<App />));

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await waitFor(() => {
		expect(
			within(dialog).getByDisplayValue("Saka - Arsenal - MID"),
		).toBeInTheDocument();
		expect(
			within(dialog).getByDisplayValue("Haaland - Man City - FWD"),
		).toBeInTheDocument();
	});
	expect(within(dialog).getByLabelText("Window (Gameweeks)")).toHaveValue("3");
	expect(within(dialog).getByLabelText("As Of GW")).toHaveValue("20");
	await waitFor(() => {
		const calls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
		expect(
			calls.some((input) =>
				input.includes("/api/players/2?window=3&as_of_gw=20"),
			),
		).toBe(true);
		expect(
			calls.some((input) =>
				input.includes("/api/players/3?window=3&as_of_gw=20"),
			),
		).toBe(true);
		expect(
			calls.some((input) =>
				input.endsWith("/api/players/form?window=3&min_minutes=0&as_of_gw=20"),
			),
		).toBe(true);
	});
});

test("sorts players without window minutes last on a signed column", async () => {
	window.history.replaceState(null, "", "/?min_minutes=0");
	const benched = {
		...broadFormRows[2],
		element: 4,
		web_name: "Benched",
		window_minutes: 0,
		window_xg90: null,
		window_xa90: null,
		window_xgi90: null,
		delta_xg90: null,
		delta_xa90: null,
		delta_xgi90: null,
	};
	vi.mocked(fetch).mockImplementation((input) =>
		String(input).includes("/players/form?")
			? Promise.resolve(
					new Response(JSON.stringify([benched, ...broadFormRows]), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				)
			: mockApiFetch(input),
	);
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Benched")).toBeInTheDocument();
	});
	const formCalls = vi
		.mocked(fetch)
		.mock.calls.map(([input]) => String(input))
		.filter((url) => url.includes("/players/form?"));
	// The delta filter is opt-in, so the dashboard never sends it.
	expect(formCalls.length).toBeGreaterThan(0);
	expect(formCalls.some((url) => url.includes("min_delta"))).toBe(false);

	const playerOrder = () =>
		screen
			.getAllByRole("row")
			.slice(1)
			.map((row) => within(row).queryAllByRole("cell")[1]?.textContent);
	const deltaHeader = screen.getByText("Delta xGI Per 90");
	fireEvent.click(deltaHeader);
	await waitFor(() => {
		expect(playerOrder()).toEqual(["Mbeumo", "Saka", "Haaland", "Benched"]);
	});
	fireEvent.click(deltaHeader);
	await waitFor(() => {
		expect(playerOrder()).toEqual(["Haaland", "Saka", "Mbeumo", "Benched"]);
	});
});

test("toggles attacking form metric columns", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	expect(screen.getByText("Window xG Per 90")).toBeInTheDocument();
	expect(screen.queryByText("Window xA Per 90")).not.toBeInTheDocument();
	expect(screen.getByText("Window xGI Per 90")).toBeInTheDocument();
	expect(screen.getByText("Season xG Per 90")).toBeInTheDocument();
	expect(screen.getByText("Season xGI Per 90")).toBeInTheDocument();
	expect(screen.getByText("Delta xG Per 90")).toBeInTheDocument();
	expect(screen.getByText("Delta xGI Per 90")).toBeInTheDocument();
	expect(screen.getByText("xG Per 90 Per £m")).toBeInTheDocument();
	expect(screen.getByText("xGI Per 90 Per £m")).toBeInTheDocument();

	fireEvent.click(screen.getByLabelText("xA"));

	await waitFor(() => {
		expect(screen.getByText("Window xA Per 90")).toBeInTheDocument();
	});
	expect(screen.getByText("Season xA Per 90")).toBeInTheDocument();
	expect(screen.getByText("Delta xA Per 90")).toBeInTheDocument();
	expect(screen.getByText("xA Per 90 Per £m")).toBeInTheDocument();

	const headers = screen
		.getAllByRole("columnheader")
		.map((header) => header.textContent ?? "");
	const headerIndex = (text: string) =>
		headers.findIndex((header) => header.includes(text));
	expect(headerIndex("Price")).toBeLessThan(headerIndex("FDR (Next 5)"));
	expect(headerIndex("FDR (Next 5)")).toBeLessThan(headerIndex("Owned %"));
	// Match the start so "Projected Mins" does not count as "Mins".
	expect(headerIndex("Owned %")).toBeLessThan(
		headers.findIndex((header) => header.startsWith("Mins")),
	);
	expect(headerIndex("Projected Mins")).toBeGreaterThan(0);
	expect(headerIndex("Price")).toBe(headerIndex("Projected xGI") - 1);
	expect(headerIndex("Projected xGI")).toBe(headerIndex("Projected Mins") - 1);
	expect(headerIndex("Projected Mins")).toBeLessThan(
		headerIndex("Est. xGI Per 90"),
	);
	expect(headerIndex("Est. xGI Per 90")).toBeLessThan(
		headerIndex("Window xGI Per 90"),
	);
	const mbeumoCells = within(
		screen.getByText("Mbeumo").closest("tr") as HTMLElement,
	).getAllByRole("cell");
	const cellUnder = (text: string) => {
		const header = screen
			.getAllByRole("columnheader")
			.find((cell) => (cell.textContent ?? "").includes(text));
		return mbeumoCells[(header as HTMLTableCellElement).cellIndex];
	};
	expect(cellUnder("Projected xGI")).toHaveTextContent(/^0\.57$/);
	expect(cellUnder("Projected Mins")).toHaveTextContent(/^85$/);
	expect(cellUnder("Est. xGI Per 90")).toHaveTextContent(/^0\.60$/);
	expect(cellUnder("Projected xGI").style.backgroundColor).not.toBe("");
	// The delta is descriptive, so it carries no favourable shading.
	expect(cellUnder("Delta xGI Per 90")).toHaveTextContent(/^\+0\.41$/);
	expect(cellUnder("Delta xGI Per 90").style.backgroundColor).toBe("");
	const metricLabels = screen
		.getAllByRole("checkbox")
		.map((checkbox) => checkbox.parentElement?.textContent ?? "")
		.filter((label) => ["xGI", "xG", "xA"].includes(label));
	expect(metricLabels).toEqual(["xGI", "xG", "xA"]);
	expect(headerIndex("Window xGI Per 90")).toBeLessThan(
		headerIndex("Season xGI Per 90"),
	);
	expect(headerIndex("Season xGI Per 90")).toBeLessThan(
		headerIndex("Delta xGI Per 90"),
	);
	expect(headerIndex("Delta xGI Per 90")).toBeLessThan(
		headerIndex("xGI Per 90 Per £m"),
	);
	expect(headerIndex("xGI Per 90 Per £m")).toBeLessThan(
		headerIndex("Window xG Per 90"),
	);
	expect(headerIndex("xG Per 90 Per £m")).toBeLessThan(
		headerIndex("Window xA Per 90"),
	);
});

test("renders the DefCon Probability tab even when context fields are absent", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("DefCon Probability"));
	await waitFor(() => {
		expect(screen.getByText("Senesi")).toBeInTheDocument();
	});
	expect(screen.getByText("P(Hit | 60+ Mins)")).toBeInTheDocument();
});

test("renders the research tab with backtest summaries", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("Research"));

	await waitFor(() => {
		expect(screen.getByText("Backtested Evidence")).toBeInTheDocument();
	});
	expect(screen.getByText("Player Form Signals")).toBeInTheDocument();
	expect(screen.getByText("+2.8%")).toBeInTheDocument();
	expect(screen.getByText("95% interval -3.4% to +8.3%")).toBeInTheDocument();
	expect(screen.getByText("+42.8%")).toBeInTheDocument();
	expect(screen.getByText("Projected xGI (Default Sort)")).toBeInTheDocument();
	expect(
		screen.getByText("Projected xGI (Ignoring Recent Minutes)"),
	).toBeInTheDocument();
	expect(
		screen.getByText("Recency Blend (Projected Mins)"),
	).toBeInTheDocument();
	expect(screen.getByText("14.8")).toBeInTheDocument();
	expect(screen.getByText("DefCon Probability Model")).toBeInTheDocument();
	expect(screen.getByText("Calibrated Count Brier")).toBeInTheDocument();
	expect(screen.getByText("0.139")).toBeInTheDocument();
	expect(screen.getByText("+1.4% vs binary")).toBeInTheDocument();
	expect(screen.getByText("Future Club xG")).toBeInTheDocument();
	expect(screen.getByText("Future Club xGC")).toBeInTheDocument();
	expect(screen.getByText("Recent Club Form")).toBeInTheDocument();
	expect(screen.getByText("Baseline MAE")).toBeInTheDocument();
	expect(screen.getByText(/Historical FDR is excluded/)).toBeInTheDocument();
	const bucketHeader = screen.getByRole("columnheader", { name: /Bucket/ });
	fireEvent.click(
		within(bucketHeader).getByRole("button", { name: "Show explanation" }),
	);
	expect(
		screen.getByText(/Buckets group predicted probabilities/),
	).toBeInTheDocument();
	await waitFor(() => {
		const calls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
		expect(
			calls.some((input) =>
				input.includes("/api/players/defcon-probability-validation"),
			),
		).toBe(true);
		expect(
			calls.some((input) => input.includes("/api/clubs/form-validation")),
		).toBe(true);
	});
});

test("defaults research to the last complete season early in a live season", async () => {
	window.history.replaceState(null, "", "/?tab=evidence");
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url !== "/api/") {
			return mockApiFetch(input);
		}
		return Promise.resolve(
			new Response(
				JSON.stringify({ ...meta, season: "2026-27", latest_gw: 4 }),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			),
		);
	});
	const validationCalls = () =>
		vi
			.mocked(fetch)
			.mock.calls.map(([input]) => String(input))
			.filter((url) => url.includes("validation"));

	render(withProviders(<App />));

	const seasonSelect = await screen.findByLabelText("Season");
	expect(seasonSelect).toHaveValue("2025-26");
	expect(
		within(seasonSelect).getByRole("option", { name: "2026-27 (Live)" }),
	).toBeInTheDocument();
	expect(
		within(seasonSelect).getByRole("option", { name: "2023-24" }),
	).toBeInTheDocument();
	expect(
		screen.getByText(/until the live season reaches GW19/),
	).toBeInTheDocument();
	await waitFor(() => {
		expect(validationCalls()).toHaveLength(4);
	});
	expect(validationCalls().every((url) => url.includes("season=2025-26"))).toBe(
		true,
	);

	fireEvent.change(seasonSelect, { target: { value: "2026-27" } });

	await waitFor(() => {
		expect(
			validationCalls().filter((url) => url.includes("season=2026-27")),
		).toHaveLength(4);
	});
	expect(screen.getByLabelText("Season")).toHaveValue("2026-27");

	// Switching the Expected Points horizon refetches with the new horizon.
	const xptsHorizons = within(
		screen.getByRole("group", { name: "Expected Points Backtest Horizon" }),
	);
	fireEvent.click(xptsHorizons.getByRole("button", { name: "3 GW" }));
	await waitFor(() => {
		expect(validationCalls().at(-1)).toBe(
			"/api/players/expected-points-validation?horizon=3&season=2026-27",
		);
	});

	// Pre-2025-26 seasons fetch form, expected points, and club backtests while
	// skipping DefCon probability validation.
	for (const historicalSeason of ["2024-25", "2023-24"]) {
		fireEvent.change(screen.getByLabelText("Season"), {
			target: { value: historicalSeason },
		});
		await waitFor(() => {
			expect(
				validationCalls()
					.filter((url) => url.includes(`season=${historicalSeason}`))
					.sort(),
			).toEqual([
				`/api/clubs/form-validation?season=${historicalSeason}`,
				`/api/players/expected-points-validation?horizon=3&season=${historicalSeason}`,
				`/api/players/form-validation?horizon=4&season=${historicalSeason}`,
			]);
		});
		await waitFor(() => {
			expect(
				screen.getByText("Player Form Signals").closest("section"),
			).toHaveAttribute("aria-busy", "false");
		});
		expect(
			screen.getAllByText(new RegExp(`Not available for ${historicalSeason}`)),
		).toHaveLength(1);
		expect(screen.getByText("xPts Rank Correlation")).toBeInTheDocument();
		expect(screen.getByText("Future Club xG")).toBeInTheDocument();
	}

	const formHorizons = within(
		screen.getByRole("group", { name: "Form Backtest Horizon" }),
	);
	fireEvent.click(formHorizons.getByRole("button", { name: "1 GW" }));
	await waitFor(() => {
		expect(validationCalls().at(-1)).toBe(
			"/api/players/form-validation?horizon=1&season=2023-24",
		);
	});
});

test("shows a load error when the form backtest fails", async () => {
	window.history.replaceState(null, "", "/?tab=evidence");
	vi.mocked(fetch).mockImplementation((input) =>
		String(input).includes("/players/form-validation")
			? Promise.resolve(new Response("{}", { status: 500 }))
			: mockApiFetch(input),
	);

	render(withProviders(<App />));

	expect(await screen.findByText(/Failed to load/)).toBeInTheDocument();
	expect(screen.queryByText("Player Form Signals")).not.toBeInTheDocument();
});

test("shows a load error when expected points or club validation fails on 2024-25", async () => {
	window.history.replaceState(
		null,
		"",
		"/?tab=evidence&evidence_season=2024-25",
	);
	vi.mocked(fetch).mockImplementation((input) =>
		String(input).includes("/players/expected-points-validation")
			? Promise.resolve(new Response("{}", { status: 500 }))
			: mockApiFetch(input),
	);

	render(withProviders(<App />));

	expect(await screen.findByText(/Failed to load/)).toBeInTheDocument();
	expect(
		screen.queryByText("Expected Points (xPts) Model"),
	).not.toBeInTheDocument();
});

test("hides point-in-time table filters on the research tab", async () => {
	window.history.replaceState(null, "", "/?tab=evidence&as_of_gw=20");

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Backtested Evidence")).toBeInTheDocument();
	});
	expect(
		screen.getByText(/replaying historic as-of gameweeks/),
	).toBeInTheDocument();
	expect(
		screen.queryByText(/Figures are point-in-time as of GW 20/),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /As Of GW 20/ }),
	).not.toBeInTheDocument();
	await waitFor(() => {
		expect(
			new URLSearchParams(window.location.search).get("as_of_gw"),
		).toBeNull();
	});
});

test("renders the Club Form tab with team-level context", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("Club Form"));

	await waitFor(() => {
		expect(screen.getAllByText("Arsenal").length).toBeGreaterThan(0);
	});
	expect(screen.getByText("Window xG")).toBeInTheDocument();
	expect(screen.getByText("Delta xGC")).toBeInTheDocument();
	expect(screen.queryByText("Defence Form")).not.toBeInTheDocument();
	expect(screen.getAllByRole("columnheader")).toHaveLength(12);
	expect(screen.getByText("FDR (Next 5)")).toBeInTheDocument();
	expect(screen.getByText("Next 5")).toBeInTheDocument();
	expect(screen.queryByText("Window Goals")).not.toBeInTheDocument();
	expect(screen.queryByText("Delta Goals")).not.toBeInTheDocument();
	expect(screen.queryByText("Window Goals Conceded")).not.toBeInTheDocument();
	expect(screen.queryByText("Delta Goals Conceded")).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Team"), {
		target: { value: "Chelsea" },
	});
	await waitFor(() => {
		expect(screen.getAllByText("Chelsea").length).toBeGreaterThan(0);
	});
});

test("shows signed club overperformance totals and rates with numeric sorting", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("Club Form"));
	await screen.findByRole("cell", { name: "Arsenal" });
	fireEvent.click(screen.getByText("Columns (12)"));
	for (const label of [
		"xG +/- Totals",
		"xG +/- Per Match",
		"xGC +/- Totals",
		"xGC +/- Per Match",
		"xGD +/- Totals",
		"xGD +/- Per Match",
	]) {
		fireEvent.click(screen.getByLabelText(label));
	}
	const table = screen.getByRole("table");
	const headers = within(table).getAllByRole("columnheader");
	const cellFor = (club: string, header: string) => {
		const index = headers.findIndex((cell) =>
			cell.textContent?.includes(header),
		);
		expect(index).toBeGreaterThan(-1);
		const row = within(table).getByRole("row", { name: new RegExp(club) });
		return within(row).getAllByRole("cell")[index];
	};
	const values = [
		["Window xG +/- Total", "+1.50"],
		["Window xG +/- Per Match", "+0.30"],
		["Season xG +/- Total", "+7.60"],
		["Season xG +/- Per Match", "+0.20"],
		["Window xGC +/- Total", "+1.00"],
		["Window xGC +/- Per Match", "+0.20"],
		["Season xGC +/- Total", "+7.60"],
		["Season xGC +/- Per Match", "+0.20"],
		["Window xGD +/- Total", "+2.50"],
		["Window xGD +/- Per Match", "+0.50"],
		["Season xGD +/- Total", "+15.20"],
		["Season xGD +/- Per Match", "+0.40"],
	];
	for (const [header, value] of values) {
		expect(cellFor("Arsenal", header)).toHaveTextContent(value);
	}
	expect(cellFor("Chelsea", "Window xGC +/- Total")).toHaveTextContent("-1.50");
	expect(cellFor("Chelsea", "Window xG +/- Total")).toHaveTextContent("-1.00");
	expect(cellFor("Chelsea", "Window xGD +/- Total")).toHaveTextContent("-2.50");
	expect(
		cellFor("Arsenal", "Window xGC +/- Total").style.backgroundColor,
	).not.toBe(cellFor("Chelsea", "Window xGC +/- Total").style.backgroundColor);
	const header = within(table).getByRole("button", {
		name: "Window xGC +/- Total",
	});
	fireEvent.click(header);
	expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Arsenal");
	fireEvent.click(header);
	expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Chelsea");
});

test("shows club xGD by default just before FDR", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("Club Form"));
	await screen.findByRole("cell", { name: "Arsenal" });
	const table = screen.getByRole("table");
	const headers = within(table).getAllByRole("columnheader");
	const headerIndex = (name: string) =>
		headers.findIndex((cell) => cell.textContent?.includes(name));
	expect(headerIndex("Window xGD")).toBe(headerIndex("FDR (Next 5)") - 2);
	expect(headerIndex("Season xGD")).toBe(headerIndex("FDR (Next 5)") - 1);
	const arsenal = within(table).getByRole("row", { name: /Arsenal/ });
	const cells = within(arsenal).getAllByRole("cell");
	expect(cells[headerIndex("Window xGD")]).toHaveTextContent("+1.30");
	expect(cells[headerIndex("Season xGD")]).toHaveTextContent("+0.60");
	const chelsea = within(table).getByRole("row", { name: /Chelsea/ });
	expect(
		within(chelsea).getAllByRole("cell")[headerIndex("Window xGD")],
	).toHaveTextContent("-0.70");
});

test("shows club actual goal columns only when toggled on", async () => {
	render(withProviders(<App />));
	fireEvent.click(await screen.findByText("Club Form"));

	await waitFor(() => {
		expect(screen.getAllByText("Arsenal").length).toBeGreaterThan(0);
	});

	fireEvent.click(screen.getByText("Columns (12)"));
	const goalsToggle = screen.getByLabelText("Goals");
	const goalsConcededToggle = screen.getByLabelText("Goals Conceded");
	expect(goalsToggle).not.toBeChecked();
	expect(goalsConcededToggle).not.toBeChecked();

	fireEvent.click(goalsToggle);
	expect(screen.getByText("Window Goals")).toBeInTheDocument();
	expect(screen.getByText("Delta Goals")).toBeInTheDocument();
	expect(screen.queryByText("Window Goals Conceded")).not.toBeInTheDocument();

	fireEvent.click(goalsConcededToggle);
	expect(screen.getByText("Window Goals Conceded")).toBeInTheDocument();
	expect(screen.getByText("Delta Goals Conceded")).toBeInTheDocument();
});

test("persists club column groups and resets to the compact defaults", async () => {
	window.history.replaceState(
		null,
		"",
		"/?tab=clubs&club_columns=xg,finishing_total",
	);
	const view = render(withProviders(<App />));
	await screen.findByRole("cell", { name: "Arsenal" });
	expect(screen.getAllByRole("columnheader")).toHaveLength(6);
	expect(
		screen.queryByRole("button", { name: "Window xGC" }),
	).not.toBeInTheDocument();
	fireEvent.click(screen.getByText("Columns (6)"));
	fireEvent.click(screen.getByLabelText("xG"));
	fireEvent.click(screen.getByLabelText("xG +/- Totals"));
	expect(screen.getAllByRole("columnheader")).toHaveLength(1);
	await waitFor(() =>
		expect(
			new URLSearchParams(window.location.search).get("club_columns"),
		).toBe(""),
	);
	view.unmount();
	render(withProviders(<App />));
	await screen.findByRole("cell", { name: "Arsenal" });
	expect(screen.getAllByRole("columnheader")).toHaveLength(1);
	fireEvent.click(screen.getByText("Columns (1)"));
	fireEvent.click(screen.getByRole("button", { name: "Reset Columns" }));
	expect(screen.getAllByRole("columnheader")).toHaveLength(12);
	await waitFor(() =>
		expect(
			new URLSearchParams(window.location.search).has("club_columns"),
		).toBe(false),
	);
});

test("preserves actual goals from legacy club column links", async () => {
	window.history.replaceState(null, "", "/?tab=clubs&club_actuals=goals,ga");
	render(withProviders(<App />));
	await screen.findByRole("cell", { name: "Arsenal" });
	expect(screen.getByText("Window Goals")).toBeInTheDocument();
	expect(screen.getByText("Window Goals Conceded")).toBeInTheDocument();
	expect(screen.getByText("Window xG")).toBeInTheDocument();
	expect(screen.getAllByRole("columnheader")).toHaveLength(16);
});

test("toggles club context groups independently and can hide the sorted group", async () => {
	window.history.replaceState(null, "", "/?tab=clubs");
	render(withProviders(<App />));
	await screen.findByRole("cell", { name: "Arsenal" });
	fireEvent.click(screen.getByText("Columns (12)"));
	fireEvent.click(screen.getByRole("button", { name: "Window xGC" }));
	for (const [label, headers] of [
		["Matches", ["Matches"]],
		["xGC", ["Window xGC", "Season xGC", "Delta xGC"]],
		["xGD", ["Window xGD", "Season xGD"]],
		["FDR", ["FDR (Next 5)"]],
	] as const) {
		fireEvent.click(screen.getByLabelText(label));
		for (const name of headers) {
			expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
		}
	}
	fireEvent.click(screen.getByLabelText("Form Summaries"));
	expect(
		screen.getByRole("button", { name: "Attack Form" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Defence Form" }),
	).toBeInTheDocument();
	expect(screen.getAllByRole("columnheader")).toHaveLength(6);
});

test("clicking a row opens the player detail panel", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	fireEvent.click(screen.getByText("Mbeumo"));

	await waitFor(() => {
		expect(screen.getByText("Season History")).toBeInTheDocument();
	});
	expect(screen.getByText("Rolling xG Per 90")).toBeInTheDocument();
	expect(screen.getByText("Rolling xA Per 90")).toBeInTheDocument();
	expect(screen.getByText("Rolling xGI Per 90")).toBeInTheDocument();
	expect(screen.getAllByText("2024-25")).toHaveLength(2);
	const gameweekTable = screen.getByRole("heading", {
		name: "2025-26 by Gameweek",
	}).nextElementSibling as HTMLElement;
	expect(within(gameweekTable).getByText("11")).toBeInTheDocument();
});

test("keeps the dashboard mounted when a lazy panel fails and dismisses its fallback", async () => {
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	playerPanelFailure.enabled = true;
	try {
		render(withProviders(<App />));
		fireEvent.click(await screen.findByText("Mbeumo"));

		const fallback = await screen.findByRole("alertdialog", {
			name: "Unable to load Player Detail",
		});
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();

		fireEvent.click(within(fallback).getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
		await waitFor(() => {
			expect(
				new URLSearchParams(window.location.search).get("player"),
			).toBeNull();
		});

		// The dismissed failure must not block opening a working panel later.
		playerPanelFailure.enabled = false;
		fireEvent.click(screen.getByText("Mbeumo"));
		expect(await screen.findByText("Season History")).toBeInTheDocument();
	} finally {
		playerPanelFailure.enabled = false;
		consoleError.mockRestore();
	}
});

test("initialises filters and player panel state from the URL", async () => {
	window.history.replaceState(
		null,
		"",
		"/?tab=defcon-prob&q=Sen&position=DEF&team=Bournemouth&min_games=10&as_of_gw=20&shortlist=1,3&player=1&player_window=6&season=2024-25",
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Senesi")).toBeInTheDocument();
	});
	expect(screen.getByPlaceholderText("e.g. Saka")).toHaveValue("Sen");
	expect(screen.getByLabelText("Position")).toHaveValue("DEF");
	expect(screen.getByLabelText("Team")).toHaveValue("Bournemouth");
	expect(screen.getByLabelText("Min Games")).toHaveValue(10);
	expect(screen.getByLabelText(/As Of GW/)).toHaveValue("20");
	expect(screen.getByRole("button", { name: "Shortlisted (2)" })).toBeEnabled();

	await waitFor(() => {
		expect(screen.getByText("Season History")).toBeInTheDocument();
	});
	const calls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
	expect(calls).toContain("/api/players/1?window=6&season=2024-25");
	expect(calls).not.toContain(
		"/api/players/1?window=6&season=2024-25&as_of_gw=20",
	);
});

test("persists filter changes and player panel state to the URL", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	fireEvent.change(screen.getByPlaceholderText("e.g. Saka"), {
		target: { value: "Saka" },
	});
	fireEvent.change(screen.getByLabelText("Position"), {
		target: { value: "MID" },
	});
	openMoreFilters();
	fireEvent.change(screen.getByLabelText("Max Price"), {
		target: { value: "11" },
	});
	fireEvent.change(screen.getByLabelText("Max FDR"), {
		target: { value: "4" },
	});
	fireEvent.change(screen.getByLabelText("Min Start %"), {
		target: { value: "80" },
	});
	fireEvent.change(screen.getByLabelText("Min Mins/App"), {
		target: { value: "75" },
	});
	fireEvent.change(screen.getByLabelText("Min Owned %"), {
		target: { value: "10" },
	});
	fireEvent.change(screen.getByLabelText("Max Owned %"), {
		target: { value: "45" },
	});
	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Add Saka to shortlist" }),
		).toBeInTheDocument();
	});
	fireEvent.click(
		screen.getByRole("button", { name: "Add Saka to shortlist" }),
	);
	fireEvent.click(screen.getByLabelText("xA"));
	fireEvent.click(screen.getByText("DefCon Form"));
	fireEvent.change(screen.getByLabelText("Min Hit Rate"), {
		target: { value: "0.4" },
	});
	fireEvent.change(screen.getByLabelText(/As Of GW/), {
		target: { value: "20" },
	});

	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("tab")).toBe("defcon");
		expect(params.get("q")).toBe("Saka");
		expect(params.get("position")).toBe("MID");
		expect(params.get("min_hit_rate")).toBe("0.4");
		expect(params.get("as_of_gw")).toBe("20");
		expect(params.get("metrics")).toBe("xgi,xg,xa");
		expect(params.get("max_price")).toBe("11");
		expect(params.get("max_fdr")).toBe("4");
		expect(params.get("min_start_pct")).toBe("80");
		expect(params.get("min_mins_app")).toBe("75");
		expect(params.get("min_owned")).toBe("10");
		expect(params.get("max_owned")).toBe("45");
		expect(params.get("shortlist")).toBe("2");
	});
	await waitFor(() => {
		expect(screen.getByText("Saka")).toBeInTheDocument();
	});

	fireEvent.click(screen.getByText("Attacking Form"));
	await waitFor(() => {
		expect(screen.getAllByText("Saka").length).toBeGreaterThan(0);
	});
	const tableSaka = screen
		.getAllByText("Saka")
		.find((element) => element.closest("tbody") !== null);
	expect(tableSaka).toBeDefined();
	fireEvent.click(tableSaka as HTMLElement);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("player")).toBe("2");
	});
	await waitFor(() => {
		expect(screen.getByText("Season History")).toBeInTheDocument();
	});
	fireEvent.change(screen.getByLabelText("Rolling Window (Gameweeks)"), {
		target: { value: "6" },
	});
	await waitFor(() => {
		expect(screen.getByLabelText("Season")).toBeInTheDocument();
	});
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: "2024-25" },
	});

	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("player")).toBe("2");
		expect(params.get("player_window")).toBe("6");
		expect(params.get("season")).toBe("2024-25");
	});

	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("player")).toBeNull();
		expect(params.get("player_window")).toBeNull();
		expect(params.get("season")).toBeNull();
	});
});

function mockEarlySeasonFetch(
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

test("scales the default min minutes and restores it after explicit overrides", async () => {
	window.history.replaceState(null, "", "/?min_minutes=0");
	mockEarlySeasonFetch();
	render(withProviders(<App />));

	const minMinutesParam = () =>
		new URLSearchParams(window.location.search).get("min_minutes");
	const clearChip = await screen.findByRole("button", {
		name: /Clear Minutes >= 0/,
	});
	expect(minMinutesParam()).toBe("0");
	openMoreFilters();
	expect(screen.getByLabelText("Min Minutes")).toHaveValue(0);

	// Clearing the chip returns to the automatic GW4 floor.
	fireEvent.click(clearChip);
	expect(screen.getByLabelText("Min Minutes")).toHaveValue(135);
	expect(minMinutesParam()).toBeNull();
	expect(
		screen.getByRole("button", { name: "Fewer Filters" }),
	).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Min Minutes"), {
		target: { value: "200" },
	});
	expect(minMinutesParam()).toBe("200");
	expect(
		screen.getByRole("button", { name: "Fewer Filters (1)" }),
	).toBeInTheDocument();
	fireEvent.click(
		screen.getByRole("button", { name: "Reset Transfer Filters" }),
	);
	expect(screen.getByLabelText("Min Minutes")).toHaveValue(135);
	expect(minMinutesParam()).toBeNull();
});

test("limits the default window and min games to gameweeks played", async () => {
	mockEarlySeasonFetch((url) =>
		url.includes("/players/defcon-probability?")
			? probRows.map((row) =>
					row.web_name === "Saka" ? { ...row, games: 2 } : row,
				)
			: undefined,
	);

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	const formCalls = vi
		.mocked(fetch)
		.mock.calls.map(([input]) => String(input))
		.filter((url) => url.includes("/players/form"));
	expect(formCalls.length).toBeGreaterThan(0);
	expect(formCalls.every((url) => url.includes("window=3"))).toBe(true);
	expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(3);
	expect(new URLSearchParams(window.location.search).get("window")).toBeNull();
	expect(
		screen.queryByText(/covers every gameweek up to GW4/),
	).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Probability" }));

	expect(await screen.findByLabelText("Min Games")).toHaveValue(3);
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Mbeumo"),
		).toBeInTheDocument();
	});
	// Saka's two games fall below the automatic three-game floor.
	expect(
		within(screen.getByRole("table")).queryByText("Saka"),
	).not.toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("min_games"),
	).toBeNull();
});

test("explains when an explicit window covers every gameweek played", async () => {
	window.history.replaceState(null, "", "/?window=5");
	mockEarlySeasonFetch();

	render(withProviders(<App />));

	expect(
		await screen.findByText(/covers every gameweek up to GW4/),
	).toHaveTextContent(
		"The 4-gameweek window covers every gameweek up to GW4, so recent and season figures match and deltas are zero. Use a window of 3 or fewer to compare them.",
	);
	expect(screen.getByLabelText("Window (Gameweeks)")).toHaveAttribute(
		"max",
		"4",
	);
	expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(4);

	fireEvent.click(screen.getByRole("button", { name: /Clear Window 4/ }));

	await waitFor(() => {
		expect(
			screen.queryByText(/covers every gameweek up to GW4/),
		).not.toBeInTheDocument();
	});
	expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(3);
	expect(new URLSearchParams(window.location.search).get("window")).toBeNull();
});

test("caps the window slider to gameweeks played and clamps when As Of GW shrinks", async () => {
	mockEarlySeasonFetch();
	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	const slider = screen.getByLabelText("Window (Gameweeks)");
	expect(slider).toHaveAttribute("max", "4");

	fireEvent.change(slider, { target: { value: "4" } });
	await waitFor(() => {
		expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(4);
	});

	fireEvent.change(screen.getByLabelText(/As Of GW/), {
		target: { value: "3" },
	});
	await waitFor(() => {
		expect(slider).toHaveAttribute("max", "3");
		expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(3);
	});
	expect(
		vi
			.mocked(fetch)
			.mock.calls.some(([input]) =>
				String(input).includes(
					"/players/form?window=3&min_minutes=0&as_of_gw=3",
				),
			),
	).toBe(true);
});

test("keeps current rows on screen while a new window loads for the same gameweek", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});
	expect(screen.getByLabelText("Window (Gameweeks)")).toHaveAttribute(
		"max",
		"20",
	);

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form") && url.includes("window=8")) {
			return new Promise<Response>(() => {});
		}
		return mockApiFetch(input);
	});

	fireEvent.change(screen.getByLabelText("Window (Gameweeks)"), {
		target: { value: "8" },
	});

	await waitFor(() => {
		expect(
			vi
				.mocked(fetch)
				.mock.calls.some(([input]) =>
					String(input).includes("/players/form?window=8"),
				),
		).toBe(true);
	});
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
	expect(
		screen.getByRole("table").closest("[aria-busy='true']"),
	).not.toBeNull();
});

test("explains an empty DefCon probability table when min games exceeds gameweeks played", async () => {
	window.history.replaceState(null, "", "/?tab=defcon-prob&min_games=6");
	mockEarlySeasonFetch((url) =>
		url.includes("/players/defcon-probability?") ? [] : undefined,
	);

	render(withProviders(<App />));

	expect(
		await screen.findAllByText(
			"Min Games 6 exceeds the 4 gameweeks played up to GW4. Lower it to see players.",
		),
	).not.toHaveLength(0);
});

test("fetches each player table once and filters position in the browser", async () => {
	render(withProviders(<App />));
	const table = await screen.findByRole("table");
	await waitFor(() => {
		expect(within(table).getByText("Haaland")).toBeInTheDocument();
	});
	const formCalls = () =>
		vi
			.mocked(fetch)
			.mock.calls.map(([input]) => String(input))
			.filter((url) => url.includes("/players/form"));
	expect(formCalls()).toHaveLength(1);
	expect(formCalls()[0]).not.toContain("position=");

	fireEvent.change(screen.getByLabelText("Position"), {
		target: { value: "FWD" },
	});

	await waitFor(() => {
		expect(within(table).queryByText("Mbeumo")).not.toBeInTheDocument();
	});
	expect(within(table).getByText("Haaland")).toBeInTheDocument();
	expect(formCalls()).toHaveLength(1);
});

// Pair a full-minutes starter with players below the default 180-minute floor.
function mockLowMinutesFetch(latestGw = 38) {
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

test.each([
	["form", "/players/form?"],
	["defcon", "/players/defcon?"],
])("filters min minutes in the browser on the %s tab and lets player search bypass it", async (tab, path) => {
	window.history.replaceState(null, "", `/?tab=${tab}`);
	mockLowMinutesFetch();
	render(withProviders(<App />));
	const table = await screen.findByRole("table");
	expect(within(table).getByText("Mbeumo")).toBeInTheDocument();
	expect(within(table).queryByText("Calafiori")).not.toBeInTheDocument();
	expect(within(table).queryByText("João Pedro")).not.toBeInTheDocument();
	// Clubs whose only players sit below the floor stay selectable.
	expect(screen.getByRole("option", { name: "Chelsea" })).toBeInTheDocument();

	const search = screen.getByPlaceholderText("e.g. Saka");
	for (const name of ["Calafiori", "João Pedro"]) {
		fireEvent.change(search, { target: { value: name } });
		expect(within(screen.getByRole("table")).getByText(name)).toBeVisible();
	}
	fireEvent.change(search, { target: { value: "" } });

	openMoreFilters();
	const minMinutes = screen.getByLabelText("Min Minutes");
	expect(minMinutes).toHaveValue(180);
	fireEvent.change(minMinutes, { target: { value: "100" } });
	expect(
		within(screen.getByRole("table")).getByText("Calafiori"),
	).toBeVisible();
	expect(
		within(screen.getByRole("table")).queryByText("João Pedro"),
	).not.toBeInTheDocument();
	fireEvent.change(minMinutes, { target: { value: "0" } });
	expect(
		within(screen.getByRole("table")).getByText("João Pedro"),
	).toBeVisible();

	const tableCalls = vi
		.mocked(fetch)
		.mock.calls.map(([input]) => String(input))
		.filter((url) => url.includes(path));
	expect(tableCalls).toHaveLength(1);
	expect(tableCalls[0]).toContain("min_minutes=0");
});

test("shows every player by default at GW1", async () => {
	mockLowMinutesFetch(1);
	render(withProviders(<App />));
	const table = await screen.findByRole("table");
	expect(within(table).getByText("João Pedro")).toBeInTheDocument();
	expect(within(table).getByText("Calafiori")).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /Clear Minutes/ }),
	).not.toBeInTheDocument();
	openMoreFilters();
	expect(screen.getByLabelText("Min Minutes")).toHaveValue(0);
});

test.each([
	["form", "Window xGI Per 90"],
	["defcon", "Avg DefCon"],
] as const)("keeps a regular player's heat shade fixed across min-minutes and client filters on %s", async (tab, columnHeader) => {
	const formRowsWithCameo = [
		{ ...broadFormRows[0], window_xgi90: 0.97 },
		{ ...broadFormRows[1], window_xgi90: 0.6 },
		{ ...broadFormRows[2], window_xgi90: 0.3 },
		{
			...broadFormRows[2],
			element: 99,
			web_name: "Cameo",
			position: "FWD",
			team_name: "Chelsea",
			window_minutes: 1,
			window_xgi90: 5.29,
			projected_xgi: 4.5,
		},
	];
	const defconRowsWithCameo = [
		...defconRows,
		{
			...defconRows[2],
			element: 99,
			web_name: "Cameo",
			position: "FWD",
			team_name: "Chelsea",
			window_minutes: 1,
			window_defcon_hit_rate: 1.0,
			window_defcon: 25.0,
		},
	];
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form?")) {
			return Promise.resolve(
				new Response(JSON.stringify(formRowsWithCameo), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/defcon?")) {
			return Promise.resolve(
				new Response(JSON.stringify(defconRowsWithCameo), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", `/?tab=${tab}`);
	render(withProviders(<App />));
	const table = await screen.findByRole("table");
	expect(within(table).getByText("Saka")).toBeInTheDocument();
	expect(within(table).queryByText("Cameo")).not.toBeInTheDocument();

	const shadeOfSaka = () => {
		const currentTable = screen.getByRole("table");
		const colIndex = within(currentTable)
			.getAllByRole("columnheader")
			.findIndex((header) => header.textContent?.startsWith(columnHeader));
		expect(colIndex).toBeGreaterThanOrEqual(0);
		const sakaRow = within(currentTable).getByRole("row", { name: /Saka/ });
		return within(sakaRow).getAllByRole("cell")[colIndex]?.style
			.backgroundColor;
	};

	const baselineShade = shadeOfSaka();
	expect(baselineShade).toMatch(/^rgb/);

	// Lowering Min Minutes to 0 reveals the 1-minute cameo without shifting the scale.
	openMoreFilters();
	fireEvent.change(screen.getByLabelText("Min Minutes"), {
		target: { value: "0" },
	});
	expect(within(screen.getByRole("table")).getByText("Cameo")).toBeVisible();
	expect(shadeOfSaka()).toBe(baselineShade);

	// Player search, team, and position filters keep the league-wide regular scale.
	const search = screen.getByPlaceholderText("e.g. Saka");
	fireEvent.change(search, { target: { value: "Saka" } });
	expect(within(screen.getByRole("table")).queryByText("Mbeumo")).toBeNull();
	expect(shadeOfSaka()).toBe(baselineShade);
	fireEvent.change(search, { target: { value: "" } });

	const team = screen.getByLabelText("Team");
	fireEvent.change(team, { target: { value: "Arsenal" } });
	expect(within(screen.getByRole("table")).queryByText("Mbeumo")).toBeNull();
	expect(shadeOfSaka()).toBe(baselineShade);
	fireEvent.change(team, { target: { value: "" } });

	const position = screen.getByLabelText("Position");
	fireEvent.change(position, { target: { value: "MID" } });
	expect(within(screen.getByRole("table")).queryByText("Haaland")).toBeNull();
	expect(shadeOfSaka()).toBe(baselineShade);
});

test("hides Reset Transfer Filters on DefCon Probability when only Min Minutes is set", async () => {
	window.history.replaceState(null, "", "/?min_minutes=90");
	render(withProviders(<App />));
	await screen.findByRole("table");

	openMoreFilters();
	expect(
		screen.getByRole("button", { name: "Reset Transfer Filters" }),
	).toBeInTheDocument();

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Probability" }));
	await screen.findByRole("table");
	expect(
		screen.queryByRole("button", { name: "Reset Transfer Filters" }),
	).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await screen.findByRole("table");
	expect(
		screen.getByRole("button", { name: "Reset Transfer Filters" }),
	).toBeInTheDocument();
});

test("restores dashboard state and the team ID draft on back navigation", async () => {
	render(withProviders(<App />));
	await waitFor(() => {
		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	});

	window.history.replaceState(null, "", "/?tab=defcon&window=4&fpl_team=123");
	fireEvent(window, new PopStateEvent("popstate"));

	expect(await screen.findByRole("tab", { name: "DefCon Form" })).toHaveClass(
		"bg-zinc-900",
	);
	expect(screen.getByLabelText("Window size in gameweeks")).toHaveValue(4);
	expect(screen.getByLabelText("FPL Team ID")).toHaveValue(123);
});

test("exposes the dashboard views as a tab list", async () => {
	render(withProviders(<App />));
	const tabs = within(
		await screen.findByRole("tablist", { name: "Dashboard Views" }),
	).getAllByRole("tab");
	expect(tabs).toHaveLength(5);
	const selected = () =>
		screen
			.getAllByRole("tab", { selected: true })
			.map((tab) => tab.textContent);
	expect(selected()).toEqual(["Attacking Form"]);
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	expect(selected()).toEqual(["Club Form"]);
});

// jsdom traverses history asynchronously and fires popstate when it lands.
async function goBack(search: string) {
	act(() => window.history.back());
	await waitFor(() => expect(window.location.search).toBe(search));
}

test("adds history entries for view changes but not for filter edits", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");
	const initialLength = window.history.length;

	const search = screen.getByPlaceholderText("e.g. Saka");
	for (const value of ["M", "Mb", "Mbe"]) {
		fireEvent.change(search, { target: { value } });
	}
	fireEvent.change(screen.getByLabelText("Position"), {
		target: { value: "MID" },
	});
	expect(window.history.length).toBe(initialLength);

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Form" }));
	expect(window.history.length).toBe(initialLength + 1);
	fireEvent.click(within(await screen.findByRole("table")).getByText("Mbeumo"));
	await screen.findByRole("dialog", { name: "Mbeumo" });
	expect(window.history.length).toBe(initialLength + 2);

	await goBack("?tab=defcon&q=Mbe&position=MID");
	await waitFor(() => {
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
	await goBack("?q=Mbe&position=MID");
	await waitFor(() => {
		expect(screen.getByRole("tab", { name: "Attacking Form" })).toHaveClass(
			"bg-zinc-900",
		);
	});

	// Restoring entries leaves the forward history intact.
	act(() => window.history.go(2));
	expect(
		await screen.findByRole("dialog", { name: "Mbeumo" }),
	).toBeInTheDocument();
	expect(window.history.length).toBe(initialLength + 2);
});

test("preserves off-tab Attacking Form filters across browser back navigation", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	openMoreFilters();
	fireEvent.change(screen.getByLabelText("Min Window xGI/90"), {
		target: { value: "0.3" },
	});
	expect(
		new URLSearchParams(window.location.search).get("min_window_xgi90"),
	).toBe("0.3");

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Form" }));
	await screen.findByRole("table");
	expect(window.location.search).toBe("?tab=defcon");

	fireEvent.click(within(screen.getByRole("table")).getByText("Mbeumo"));
	await screen.findByRole("dialog", { name: "Mbeumo" });
	expect(window.location.search).toBe("?tab=defcon&player=1");

	await goBack("?tab=defcon");
	await waitFor(() => {
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await screen.findByRole("table");
	expect(
		new URLSearchParams(window.location.search).get("min_window_xgi90"),
	).toBe("0.3");
	expect(screen.getByLabelText("Min Window xGI/90")).toHaveValue(0.3);
});

test("steps back from Player Detail to Compare and from a replacement search to Squad View", async () => {
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));
	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);
	await screen.findByRole("status");
	const replacementSearch = window.location.search;
	fireEvent.click(screen.getByRole("button", { name: "Compare Players" }));
	const compare = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	fireEvent.click(await within(compare).findByRole("button", { name: "Saka" }));
	await screen.findByRole("dialog", { name: "Saka" });

	act(() => window.history.back());
	expect(
		await screen.findByRole("dialog", { name: "Compare Players" }),
	).toBeInTheDocument();
	await goBack(replacementSearch);
	await waitFor(() => {
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});
	expect(screen.getByRole("status")).toHaveTextContent(
		"Finding replacements for Saka",
	);
	await goBack("?fpl_team=123&squad_view=1");
	expect(
		await screen.findByText("Next-GW Squad Inspection"),
	).toBeInTheDocument();
});

test("explains an empty club-form backtest instead of showing bare headers", async () => {
	window.history.replaceState(null, "", "/?tab=evidence");
	mockEarlySeasonFetch((url) =>
		url.includes("/clubs/form-validation") ? [] : undefined,
	);

	render(withProviders(<App />));

	expect(
		await screen.findByText(/results start once GW16 is complete/),
	).toHaveTextContent("No gameweeks can be scored yet");
});

test("shades FDR on its fixed scale without a league-wide range", async () => {
	render(withProviders(<App />));
	const table = await screen.findByRole("table");
	await waitFor(() => {
		expect(within(table).getByText("Mbeumo")).toBeInTheDocument();
	});
	const headers = within(table).getAllByRole("columnheader");
	const fdrIndex = headers.findIndex((cell) =>
		cell.textContent?.includes("FDR (Next 5)"),
	);
	const fdrCell = (player: string) =>
		within(within(table).getByRole("row", { name: new RegExp(player) }))
			.getAllByRole("cell")
			.at(fdrIndex);

	// 2.6 is easier than the neutral 3, and 3.4 is harder.
	expect(fdrCell("Mbeumo")).toHaveTextContent("2.6");
	expect(fdrCell("Mbeumo")?.style.backgroundColor).toMatch(/^rgb/);
	expect(fdrCell("Saka")).toHaveTextContent("3.4");
	expect(fdrCell("Saka")?.style.backgroundColor).toMatch(/^rgb/);
	expect(fdrCell("Mbeumo")?.style.backgroundColor).not.toBe(
		fdrCell("Saka")?.style.backgroundColor,
	);
});

test("folds advanced filters behind a toggle that counts the ones in use", async () => {
	window.history.replaceState(null, "", "/?max_price=7&min_window_xgi90=0.3");
	render(withProviders(<App />));

	const toggle = await screen.findByRole("button", {
		name: "More Filters (2)",
	});
	expect(toggle).toHaveAttribute("aria-expanded", "false");
	expect(screen.queryByLabelText("Max Price")).not.toBeInTheDocument();
	expect(screen.getByLabelText("Position")).toBeInTheDocument();

	fireEvent.click(toggle);

	expect(
		screen.getByRole("button", { name: "Fewer Filters (2)" }),
	).toHaveAttribute("aria-expanded", "true");
	expect(screen.getByLabelText("Max Price")).toHaveValue(7);
	expect(screen.getByLabelText("Min Window xGI/90")).toHaveValue(0.3);
});

test("keeps the table sort in the URL and clears it when switching tabs", async () => {
	window.history.replaceState(null, "", "/?sort=price:asc");
	render(withProviders(<App />));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Haaland"),
		).toBeInTheDocument();
	});
	const firstPlayer = () =>
		within(
			within(screen.getByRole("table")).getAllByRole("row")[1],
		).getAllByRole("cell")[1];
	// Mbeumo is the cheapest of the three fixture players.
	expect(firstPlayer()).toHaveTextContent("Mbeumo");

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Form" }));
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBeNull();
	});

	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Haaland"),
		).toBeInTheDocument();
	});
	// Numeric columns sort descending first.
	fireEvent.click(
		within(screen.getByRole("table")).getByRole("button", { name: /^Price/ }),
	);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBe(
			"price:desc",
		);
	});
	expect(firstPlayer()).toHaveTextContent("Haaland");
});

test("toggles dark mode from the header control and persists the choice", async () => {
	render(withProviders(<App />));
	await screen.findByRole("table");

	const darkButton = screen.getByRole("button", { name: "Dark theme" });
	const lightButton = screen.getByRole("button", { name: "Light theme" });
	const systemButton = screen.getByRole("button", { name: "System theme" });
	expect(systemButton).toHaveAttribute("aria-pressed", "true");
	expect(document.documentElement).not.toHaveClass("dark");

	fireEvent.click(darkButton);
	expect(darkButton).toHaveAttribute("aria-pressed", "true");
	expect(document.documentElement).toHaveClass("dark");
	expect(window.localStorage.getItem("fpl-theme")).toBe("dark");

	fireEvent.click(lightButton);
	expect(lightButton).toHaveAttribute("aria-pressed", "true");
	expect(document.documentElement).not.toHaveClass("dark");
	expect(window.localStorage.getItem("fpl-theme")).toBe("light");

	fireEvent.click(systemButton);
	expect(systemButton).toHaveAttribute("aria-pressed", "true");
	expect(window.localStorage.getItem("fpl-theme")).toBe("system");
});

test("renders the theme toggle while showing season status", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						...meta,
						latest_gw: 0,
						data_status: "preseason",
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			),
		),
	);

	render(withProviders(<App />));
	await screen.findByText("Waiting For GW1 Data");

	fireEvent.click(screen.getByRole("button", { name: "Dark theme" }));
	expect(document.documentElement).toHaveClass("dark");
	expect(window.localStorage.getItem("fpl-theme")).toBe("dark");
});

test("filters by live availability and primary penalty takers with URL and chip sync", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(
					JSON.stringify([
						{
							...broadFormRows[0],
							status: "a",
							chance_of_playing_next_round: null,
							news: null,
							yellow_cards: 4,
							penalties_order: 1,
							corners_order: 1,
							direct_freekicks_order: null,
						},
						{
							...broadFormRows[1],
							status: "i",
							chance_of_playing_next_round: 0,
							news: "Hamstring injury",
							yellow_cards: 0,
							penalties_order: 1,
							corners_order: 2,
							direct_freekicks_order: 2,
						},
						{
							...broadFormRows[2],
							status: "d",
							chance_of_playing_next_round: 75,
							news: "Knock",
							yellow_cards: 1,
							penalties_order: 2,
							corners_order: null,
							direct_freekicks_order: null,
						},
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		}
		return mockApiFetch(input);
	});

	render(withProviders(<App />));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Saka"),
		).toBeInTheDocument();
	});

	const table = within(screen.getByRole("table"));
	expect(table.getByText("Inj")).toBeInTheDocument();
	expect(table.getByText("75%")).toBeInTheDocument();
	expect(table.getByText("4 YC")).toBeInTheDocument();

	openMoreFilters();
	fireEvent.click(screen.getByLabelText("Exclude Unavailable"));
	await waitFor(() => {
		expect(table.queryByText("Saka")).not.toBeInTheDocument();
	});
	expect(table.getByText("Mbeumo")).toBeInTheDocument();
	expect(table.getByText("Haaland")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Fewer Filters (1)" }),
	).toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("exclude_unavailable"),
	).toBe("1");

	fireEvent.click(screen.getByLabelText("Penalties Only"));
	await waitFor(() => {
		expect(table.queryByText("Haaland")).not.toBeInTheDocument();
	});
	expect(table.getByText("Mbeumo")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Fewer Filters (2)" }),
	).toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("penalties_only"),
	).toBe("1");

	fireEvent.click(
		screen.getByRole("button", { name: /Clear Exclude Unavailable/ }),
	);
	await waitFor(() => {
		expect(table.getByText("Saka")).toBeInTheDocument();
	});
	expect(table.queryByText("Haaland")).not.toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("exclude_unavailable"),
	).toBeNull();

	fireEvent.click(
		screen.getByRole("button", { name: "Reset Transfer Filters" }),
	);
	await waitFor(() => {
		expect(table.getByText("Haaland")).toBeInTheDocument();
	});
	expect(
		new URLSearchParams(window.location.search).get("penalties_only"),
	).toBeNull();

	// Also verify Clear Active Filters resets both live-snapshot toggles.
	fireEvent.click(screen.getByLabelText("Exclude Unavailable"));
	fireEvent.click(screen.getByLabelText("Penalties Only"));
	await waitFor(() => {
		expect(table.queryByText("Saka")).not.toBeInTheDocument();
		expect(table.queryByText("Haaland")).not.toBeInTheDocument();
	});
	fireEvent.click(screen.getByRole("button", { name: "Clear Active Filters" }));
	await waitFor(() => {
		expect(table.getByText("Saka")).toBeInTheDocument();
		expect(table.getByText("Haaland")).toBeInTheDocument();
	});
	expect(
		new URLSearchParams(window.location.search).get("exclude_unavailable"),
	).toBeNull();
	expect(
		new URLSearchParams(window.location.search).get("penalties_only"),
	).toBeNull();
});

test("applies live availability and penalty filters on the DefCon Form tab", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/players/defcon")) {
			return Promise.resolve(
				new Response(
					JSON.stringify([
						{
							...defconRows[0],
							status: "a",
							chance_of_playing_next_round: null,
							news: null,
							yellow_cards: 0,
							penalties_order: 1,
							corners_order: null,
							direct_freekicks_order: null,
						},
						{
							...defconRows[1],
							status: "n",
							chance_of_playing_next_round: 0,
							news: "Ineligible",
							yellow_cards: 0,
							penalties_order: 1,
							corners_order: null,
							direct_freekicks_order: null,
						},
						{
							...defconRows[2],
							status: "d",
							chance_of_playing_next_round: 50,
							news: "Knock",
							yellow_cards: 4,
							penalties_order: null,
							corners_order: null,
							direct_freekicks_order: null,
						},
					]),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?tab=defcon");
	render(withProviders(<App />));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Saka"),
		).toBeInTheDocument();
	});

	const table = within(screen.getByRole("table"));
	openMoreFilters();
	fireEvent.click(screen.getByLabelText("Exclude Unavailable"));
	await waitFor(() => {
		expect(table.queryByText("Saka")).not.toBeInTheDocument();
	});
	expect(table.getByText("Mbeumo")).toBeInTheDocument();
	expect(table.getByText("Haaland")).toBeInTheDocument();

	fireEvent.click(screen.getByLabelText("Penalties Only"));
	await waitFor(() => {
		expect(table.queryByText("Haaland")).not.toBeInTheDocument();
	});
	expect(table.getByText("Mbeumo")).toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("exclude_unavailable"),
	).toBe("1");
	expect(
		new URLSearchParams(window.location.search).get("penalties_only"),
	).toBe("1");
});

test("auto-prefills squad bank from imported team, persists manual overrides, and resets on team switch or clear", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify({ ...importedTeam, bank: 1.5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/fpl-team/456")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({ ...importedTeam, entry_id: 456, bank: 0.4 }),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");

	render(withProviders(<App />));

	const bankInput = await screen.findByLabelText(/Bank/);
	await waitFor(() => {
		expect(bankInput).toHaveDisplayValue("1.5");
	});
	expect(new URLSearchParams(window.location.search).get("bank")).toBeNull();
	expect(
		screen.queryByRole("button", { name: "Reset" }),
	).not.toBeInTheDocument();

	// Manual override persists in the URL and enables the Reset button.
	fireEvent.change(bankInput, { target: { value: "2.3" } });
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("bank")).toBe("2.3");
	});
	const resetButton = screen.getByRole("button", { name: "Reset" });
	fireEvent.click(resetButton);
	await waitFor(() => {
		expect(bankInput).toHaveDisplayValue("1.5");
		expect(new URLSearchParams(window.location.search).get("bank")).toBeNull();
	});

	// Set a new override, then switch to a different FPL team and verify bank resets.
	fireEvent.change(bankInput, { target: { value: "3.0" } });
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("bank")).toBe("3");
	});
	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "456" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBe("456");
		expect(params.get("bank")).toBeNull();
	});
	fireEvent.click(
		await screen.findByRole("button", { name: "Squad View (2)" }),
	);
	await waitFor(() => {
		expect(screen.getByLabelText(/Bank/)).toHaveDisplayValue("0.4");
	});

	// Clearing the FPL team also clears any persisted bank override.
	fireEvent.change(screen.getByLabelText(/Bank/), { target: { value: "4.2" } });
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("bank")).toBe("4.2");
	});
	fireEvent.click(screen.getByRole("button", { name: "Clear" }));
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBeNull();
		expect(params.get("bank")).toBeNull();
	});
});

test("compares replacement candidates directly against the outgoing squad player and clears replacement state cleanly", async () => {
	const gordon = {
		...broadFormRows[0],
		element: 4,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
		price: 7.5,
	};
	const gordonDetail = {
		...playerDetail,
		element: 4,
		code: 6666,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
	};
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/")) {
			return Promise.resolve(
				new Response(JSON.stringify({ ...importedTeam, bank: 1.5 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify([...broadFormRows, gordon]), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (/\/players\/4(\?|$)/.test(url)) {
			return Promise.resolve(
				new Response(JSON.stringify(gordonDetail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");

	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByLabelText(/Bank/)).toHaveDisplayValue("1.5");
	});
	fireEvent.click(
		screen.getByRole("button", { name: "Find replacement for Saka" }),
	);

	// Banner shows outgoing player and budget derived from price (10.0) + bank (1.5).
	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Finding replacements for Saka up to \u00a311.5m",
	);
	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Compare Saka with Gordon" }),
		).toBeInTheDocument();
	});

	// Clicking Compare opens PlayerComparePanel with Saka vs Gordon and does not open PlayerPanel.
	fireEvent.click(
		screen.getByRole("button", { name: "Compare Saka with Gordon" }),
	);
	const compareDialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	await waitFor(() => {
		expect(
			within(compareDialog).getByDisplayValue("Saka - Arsenal - MID"),
		).toBeInTheDocument();
		expect(
			within(compareDialog).getByDisplayValue("Gordon - Newcastle - MID"),
		).toBeInTheDocument();
	});
	expect(
		screen.queryByRole("dialog", { name: "Gordon" }),
	).not.toBeInTheDocument();
	const compareParams = new URLSearchParams(window.location.search);
	expect(compareParams.get("player")).toBeNull();
	expect(compareParams.get("compare_a")).toBe("2");
	expect(compareParams.get("compare_b")).toBe("4");

	fireEvent.click(within(compareDialog).getByRole("button", { name: "Close" }));
	await waitFor(() => {
		expect(
			screen.queryByRole("dialog", { name: "Compare Players" }),
		).not.toBeInTheDocument();
	});

	// Dismiss hides the replacement banner and Compare buttons without wiping filters.
	fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Compare Saka with Gordon" }),
	).not.toBeInTheDocument();
	expect(screen.getByLabelText("Position")).toHaveValue("MID");
	expect(new URLSearchParams(window.location.search).get("max_price")).toBe(
		"11.5",
	);

	// Re-enter replacement flow and verify Back to Squad returns to Squad View cleanly.
	fireEvent.click(screen.getByRole("button", { name: "Squad View (2)" }));
	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);
	await screen.findByRole("status");
	fireEvent.click(screen.getByRole("button", { name: "Back to Squad" }));
	await screen.findByText("Next-GW Squad Inspection");
	expect(screen.queryByRole("status")).not.toBeInTheDocument();

	// Re-enter replacement flow and verify switching to a non-player tab clears it.
	fireEvent.click(
		screen.getByRole("button", { name: "Find replacement for Saka" }),
	);
	await screen.findByRole("status");
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Gordon"),
		).toBeInTheDocument();
	});
	expect(screen.queryByRole("status")).not.toBeInTheDocument();

	// Re-enter replacement flow and verify Clear Active Filters clears it.
	fireEvent.click(screen.getByRole("button", { name: "Squad View (2)" }));
	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);
	await screen.findByRole("status");
	fireEvent.click(screen.getByRole("button", { name: "Clear Active Filters" }));
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("flags present-day filters only while viewing a historical gameweek", async () => {
	window.history.replaceState(
		null,
		"",
		"/?as_of_gw=30&fpl_team=123&squad=owned&max_owned=30&exclude_unavailable=1&penalties_only=1&max_price=9",
	);
	render(withProviders(<App />));

	const notice = await screen.findByRole("note");
	expect(notice).toHaveTextContent(
		"Ownership %, Exclude Unavailable, Penalties Only, In Picks use present-day FPL data, not the state at GW 30.",
	);

	// Research and Club Form ignore these filters, so they need no notice.
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	expect(screen.queryByRole("note")).not.toBeInTheDocument();
	fireEvent.click(screen.getByRole("tab", { name: "DefCon Form" }));
	expect(screen.getByRole("note")).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("As Of GW"), {
		target: { value: "" },
	});
	expect(screen.queryByRole("note")).not.toBeInTheDocument();
});

test("does not flag point-in-time filters on a historical gameweek", async () => {
	window.history.replaceState(null, "", "/?as_of_gw=30&max_price=9&max_fdr=3");
	render(withProviders(<App />));
	await screen.findByRole("button", { name: /FDR <= 3/ });
	expect(screen.queryByRole("note")).not.toBeInTheDocument();
});

test("restores replacement mode and its selling price from the URL", async () => {
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&bank=1.5&squad=not-owned&position=MID&max_price=11&replace=2&sell=9.5",
	);
	render(withProviders(<App />));

	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Finding replacements for Saka up to \u00a311.0m",
	);
	const sellingPrice = within(banner).getByLabelText(/Selling Price/);
	expect(sellingPrice).toHaveDisplayValue("9.5");

	// The market price is the default, so resetting to it drops the parameter.
	fireEvent.click(within(banner).getByRole("button", { name: "Reset" }));
	expect(sellingPrice).toHaveDisplayValue("10.0");
	let params = new URLSearchParams(window.location.search);
	expect(params.get("replace")).toBe("2");
	expect(params.get("sell")).toBeNull();
	expect(params.get("max_price")).toBe("11.5");

	fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
	params = new URLSearchParams(window.location.search);
	expect(params.get("replace")).toBeNull();
	expect(params.get("max_price")).toBe("11.5");
});

test("drops a restored replacement once the squad no longer holds the player", async () => {
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&squad=not-owned&position=MID&replace=3",
	);
	render(withProviders(<App />));

	await waitFor(() => {
		expect(window.location.search).not.toContain("replace");
	});
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

test("keeps the replacement budget when applying a filter preset", async () => {
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&bank=0&squad=not-owned&position=MID&max_price=6&replace=2&sell=6",
	);
	render(withProviders(<App />));
	await screen.findByRole("status");
	openMoreFilters();

	for (const name of ["Value Attack", "Nailed Starters"]) {
		fireEvent.click(screen.getByRole("button", { name }));
		expect(screen.getByLabelText("Max Price")).toHaveValue(6);
	}
	expect(screen.getByRole("status")).toBeInTheDocument();
});

test("preserves a restored replacement budget when a preset is clicked before squad context loads", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/players/current-context")) {
			return new Promise<Response>(() => {});
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&bank=0&squad=not-owned&position=MID&max_price=6&replace=2&sell=6",
	);
	render(withProviders(<App />));
	await screen.findByRole("table");
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
	openMoreFilters();

	for (const name of ["Nailed Starters", "Value Attack"]) {
		fireEvent.click(screen.getByRole("button", { name }));
		expect(screen.getByLabelText("Max Price")).toHaveValue(6);
		expect(new URLSearchParams(window.location.search).get("max_price")).toBe(
			"6",
		);
	}
});

test.each([
	[
		"the position filter changes",
		() =>
			fireEvent.change(screen.getByLabelText("Position"), {
				target: { value: "DEF" },
			}),
	],
	[
		"the position chip is cleared",
		() => fireEvent.click(screen.getByRole("button", { name: /Position MID/ })),
	],
	[
		"ownership switches to all players",
		() => fireEvent.click(screen.getByRole("button", { name: "All" })),
	],
	[
		"ownership switches to owned players",
		() => fireEvent.click(screen.getByRole("button", { name: "In Picks (2)" })),
	],
])("exits replacement mode when %s", async (_label, contradict) => {
	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&squad=not-owned&position=MID&replace=2&sell=9",
	);
	render(withProviders(<App />));
	await screen.findByRole("status");

	contradict();
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
	const params = new URLSearchParams(window.location.search);
	expect(params.get("replace")).toBeNull();
	expect(params.get("sell")).toBeNull();
});

test("keeps an outgoing squad player without form history selected in Compare-from-Replace", async () => {
	const ghostTeam = {
		entry_id: 123,
		as_of_gw: 10,
		bank: 1.0,
		owned_elements: [99, 2],
		picks: [
			{
				element: 99,
				web_name: "NewSigning",
				position: "MID",
				team_name: "Arsenal",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			...importedTeam.picks.slice(1),
		],
	};
	const ghostCurrent = [
		...currentPlayerContexts,
		{
			...currentPlayerContexts[0],
			element: 99,
			web_name: "NewSigning",
			position: "MID",
			team_name: "Arsenal",
			price: 8.5,
		},
	];
	const ghostDetail = {
		element: 99,
		code: 9900,
		as_of_gw: 38,
		web_name: "NewSigning",
		position: "MID",
		team_name: "Arsenal",
		rolling_window: 5,
		selected_season: "2025-26",
		available_seasons: ["2025-26"],
		next_fixtures: [],
		gameweeks: [],
		seasons: [],
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
	};

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(ghostTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(ghostCurrent), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/99?")) {
			return Promise.resolve(
				new Response(JSON.stringify(ghostDetail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", {
			name: "Find replacement for NewSigning",
		}),
	);
	const compareButton = await screen.findByRole("button", {
		name: "Compare NewSigning with Mbeumo",
	});
	fireEvent.click(compareButton);

	const compareDialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	await waitFor(() => {
		expect(
			within(compareDialog).getByDisplayValue("NewSigning - Arsenal - MID"),
		).toBeInTheDocument();
		expect(
			within(compareDialog).getByDisplayValue("Mbeumo - Man Utd - MID"),
		).toBeInTheDocument();
	});
	expect(
		await within(compareDialog).findByText("No gameweek data by GW 38"),
	).toBeInTheDocument();
	const seasonPointsRow = within(compareDialog)
		.getByText("Season Points")
		.closest("tr") as HTMLElement;
	expect(within(seasonPointsRow).getAllByRole("cell")[0]).toHaveTextContent(
		"-",
	);
	expect(within(seasonPointsRow).getAllByRole("cell")[1]).toHaveTextContent(
		"6",
	);
	const params = new URLSearchParams(window.location.search);
	expect(params.get("compare_a")).toBe("99");
	expect(params.get("compare_b")).toBe("1");
});

test("keeps Compare-from-Replace working when the outgoing player detail returns 404", async () => {
	const ghostTeam = {
		entry_id: 123,
		as_of_gw: 10,
		bank: 1.0,
		owned_elements: [99, 2],
		picks: [
			{
				element: 99,
				web_name: "NewSigning",
				position: "MID",
				team_name: "Arsenal",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			...importedTeam.picks.slice(1),
		],
	};
	const ghostCurrent = [
		...currentPlayerContexts,
		{
			...currentPlayerContexts[0],
			element: 99,
			web_name: "NewSigning",
			position: "MID",
			team_name: "Arsenal",
			price: 8.5,
		},
	];

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(ghostTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(ghostCurrent), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/99?")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({ detail: "Season not found for player" }),
					{
						status: 404,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", {
			name: "Find replacement for NewSigning",
		}),
	);
	fireEvent.click(
		await screen.findByRole("button", {
			name: "Compare NewSigning with Mbeumo",
		}),
	);

	const compareDialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	expect(
		await within(compareDialog).findByText("No gameweek data by GW 38"),
	).toBeInTheDocument();
	expect(
		within(compareDialog).queryByText("Failed to load player comparison."),
	).not.toBeInTheDocument();
	const seasonPointsRow = within(compareDialog)
		.getByText("Season Points")
		.closest("tr") as HTMLElement;
	expect(within(seasonPointsRow).getAllByRole("cell")[0]).toHaveTextContent(
		"-",
	);
	expect(within(seasonPointsRow).getAllByRole("cell")[1]).toHaveTextContent(
		"6",
	);
});

test("passes meta.next_gw to SquadInspection so mid-GW snapshots avoid false BGW cues", async () => {
	const midGwMeta = {
		name: "fpl-analytics-engine",
		season: "2026-27",
		latest_gw: 4,
		data_status: "ready",
		next_deadline: "2026-09-26T10:00:00Z",
		next_gw: 6,
	};
	const midGwTeam = {
		entry_id: 123,
		as_of_gw: 4,
		bank: 0.5,
		owned_elements: [1, 2, 3],
		picks: [
			{
				element: 2,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				squad_position: 1,
				multiplier: 2,
				is_captain: true,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 3,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				squad_position: 2,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: true,
				is_starting: true,
			},
			{
				element: 1,
				web_name: "Mbeumo",
				position: "MID",
				team_name: "Man Utd",
				squad_position: 12,
				multiplier: 0,
				is_captain: false,
				is_vice_captain: false,
				is_starting: false,
			},
		],
	};
	const gw6To10 = (opponent: string, shortName: string, fdr: number) =>
		[6, 7, 8, 9, 10].map((gw) => ({
			gw,
			opponent_name: opponent,
			opponent_short_name: shortName,
			was_home: gw % 2 === 0,
			fdr,
		}));
	const midGwContexts: CurrentPlayerContext[] = [
		// Mbeumo (bench) still has unplayed GW5; even if GW5 appeared in context,
		// meta.next_gw = 6 keeps Saka (already played GW5) eligible and un-benched.
		{
			...currentPlayerContexts[0],
			element: 1,
			web_name: "Mbeumo",
			next_fixture_gw: 5,
			next_opponent_name: "Liverpool",
			next_was_home: false,
			next_fdr: 5,
			next_fixtures: [
				{
					gw: 5,
					opponent_name: "Liverpool",
					opponent_short_name: "LIV",
					was_home: false,
					fdr: 5,
				},
				...gw6To10("Everton", "EVE", 2),
			],
		},
		{
			...currentPlayerContexts[1],
			element: 2,
			web_name: "Saka",
			next_fixture_gw: 6,
			next_opponent_name: "Bournemouth",
			next_was_home: true,
			next_fdr: 2,
			next_fixtures: gw6To10("Bournemouth", "BOU", 2),
		},
		{
			...currentPlayerContexts[2],
			element: 3,
			web_name: "Haaland",
			next_fixture_gw: 5,
			next_opponent_name: "Chelsea",
			next_was_home: false,
			next_fdr: 4,
			next_fixtures: gw6To10("Brighton", "BHA", 3),
		},
	];
	const midGwFormRows = broadFormRows.map((row) =>
		row.element === 1
			? { ...row, projected_xgi: 0.4, as_of_gw: 4 }
			: { ...row, as_of_gw: 4 },
	);

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url === "/api/") {
			return Promise.resolve(
				new Response(JSON.stringify(midGwMeta), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(midGwTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(midGwContexts), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(midGwFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	await screen.findByText("Next-GW Squad Inspection");
	const captaincyPanel = await screen.findByRole("region", {
		name: "Captaincy Shortlist",
	});
	await waitFor(() => {
		expect(captaincyPanel).toHaveTextContent("1. Haaland");
		expect(captaincyPanel).toHaveTextContent("BHA (H) (FDR 3)");
		expect(captaincyPanel).toHaveTextContent("2. Saka");
		expect(captaincyPanel).toHaveTextContent("BOU (H) (FDR 2)");
	});

	const startSitPanel = screen.getByRole("region", {
		name: "Start / Sit Watch",
	});
	expect(startSitPanel).toHaveTextContent(
		"Starting XI aligns with current projections and availability.",
	);
	expect(startSitPanel).not.toHaveTextContent("BGW");
});

test("surfaces picks GW provenance, Free Hit caveat, and historical GW distinction in squad view", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						bank: 2.4,
						active_chip: "freehit",
						autosubs_reverted: 2,
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?as_of_gw=30&fpl_team=123");
	render(withProviders(<App />));

	await waitFor(() => {
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
	});
	expect(screen.queryByText(/Currently Owned/)).not.toBeInTheDocument();
	const picksBadge = screen.getByText("GW38 Picks (2)");
	expect(picksBadge).toHaveAttribute(
		"title",
		"Imported GW38 Free Hit picks and bank reflect a temporary squad rather than the permanent squad. 2 automatic substitutions are undone to show the XI selected at the deadline.",
	);
	expect(screen.getByText("Free Hit")).toHaveAttribute(
		"title",
		"GW38 used a Free Hit chip; these picks and the imported bank reflect a temporary squad rather than the manager's permanent squad.",
	);

	fireEvent.click(screen.getByRole("button", { name: "Squad View (2)" }));

	await screen.findByText("Next-GW Squad Inspection");
	expect(screen.getByText("Picks GW 38 (2)")).toBeInTheDocument();
	expect(screen.getByText("Metrics As Of GW 30")).toBeInTheDocument();
	expect(
		screen.getByText(
			"Picks and bank reflect the GW38 deadline snapshot. 2 automatic substitutions are undone to show the XI selected at the deadline.",
		),
	).toBeInTheDocument();
	const warning = screen.getByRole("status");
	expect(warning).toHaveTextContent("Free Hit played in GW38:");
	expect(warning).toHaveTextContent(
		"GW38 used a Free Hit chip, so these 2 picks and the imported bank reflect the temporary Free Hit squad rather than the manager's permanent squad.",
	);
});

test("plans with the permanent squad and bank after a Free Hit", async () => {
	const [mbeumo, saka] = importedTeam.picks;
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						bank: 9.9,
						active_chip: "freehit",
						owned_elements: [mbeumo.element],
						picks: [mbeumo],
						permanent_picks: [
							{ ...saka, purchase_price: 7.4, selling_price: 7.6 },
						],
						permanent_picks_gw: 37,
						permanent_bank: 0.4,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	const replace = await screen.findByRole("button", {
		name: "Find replacement for Saka",
	});
	expect(screen.getByText("GW37 Picks (1)")).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Find replacement for Mbeumo" }),
	).not.toBeInTheDocument();
	expect(screen.getByLabelText(/Bank/)).toHaveDisplayValue("0.4");

	fireEvent.click(replace);

	// The Free Hit's Mbeumo is not owned any more, so he is a valid target.
	expect(await screen.findByRole("status")).toHaveTextContent(
		"Finding replacements for Saka up to \u00a38.0m",
	);
	expect(
		await screen.findByRole("button", { name: "Compare Saka with Mbeumo" }),
	).toBeInTheDocument();
});

test("keeps cached dashboard, table, and team badge visible when a focus refetch fails", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = new Date("2026-03-01T12:00:00Z");
	vi.setSystemTime(start);

	let failRefetch = false;
	const fetchMock = vi.mocked(fetch);
	fetchMock.mockImplementation((input) => {
		const pathname = new URL(String(input), "http://test").pathname;
		if (
			failRefetch &&
			(pathname === "/api/" ||
				pathname === "/api/players/form" ||
				pathname === "/api/fpl-team/123")
		) {
			return Promise.resolve(new Response(null, { status: 503 }));
		}
		return mockApiFetch(input);
	});

	const client = new QueryClient({
		defaultOptions: {
			queries: {
				retry: false,
				staleTime: LIVE_OVERLAY_STALE_TIME_MS,
				refetchOnWindowFocus: true,
			},
		},
	});

	window.history.replaceState(null, "", "/?fpl_team=123");

	try {
		render(
			<QueryClientProvider client={client}>
				<App />
			</QueryClientProvider>,
		);

		expect(await screen.findByText("Mbeumo")).toBeInTheDocument();
		expect(await screen.findByText("GW38 Picks (2)")).toBeInTheDocument();

		failRefetch = true;
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await waitFor(() => {
			const metaCalls = fetchMock.mock.calls.filter(
				([input]) => new URL(String(input), "http://test").pathname === "/api/",
			).length;
			const formCalls = fetchMock.mock.calls.filter(
				([input]) =>
					new URL(String(input), "http://test").pathname ===
					"/api/players/form",
			).length;
			const teamCalls = fetchMock.mock.calls.filter(
				([input]) =>
					new URL(String(input), "http://test").pathname ===
					"/api/fpl-team/123",
			).length;
			expect(metaCalls).toBe(2);
			expect(formCalls).toBe(2);
			expect(teamCalls).toBe(2);
		});

		expect(screen.getByText("Mbeumo")).toBeInTheDocument();
		expect(screen.getByText("GW38 Picks (2)")).toBeInTheDocument();
		expect(screen.queryByText("Team Import Failed")).not.toBeInTheDocument();
		expect(
			screen.queryByText("Season Status Unavailable"),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText("Failed to load data. Try again in a moment."),
		).not.toBeInTheDocument();
	} finally {
		client.clear();
		focusManager.setFocused(undefined);
		vi.useRealTimers();
	}
});

test("defaults replacement mode to the exact selling price and allows overrides", async () => {
	vi.mocked(fetch).mockImplementation((input) => {
		if (String(input).includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						bank: 0.2,
						picks: importedTeam.picks.map((pick) =>
							pick.element === 2
								? { ...pick, purchase_price: 7.4, selling_price: 7.6 }
								: pick,
						),
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	const replace = await screen.findByRole("button", {
		name: "Find replacement for Saka",
	});
	expect(replace.closest("tr")).toHaveTextContent(
		"Purchase \u00a37.4m \u00b7 Sell \u00a37.6m",
	);
	fireEvent.click(replace);

	const banner = await screen.findByRole("status");
	const sellingPrice = within(banner).getByLabelText(/Selling Price/);
	expect(sellingPrice).toHaveDisplayValue("7.6");
	expect(banner).toHaveTextContent("up to \u00a37.8m");
	expect(banner).toHaveTextContent(
		"Purchase \u00a37.4m \u00b7 Sell \u00a37.6m + \u00a30.2m bank",
	);
	expect(banner).not.toHaveTextContent("est.");
	expect(new URLSearchParams(window.location.search).has("sell")).toBe(false);

	fireEvent.change(sellingPrice, { target: { value: "8.0" } });
	expect(banner).toHaveTextContent("up to \u00a38.2m");
	expect(new URLSearchParams(window.location.search).get("sell")).toBe("8");

	fireEvent.click(within(banner).getByRole("button", { name: "Reset" }));
	expect(sellingPrice).toHaveDisplayValue("7.6");
	expect(new URLSearchParams(window.location.search).has("sell")).toBe(false);
});

test("labels default replacement budget as an estimate and recalculates ceiling when editing selling price", async () => {
	// Scenario: bought at 7.5m, current market price 8.1m, 0.2m ITB.
	// Market-price estimate is 8.3m, while actual FPL selling price is 7.8m -> 8.0m ceiling.
	const risenTeam = {
		entry_id: 123,
		as_of_gw: 38,
		bank: 0.2,
		owned_elements: [1],
		picks: [
			{
				element: 1,
				web_name: "Mbeumo",
				position: "MID",
				team_name: "Man Utd",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
		],
	};
	const candidateRows = [
		{ ...formRows[0], element: 1, web_name: "Mbeumo", price: 8.1 },
		{
			...formRows[0],
			element: 10,
			web_name: "AffordableMid",
			team_name: "Newcastle",
			price: 8.0,
		},
		{
			...formRows[0],
			element: 11,
			web_name: "SlightlyOverMid",
			team_name: "Brighton",
			price: 8.1,
		},
		{
			...formRows[0],
			element: 12,
			web_name: "AtEstimateMid",
			team_name: "Fulham",
			price: 8.3,
		},
		{
			...formRows[0],
			element: 13,
			web_name: "AlwaysOverMid",
			team_name: "Chelsea",
			price: 8.4,
		},
	];
	const candidateContexts: CurrentPlayerContext[] = candidateRows.map(
		(row) => ({
			...currentPlayerContexts[0],
			element: row.element,
			web_name: row.web_name,
			position: row.position,
			team_name: row.team_name,
			price: row.price,
		}),
	);

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(risenTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(candidateContexts), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(candidateRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Mbeumo" }),
	);

	// Default banner labels 8.3m as an estimate and explains FPL's half-rise rule.
	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Finding replacements for Mbeumo up to \u00a38.3m (est.)",
	);
	expect(banner).toHaveTextContent(/half of any price rise/i);
	const sellingPriceInput = within(banner).getByLabelText(/Selling Price/);
	expect(sellingPriceInput).toHaveDisplayValue("8.1");
	expect(
		within(banner).queryByRole("button", { name: "Reset" }),
	).not.toBeInTheDocument();

	// Under the 8.3m estimate, 8.0m, 8.1m, and 8.3m candidates are shown, 8.4m is hidden.
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("AffordableMid")).toBeInTheDocument();
		expect(within(table).getByText("SlightlyOverMid")).toBeInTheDocument();
		expect(within(table).getByText("AtEstimateMid")).toBeInTheDocument();
		expect(within(table).queryByText("AlwaysOverMid")).not.toBeInTheDocument();
	});

	// Enter true selling price 7.8m -> 7.8m + 0.2m = 8.0m filters out 8.1m-8.3m candidates.
	fireEvent.change(sellingPriceInput, { target: { value: "7.8" } });
	expect(banner).toHaveTextContent(
		"Finding replacements for Mbeumo up to \u00a38.0m",
	);
	expect(banner).not.toHaveTextContent("(est.)");
	expect(new URLSearchParams(window.location.search).get("max_price")).toBe(
		"8",
	);
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("AffordableMid")).toBeInTheDocument();
		expect(
			within(table).queryByText("SlightlyOverMid"),
		).not.toBeInTheDocument();
		expect(within(table).queryByText("AtEstimateMid")).not.toBeInTheDocument();
	});

	// Manual Max Price override in Transfer Filters is preserved on a no-op blur of Selling Price.
	openMoreFilters();
	const maxPriceInput = screen.getByLabelText("Max Price");
	fireEvent.change(maxPriceInput, { target: { value: "8.2" } });
	expect(banner).toHaveTextContent(
		"Finding replacements for Mbeumo up to \u00a38.2m (Max Price filter override; budget \u00a38.0m)",
	);
	fireEvent.blur(sellingPriceInput);
	expect(new URLSearchParams(window.location.search).get("max_price")).toBe(
		"8.2",
	);
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("SlightlyOverMid"),
		).toBeInTheDocument();
	});

	// Clicking Reset restores 8.1m selling price and 8.3m estimated ceiling.
	fireEvent.click(within(banner).getByRole("button", { name: "Reset" }));
	expect(sellingPriceInput).toHaveDisplayValue("8.1");
	expect(banner).toHaveTextContent(
		"Finding replacements for Mbeumo up to \u00a38.3m (est.)",
	);
	expect(new URLSearchParams(window.location.search).get("max_price")).toBe(
		"8.3",
	);
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("AtEstimateMid"),
		).toBeInTheDocument();
	});
});

test("enforces FPL 3-player club limit during replacement search while freeing the outgoing player's club", async () => {
	// Squad owns 3 Arsenal players (Saka, Gabriel, Raya), 3 Liverpool players
	// (Salah, Van Dijk, plus MidSeasonRed whose pick club was OldClub but current
	// context club is Liverpool), and 1 Man Utd player (Mbeumo).
	const fullClubsTeam = {
		entry_id: 123,
		as_of_gw: 38,
		bank: 2.0,
		owned_elements: [1, 2, 20, 21, 30, 31, 32],
		picks: [
			{
				element: 1,
				web_name: "Mbeumo",
				position: "MID",
				team_name: "Man Utd",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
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
			{
				element: 20,
				web_name: "Gabriel",
				position: "DEF",
				team_name: "Arsenal",
				squad_position: 3,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 21,
				web_name: "Raya",
				position: "GK",
				team_name: "Arsenal",
				squad_position: 4,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 30,
				web_name: "Salah",
				position: "MID",
				team_name: "Liverpool",
				squad_position: 5,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 31,
				web_name: "VanDijk",
				position: "DEF",
				team_name: "Liverpool",
				squad_position: 6,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 32,
				web_name: "MidSeasonRed",
				position: "FWD",
				team_name: "OldClub",
				squad_position: 7,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
		],
	};

	const clubFormRows = [
		{ ...formRows[0], element: 1, web_name: "Mbeumo", price: 8.0 },
		{
			...formRows[1],
			element: 2,
			web_name: "Saka",
			team_name: "Arsenal",
			price: 10.0,
		},
		{
			...formRows[0],
			element: 40,
			web_name: "Odegaard",
			position: "MID",
			team_name: "Arsenal",
			price: 8.5,
		},
		{
			...formRows[0],
			element: 41,
			web_name: "Diaz",
			position: "MID",
			team_name: "Liverpool",
			price: 7.5,
		},
		{
			...formRows[0],
			element: 42,
			web_name: "Gordon",
			position: "MID",
			team_name: "Newcastle",
			price: 7.5,
		},
	];
	const clubCurrentContexts: CurrentPlayerContext[] = [
		...clubFormRows.map((row) => ({
			...currentPlayerContexts[0],
			element: row.element,
			web_name: row.web_name,
			position: row.position,
			team_name: row.team_name,
			price: row.price,
		})),
		{
			...currentPlayerContexts[0],
			element: 20,
			web_name: "Gabriel",
			position: "DEF",
			team_name: "Arsenal",
			price: 6.0,
		},
		{
			...currentPlayerContexts[0],
			element: 21,
			web_name: "Raya",
			position: "GK",
			team_name: "Arsenal",
			price: 5.5,
		},
		{
			...currentPlayerContexts[0],
			element: 30,
			web_name: "Salah",
			position: "MID",
			team_name: "Liverpool",
			price: 13.0,
		},
		{
			...currentPlayerContexts[0],
			element: 31,
			web_name: "VanDijk",
			position: "DEF",
			team_name: "Liverpool",
			price: 6.5,
		},
		{
			...currentPlayerContexts[0],
			element: 32,
			web_name: "MidSeasonRed",
			position: "FWD",
			team_name: "Liverpool",
			price: 7.0,
		},
	];

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(fullClubsTeam), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(clubCurrentContexts), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(clubFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	// Replacing Saka (Arsenal) drops Arsenal from 3 -> 2, so Odegaard is allowed
	// while Liverpool (still 3 via MidSeasonRed's current club) excludes Diaz.
	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);
	const sakaBanner = await screen.findByRole("status");
	expect(sakaBanner).toHaveTextContent("3-club limit: Liverpool excluded");
	expect(sakaBanner).not.toHaveTextContent("Arsenal excluded");
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("Odegaard")).toBeInTheDocument();
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
		expect(within(table).queryByText("Diaz")).not.toBeInTheDocument();
	});

	// Toggling "Show anyway" reveals Liverpool candidates; "Exclude" hides them again.
	fireEvent.click(
		within(sakaBanner).getByRole("button", { name: "Show anyway" }),
	);
	expect(sakaBanner).toHaveTextContent("3-club limit: Liverpool included");
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).getByText("Diaz"),
		).toBeInTheDocument();
	});
	fireEvent.click(within(sakaBanner).getByRole("button", { name: "Exclude" }));
	await waitFor(() => {
		expect(
			within(screen.getByRole("table")).queryByText("Diaz"),
		).not.toBeInTheDocument();
	});

	// Returning to Squad View and replacing Mbeumo (Man Utd) blocks both Arsenal and Liverpool.
	fireEvent.click(
		within(sakaBanner).getByRole("button", { name: "Back to Squad" }),
	);
	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Mbeumo" }),
	);
	const mbeumoBanner = await screen.findByRole("status");
	expect(mbeumoBanner).toHaveTextContent(
		"3-club limit: Arsenal, Liverpool excluded",
	);
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
		expect(within(table).queryByText("Odegaard")).not.toBeInTheDocument();
		expect(within(table).queryByText("Diaz")).not.toBeInTheDocument();
	});
});

test("filters replacement candidates by current market price instead of historical asOfGw price", async () => {
	const team = {
		entry_id: 123,
		as_of_gw: 38,
		bank: 0.0,
		owned_elements: [1],
		picks: [
			{
				element: 1,
				web_name: "Mbeumo",
				position: "MID",
				team_name: "Man Utd",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
		],
	};
	// Historical GW30 form rows: RisenMid was 7.5m, FallenMid was 9.0m,
	// AbsentFromCurrentMid was 7.9m (no current-context entry -> falls back to row price).
	const historicalFormRows = [
		{
			...formRows[0],
			element: 1,
			web_name: "Mbeumo",
			price: 7.5,
			as_of_gw: 30,
		},
		{
			...formRows[0],
			element: 50,
			web_name: "RisenMid",
			team_name: "Newcastle",
			price: 7.5,
			as_of_gw: 30,
		},
		{
			...formRows[0],
			element: 51,
			web_name: "FallenMid",
			team_name: "Brighton",
			price: 9.0,
			as_of_gw: 30,
		},
		{
			...formRows[0],
			element: 52,
			web_name: "AbsentFromCurrentMid",
			team_name: "Fulham",
			price: 7.9,
			as_of_gw: 30,
		},
	];
	// Current market prices: Mbeumo 8.0m (budget 8.0m), RisenMid now 8.5m (over),
	// FallenMid now 7.8m (under).
	const liveContexts: CurrentPlayerContext[] = [
		{
			...currentPlayerContexts[0],
			element: 1,
			web_name: "Mbeumo",
			position: "MID",
			team_name: "Man Utd",
			price: 8.0,
		},
		{
			...currentPlayerContexts[0],
			element: 50,
			web_name: "RisenMid",
			position: "MID",
			team_name: "Newcastle",
			price: 8.5,
		},
		{
			...currentPlayerContexts[0],
			element: 51,
			web_name: "FallenMid",
			position: "MID",
			team_name: "Brighton",
			price: 7.8,
		},
	];

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(team), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(liveContexts), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(historicalFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(
		null,
		"",
		"/?fpl_team=123&squad_view=1&as_of_gw=30",
	);
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Mbeumo" }),
	);

	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent(
		"Finding replacements for Mbeumo up to \u00a38.0m (est.)",
	);
	expect(banner).toHaveTextContent(
		"Budget and club filters use current prices and clubs; the Price column and metrics below are as of GW 30.",
	);

	// RisenMid (7.5m in GW30, 8.5m now) is excluded; FallenMid (9.0m in GW30, 7.8m now)
	// and AbsentFromCurrentMid (7.9m fallback) are included, and FallenMid shows
	// both its historical GW30 price and its current price ("Now £7.8m").
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("FallenMid")).toBeInTheDocument();
		expect(within(table).getByText("Now \u00a37.8m")).toBeInTheDocument();
		expect(within(table).getByText("AbsentFromCurrentMid")).toBeInTheDocument();
		expect(within(table).queryByText("RisenMid")).not.toBeInTheDocument();
	});

	// Dismissing replacement mode restores point-in-time filtering on historical GW30 prices.
	fireEvent.click(within(banner).getByRole("button", { name: "Dismiss" }));
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("RisenMid")).toBeInTheDocument();
		expect(within(table).queryByText("FallenMid")).not.toBeInTheDocument();
		expect(within(table).queryByText("Now \u00a37.8m")).not.toBeInTheDocument();
	});
});

test("preserves replacement banner, club limit, and live price filter across DefCon tabs and clears on non-player tabs", async () => {
	const team = {
		entry_id: 123,
		as_of_gw: 38,
		bank: 1.0,
		owned_elements: [1, 30, 31, 32],
		picks: [
			{
				element: 1,
				web_name: "Mbeumo",
				position: "MID",
				team_name: "Man Utd",
				squad_position: 1,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 30,
				web_name: "Salah",
				position: "MID",
				team_name: "Liverpool",
				squad_position: 2,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 31,
				web_name: "VanDijk",
				position: "DEF",
				team_name: "Liverpool",
				squad_position: 3,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
			{
				element: 32,
				web_name: "Trent",
				position: "DEF",
				team_name: "Liverpool",
				squad_position: 4,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
		],
	};

	const tabFormRows = [
		{ ...formRows[0], element: 1, web_name: "Mbeumo", price: 8.0 },
		{
			...formRows[0],
			element: 40,
			web_name: "Diaz",
			team_name: "Liverpool",
			price: 7.5,
		},
		{
			...formRows[0],
			element: 41,
			web_name: "Gordon",
			team_name: "Newcastle",
			price: 7.5,
		},
	];
	const tabDefconRows = [
		{
			...defconRows[0],
			element: 1,
			web_name: "Mbeumo",
			position: "MID",
			price: 8.0,
		},
		{
			...defconRows[0],
			element: 40,
			web_name: "Diaz",
			position: "MID",
			team_name: "Liverpool",
			price: 7.5,
			window_defcon_hit_rate: 0.6,
		},
		{
			...defconRows[0],
			element: 41,
			web_name: "Gordon",
			position: "MID",
			team_name: "Newcastle",
			price: 7.5,
			window_defcon_hit_rate: 0.5,
		},
	];
	const tabDefconProbRows = [
		{
			...probRows[0],
			element: 1,
			web_name: "Mbeumo",
			position: "MID",
			price: 8.0,
		},
		{
			...probRows[0],
			element: 40,
			web_name: "Diaz",
			position: "MID",
			team_name: "Liverpool",
			price: 7.5,
			games: 10,
		},
		{
			...probRows[0],
			element: 41,
			web_name: "Gordon",
			position: "MID",
			team_name: "Newcastle",
			price: 7.5,
			games: 10,
		},
	];
	const tabContexts: CurrentPlayerContext[] = [
		{
			...currentPlayerContexts[0],
			element: 1,
			web_name: "Mbeumo",
			position: "MID",
			team_name: "Man Utd",
			price: 8.0,
		},
		{
			...currentPlayerContexts[0],
			element: 30,
			web_name: "Salah",
			position: "MID",
			team_name: "Liverpool",
			price: 12.5,
		},
		{
			...currentPlayerContexts[0],
			element: 31,
			web_name: "VanDijk",
			position: "DEF",
			team_name: "Liverpool",
			price: 6.0,
		},
		{
			...currentPlayerContexts[0],
			element: 32,
			web_name: "Trent",
			position: "DEF",
			team_name: "Liverpool",
			price: 7.0,
		},
		{
			...currentPlayerContexts[0],
			element: 40,
			web_name: "Diaz",
			position: "MID",
			team_name: "Liverpool",
			price: 7.5,
		},
		{
			...currentPlayerContexts[0],
			element: 41,
			web_name: "Gordon",
			position: "MID",
			team_name: "Newcastle",
			price: 7.5,
		},
	];

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.includes("/fpl-team/123")) {
			return Promise.resolve(
				new Response(JSON.stringify(team), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(tabContexts), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(tabFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/defcon-probability")) {
			return Promise.resolve(
				new Response(JSON.stringify(tabDefconProbRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/defcon")) {
			return Promise.resolve(
				new Response(JSON.stringify(tabDefconRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Mbeumo" }),
	);
	await waitFor(() => {
		const table = screen.getByRole("table");
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
		expect(within(table).queryByText("Diaz")).not.toBeInTheDocument();
	});

	// Switching to DefCon Form preserves the banner and 3-club exclusion.
	fireEvent.click(screen.getByRole("tab", { name: "DefCon Form" }));
	await waitFor(() => {
		expect(screen.getByRole("status")).toHaveTextContent(
			"3-club limit: Liverpool excluded",
		);
		const table = screen.getByRole("table");
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
		expect(within(table).queryByText("Diaz")).not.toBeInTheDocument();
	});

	// Switching to DefCon Probability also preserves the banner and exclusion.
	fireEvent.click(screen.getByRole("tab", { name: "DefCon Probability" }));
	await waitFor(() => {
		expect(screen.getByRole("status")).toHaveTextContent(
			"3-club limit: Liverpool excluded",
		);
		const table = screen.getByRole("table");
		expect(within(table).getByText("Gordon")).toBeInTheDocument();
		expect(within(table).queryByText("Diaz")).not.toBeInTheDocument();
	});

	// Switching to a non-player tab (Club Form) clears replacement mode.
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	await waitFor(() => {
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});
});

test("plans a transfer from replacement mode into Transfer Planner with sell-price override and persistence", async () => {
	const activeMeta = {
		...meta,
		season: "2025-26",
		latest_gw: 24,
		next_gw: 25,
	};
	const gordon = {
		...broadFormRows[0],
		element: 4,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
		price: 7.5,
		next_fixture_gw: 25,
		expected_points: 6.2,
		expected_points_gw: 25,
	};
	const activeFormRows = [
		...broadFormRows.map((row) => ({
			...row,
			next_fixture_gw: 25,
			expected_points: 5.0,
			expected_points_gw: 25,
		})),
		gordon,
	];
	const activeCurrentContext: CurrentPlayerContext[] = activeFormRows.map(
		(row) => ({
			element: row.element,
			web_name: row.web_name,
			position: row.position,
			team_name: row.team_name,
			price: row.price,
			upcoming_fixtures: row.upcoming_fixtures,
			avg_fdr: row.avg_fdr,
			next_fixture_gw: 25,
			next_opponent_name: row.next_opponent_name,
			next_was_home: row.next_was_home,
			next_fdr: row.next_fdr,
			next_fixtures: [
				{
					gw: 25,
					opponent_name: row.next_opponent_name ?? "Everton",
					opponent_short_name: "EVE",
					was_home: true,
					fdr: 2,
				},
			],
			scheduled_fixture_gws: [25],
			current_ownership: row.current_ownership,
			status: "a",
			chance_of_playing_next_round: null,
			news: null,
			yellow_cards: 0,
			penalties_order: null,
			corners_order: null,
			direct_freekicks_order: null,
		}),
	);
	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.endsWith("/api/")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeMeta), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/fpl-team/")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						as_of_gw: 24,
						bank: 1.5,
						free_transfers: 2,
						chips_remaining: [
							{
								name: "wildcard",
								label: "Wildcard",
								expires_gw: null,
								available_from_gw: null,
							},
						],
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeCurrentContext), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");

	render(withProviders(<App />));

	await waitFor(() => {
		expect(
			screen.getByRole("button", { name: "Find replacement for Saka" }),
		).toBeInTheDocument();
	});

	// Enter replacement mode for Saka and adjust selling price override to 9.7.
	fireEvent.click(
		screen.getByRole("button", { name: "Find replacement for Saka" }),
	);
	const sellPriceInput = await screen.findByLabelText(/Selling Price/i);
	fireEvent.change(sellPriceInput, { target: { value: "9.7" } });
	fireEvent.blur(sellPriceInput);

	const planButton = await screen.findByRole("button", {
		name: "Plan transfer: Saka to Gordon",
	});
	expect(planButton).toHaveAttribute(
		"title",
		"Draft Saka -> Gordon in Transfer Planner",
	);

	// Clicking Plan exits replacement mode, navigates to Squad View, pre-fills TransferPlanner,
	// and does not open the Player Detail modal for Gordon.
	fireEvent.click(planButton);

	const plannerSection = await screen.findByRole("region", {
		name: "Transfer Planner",
	});
	const planner = within(plannerSection);
	expect(
		screen.queryByRole("dialog", { name: "Gordon" }),
	).not.toBeInTheDocument();
	expect(screen.queryByRole("status")).not.toBeInTheDocument();

	await waitFor(() => {
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Saka - Arsenal - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Gordon - Newcastle - MID",
		);
		expect(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
		).toHaveValue(9.7);
	});

	// chipsRemaining is wired through to TransferPlanner.
	expect(
		planner.getByRole("button", { name: /Bench Boost \(Used\)/ }),
	).toBeInTheDocument();

	// Draft persists under fpl-transfer-plan:2025-26:123.
	const persisted = window.localStorage.getItem(
		"fpl-transfer-plan:2025-26:123",
	);
	expect(persisted).not.toBeNull();
	expect(JSON.parse(persisted as string)).toEqual({
		chip: "none",
		horizon: 1,
		drafts: [{ outElement: 2, inElement: 4, sellingPriceOverride: 9.7 }],
	});
});

test("hides replacement-mode Plan button post-season while keeping Compare visible", async () => {
	const postSeasonMeta = {
		...meta,
		season: "2025-26",
		latest_gw: 38,
		next_gw: null,
	};
	const gordon = {
		...broadFormRows[0],
		element: 4,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
		price: 7.5,
		upcoming_fixtures: 0,
		next_fixture_gw: null,
		next_fixtures: [],
	};
	const postSeasonFormRows = [
		...broadFormRows.map((row) => ({
			...row,
			upcoming_fixtures: 0,
			next_fixture_gw: null,
			next_fixtures: [],
		})),
		gordon,
	];
	const postSeasonCurrentContext: CurrentPlayerContext[] =
		postSeasonFormRows.map((row) => ({
			element: row.element,
			web_name: row.web_name,
			position: row.position,
			team_name: row.team_name,
			price: row.price,
			upcoming_fixtures: 0,
			avg_fdr: null,
			next_fixture_gw: null,
			next_opponent_name: null,
			next_was_home: null,
			next_fdr: null,
			next_fixtures: [],
			scheduled_fixture_gws: [],
			current_ownership: row.current_ownership,
			status: "a",
			chance_of_playing_next_round: null,
			news: null,
			yellow_cards: 0,
			penalties_order: null,
			corners_order: null,
			direct_freekicks_order: null,
		}));

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.endsWith("/api/")) {
			return Promise.resolve(
				new Response(JSON.stringify(postSeasonMeta), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/fpl-team/")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						as_of_gw: 38,
						bank: 1.5,
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(postSeasonFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(postSeasonCurrentContext), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);

	expect(
		await screen.findByRole("button", { name: "Compare Saka with Gordon" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Plan transfer: Saka to Gordon" }),
	).not.toBeInTheDocument();
});

test("hides replacement-mode Plan button for candidates missing from current-context while keeping Compare", async () => {
	const activeMeta = {
		...meta,
		season: "2025-26",
		latest_gw: 24,
		next_gw: 25,
	};
	const gordon = {
		...broadFormRows[0],
		element: 4,
		web_name: "Gordon",
		position: "MID",
		team_name: "Newcastle",
		price: 7.5,
		next_fixture_gw: 25,
	};
	const ghostMid = {
		...broadFormRows[0],
		element: 5,
		web_name: "GhostMid",
		position: "MID",
		team_name: "Fulham",
		price: 6.0,
		next_fixture_gw: 25,
	};
	const activeFormRows = [
		...broadFormRows.map((row) => ({ ...row, next_fixture_gw: 25 })),
		gordon,
		ghostMid,
	];
	// Omit GhostMid (element 5) from /players/current-context.
	const activeCurrentContext: CurrentPlayerContext[] = activeFormRows
		.filter((row) => row.element !== 5)
		.map((row) => ({
			element: row.element,
			web_name: row.web_name,
			position: row.position,
			team_name: row.team_name,
			price: row.price,
			upcoming_fixtures: row.upcoming_fixtures,
			avg_fdr: row.avg_fdr,
			next_fixture_gw: 25,
			next_opponent_name: row.next_opponent_name,
			next_was_home: row.next_was_home,
			next_fdr: row.next_fdr,
			next_fixtures: [
				{
					gw: 25,
					opponent_name: row.next_opponent_name ?? "Everton",
					opponent_short_name: "EVE",
					was_home: true,
					fdr: 2,
				},
			],
			scheduled_fixture_gws: [25],
			current_ownership: row.current_ownership,
			status: "a",
			chance_of_playing_next_round: null,
			news: null,
			yellow_cards: 0,
			penalties_order: null,
			corners_order: null,
			direct_freekicks_order: null,
		}));

	vi.mocked(fetch).mockImplementation((input) => {
		const url = String(input);
		if (url.endsWith("/api/")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeMeta), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/fpl-team/")) {
			return Promise.resolve(
				new Response(
					JSON.stringify({
						...importedTeam,
						as_of_gw: 24,
						bank: 1.5,
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}
		if (url.includes("/players/form")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeFormRows), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		if (url.includes("/players/current-context")) {
			return Promise.resolve(
				new Response(JSON.stringify(activeCurrentContext), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}
		return mockApiFetch(input);
	});

	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));

	fireEvent.click(
		await screen.findByRole("button", { name: "Find replacement for Saka" }),
	);

	// Gordon is in current-context, so both Compare and Plan render.
	expect(
		await screen.findByRole("button", {
			name: "Plan transfer: Saka to Gordon",
		}),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Compare Saka with Gordon" }),
	).toBeInTheDocument();

	// GhostMid is absent from current-context, so Compare renders but Plan does not.
	expect(
		screen.getByRole("button", { name: "Compare Saka with GhostMid" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Plan transfer: Saka to GhostMid" }),
	).not.toBeInTheDocument();
});

test("resets actual comparison toggles on Clear Active Filters, chip clear, and filter presets", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	const goalsToggle = screen.getByLabelText("Goals vs xG");
	const assistsToggle = screen.getByLabelText("Assists vs xA");
	expect(goalsToggle).not.toBeChecked();
	expect(assistsToggle).not.toBeChecked();
	expect(
		screen.queryByRole("button", { name: "Clear Active Filters" }),
	).not.toBeInTheDocument();

	// Enabling actual comparisons alone activates the filter chip and Clear Active Filters.
	fireEvent.click(goalsToggle);
	fireEvent.click(assistsToggle);
	expect(goalsToggle).toBeChecked();
	expect(assistsToggle).toBeChecked();
	expect(
		screen.getByRole("button", { name: /Goals vs xG, Assists vs xA/ }),
	).toBeInTheDocument();
	expect(new URLSearchParams(window.location.search).get("form_actuals")).toBe(
		"goals,assists",
	);

	fireEvent.click(screen.getByRole("button", { name: "Clear Active Filters" }));
	expect(goalsToggle).not.toBeChecked();
	expect(assistsToggle).not.toBeChecked();
	expect(
		screen.queryByRole("button", { name: "Clear Active Filters" }),
	).not.toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("form_actuals"),
	).toBeNull();

	// Clicking the active filter chip directly also resets actual comparisons.
	fireEvent.click(goalsToggle);
	expect(goalsToggle).toBeChecked();
	fireEvent.click(screen.getByRole("button", { name: /Goals vs xG/ }));
	expect(goalsToggle).not.toBeChecked();

	// Applying a filter preset also resets both actual comparison checkboxes.
	fireEvent.click(goalsToggle);
	fireEvent.click(assistsToggle);
	expect(goalsToggle).toBeChecked();
	expect(assistsToggle).toBeChecked();
	openMoreFilters();
	fireEvent.click(screen.getByRole("button", { name: "Value Attack" }));
	expect(goalsToggle).not.toBeChecked();
	expect(assistsToggle).not.toBeChecked();
	expect(
		new URLSearchParams(window.location.search).get("form_actuals"),
	).toBeNull();
});
