import type {
	CurrentPlayerContext,
	DefconPlayer,
	DefconProbabilityPlayer,
	ExpectedPointsBreakdown,
	FormPlayer,
	FplTeamPick,
	PlayerDetail,
	PlayerGameweek,
} from "../api";
import type { SquadInsightRow } from "../lib/squadInsights";

export const SQUAD_POSITIONS = [
	...Array(2).fill("GK"),
	...Array(5).fill("DEF"),
	...Array(5).fill("MID"),
	...Array(3).fill("FWD"),
] as readonly string[];

export function makeSquadPick(
	overrides: Partial<FplTeamPick> = {},
): FplTeamPick {
	const element = overrides.element ?? 1;
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: "Arsenal",
		squad_position: element,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: false,
		is_starting: true,
		...overrides,
	};
}

export function makeCurrentPlayerContext(
	overrides: Partial<CurrentPlayerContext> = {},
): CurrentPlayerContext {
	const element = overrides.element ?? 1;
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: "Arsenal",
		price: 7.5,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Everton",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [],
		current_ownership: 15,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		...overrides,
	};
}

export function makeFormPlayer(
	overrides: Partial<FormPlayer> = {},
): FormPlayer {
	const element = overrides.element ?? 1;
	return {
		element,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: "Arsenal",
		price: 7.5,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.3,
		window_xa90: 0.2,
		window_xgi90: 0.5,
		season_xg90: 0.3,
		season_xa90: 0.2,
		season_xgi90: 0.5,
		delta_xg90: 0,
		delta_xa90: 0,
		delta_xgi90: 0,
		window_goals: 1,
		window_assists: 0,
		season_goals: 5,
		season_assists: 2,
		window_goals90: 0.2,
		window_assists90: 0,
		season_goals90: 0.5,
		season_assists90: 0.2,
		window_goals_minus_xg: 0.4,
		season_goals_minus_xg: 1.2,
		window_assists_minus_xa: -0.3,
		season_assists_minus_xa: 0.6,
		window_goals_minus_xg90: 0.08,
		season_goals_minus_xg90: 0.12,
		window_assists_minus_xa90: -0.06,
		season_assists_minus_xa90: 0.06,
		est_xg90: 0.3,
		est_xa90: 0.2,
		est_xgi90: 0.5,
		projected_minutes: 85,
		projected_xgi: 0.45,
		window_xg90_per_million: 0.04,
		window_xa90_per_million: 0.03,
		window_xgi90_per_million: 0.07,
		season_points_per_million: 4,
		window_start_rate: 1.0,
		window_mins_per_appearance: 85,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Everton",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [],
		current_ownership: 15,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		as_of_gw: 10,
		...overrides,
	};
}

export function makeDefconPlayer(
	overrides: Partial<DefconPlayer> = {},
): DefconPlayer {
	const element = overrides.element ?? 1;
	return {
		element,
		web_name: `Player ${element}`,
		position: "DEF",
		team_name: "Arsenal",
		price: 5.5,
		window_games: 5,
		window_minutes: 450,
		window_defcon_hits: 3,
		window_defcon_games: 5,
		window_defcon_hit_rate: 0.6,
		window_defcon: 10.5,
		window_xgi90_per_million: 0.03,
		season_points_per_million: 12,
		window_start_rate: 1,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 3.0,
		next_fixture_gw: 11,
		next_opponent_name: "Chelsea",
		next_was_home: true,
		next_fdr: 3,
		next_fixtures: [],
		current_ownership: 15,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		as_of_gw: 10,
		...overrides,
	};
}

export function makeDefconProbabilityPlayer(
	overrides: Partial<DefconProbabilityPlayer> = {},
): DefconProbabilityPlayer {
	const element = overrides.element ?? 1;
	return {
		element,
		web_name: `Player ${element}`,
		position: "DEF",
		team_name: "Arsenal",
		price: 5.5,
		window_minutes: 450,
		window_defcon: 8,
		games: 10,
		hits: 5,
		raw_rate: 0.5,
		prob: 0.5,
		window_xgi90_per_million: null,
		season_points_per_million: null,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 2.8,
		next_fixture_gw: 11,
		next_opponent_name: "Everton",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [],
		current_ownership: 15,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		as_of_gw: 10,
		...overrides,
	};
}

export function makePlayerGameweek(
	overrides: Partial<PlayerGameweek> = {},
): PlayerGameweek {
	return {
		round: 1,
		kickoff_time: null,
		opponent_name: null,
		opponent_short_name: null,
		was_home: null,
		minutes: 90,
		total_points: 6,
		goals_scored: null,
		assists: null,
		bonus: null,
		price: 8.5,
		expected_goals: 0.3,
		expected_assists: 0.2,
		expected_goal_involvements: 0.5,
		defensive_contribution: 8,
		defcon_hit: false,
		rolling_xg90: 0.3,
		rolling_xa90: 0.2,
		rolling_xgi90: 0.5,
		rolling_defcon: 8,
		...overrides,
	};
}

export function makePlayerDetail(
	overrides: Partial<PlayerDetail> = {},
): PlayerDetail {
	const element = overrides.element ?? 1;
	return {
		element,
		code: element * 100,
		as_of_gw: 10,
		web_name: `Player ${element}`,
		position: "MID",
		team_name: "Arsenal",
		rolling_window: 5,
		selected_season: "2026-27",
		available_seasons: ["2026-27"],
		next_fixtures: [],
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		gameweeks: [],
		seasons: [],
		...overrides,
	};
}

export function makeExpectedPointsBreakdown(
	overrides: Partial<ExpectedPointsBreakdown> = {},
): ExpectedPointsBreakdown {
	return {
		appearance: 0,
		goals: 0,
		assists: 0,
		clean_sheet: 0,
		conceded: 0,
		defcon: 0,
		bonus: 0,
		saves: 0,
		...overrides,
	};
}

export interface PlannerRowOptions {
	element: number;
	webName?: string;
	position?: string;
	team?: string;
	price?: number | null;
	sell?: number | null;
	points?: number | null;
	points3gw?: number | null;
	points5gw?: number | null;
	xgi?: number | null;
	estXgi90?: number | null;
	projectedMinutes?: number;
	status?: string;
	chance?: number | null;
	scheduledGws?: number[];
	nextGw?: number;
}

export function makePlannerRow(options: PlannerRowOptions): SquadInsightRow {
	const {
		element,
		webName = `Player ${element}`,
		position = "MID",
		team = `Club ${element}`,
		price = 7.5,
		sell = null,
		points = 3.0,
		points3gw,
		points5gw,
		xgi = 0.3,
		estXgi90,
		projectedMinutes,
		status = "a",
		chance,
		scheduledGws,
		nextGw = 18,
	} = options;
	const identity = {
		element,
		web_name: webName,
		position,
		team_name: team,
	};
	return {
		pick: {
			...identity,
			squad_position: element,
			multiplier: 1,
			is_captain: false,
			is_vice_captain: false,
			is_starting: element <= 11,
			selling_price: sell,
		} as FplTeamPick,
		current: {
			...identity,
			price,
			status,
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			next_fixture_gw: nextGw,
			scheduled_fixture_gws: scheduledGws ?? [nextGw],
		} as CurrentPlayerContext,
		form: {
			...identity,
			price: price ?? 0,
			status,
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			projected_xgi: xgi,
			...(estXgi90 !== undefined ? { est_xgi90: estXgi90 } : {}),
			...(projectedMinutes !== undefined
				? { projected_minutes: projectedMinutes }
				: {}),
			expected_points: points,
			expected_points_gw: points === null ? null : nextGw,
			...(points3gw !== undefined ? { expected_points_3gw: points3gw } : {}),
			...(points5gw !== undefined ? { expected_points_5gw: points5gw } : {}),
		} as FormPlayer,
	};
}

export function mockLocalStorage(overrides?: Partial<Storage>): Storage {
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
		...overrides,
	};
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
	return localStorageMock;
}
