import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import type {
	CurrentPlayerContext,
	DefconProbabilityPlayer,
	FormPlayer,
	FplTeamPick,
} from "../api";
import dgwNullFdrContext from "../test/dgwNullFdrContext.json";
import { SquadInspection } from "./SquadInspection";

const picks: FplTeamPick[] = [
	{
		element: 1,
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
		element: 2,
		web_name: "Palmer",
		position: "MID",
		team_name: "Chelsea",
		squad_position: 2,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: true,
		is_starting: true,
	},
	{
		element: 3,
		web_name: "Gusto",
		position: "DEF",
		team_name: "Chelsea",
		squad_position: 12,
		multiplier: 0,
		is_captain: false,
		is_vice_captain: false,
		is_starting: false,
	},
];

function makePick(
	overrides: Partial<FplTeamPick> & { element: number },
): FplTeamPick {
	return {
		web_name: `Player ${overrides.element}`,
		position: "MID",
		team_name: "Arsenal",
		squad_position: overrides.element,
		multiplier: 1,
		is_captain: false,
		is_vice_captain: false,
		is_starting: true,
		...overrides,
	};
}

function makeCurrent(
	overrides: Partial<CurrentPlayerContext> & { element: number },
): CurrentPlayerContext {
	return {
		web_name: `Player ${overrides.element}`,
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

function makeForm(
	overrides: Partial<FormPlayer> & { element: number },
): FormPlayer {
	return {
		web_name: `Player ${overrides.element}`,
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

function makeDefcon(
	overrides: Partial<DefconProbabilityPlayer> & { element: number },
): DefconProbabilityPlayer {
	return {
		web_name: `Player ${overrides.element}`,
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

describe("SquadInspection", () => {
	test("renders accessible captain, vice-captain, and bench badges and interactive player buttons", () => {
		const onPlayerClick = vi.fn();
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={onPlayerClick}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("Captain")).toBeInTheDocument();
		expect(screen.getByText("Vice-captain")).toBeInTheDocument();
		expect(screen.getByText("Starting XI")).toBeInTheDocument();
		expect(screen.getByText("Bench")).toBeInTheDocument();
		expect(screen.getByText("B1")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Saka" }));
		expect(onPlayerClick).toHaveBeenCalledWith(1);

		const palmerRow = screen
			.getByRole("button", { name: "Palmer" })
			.closest("tr");
		fireEvent.keyDown(palmerRow as HTMLElement, { key: "Enter" });
		expect(onPlayerClick).toHaveBeenCalledWith(2);
	});

	test("renders a Retry button when squad loading fails", () => {
		const onRetry = vi.fn();
		render(
			<SquadInspection
				picks={[]}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={true}
				onRetry={onRetry}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	test("splits Starting XI by position then name and Bench by squad_position ascending", () => {
		const mixedPicks: FplTeamPick[] = [
			makePick({
				element: 10,
				web_name: "Watkins",
				position: "FWD",
				squad_position: 10,
				is_starting: true,
			}),
			makePick({
				element: 11,
				web_name: "Saka",
				position: "MID",
				squad_position: 7,
				is_starting: true,
			}),
			makePick({
				element: 12,
				web_name: "Gabriel",
				position: "DEF",
				squad_position: 3,
				is_starting: true,
			}),
			makePick({
				element: 13,
				web_name: "Raya",
				position: "GK",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 14,
				web_name: "Bruno",
				position: "MID",
				squad_position: 8,
				is_starting: true,
			}),
			makePick({
				element: 24,
				web_name: "Winks",
				position: "MID",
				squad_position: 15,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 21,
				web_name: "Fabianski",
				position: "GK",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 23,
				web_name: "Greaves",
				position: "DEF",
				squad_position: 14,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 22,
				web_name: "Rogers",
				position: "MID",
				squad_position: 13,
				multiplier: 0,
				is_starting: false,
			}),
		];

		render(
			<SquadInspection
				picks={mixedPicks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const startingBody = screen.getByRole("rowgroup", { name: "Starting XI" });
		const benchBody = screen.getByRole("rowgroup", { name: "Bench" });

		expect(
			within(startingBody).getByRole("rowheader", { name: /Starting XI/ }),
		).toHaveAttribute("scope", "rowgroup");
		expect(
			within(benchBody).getByRole("rowheader", { name: /Bench/ }),
		).toHaveAttribute("scope", "rowgroup");

		const startingNames = within(startingBody)
			.getAllByRole("row")
			.slice(1)
			.map((row) => within(row).getAllByRole("button")[0].textContent);
		expect(startingNames).toEqual([
			"Raya",
			"Gabriel",
			"Bruno",
			"Saka",
			"Watkins",
		]);

		const benchDataRows = within(benchBody).getAllByRole("row").slice(1);
		const benchOrder = benchDataRows.map((row) => ({
			badge: within(row).getByTitle(/^Bench order/).textContent,
			name: within(row).getAllByRole("button")[0].textContent,
		}));
		expect(benchOrder).toEqual([
			{ badge: "B1", name: "Fabianski" },
			{ badge: "B2", name: "Rogers" },
			{ badge: "B3", name: "Greaves" },
			{ badge: "B4", name: "Winks" },
		]);
	});

	test("preserves FPL auto-sub slot labels on a partial bench", () => {
		const partialBench: FplTeamPick[] = [
			makePick({
				element: 23,
				web_name: "Greaves",
				position: "DEF",
				squad_position: 14,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 22,
				web_name: "Rogers",
				position: "MID",
				squad_position: 13,
				multiplier: 0,
				is_starting: false,
			}),
		];

		render(
			<SquadInspection
				picks={partialBench}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const benchBody = screen.getByRole("rowgroup", { name: "Bench" });
		const benchDataRows = within(benchBody).getAllByRole("row").slice(1);
		expect(
			benchDataRows.map((row) => ({
				badge: within(row).getByTitle(/^Bench order/).textContent,
				name: within(row).getAllByRole("button")[0].textContent,
			})),
		).toEqual([
			{ badge: "B2", name: "Rogers" },
			{ badge: "B3", name: "Greaves" },
		]);
	});

	test("computes summary KPIs from Starting XI metrics, squad-wide flags, and null values", () => {
		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Palmer",
				position: "MID",
				squad_position: 2,
				is_starting: true,
			}),
			makePick({
				element: 3,
				web_name: "Raya",
				position: "GK",
				squad_position: 3,
				is_starting: true,
			}),
			makePick({
				element: 4,
				web_name: "BenchSub",
				position: "FWD",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
		];

		const formPlayers: FormPlayer[] = [
			// Saka: healthy starter, watch flag only via fixture FDR 4.
			makeForm({
				element: 1,
				web_name: "Saka",
				projected_xgi: 0.65,
				est_xgi90: 0.6,
				window_start_rate: 1.0,
				window_mins_per_appearance: 85,
			}),
			// Palmer: minutes risk + fixture risk -> counted once as Risk.
			makeForm({
				element: 2,
				web_name: "Palmer",
				projected_xgi: 0.35,
				est_xgi90: 0.5,
				window_start_rate: 0.4,
				window_mins_per_appearance: 50,
			}),
			// Raya: null projected_xgi to test partial coverage note.
			makeForm({
				element: 3,
				web_name: "Raya",
				position: "GK",
				projected_xgi: null,
				est_xgi90: null,
				window_start_rate: 1.0,
				window_mins_per_appearance: 90,
			}),
			// BenchSub: high xGI and FDR 5 must not affect Starting XI KPIs,
			// but its Low Threat watch flag counts towards Squad Flags.
			makeForm({
				element: 4,
				web_name: "BenchSub",
				position: "FWD",
				projected_xgi: 0.99,
				est_xgi90: 0.1,
				window_start_rate: 1.0,
				window_mins_per_appearance: 80,
			}),
		];

		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({ element: 1, web_name: "Saka", next_fdr: 4 }),
			makeCurrent({ element: 2, web_name: "Palmer", next_fdr: 4 }),
			makeCurrent({
				element: 3,
				web_name: "Raya",
				position: "GK",
				next_fdr: null,
			}),
			makeCurrent({
				element: 4,
				web_name: "BenchSub",
				position: "FWD",
				next_fdr: 5,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={formPlayers}
				currentPlayers={currentPlayers}
				defconPlayers={[makeDefcon({ element: 1, prob: 0.5 })]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		// Starting XI Projected xGI = 0.65 + 0.35 = 1.00 (2/3 starters with data).
		expect(screen.getByText("Starting XI Projected xGI")).toBeInTheDocument();
		expect(screen.getByText("1.00")).toBeInTheDocument();
		expect(screen.getAllByText("(2/3 with data)")).toHaveLength(2);

		// Squad Flags: Palmer (Risk + Watch -> 1 Risk), Saka (Watch), BenchSub (Watch).
		expect(screen.getByText("1 Risk")).toBeInTheDocument();
		expect(screen.getByText("2 Watch")).toBeInTheDocument();

		// Avg Next FDR (XI) = (4 + 4) / 2 = 4.0 (ignores null Raya and bench FDR 5).
		expect(screen.getByText("Avg Next FDR (XI)")).toBeInTheDocument();
		expect(screen.getByText("4.0")).toBeInTheDocument();
	});

	test("scales Starting XI projected xGI for doubles, blanks, and absences", () => {
		const fixture = (gw: number) => ({
			gw,
			opponent_name: "Everton",
			opponent_short_name: "EVE",
			was_home: true,
			fdr: 2,
		});
		const squad = [
			{ web_name: "Double", fixtures: [fixture(11), fixture(11)], status: "a" },
			{ web_name: "Single", fixtures: [fixture(11)], status: "a" },
			{ web_name: "Blank", fixtures: [fixture(12)], status: "a" },
			{ web_name: "Injured", fixtures: [fixture(11)], status: "i" },
		].map((player, index) => ({ ...player, element: index + 1 }));

		render(
			<SquadInspection
				picks={squad.map(({ element, web_name }) =>
					makePick({ element, web_name, is_starting: true }),
				)}
				formPlayers={squad.map(({ element, web_name }) =>
					makeForm({ element, web_name, projected_xgi: 0.4 }),
				)}
				currentPlayers={squad.map(({ element, web_name, fixtures, status }) =>
					makeCurrent({
						element,
						web_name,
						status,
						next_fixtures: fixtures,
						next_fixture_gw: fixtures[0].gw,
					}),
				)}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				nextGw={11}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		// 2 * 0.4 for the double, 0.4 for the single, and nothing else.
		const total = screen.getByText("Starting XI Projected xGI")
			.parentElement as HTMLElement;
		expect(within(total).getByText("1.20")).toBeInTheDocument();
		expect(within(total).queryByText(/with data/)).not.toBeInTheDocument();
	});

	test("totals expected points and ranks start or sit swaps by them", () => {
		const squad = [
			{ web_name: "Raya", position: "GK", xgi: 0, points: 4.2 },
			{ web_name: "Saka", position: "MID", xgi: 0.6, points: 5.1 },
			{ web_name: "Rice", position: "MID", xgi: 0.3, points: 3 },
			{ web_name: "Palmer", position: "MID", xgi: 0.2, points: 4 },
		].map((player, index) => ({ ...player, element: index + 1 }));
		const renderSquad = (expectedPointsGw: number) =>
			render(
				<SquadInspection
					picks={squad.map(({ element, web_name, position }) =>
						makePick({
							element,
							web_name,
							position,
							squad_position: element === 4 ? 13 : element,
							is_starting: element !== 4,
						}),
					)}
					formPlayers={squad.map(({ xgi, points, ...player }) =>
						makeForm({
							...player,
							projected_xgi: xgi,
							expected_points: points,
							expected_points_gw: expectedPointsGw,
						}),
					)}
					currentPlayers={squad.map(({ element, web_name, position }) =>
						makeCurrent({ element, web_name, position }),
					)}
					defconPlayers={[]}
					window={5}
					asOfGw={null}
					latestGw={10}
					nextGw={11}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);

		const { unmount } = renderSquad(11);
		const total = screen.getByText("Starting XI Projected Points")
			.parentElement as HTMLElement;
		expect(within(total).getByText("12.3")).toBeInTheDocument();
		const startSit = screen.getByRole("region", { name: "Start / Sit Watch" });
		expect(startSit).toHaveTextContent(
			"Bench vs Starting XI by Expected Points",
		);
		expect(startSit).toHaveTextContent(
			"Start Palmer (4.0 xPts) over Rice (3.0 xPts)",
		);
		const captaincy = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		expect(captaincy).toHaveTextContent(
			"Starting XI by Next-GW Expected Points",
		);
		expect(captaincy).toHaveTextContent("1. SakaEverton (H) (FDR 2)5.1 xPts");
		expect(captaincy).toHaveTextContent("2. RiceEverton (H) (FDR 2)3.0 xPts");
		unmount();

		// Points for another gameweek fall back to xGI, which finds no swap.
		renderSquad(12);
		expect(screen.getByText("Starting XI Projected xGI")).toBeInTheDocument();
		const fallbackStartSit = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		expect(fallbackStartSit).toHaveTextContent(
			"Bench vs Starting XI by Projected xGI",
		);
		expect(
			within(fallbackStartSit).queryByText(/xPts/),
		).not.toBeInTheDocument();
		const fallbackCaptaincy = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		expect(fallbackCaptaincy).toHaveTextContent(
			"Starting XI by Next-GW Projected xGI",
		);
		expect(fallbackCaptaincy).toHaveTextContent(
			"1. SakaEverton (H) (FDR 2)0.60 xGI",
		);
		expect(
			within(fallbackCaptaincy).queryByText(/xPts/),
		).not.toBeInTheDocument();
	});

	test("ranks Captaincy Shortlist by expected points including DGW upside, doubtful badges, and empty-state copy", () => {
		const dgwFixtures = [
			{
				gw: 11,
				opponent_name: "Everton",
				opponent_short_name: "EVE",
				was_home: true,
				fdr: 2,
			},
			{
				gw: 11,
				opponent_name: "Fulham",
				opponent_short_name: "FUL",
				was_home: false,
				fdr: 2,
			},
		];
		const { unmount } = render(
			<SquadInspection
				picks={[
					makePick({
						element: 1,
						web_name: "Saka",
						position: "MID",
						squad_position: 1,
						is_starting: true,
						is_captain: true,
						multiplier: 2,
					}),
					makePick({
						element: 2,
						web_name: "Salah",
						position: "MID",
						squad_position: 2,
						is_starting: true,
					}),
					makePick({
						element: 3,
						web_name: "Palmer",
						position: "MID",
						squad_position: 3,
						is_starting: true,
					}),
					makePick({
						element: 4,
						web_name: "InjuredStar",
						position: "FWD",
						squad_position: 4,
						is_starting: true,
					}),
				]}
				formPlayers={[
					makeForm({
						element: 1,
						web_name: "Saka",
						projected_xgi: 0.9,
						expected_points: 6.1,
						expected_points_gw: 11,
					}),
					makeForm({
						element: 2,
						web_name: "Salah",
						projected_xgi: 0.45,
						expected_points: 8.8,
						expected_points_gw: 11,
					}),
					makeForm({
						element: 3,
						web_name: "Palmer",
						projected_xgi: 0.4,
						expected_points: 5.2,
						expected_points_gw: 11,
						status: "d",
					}),
					makeForm({
						element: 4,
						web_name: "InjuredStar",
						position: "FWD",
						projected_xgi: 1.0,
						expected_points: 9.5,
						expected_points_gw: 11,
						status: "i",
					}),
				]}
				currentPlayers={[
					makeCurrent({ element: 1, web_name: "Saka" }),
					makeCurrent({
						element: 2,
						web_name: "Salah",
						next_fixtures: dgwFixtures,
					}),
					makeCurrent({ element: 3, web_name: "Palmer", status: "d" }),
					makeCurrent({
						element: 4,
						web_name: "InjuredStar",
						position: "FWD",
						status: "i",
					}),
				]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				nextGw={11}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const captaincy = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		const subtitle = within(captaincy).getByText(
			"Starting XI by Next-GW Expected Points",
		);
		expect(subtitle).toHaveAttribute("title");
		expect(subtitle.getAttribute("title")).toMatch(/double gameweeks/i);
		expect(subtitle.getAttribute("title")).toMatch(/clean sheets/i);
		expect(subtitle.getAttribute("title")).toMatch(/DefCon/i);

		const items = within(captaincy).getAllByRole("listitem");
		expect(items).toHaveLength(3);
		expect(items[0]).toHaveTextContent("1. Salah");
		expect(items[0]).toHaveTextContent("EVE (H) / FUL (A) (FDR 2)");
		expect(items[0]).toHaveTextContent("8.8 xPts");
		expect(items[1]).toHaveTextContent("2. Saka");
		expect(items[1]).toHaveTextContent("6.1 xPts");
		expect(items[2]).toHaveTextContent("3. Palmer");
		expect(items[2]).toHaveTextContent("Doubtful");
		expect(items[2]).toHaveTextContent("5.2 xPts");
		expect(
			within(captaincy).queryByText(/InjuredStar/),
		).not.toBeInTheDocument();
		unmount();

		// Empty state reflects expected points when no eligible outfield starter has positive xPts.
		render(
			<SquadInspection
				picks={[
					makePick({
						element: 1,
						web_name: "Raya",
						position: "GK",
						squad_position: 1,
						is_starting: true,
					}),
					makePick({
						element: 2,
						web_name: "BlankMid",
						position: "MID",
						squad_position: 2,
						is_starting: true,
					}),
				]}
				formPlayers={[
					makeForm({
						element: 1,
						web_name: "Raya",
						position: "GK",
						expected_points: 4.2,
						expected_points_gw: 11,
					}),
					makeForm({
						element: 2,
						web_name: "BlankMid",
						position: "MID",
						expected_points: 0,
						expected_points_gw: 11,
					}),
				]}
				currentPlayers={[
					makeCurrent({ element: 1, web_name: "Raya", position: "GK" }),
					makeCurrent({
						element: 2,
						web_name: "BlankMid",
						position: "MID",
						next_fixture_gw: 12,
						next_fixtures: [
							{
								gw: 12,
								opponent_name: "Chelsea",
								opponent_short_name: "CHE",
								was_home: true,
								fdr: 3,
							},
						],
					}),
				]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				nextGw={11}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);
		const emptyCaptaincy = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		expect(emptyCaptaincy).toHaveTextContent(
			"No eligible Starting XI captaincy candidates with expected points.",
		);
	});

	test("counts a double gameweek match that has no FDR yet", () => {
		// test_api.py checks that /players/current-context returns this payload.
		// Man City double, but next_fixtures lists only the match with an FDR.
		const projections = [
			{ element: 1, web_name: "Haaland", projected_xgi: 0.5 },
			{ element: 2, web_name: "Palmer", projected_xgi: 0.7 },
			{ element: 3, web_name: "Saka", projected_xgi: 0.6 },
			{ element: 4, web_name: "Foden", projected_xgi: 0.4 },
		];
		render(
			<SquadInspection
				picks={projections.map(({ element, web_name }) =>
					makePick({
						element,
						web_name,
						position: element === 1 ? "FWD" : "MID",
						is_starting: element !== 4,
					}),
				)}
				formPlayers={projections.map((player) => makeForm(player))}
				currentPlayers={dgwNullFdrContext}
				defconPlayers={[]}
				window={5}
				asOfGw={5}
				latestGw={5}
				nextGw={6}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		// Haaland doubles to 1.00, while Palmer and Saka play once.
		const total = screen.getByText("Starting XI Projected xGI")
			.parentElement as HTMLElement;
		expect(within(total).getByText("2.30")).toBeInTheDocument();

		const captains = within(
			screen.getByRole("region", { name: "Captaincy Shortlist" }),
		).getAllByRole("listitem");
		expect(captains[0]).toHaveTextContent("1. Haaland");
		expect(captains[0]).toHaveTextContent("1.00 xGI");
		expect(captains[1]).toHaveTextContent("2. Palmer");
		expect(captains[1]).toHaveTextContent("0.70 xGI");

		// Foden doubles to 0.80, which beats Saka's single 0.60.
		const startSit = screen.getByRole("region", { name: "Start / Sit Watch" });
		expect(
			within(startSit).getByRole("button", { name: "Inspect Foden" }),
		).toBeInTheDocument();
		expect(
			within(startSit).getByRole("button", { name: "Inspect Saka" }),
		).toBeInTheDocument();
	});

	test("flags Low Threat only for midfielders and forwards", () => {
		const squad = ["GK", "DEF", "MID", "FWD"].map((position, index) => ({
			element: index + 1,
			web_name: `Low${position}`,
			position,
		}));
		render(
			<SquadInspection
				picks={[
					...squad.map((player) => makePick({ ...player, is_starting: true })),
					makePick({ element: 5, web_name: "NoForm", position: "DEF" }),
				]}
				formPlayers={squad.map((player) =>
					makeForm({ ...player, est_xgi90: 0.05 }),
				)}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const rowFor = (name: string) =>
			within(screen.getByRole("button", { name }).closest("tr") as HTMLElement);
		for (const name of ["LowMID", "LowFWD"]) {
			expect(rowFor(name).getByText("Low Threat")).toBeInTheDocument();
		}
		for (const name of ["LowGK", "LowDEF"]) {
			expect(rowFor(name).queryByText("Low Threat")).not.toBeInTheDocument();
		}
		expect(rowFor("NoForm").getByText("No Form Data")).toBeInTheDocument();
	});

	test("handles all-null summary metrics cleanly without NaN", () => {
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("0 Risk")).toBeInTheDocument();
		expect(screen.getByText("0 Watch")).toBeInTheDocument();
		expect(screen.getAllByText("(0/2 with data)")).toHaveLength(2);
	});

	test("computes maxPrice from price plus Bank (ITB) and invokes onFindReplacement without opening PlayerPanel", () => {
		const onPlayerClick = vi.fn();
		const onFindReplacement = vi.fn();
		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Gusto",
				position: "DEF",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 3,
				web_name: "Unpriced",
				position: "MNG",
				squad_position: 13,
				multiplier: 0,
				is_starting: false,
			}),
		];
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				price: 7.4,
			}),
			makeCurrent({
				element: 2,
				web_name: "Gusto",
				position: "DEF",
				price: 5.0,
			}),
			makeCurrent({
				element: 3,
				web_name: "Unpriced",
				position: "MNG",
				price: null,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={onPlayerClick}
				onFindReplacement={onFindReplacement}
			/>,
		);

		const bankInput = screen.getByLabelText(/Bank/);
		expect(bankInput).toHaveValue(0);

		// 7.4 + 0.2 tests floating-point rounding to 1 decimal place (7.6).
		fireEvent.change(bankInput, { target: { value: "0.2" } });
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Saka" }),
		);
		expect(onFindReplacement).toHaveBeenCalledWith({
			element: 1,
			webName: "Saka",
			position: "MID",
			teamName: "Arsenal",
			marketPrice: 7.4,
			sellingPrice: 7.4,
			bank: 0.2,
			maxPrice: 7.6,
		});
		expect(onPlayerClick).not.toHaveBeenCalled();

		// Valid positive bank formats cleanly to one decimal place on blur.
		fireEvent.change(bankInput, { target: { value: "2" } });
		fireEvent.blur(bankInput);
		expect(bankInput).toHaveDisplayValue("2.0");

		fireEvent.change(bankInput, { target: { value: "1.5" } });
		fireEvent.blur(bankInput);
		expect(bankInput).toHaveDisplayValue("1.5");
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Gusto" }),
		);
		expect(onFindReplacement).toHaveBeenCalledWith({
			element: 2,
			webName: "Gusto",
			position: "DEF",
			teamName: "Arsenal",
			marketPrice: 5,
			sellingPrice: 5,
			bank: 1.5,
			maxPrice: 6.5,
		});

		// Negative bank clamps to 0 both when computing maxPrice and on blur.
		fireEvent.change(bankInput, { target: { value: "-1" } });
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Gusto" }),
		);
		expect(onFindReplacement).toHaveBeenLastCalledWith({
			element: 2,
			webName: "Gusto",
			position: "DEF",
			teamName: "Arsenal",
			marketPrice: 5,
			sellingPrice: 5,
			bank: 0,
			maxPrice: 5,
		});
		fireEvent.blur(bankInput);
		expect(bankInput).toHaveDisplayValue("0.0");

		// Bank above 100 clamps to 100 both when computing maxPrice and on blur.
		fireEvent.change(bankInput, { target: { value: "150" } });
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Gusto" }),
		);
		expect(onFindReplacement).toHaveBeenLastCalledWith({
			element: 2,
			webName: "Gusto",
			position: "DEF",
			teamName: "Arsenal",
			marketPrice: 5,
			sellingPrice: 5,
			bank: 100,
			maxPrice: 105,
		});
		fireEvent.blur(bankInput);
		expect(bankInput).toHaveDisplayValue("100.0");

		// Empty bank treats ITB as 0 and resets to 0.0 on blur.
		fireEvent.change(bankInput, { target: { value: "" } });
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Gusto" }),
		);
		expect(onFindReplacement).toHaveBeenLastCalledWith({
			element: 2,
			webName: "Gusto",
			position: "DEF",
			teamName: "Arsenal",
			marketPrice: 5,
			sellingPrice: 5,
			bank: 0,
			maxPrice: 5,
		});
		fireEvent.blur(bankInput);
		expect(bankInput).toHaveDisplayValue("0.0");

		// Null price omits maxPrice, marketPrice, and sellingPrice instead of passing NaN.
		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Unpriced" }),
		);
		const lastCall = onFindReplacement.mock.calls.at(-1)?.[0];
		expect(lastCall).toEqual({
			element: 3,
			webName: "Unpriced",
			position: "MNG",
			teamName: "Arsenal",
			bank: 0,
		});
		expect("maxPrice" in lastCall).toBe(false);
		expect("marketPrice" in lastCall).toBe(false);
		expect("sellingPrice" in lastCall).toBe(false);
		expect(onPlayerClick).not.toHaveBeenCalled();
	});

	test("renders 5-GW fixture strips without mislabeling already-played opening rounds as BGW", () => {
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				price: 10.0,
				upcoming_fixtures: 2,
				avg_fdr: 2.5,
				next_fixture_gw: 11,
				next_opponent_name: "Bournemouth",
				next_was_home: true,
				next_fdr: 2,
				next_fixtures: [
					{
						gw: 11,
						opponent_name: "Bournemouth",
						opponent_short_name: "BOU",
						was_home: true,
						fdr: 2,
					},
					// GW12 is a genuine mid-window blank gameweek.
					{
						gw: 13,
						opponent_name: "Chelsea",
						opponent_short_name: "CHE",
						was_home: false,
						fdr: 3,
					},
				],
				current_ownership: 30,
			}),
			makeCurrent({
				element: 2,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				price: 10.5,
				upcoming_fixtures: 4,
				avg_fdr: 3.0,
				next_fixture_gw: 12,
				next_opponent_name: "Arsenal",
				next_was_home: true,
				next_fdr: 4,
				// Already played GW11 in a live mid-GW snapshot: next fixtures cover GW12-15.
				next_fixtures: [
					{
						gw: 12,
						opponent_name: "Arsenal",
						opponent_short_name: "ARS",
						was_home: true,
						fdr: 4,
					},
					{
						gw: 13,
						opponent_name: "Fulham",
						opponent_short_name: "FUL",
						was_home: false,
						fdr: 2,
					},
					{
						gw: 14,
						opponent_name: "Everton",
						opponent_short_name: "EVE",
						was_home: true,
						fdr: 2,
					},
					{
						gw: 15,
						opponent_name: "Liverpool",
						opponent_short_name: "LIV",
						was_home: false,
						fdr: 4,
					},
				],
				current_ownership: 42,
			}),
		];

		render(
			<SquadInspection
				picks={picks.slice(0, 2)}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(
			screen.getByRole("columnheader", { name: "Fixtures" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("columnheader", { name: "FDR" }),
		).toBeInTheDocument();

		const sakaRow = within(
			screen.getByRole("button", { name: "Saka" }).closest("tr") as HTMLElement,
		);
		expect(sakaRow.getByText("BOU (H)")).toHaveAttribute(
			"title",
			"GW11: Bournemouth (H) - FDR 2",
		);
		expect(sakaRow.getAllByText("BGW")[0]).toHaveAttribute(
			"title",
			"GW12: Blank gameweek",
		);
		expect(sakaRow.getAllByRole("cell")[5]).toHaveTextContent("2");

		// Palmer already played GW11, so he gets GW12-15 with neither a GW11 nor GW16 BGW.
		const palmerRow = within(
			screen
				.getByRole("button", { name: "Palmer" })
				.closest("tr") as HTMLElement,
		);
		expect(palmerRow.queryByText("BGW")).not.toBeInTheDocument();
		expect(palmerRow.getAllByRole("listitem")).toHaveLength(4);
		expect(palmerRow.getByText("ARS (H)")).toHaveAttribute(
			"title",
			"GW12: Arsenal (H) - FDR 4",
		);
		expect(palmerRow.getAllByRole("cell")[5]).toHaveTextContent("4");
	});

	test("renders injured, doubtful, and card-risk squad flags with news tooltips", () => {
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				price: 10.0,
				upcoming_fixtures: 5,
				avg_fdr: 2.8,
				next_fixture_gw: 11,
				next_opponent_name: "Chelsea",
				next_was_home: true,
				next_fdr: 3,
				current_ownership: 35,
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Hamstring injury - Expected back next month",
				yellow_cards: 1,
				penalties_order: 1,
				corners_order: 2,
				direct_freekicks_order: null,
			}),
			makeCurrent({
				element: 2,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				price: 10.5,
				upcoming_fixtures: 5,
				avg_fdr: 2.6,
				next_fixture_gw: 11,
				next_opponent_name: "Arsenal",
				next_was_home: false,
				next_fdr: 3,
				current_ownership: 45,
				status: "d",
				chance_of_playing_next_round: 75,
				news: "Late fitness test",
				yellow_cards: 4,
				penalties_order: 1,
				corners_order: null,
				direct_freekicks_order: null,
			}),
			makeCurrent({
				element: 3,
				web_name: "Gusto",
				position: "DEF",
				team_name: "Chelsea",
				price: 5.0,
				upcoming_fixtures: 5,
				avg_fdr: 2.6,
				next_fixture_gw: 11,
				next_opponent_name: "Arsenal",
				next_was_home: false,
				next_fdr: 3,
				current_ownership: 10,
				status: "s",
				chance_of_playing_next_round: 0,
				news: "Red card suspension",
				yellow_cards: 9,
				penalties_order: null,
				corners_order: null,
				direct_freekicks_order: null,
			}),
		];

		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const sakaRow = screen
			.getByRole("button", { name: "Saka" })
			.closest("tr") as HTMLElement;
		expect(within(sakaRow).getByText("Injured")).toHaveAttribute(
			"title",
			"Injured - 0% chance: Hamstring injury - Expected back next month",
		);
		expect(within(sakaRow).getByText("Inj")).toBeInTheDocument();
		expect(within(sakaRow).getByText("P")).toBeInTheDocument();

		const palmerRow = screen
			.getByRole("button", { name: "Palmer" })
			.closest("tr") as HTMLElement;
		expect(within(palmerRow).getByText("Doubtful")).toHaveAttribute(
			"title",
			"Doubtful - 75% chance: Late fitness test",
		);
		expect(within(palmerRow).getByText("Card Risk")).toHaveAttribute(
			"title",
			"4 yellow cards - 1 away from suspension (through club match 19)",
		);

		const gustoRow = screen
			.getByRole("button", { name: "Gusto" })
			.closest("tr") as HTMLElement;
		expect(within(gustoRow).getByText("Suspended")).toHaveAttribute(
			"title",
			"Suspended - 0% chance: Red card suspension",
		);
		expect(within(gustoRow).getByText("Card Risk")).toHaveAttribute(
			"title",
			"9 yellow cards - 1 away from suspension (through club match 32)",
		);
	});

	test("clears Card Risk once a club passes the 19-match yellow-card cutoff", () => {
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				status: "a",
				yellow_cards: 4,
				club_matches_played: 19,
			}),
			makeCurrent({
				element: 2,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				status: "a",
				yellow_cards: 4,
				club_matches_played: 18,
			}),
		];

		render(
			<SquadInspection
				picks={picks.slice(0, 2)}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={19}
				latestGw={19}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const sakaRow = screen
			.getByRole("button", { name: "Saka" })
			.closest("tr") as HTMLElement;
		expect(within(sakaRow).queryByText("Card Risk")).not.toBeInTheDocument();
		expect(within(sakaRow).queryByText("4 YC")).not.toBeInTheDocument();

		const palmerRow = screen
			.getByRole("button", { name: "Palmer" })
			.closest("tr") as HTMLElement;
		expect(within(palmerRow).getByText("Card Risk")).toBeInTheDocument();
		expect(within(palmerRow).getByText("4 YC")).toBeInTheDocument();
	});

	test("suppresses Good Hold for flagged starters with strong form and flags bench players", () => {
		const squadPicks: FplTeamPick[] = [
			...picks,
			{
				element: 4,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				squad_position: 3,
				multiplier: 1,
				is_captain: false,
				is_vice_captain: false,
				is_starting: true,
			},
		];
		const strongForm = (
			element: number,
			web_name: string,
			position: string,
			team_name: string,
		): FormPlayer =>
			makeForm({
				element,
				web_name,
				position,
				team_name,
				price: 10.0,
				window_xg90: 0.5,
				window_xa90: 0.2,
				window_xgi90: 0.7,
				season_xg90: 0.5,
				season_xa90: 0.2,
				season_xgi90: 0.7,
				est_xg90: 0.5,
				est_xa90: 0.2,
				est_xgi90: 0.7,
				projected_minutes: 90,
				projected_xgi: 0.7,
				window_xg90_per_million: 0.05,
				window_xa90_per_million: 0.02,
				window_xgi90_per_million: 0.07,
				season_points_per_million: 12,
				window_start_rate: 1.0,
				window_mins_per_appearance: 90,
				avg_fdr: 2.5,
				current_ownership: 35,
			});
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				price: 10.0,
				avg_fdr: 2.5,
				current_ownership: 35,
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Thigh injury",
				yellow_cards: 0,
				penalties_order: 1,
			}),
			makeCurrent({
				element: 2,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				price: 10.5,
				avg_fdr: 2.5,
				current_ownership: 40,
				status: "a",
				yellow_cards: 4,
				penalties_order: 1,
			}),
			makeCurrent({
				element: 3,
				web_name: "Gusto",
				position: "DEF",
				team_name: "Chelsea",
				price: 5.0,
				avg_fdr: 2.5,
				current_ownership: 10,
				status: "n",
				chance_of_playing_next_round: 0,
				news: "Ineligible against parent club",
				yellow_cards: 4,
			}),
			makeCurrent({
				element: 4,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				price: 15.0,
				avg_fdr: 2.5,
				current_ownership: 70,
				status: "a",
				yellow_cards: 1,
				penalties_order: 1,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[
					strongForm(1, "Saka", "MID", "Arsenal"),
					strongForm(2, "Palmer", "MID", "Chelsea"),
					strongForm(3, "Gusto", "DEF", "Chelsea"),
					strongForm(4, "Haaland", "FWD", "Man City"),
				]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const sakaRow = screen
			.getByRole("button", { name: "Saka" })
			.closest("tr") as HTMLElement;
		expect(within(sakaRow).getByText("Injured")).toBeInTheDocument();
		expect(within(sakaRow).queryByText("Good Hold")).not.toBeInTheDocument();

		const palmerRow = screen
			.getByRole("button", { name: "Palmer" })
			.closest("tr") as HTMLElement;
		expect(within(palmerRow).getByText("Card Risk")).toBeInTheDocument();
		expect(within(palmerRow).queryByText("Good Hold")).not.toBeInTheDocument();

		const gustoRow = screen
			.getByRole("button", { name: "Gusto" })
			.closest("tr") as HTMLElement;
		expect(within(gustoRow).getByText("B1")).toBeInTheDocument();
		expect(within(gustoRow).getByText("Unavailable")).toHaveAttribute(
			"title",
			"Unavailable - 0% chance: Ineligible against parent club",
		);
		expect(within(gustoRow).getByText("Card Risk")).toBeInTheDocument();
		expect(within(gustoRow).queryByText("Good Hold")).not.toBeInTheDocument();

		const haalandRow = screen
			.getByRole("button", { name: "Haaland" })
			.closest("tr") as HTMLElement;
		expect(within(haalandRow).getByText("Good Hold")).toBeInTheDocument();
	});

	test("renders Captaincy Shortlist and Start / Sit Watch with click-through to onPlayerClick", () => {
		const onPlayerClick = vi.fn();
		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Raya",
				position: "GK",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				squad_position: 2,
				is_starting: true,
			}),
			makePick({
				element: 3,
				web_name: "Saliba",
				position: "DEF",
				squad_position: 3,
				is_starting: true,
			}),
			makePick({
				element: 4,
				web_name: "Timber",
				position: "DEF",
				squad_position: 4,
				is_starting: true,
			}),
			makePick({
				element: 5,
				web_name: "Saka",
				position: "MID",
				squad_position: 5,
				is_starting: true,
				is_captain: true,
				multiplier: 2,
			}),
			makePick({
				element: 6,
				web_name: "Salah",
				position: "MID",
				squad_position: 6,
				is_starting: true,
			}),
			makePick({
				element: 7,
				web_name: "Minteh",
				position: "MID",
				squad_position: 7,
				is_starting: true,
			}),
			makePick({
				element: 8,
				web_name: "Haaland",
				position: "FWD",
				squad_position: 8,
				is_starting: true,
			}),
			makePick({
				element: 12,
				web_name: "Kelleher",
				position: "GK",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
			makePick({
				element: 13,
				web_name: "Palmer",
				position: "MID",
				squad_position: 13,
				multiplier: 0,
				is_starting: false,
			}),
		];

		const gw11Fixture = {
			gw: 11,
			opponent_name: "Everton",
			opponent_short_name: "EVE",
			was_home: true,
			fdr: 2,
		};

		const currentPlayers: CurrentPlayerContext[] = [
			// Raya blanks in GW11 (next match GW12).
			makeCurrent({
				element: 1,
				web_name: "Raya",
				position: "GK",
				next_fixture_gw: 12,
				next_fixtures: [
					{
						gw: 12,
						opponent_name: "Chelsea",
						opponent_short_name: "CHE",
						was_home: false,
						fdr: 4,
					},
				],
			}),
			makeCurrent({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				next_fixtures: [gw11Fixture],
			}),
			makeCurrent({
				element: 3,
				web_name: "Saliba",
				position: "DEF",
				next_fixtures: [gw11Fixture],
			}),
			makeCurrent({
				element: 4,
				web_name: "Timber",
				position: "DEF",
				next_fixtures: [gw11Fixture],
			}),
			makeCurrent({
				element: 5,
				web_name: "Saka",
				position: "MID",
				next_fdr: 2,
				next_fixtures: [
					{
						gw: 11,
						opponent_name: "Bournemouth",
						opponent_short_name: "BOU",
						was_home: true,
						fdr: 2,
					},
				],
			}),
			makeCurrent({
				element: 6,
				web_name: "Salah",
				position: "MID",
				status: "d",
				next_fdr: 3,
				next_fixtures: [
					{
						gw: 11,
						opponent_name: "Arsenal",
						opponent_short_name: "ARS",
						was_home: false,
						fdr: 4,
					},
					{
						gw: 11,
						opponent_name: "Wolves",
						opponent_short_name: "WOL",
						was_home: true,
						fdr: 2,
					},
				],
			}),
			makeCurrent({
				element: 7,
				web_name: "Minteh",
				position: "MID",
				next_fixtures: [gw11Fixture],
			}),
			makeCurrent({
				element: 8,
				web_name: "Haaland",
				position: "FWD",
				next_fdr: 2,
				next_fixtures: [
					{
						gw: 11,
						opponent_name: "Southampton",
						opponent_short_name: "SOU",
						was_home: true,
						fdr: 2,
					},
				],
			}),
			makeCurrent({
				element: 12,
				web_name: "Kelleher",
				position: "GK",
				next_fixtures: [gw11Fixture],
			}),
			makeCurrent({
				element: 13,
				web_name: "Palmer",
				position: "MID",
				next_fixtures: [gw11Fixture],
			}),
		];

		const formPlayers: FormPlayer[] = [
			makeForm({
				element: 1,
				web_name: "Raya",
				position: "GK",
				projected_xgi: null,
			}),
			makeForm({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				projected_xgi: 0.25,
			}),
			makeForm({
				element: 3,
				web_name: "Saliba",
				position: "DEF",
				projected_xgi: 0.15,
			}),
			makeForm({
				element: 4,
				web_name: "Timber",
				position: "DEF",
				projected_xgi: 0.18,
			}),
			makeForm({
				element: 5,
				web_name: "Saka",
				position: "MID",
				projected_xgi: 0.72,
			}),
			makeForm({
				element: 6,
				web_name: "Salah",
				position: "MID",
				projected_xgi: 0.85,
				status: "d",
			}),
			makeForm({
				element: 7,
				web_name: "Minteh",
				position: "MID",
				projected_xgi: 0.31,
			}),
			makeForm({
				element: 8,
				web_name: "Haaland",
				position: "FWD",
				projected_xgi: 0.91,
			}),
			makeForm({
				element: 12,
				web_name: "Kelleher",
				position: "GK",
				projected_xgi: 0,
			}),
			makeForm({
				element: 13,
				web_name: "Palmer",
				position: "MID",
				projected_xgi: 0.62,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={formPlayers}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={onPlayerClick}
				onFindReplacement={() => {}}
			/>,
		);

		const captaincyPanel = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		const captainItems = within(captaincyPanel).getAllByRole("listitem");
		expect(captainItems).toHaveLength(3);
		// Salah's double turns 0.85 xGI per match into 1.70 for the gameweek.
		expect(captainItems[0]).toHaveTextContent("1. Salah");
		expect(captainItems[0]).toHaveTextContent("Doubtful");
		expect(captainItems[0]).toHaveTextContent("ARS (A) / WOL (H) (FDR 3)");
		expect(captainItems[0]).toHaveTextContent("1.70 xGI");
		expect(captainItems[1]).toHaveTextContent("2. Haaland");
		expect(captainItems[1]).toHaveTextContent("SOU (H) (FDR 2)");
		expect(captainItems[1]).toHaveTextContent("0.91 xGI");
		expect(captainItems[2]).toHaveTextContent("3. Saka");
		expect(
			within(captainItems[2]).getByText("Current captain"),
		).toBeInTheDocument();

		fireEvent.click(
			within(captaincyPanel).getByRole("button", { name: "2. Haaland" }),
		);
		expect(onPlayerClick).toHaveBeenCalledWith(8);

		const startSitPanel = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		const cueItems = within(startSitPanel).getAllByRole("listitem");
		expect(cueItems).toHaveLength(2);
		expect(cueItems[0]).toHaveTextContent(
			"Cover for Raya (BGW): start Kelleher",
		);
		expect(cueItems[1]).toHaveTextContent(
			"Start Palmer (0.62 xGI) over Minteh (0.31 xGI)",
		);

		fireEvent.click(
			within(startSitPanel).getByRole("button", { name: "Inspect Palmer" }),
		);
		expect(onPlayerClick).toHaveBeenCalledWith(13);

		fireEvent.click(
			within(startSitPanel).getByRole("button", { name: "Inspect Minteh" }),
		);
		expect(onPlayerClick).toHaveBeenCalledWith(7);
	});

	test("renders aligned Starting XI message when no Start / Sit cues are triggered", () => {
		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Rogers",
				position: "MID",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[
					makeForm({ element: 1, web_name: "Saka", projected_xgi: 0.65 }),
					makeForm({ element: 2, web_name: "Rogers", projected_xgi: 0.4 }),
				]}
				currentPlayers={[
					makeCurrent({ element: 1, web_name: "Saka" }),
					makeCurrent({ element: 2, web_name: "Rogers" }),
				]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		const startSitPanel = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		expect(
			within(startSitPanel).getByText(
				"Starting XI aligns with current projections and availability.",
			),
		).toBeInTheDocument();
	});

	test("renders outfield injury cover with projected xGI and neutral empty captaincy state", () => {
		const onPlayerClick = vi.fn();
		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Rogers",
				position: "MID",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[
					makeForm({
						element: 1,
						web_name: "Saka",
						projected_xgi: 0.72,
						status: "i",
					}),
					makeForm({
						element: 2,
						web_name: "Rogers",
						projected_xgi: 0.44,
						status: "a",
					}),
				]}
				currentPlayers={[
					makeCurrent({ element: 1, web_name: "Saka", status: "i" }),
					makeCurrent({ element: 2, web_name: "Rogers", status: "a" }),
				]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={onPlayerClick}
				onFindReplacement={() => {}}
			/>,
		);

		const captaincyPanel = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		expect(
			within(captaincyPanel).getByText(
				"No eligible Starting XI captaincy candidates with projected xGI.",
			),
		).toBeInTheDocument();

		const startSitPanel = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		expect(startSitPanel).toHaveTextContent(
			"Cover for Saka (Injured): start Rogers (0.44 xGI)",
		);

		fireEvent.click(
			within(startSitPanel).getByRole("button", { name: "Inspect Saka" }),
		);
		fireEvent.click(
			within(startSitPanel).getByRole("button", { name: "Inspect Rogers" }),
		);
		expect(onPlayerClick).toHaveBeenNthCalledWith(1, 1);
		expect(onPlayerClick).toHaveBeenNthCalledWith(2, 2);
	});

	test("auto-prefills importedBank, preserves in-progress typing, and resets overrides cleanly", () => {
		const onFindReplacement = vi.fn();
		const onBankOverrideChange = vi.fn();
		const squadPicks = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
		];
		const currentPlayers = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				price: 10.0,
			}),
		];

		const view = render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={1.5}
				bankOverride={null}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={onFindReplacement}
			/>,
		);

		const bankInput = screen.getByLabelText(/Bank/);
		expect(bankInput).toHaveDisplayValue("1.5");
		expect(
			screen.queryByRole("button", { name: "Reset" }),
		).not.toBeInTheDocument();

		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Saka" }),
		);
		expect(onFindReplacement).toHaveBeenLastCalledWith({
			element: 1,
			webName: "Saka",
			position: "MID",
			teamName: "Arsenal",
			marketPrice: 10,
			sellingPrice: 10,
			bank: 1.5,
			maxPrice: 11.5,
		});

		// Typing "2" reports 2 without immediately rewriting the draft to "2.0".
		fireEvent.change(bankInput, { target: { value: "2" } });
		expect(onBankOverrideChange).toHaveBeenLastCalledWith(2);
		view.rerender(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={1.5}
				bankOverride={2}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={onFindReplacement}
			/>,
		);
		expect(bankInput).toHaveDisplayValue("2");

		// Reset button appears when bankOverride differs from importedBank.
		const resetButton = screen.getByRole("button", { name: "Reset" });
		fireEvent.click(resetButton);
		expect(onBankOverrideChange).toHaveBeenLastCalledWith(null);
		expect(bankInput).toHaveDisplayValue("1.5");

		// Clearing to empty and blurring restores importedBank and clears override.
		fireEvent.change(bankInput, { target: { value: "" } });
		fireEvent.blur(bankInput);
		expect(onBankOverrideChange).toHaveBeenLastCalledWith(null);
		expect(bankInput).toHaveDisplayValue("1.5");

		// External update (e.g. URL restore or new team import) syncs the draft.
		view.rerender(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={0.8}
				bankOverride={null}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={onFindReplacement}
			/>,
		);
		expect(bankInput).toHaveDisplayValue("0.8");
	});

	test("does not create spurious overrides on blur or when re-typing importedBank", () => {
		const onBankOverrideChange = vi.fn();
		const squadPicks = [
			makePick({
				element: 1,
				web_name: "Saka",
				position: "MID",
				squad_position: 1,
				is_starting: true,
			}),
		];
		const currentPlayers = [
			makeCurrent({
				element: 1,
				web_name: "Saka",
				position: "MID",
				price: 10.0,
			}),
		];

		// Blurring before importedBank arrives does not lock in bank=0.
		const view = render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={null}
				bankOverride={null}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);
		const bankInput = screen.getByLabelText(/Bank/);
		fireEvent.focus(bankInput);
		fireEvent.blur(bankInput);
		expect(onBankOverrideChange).not.toHaveBeenCalled();

		// Incoming importedBank still prefills, and focusing/blurring stays clean.
		view.rerender(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={1.5}
				bankOverride={null}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);
		expect(bankInput).toHaveDisplayValue("1.5");
		fireEvent.focus(bankInput);
		fireEvent.blur(bankInput);
		expect(onBankOverrideChange).not.toHaveBeenCalled();

		// Overriding to 0 is allowed; re-typing 1.5 clears the override to null.
		fireEvent.change(bankInput, { target: { value: "0" } });
		expect(onBankOverrideChange).toHaveBeenLastCalledWith(0);
		view.rerender(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={1.5}
				bankOverride={0}
				onBankOverrideChange={onBankOverrideChange}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);
		fireEvent.change(bankInput, { target: { value: "1.5" } });
		expect(onBankOverrideChange).toHaveBeenLastCalledWith(null);
	});

	test("anchors mid-GW5 squad recommendations, strips, and FDR to actionable nextGw 6", () => {
		const gw6To10 = (opponent: string, shortName: string, fdr: number) =>
			[6, 7, 8, 9, 10].map((gw) => ({
				gw,
				opponent_name: opponent,
				opponent_short_name: shortName,
				was_home: gw % 2 === 0,
				fdr,
			}));

		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Raya",
				position: "GK",
				team_name: "Arsenal",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				team_name: "Arsenal",
				squad_position: 2,
				is_starting: true,
			}),
			makePick({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				team_name: "Man City",
				squad_position: 3,
				is_starting: true,
			}),
			makePick({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				team_name: "Chelsea",
				squad_position: 4,
				is_starting: true,
			}),
			makePick({
				element: 5,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				squad_position: 5,
				is_captain: true,
				multiplier: 2,
				is_starting: true,
			}),
			makePick({
				element: 6,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				squad_position: 6,
				is_starting: true,
			}),
			makePick({
				element: 7,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				squad_position: 7,
				is_starting: true,
			}),
			makePick({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				team_name: "Aston Villa",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
		];

		// Saka and Palmer played GW5 (next_fixture_gw = 6); Haaland, Gvardiol,
		// and Rogers still have unplayed GW5 (FDR 5) while their actionable
		// planning window covers GW6..GW10.
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Raya",
				position: "GK",
				team_name: "Arsenal",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Bournemouth",
				next_fdr: 2,
				next_fixtures: gw6To10("Bournemouth", "BOU", 2),
			}),
			makeCurrent({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				team_name: "Arsenal",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Bournemouth",
				next_fdr: 2,
				next_fixtures: gw6To10("Bournemouth", "BOU", 2),
			}),
			makeCurrent({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				team_name: "Man City",
				avg_fdr: 2.0,
				next_fixture_gw: 5,
				next_opponent_name: "Liverpool",
				next_was_home: false,
				next_fdr: 5,
				next_fixtures: gw6To10("Everton", "EVE", 2),
			}),
			makeCurrent({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				team_name: "Chelsea",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Fulham",
				next_fdr: 2,
				next_fixtures: gw6To10("Fulham", "FUL", 2),
			}),
			makeCurrent({
				element: 5,
				web_name: "Saka",
				position: "MID",
				team_name: "Arsenal",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Bournemouth",
				next_fdr: 2,
				next_fixtures: gw6To10("Bournemouth", "BOU", 2),
			}),
			makeCurrent({
				element: 6,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Fulham",
				next_fdr: 2,
				next_fixtures: gw6To10("Fulham", "FUL", 2),
			}),
			makeCurrent({
				element: 7,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				avg_fdr: 2.0,
				next_fixture_gw: 5,
				next_opponent_name: "Liverpool",
				next_was_home: false,
				next_fdr: 5,
				next_fixtures: gw6To10("Everton", "EVE", 2),
			}),
			makeCurrent({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				team_name: "Aston Villa",
				avg_fdr: 2.0,
				next_fixture_gw: 5,
				next_opponent_name: "Arsenal",
				next_was_home: false,
				next_fdr: 4,
				next_fixtures: gw6To10("Wolves", "WOL", 2),
			}),
		];

		const formPlayers: FormPlayer[] = [
			makeForm({
				element: 1,
				web_name: "Raya",
				position: "GK",
				projected_xgi: null,
			}),
			makeForm({
				element: 2,
				web_name: "Gabriel",
				position: "DEF",
				projected_xgi: 0.35,
			}),
			makeForm({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				projected_xgi: 0.35,
			}),
			makeForm({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				projected_xgi: 0.35,
			}),
			makeForm({
				element: 5,
				web_name: "Saka",
				position: "MID",
				projected_xgi: 0.78,
			}),
			makeForm({
				element: 6,
				web_name: "Palmer",
				position: "MID",
				projected_xgi: 0.72,
			}),
			makeForm({
				element: 7,
				web_name: "Haaland",
				position: "FWD",
				projected_xgi: 0.91,
			}),
			makeForm({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				projected_xgi: 0.3,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={formPlayers}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={4}
				latestGw={4}
				nextGw={6}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		// Captaincy Shortlist keeps Saka and Palmer eligible alongside Haaland
		// and summarises GW6 (EVE (H) FDR 2) rather than locked GW5.
		const captaincyPanel = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		const captainItems = within(captaincyPanel).getAllByRole("listitem");
		expect(captainItems).toHaveLength(3);
		expect(captainItems[0]).toHaveTextContent("1. Haaland");
		expect(captainItems[0]).toHaveTextContent("EVE (H) (FDR 2)");
		expect(captainItems[1]).toHaveTextContent("2. Saka");
		expect(captainItems[2]).toHaveTextContent("3. Palmer");

		// Zero false BGW benching recommendations.
		const startSitPanel = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		expect(
			within(startSitPanel).getByText(
				"Starting XI aligns with current projections and availability.",
			),
		).toBeInTheDocument();

		// Haaland's row shows GW6..GW10 strip, GW6 FDR 2, and Good Hold.
		const haalandRow = within(
			screen
				.getByRole("button", { name: "Haaland" })
				.closest("tr") as HTMLElement,
		);
		expect(haalandRow.getAllByRole("listitem")).toHaveLength(5);
		expect(haalandRow.getAllByRole("cell")[5]).toHaveTextContent("2");
		expect(haalandRow.getByText("Good Hold")).toBeInTheDocument();
		expect(haalandRow.queryByText("Fixture Risk")).not.toBeInTheDocument();

		// Saka's row also shows full GW6..GW10 strip with no BGW pills.
		const sakaRow = within(
			screen.getByRole("button", { name: "Saka" }).closest("tr") as HTMLElement,
		);
		expect(sakaRow.getAllByRole("listitem")).toHaveLength(5);
		expect(sakaRow.queryByText("BGW")).not.toBeInTheDocument();

		// Avg Next FDR (XI) reflects GW6 FDR (2.0), not locked GW5 FDR 5.
		expect(screen.getByText("Avg Next FDR (XI)")).toBeInTheDocument();
		expect(screen.getByText("2.0")).toBeInTheDocument();
	});

	test("distinguishes incomplete GW6 fixture metadata from genuine GW6 blanks", () => {
		const gw7To10 = (opponent: string, shortName: string, fdr: number) =>
			[7, 8, 9, 10].map((gw) => ({
				gw,
				opponent_name: opponent,
				opponent_short_name: shortName,
				was_home: gw % 2 === 0,
				fdr,
			}));
		const gw6To10 = (opponent: string, shortName: string, fdr: number) =>
			[6, 7, 8, 9, 10].map((gw) => ({
				gw,
				opponent_name: opponent,
				opponent_short_name: shortName,
				was_home: gw % 2 === 0,
				fdr,
			}));

		const squadPicks: FplTeamPick[] = [
			makePick({
				element: 1,
				web_name: "Raya",
				position: "GK",
				team_name: "Arsenal",
				squad_position: 1,
				is_starting: true,
			}),
			makePick({
				element: 2,
				web_name: "Lewis-Skelly",
				position: "DEF",
				team_name: "Arsenal",
				squad_position: 2,
				is_starting: true,
			}),
			makePick({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				team_name: "Man City",
				squad_position: 3,
				is_starting: true,
			}),
			makePick({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				team_name: "Chelsea",
				squad_position: 4,
				is_starting: true,
			}),
			makePick({
				element: 5,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				squad_position: 5,
				is_captain: true,
				multiplier: 2,
				is_starting: true,
			}),
			makePick({
				element: 6,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				squad_position: 6,
				is_starting: true,
			}),
			makePick({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				team_name: "Aston Villa",
				squad_position: 12,
				multiplier: 0,
				is_starting: false,
			}),
		];

		// Lewis-Skelly has an unplayed GW5 match and consecutive GW6 and GW7
		// matches with null FDR (scheduled_fixture_gws = [6..10],
		// next_fixtures = [8..10]). Raya has all five matches missing FDR.
		// Palmer genuinely blanks in GW6 despite strong form.
		const gw8To10 = (opponent: string, shortName: string, fdr: number) =>
			[8, 9, 10].map((gw) => ({
				gw,
				opponent_name: opponent,
				opponent_short_name: shortName,
				was_home: gw % 2 === 0,
				fdr,
			}));
		const currentPlayers: CurrentPlayerContext[] = [
			makeCurrent({
				element: 1,
				web_name: "Raya",
				position: "GK",
				team_name: "Arsenal",
				avg_fdr: null,
				next_fixture_gw: 6,
				next_opponent_name: "Leeds",
				next_fdr: null,
				scheduled_fixture_gws: [6, 7, 8, 9, 10],
				next_fixtures: [],
			}),
			makeCurrent({
				element: 2,
				web_name: "Lewis-Skelly",
				position: "DEF",
				team_name: "Arsenal",
				avg_fdr: 2.0,
				next_fixture_gw: 5,
				next_opponent_name: "LockedGW5Opp",
				next_was_home: true,
				next_fdr: 5,
				scheduled_fixture_gws: [6, 7, 8, 9, 10],
				next_fixtures: gw8To10("Fulham", "FUL", 2),
			}),
			makeCurrent({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				team_name: "Man City",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Everton",
				next_fdr: 2,
				next_fixtures: gw6To10("Everton", "EVE", 2),
			}),
			makeCurrent({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				team_name: "Chelsea",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Wolves",
				next_fdr: 2,
				next_fixtures: gw6To10("Wolves", "WOL", 2),
			}),
			makeCurrent({
				element: 5,
				web_name: "Palmer",
				position: "MID",
				team_name: "Chelsea",
				avg_fdr: 2.0,
				next_fixture_gw: 7,
				next_opponent_name: "Fulham",
				next_fdr: 2,
				next_fixtures: gw7To10("Fulham", "FUL", 2),
			}),
			makeCurrent({
				element: 6,
				web_name: "Haaland",
				position: "FWD",
				team_name: "Man City",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Everton",
				next_fdr: 2,
				next_fixtures: gw6To10("Everton", "EVE", 2),
			}),
			makeCurrent({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				team_name: "Aston Villa",
				avg_fdr: 2.0,
				next_fixture_gw: 6,
				next_opponent_name: "Wolves",
				next_fdr: 2,
				next_fixtures: gw6To10("Wolves", "WOL", 2),
			}),
		];

		const formPlayers: FormPlayer[] = [
			makeForm({
				element: 1,
				web_name: "Raya",
				position: "GK",
				projected_xgi: null,
			}),
			makeForm({
				element: 2,
				web_name: "Lewis-Skelly",
				position: "DEF",
				projected_xgi: 0.75,
			}),
			makeForm({
				element: 3,
				web_name: "Gvardiol",
				position: "DEF",
				projected_xgi: 0.35,
			}),
			makeForm({
				element: 4,
				web_name: "Colwill",
				position: "DEF",
				projected_xgi: 0.35,
			}),
			makeForm({
				element: 5,
				web_name: "Palmer",
				position: "MID",
				projected_xgi: 0.88,
			}),
			makeForm({
				element: 6,
				web_name: "Haaland",
				position: "FWD",
				projected_xgi: 0.91,
			}),
			makeForm({
				element: 12,
				web_name: "Rogers",
				position: "MID",
				projected_xgi: 0.4,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={formPlayers}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={4}
				latestGw={4}
				nextGw={6}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		// Lewis-Skelly stays captaincy-eligible with a neutral TBD pill.
		const captaincyPanel = screen.getByRole("region", {
			name: "Captaincy Shortlist",
		});
		expect(
			within(captaincyPanel).getByText(/Lewis-Skelly/),
		).toBeInTheDocument();
		expect(
			within(captaincyPanel).queryByText(/Palmer/),
		).not.toBeInTheDocument();

		const lewisRow = within(
			screen
				.getByRole("button", { name: "Lewis-Skelly" })
				.closest("tr") as HTMLElement,
		);
		// Consecutive GW6 and GW7 missing FDR render two TBD pills, zero BGW.
		expect(lewisRow.getAllByText("TBD")).toHaveLength(2);
		expect(lewisRow.queryByText("BGW")).not.toBeInTheDocument();

		// All five GW6..10 missing FDR render five TBD pills, zero BGW.
		const rayaRow = within(
			screen.getByRole("button", { name: "Raya" }).closest("tr") as HTMLElement,
		);
		expect(rayaRow.getAllByText("TBD")).toHaveLength(5);
		expect(rayaRow.queryByText("BGW")).not.toBeInTheDocument();

		// Palmer blanks in GW6: leading BGW pill, "-" FDR, BGW cover cue,
		// and no Good Hold badge.
		const palmerRow = within(
			screen
				.getByRole("button", { name: "Palmer" })
				.closest("tr") as HTMLElement,
		);
		expect(palmerRow.getByText("BGW")).toBeInTheDocument();
		expect(palmerRow.getAllByRole("cell")[5]).toHaveTextContent("-");
		expect(palmerRow.queryByText("Good Hold")).not.toBeInTheDocument();

		const startSitPanel = screen.getByRole("region", {
			name: "Start / Sit Watch",
		});
		expect(within(startSitPanel).getByRole("listitem")).toHaveTextContent(
			/Cover for Palmer \(BGW\)/,
		);
		expect(
			within(startSitPanel).queryByText(/Lewis-Skelly/),
		).not.toBeInTheDocument();

		// Avg Next FDR (XI) averages the three starters with valid GW6 FDR.
		expect(screen.getByText("Avg Next FDR (XI)")).toBeInTheDocument();
		expect(screen.getByText("2.0")).toBeInTheDocument();
	});

	describe("reconciles separately cached metadata and fixtures", () => {
		// Saka and Haaland start, while Rogers projects higher from the bench.
		const squad = [
			{ element: 1, web_name: "Saka", projected_xgi: 0.5 },
			{ element: 2, web_name: "Haaland", projected_xgi: 0.7 },
			{ element: 12, web_name: "Rogers", projected_xgi: 0.9 },
		];

		function contextsFor(gws: number[], fdr: number) {
			return squad.map(({ element, web_name }) =>
				makeCurrent({
					element,
					web_name,
					upcoming_fixtures: gws.length,
					avg_fdr: gws.length > 0 ? fdr : null,
					next_fixture_gw: gws[0] ?? null,
					next_opponent_name: gws.length > 0 ? "Everton" : null,
					next_was_home: gws.length > 0 ? true : null,
					next_fdr: gws.length > 0 ? fdr : null,
					scheduled_fixture_gws: gws,
					next_fixtures: gws.map((gw) => ({
						gw,
						opponent_name: "Everton",
						opponent_short_name: "EVE",
						was_home: true,
						fdr,
					})),
				}),
			);
		}

		function renderSquad(
			currentPlayers: CurrentPlayerContext[],
			nextGw: number | null | undefined,
		) {
			render(
				<SquadInspection
					picks={squad.map(({ element, web_name }) =>
						makePick({ element, web_name, is_starting: element < 12 }),
					)}
					formPlayers={squad.map((player) => makeForm(player))}
					currentPlayers={currentPlayers}
					defconPlayers={[]}
					window={5}
					asOfGw={null}
					latestGw={16}
					nextGw={nextGw}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
			return {
				captaincy: screen.getByRole("region", { name: "Captaincy Shortlist" }),
				startSit: screen.getByRole("region", { name: "Start / Sit Watch" }),
			};
		}

		test("advances past stale GW17 metadata when fixtures already start at GW18", () => {
			const { captaincy } = renderSquad(
				contextsFor([18, 19, 20, 21, 22], 2),
				17,
			);

			const captains = within(captaincy).getAllByRole("listitem");
			expect(captains).toHaveLength(2);
			expect(captains[0]).toHaveTextContent("1. Haaland");
			expect(captains[0]).toHaveTextContent("EVE (H) (FDR 2)");
			expect(captains[1]).toHaveTextContent("2. Saka");
			expect(screen.queryByText(/BGW/)).not.toBeInTheDocument();
			expect(
				screen.getAllByRole("list", {
					name: "Upcoming fixtures GW18 to GW22",
				}),
			).toHaveLength(3);
			expect(screen.getByText("1.20")).toBeInTheDocument();
			expect(screen.getByText("2.0")).toBeInTheDocument();
		});

		test("keeps fresh GW18 metadata ahead of fixtures cached from GW17", () => {
			const { captaincy } = renderSquad(
				contextsFor([17, 18, 19, 20, 21], 2),
				18,
			);

			expect(within(captaincy).getAllByRole("listitem")).toHaveLength(2);
			expect(screen.queryByText(/BGW/)).not.toBeInTheDocument();
			expect(
				screen.getAllByRole("list", {
					name: "Upcoming fixtures GW18 to GW21",
				}),
			).toHaveLength(3);
		});

		test.each([
			["finished metadata is ahead of cached GW38 fixtures", [38], null],
			["GW38 metadata is behind finished fixtures", [], 38],
			["metadata and fixtures are both finished", [], null],
		])("recommends nothing once the season is over when %s", (_, gws, nextGw) => {
			const { captaincy, startSit } = renderSquad(contextsFor(gws, 5), nextGw);

			expect(captaincy).toHaveTextContent("No gameweeks remain");
			expect(startSit).toHaveTextContent("No gameweeks remain");
			expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
			expect(screen.queryByText(/EVE|FDR 5|BGW/)).not.toBeInTheDocument();
			expect(screen.queryByText("Fixture Risk")).not.toBeInTheDocument();
			expect(screen.getByText("0.00")).toBeInTheDocument();
			expect(screen.getByText("(0/2 with data)")).toBeInTheDocument();
		});

		test("infers the gameweek from fixtures when metadata does not report one", () => {
			const { captaincy } = renderSquad(contextsFor([38], 2), undefined);

			expect(within(captaincy).getAllByRole("listitem")).toHaveLength(2);
			expect(
				screen.getAllByRole("list", { name: "Upcoming fixtures GW38" }),
			).toHaveLength(3);
		});
	});

	test("shows picks GW provenance, freshness note, and distinguishes historical As Of GW", () => {
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={8}
				latestGw={10}
				nextGw={11}
				picksGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("Picks GW 10 (3)")).toBeInTheDocument();
		expect(screen.getByText("Metrics As Of GW 8")).toBeInTheDocument();
		expect(
			screen.getByText(
				"GW10 squad picks scored with point-in-time metrics as of GW8.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Picks and bank reflect the GW10 deadline snapshot. Later transfers and picks appear once FPL publishes them after the next deadline.",
			),
		).toBeInTheDocument();
		expect(
			screen.queryByText(/until the next deadline/i),
		).not.toBeInTheDocument();
		expect(screen.queryByText(/Current Squad/i)).not.toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	test("renders Free Hit warning banner and pill when activeChip is freehit", () => {
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				picksGw={10}
				activeChip="freehit"
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("Picks GW 10 (3)")).toBeInTheDocument();
		expect(screen.getByText("As Of GW 10")).toBeInTheDocument();
		expect(screen.getByTitle("Free Hit chip played in GW10")).toHaveTextContent(
			"Free Hit",
		);
		const banner = screen.getByRole("status");
		expect(banner).toHaveTextContent("Free Hit played in GW10:");
		expect(banner).toHaveTextContent(
			"GW10 used a Free Hit chip, so these 3 picks and the imported bank reflect the temporary Free Hit squad rather than the manager's permanent squad.",
		);
	});

	describe("squad state bar", () => {
		const chips = [
			{ name: "wildcard", label: "Wildcard", expires_gw: 19 },
			{ name: "bboost", label: "Bench Boost", expires_gw: 19 },
		];

		function renderState(
			props: Partial<React.ComponentProps<typeof SquadInspection>>,
		) {
			render(
				<SquadInspection
					picks={picks}
					formPlayers={[]}
					currentPlayers={[]}
					defconPlayers={[]}
					window={5}
					asOfGw={null}
					latestGw={17}
					picksGw={17}
					nextGw={18}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
					{...props}
				/>,
			);
		}

		test("shows free transfers and first-half chips with their expiry", () => {
			renderState({ freeTransfers: 2, chipsRemaining: chips });

			expect(screen.getByText("2 FT")).toBeInTheDocument();
			const chipsBar = within(
				screen.getByText("Chips Remaining").parentElement as HTMLElement,
			);
			expect(chipsBar.getByText("Wildcard")).toBeInTheDocument();
			expect(chipsBar.getByText("Bench Boost")).toBeInTheDocument();
			expect(chipsBar.getByText("Expires GW19")).toBeInTheDocument();
		});

		test("omits the expiry for second-half chips", () => {
			renderState({
				freeTransfers: 1,
				chipsRemaining: [{ ...chips[0], expires_gw: null }],
			});

			const chipsBar = within(
				screen.getByText("Chips Remaining").parentElement as HTMLElement,
			);
			expect(chipsBar.getByText("Wildcard")).toBeInTheDocument();
			expect(chipsBar.queryByText(/Expires/)).not.toBeInTheDocument();
		});

		test("distinguishes no chips left from unavailable history", () => {
			renderState({ freeTransfers: null, chipsRemaining: [] });
			expect(screen.getByText("Chips Remaining")).toBeInTheDocument();
			expect(screen.getByText("None")).toBeInTheDocument();
			expect(
				screen.queryByText(/Free Transfers \(Est/),
			).not.toBeInTheDocument();
		});

		test("hides the bar when the history is unavailable", () => {
			renderState({});
			expect(screen.queryByText("Chips Remaining")).not.toBeInTheDocument();
		});
	});

	describe("transfer planner", () => {
		const positions = [
			...Array(2).fill("GK"),
			...Array(5).fill("DEF"),
			...Array(5).fill("MID"),
			...Array(3).fill("FWD"),
		] as string[];
		const squad = positions.map((position, index) =>
			makePick({
				element: index + 1,
				position,
				team_name: `Club ${index + 1}`,
				squad_position: index + 1,
				is_starting: index < 11,
				...(index === 7 ? { purchase_price: 7, selling_price: 7.2 } : {}),
			}),
		);
		const market = [
			...squad,
			makePick({ element: 20, web_name: "Star", team_name: "Leeds" }),
			makePick({ element: 21, web_name: "Budget", team_name: "Fulham" }),
			makePick({ element: 22, web_name: "Striker", position: "FWD" }),
		].map(({ element, web_name, position, team_name }) => ({
			element,
			web_name,
			position,
			team_name,
		}));

		function renderPlanner(
			props: Partial<React.ComponentProps<typeof SquadInspection>> = {},
		) {
			render(
				<SquadInspection
					picks={squad}
					formPlayers={market.map((player) =>
						makeForm({
							...player,
							web_name: player.web_name ?? "",
							expected_points: player.element === 20 ? 8 : 3,
							expected_points_gw: 18,
						}),
					)}
					currentPlayers={market.map((player) =>
						makeCurrent({
							...player,
							price: player.element === 20 ? 8.2 : 7.5,
							next_fixture_gw: 18,
							scheduled_fixture_gws: [18],
						}),
					)}
					defconPlayers={[]}
					window={5}
					asOfGw={null}
					latestGw={17}
					picksGw={17}
					nextGw={18}
					importedBank={0.5}
					freeTransfers={1}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
					{...props}
				/>,
			);
			return within(screen.getByRole("region", { name: "Transfer Planner" }));
		}

		function choose(
			planner: ReturnType<typeof within>,
			label: string,
			option: RegExp,
		) {
			fireEvent.focus(planner.getByRole("combobox", { name: label }));
			fireEvent.mouseDown(planner.getByRole("option", { name: option }));
		}

		function comparison(planner: ReturnType<typeof within>, label: string) {
			const row = planner.getByRole("rowheader", { name: label }).closest("tr");
			return within(row as HTMLElement)
				.getAllByRole("cell")
				.map((cell) => cell.textContent);
		}

		test("compares a planned transfer with rolling", () => {
			const planner = renderPlanner();
			expect(comparison(planner, "Best XI xPts")).toEqual(["36.0", "-"]);
			expect(comparison(planner, "Free Transfers Next GW")).toEqual(["2", "-"]);

			choose(planner, "Out 1", /^Player 8 /);
			fireEvent.focus(planner.getByRole("combobox", { name: "In 1" }));
			// Offer unowned players in the same position, best projection first.
			expect(
				planner.getAllByRole("option").map((option) => option.textContent),
			).toEqual(["Star - Leeds - MID", "Budget - Fulham - MID"]);
			choose(planner, "In 1", /^Star/);

			expect(
				planner.getByRole("columnheader", { name: "1 FT" }),
			).toBeInTheDocument();
			expect(
				planner.getByText("Sell \u00a37.2m \u00b7 Buy \u00a38.2m"),
			).toBeInTheDocument();
			expect(comparison(planner, "Best XI xPts")).toEqual(["36.0", "46.0"]);
			expect(comparison(planner, "Net xPts Change")).toEqual(["-", "+10.0"]);
			expect(comparison(planner, "Free Transfers Next GW")).toEqual(["2", "1"]);
			// The exact 7.2m sale leaves this 0.5m short of 8.2m.
			expect(
				planner.getByText("Over budget by \u00a30.5m."),
			).toBeInTheDocument();
		});

		test("charges a hit for extra transfers and caps them at three", () => {
			const planner = renderPlanner({ importedBank: 5 });
			choose(planner, "Out 1", /^Player 8 /);
			choose(planner, "In 1", /^Star/);
			fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
			fireEvent.focus(planner.getByRole("combobox", { name: "Out 2" }));
			expect(
				planner.queryByRole("option", { name: /^Player 8 / }),
			).not.toBeInTheDocument();
			choose(planner, "Out 2", /^Player 9 /);
			choose(planner, "In 2", /^Budget/);

			expect(
				planner.getByRole("columnheader", { name: "2 Transfers (-4)" }),
			).toBeInTheDocument();
			expect(comparison(planner, "Gross xPts Change")).toEqual(["-", "+10.0"]);
			expect(comparison(planner, "Hit Cost")).toEqual(["0", "-4 pts"]);
			expect(comparison(planner, "Net xPts Change")).toEqual(["-", "+6.0"]);

			fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
			expect(
				planner.queryByRole("button", { name: "Add Transfer" }),
			).not.toBeInTheDocument();

			fireEvent.click(
				planner.getByRole("button", { name: "Remove transfer 1" }),
			);
			// Player 9's transfer moves up intact and no longer costs a hit.
			expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
				"Player 9 - Club 9 - MID",
			);
			expect(comparison(planner, "Hit Cost")).toEqual(["0", "0"]);
		});

		test("clears the replacement when the outgoing position changes", () => {
			const planner = renderPlanner();
			choose(planner, "Out 1", /^Player 8 /);
			choose(planner, "In 1", /^Star/);
			choose(planner, "Out 1", /^Player 9 /);
			expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
				"Star - Leeds - MID",
			);

			choose(planner, "Out 1", /^Player 13 /);
			expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue("");
			expect(comparison(planner, "Best XI xPts")).toEqual(["36.0", "-"]);
		});

		test("omits the estimated marker when the outgoing price is unknown", () => {
			const planner = renderPlanner({
				currentPlayers: market.map((player) =>
					makeCurrent({
						...player,
						price: player.element === 9 ? null : 7.5,
						next_fixture_gw: 18,
						scheduled_fixture_gws: [18],
					}),
				),
			});
			choose(planner, "Out 1", /^Player 9 /);
			expect(planner.getByText("Sell -")).toBeInTheDocument();
			expect(planner.queryByText(/est\./)).not.toBeInTheDocument();

			choose(planner, "Out 1", /^Player 10 /);
			expect(planner.getByText("Sell \u00a37.5m (est.)")).toBeInTheDocument();
		});

		test("wires Plan button in Squad Overview, chipsRemaining, localStorage persistence, and external pendingTransfer", () => {
			const originalLocalStorage = Object.getOwnPropertyDescriptor(
				window,
				"localStorage",
			);
			const originalScrollIntoView = Object.getOwnPropertyDescriptor(
				Element.prototype,
				"scrollIntoView",
			);
			const storage = new Map<string, string>();
			Object.defineProperty(window, "localStorage", {
				configurable: true,
				value: {
					get length() {
						return storage.size;
					},
					clear: () => storage.clear(),
					getItem: (key: string) => storage.get(key) ?? null,
					key: (index: number) => Array.from(storage.keys())[index] ?? null,
					removeItem: (key: string) => {
						storage.delete(key);
					},
					setItem: (key: string, value: string) => {
						storage.set(key, value);
					},
				} satisfies Storage,
			});

			const scrollSpy = vi.fn();
			Element.prototype.scrollIntoView = scrollSpy;
			try {
				const onPlayerClick = vi.fn();
				const onPendingTransferHandled = vi.fn();

				const { rerender } = render(
					<SquadInspection
						entryId={456}
						season="2026-27"
						picks={squad}
						formPlayers={market.map((player) =>
							makeForm({
								...player,
								web_name: player.web_name ?? "",
								expected_points: player.element === 20 ? 8 : 3,
								expected_points_gw: 18,
							}),
						)}
						currentPlayers={market.map((player) =>
							makeCurrent({
								...player,
								price: player.element === 20 ? 8.2 : 7.5,
								next_fixture_gw: 18,
								scheduled_fixture_gws: [18],
							}),
						)}
						defconPlayers={[]}
						window={5}
						asOfGw={null}
						latestGw={17}
						picksGw={17}
						nextGw={18}
						importedBank={0.5}
						freeTransfers={1}
						chipsRemaining={[
							{
								name: "wildcard",
								label: "Wildcard",
								expires_gw: 19,
								available_from_gw: null,
							},
						]}
						pendingTransfer={{
							outElement: 8,
							inElement: 20,
							sellingPriceOverride: 7.4,
							nonce: 1,
						}}
						onPendingTransferHandled={onPendingTransferHandled}
						loading={false}
						error={false}
						onPlayerClick={onPlayerClick}
						onFindReplacement={() => {}}
					/>,
				);

				const planner = within(
					screen.getByRole("region", { name: "Transfer Planner" }),
				);
				// External pendingTransfer pre-fills Out 1 / In 1, invokes callback, and scrolls into view.
				expect(onPendingTransferHandled).toHaveBeenCalledTimes(1);
				expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
					"Player 8 - Club 8 - MID",
				);
				expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
					"Star - Leeds - MID",
				);
				expect(scrollSpy).toHaveBeenCalledWith({
					behavior: "smooth",
					block: "nearest",
				});

				// chipsRemaining badges unavailable chips in TransferPlanner.
				expect(
					planner.getByRole("button", { name: /Bench Boost \(Used\)/ }),
				).toBeInTheDocument();

				// Persisted under fpl-transfer-plan:<season>:<entryId>.
				const rawStored = window.localStorage.getItem(
					"fpl-transfer-plan:2026-27:456",
				);
				expect(rawStored).not.toBeNull();
				expect(JSON.parse(rawStored as string)).toEqual({
					chip: "none",
					horizon: 1,
					drafts: [{ outElement: 8, inElement: 20, sellingPriceOverride: 7.4 }],
				});

				// Clear external pendingTransfer (simulating parent handling onPendingTransferHandled).
				rerender(
					<SquadInspection
						entryId={456}
						season="2026-27"
						picks={squad}
						formPlayers={market.map((player) =>
							makeForm({
								...player,
								web_name: player.web_name ?? "",
								expected_points: player.element === 20 ? 8 : 3,
								expected_points_gw: 18,
							}),
						)}
						currentPlayers={market.map((player) =>
							makeCurrent({
								...player,
								price: player.element === 20 ? 8.2 : 7.5,
								next_fixture_gw: 18,
								scheduled_fixture_gws: [18],
							}),
						)}
						defconPlayers={[]}
						window={5}
						asOfGw={null}
						latestGw={17}
						picksGw={17}
						nextGw={18}
						importedBank={0.5}
						freeTransfers={1}
						chipsRemaining={[
							{
								name: "wildcard",
								label: "Wildcard",
								expires_gw: 19,
								available_from_gw: null,
							},
						]}
						pendingTransfer={null}
						onPendingTransferHandled={onPendingTransferHandled}
						loading={false}
						error={false}
						onPlayerClick={onPlayerClick}
						onFindReplacement={() => {}}
					/>,
				);

				// Clicking Plan on a Squad Overview row adds that outgoing player without opening player detail.
				scrollSpy.mockClear();
				fireEvent.click(
					screen.getByRole("button", {
						name: "Plan transfer out for Player 9",
					}),
				);
				expect(onPlayerClick).not.toHaveBeenCalled();
				expect(planner.getByRole("combobox", { name: "Out 2" })).toHaveValue(
					"Player 9 - Club 9 - MID",
				);
				expect(scrollSpy).toHaveBeenCalledWith({
					behavior: "smooth",
					block: "nearest",
				});

				// Post-season hides both Transfer Planner and Squad Overview Plan buttons.
				rerender(
					<SquadInspection
						entryId={456}
						season="2026-27"
						picks={squad}
						formPlayers={[]}
						currentPlayers={[]}
						defconPlayers={[]}
						window={5}
						asOfGw={38}
						latestGw={38}
						nextGw={null}
						loading={false}
						error={false}
						onPlayerClick={onPlayerClick}
						onFindReplacement={() => {}}
					/>,
				);
				expect(
					screen.queryByRole("button", { name: /Plan transfer out for/ }),
				).not.toBeInTheDocument();
			} finally {
				if (originalLocalStorage) {
					Object.defineProperty(window, "localStorage", originalLocalStorage);
				} else {
					Reflect.deleteProperty(window, "localStorage");
				}
				if (originalScrollIntoView) {
					Object.defineProperty(
						Element.prototype,
						"scrollIntoView",
						originalScrollIntoView,
					);
				} else {
					Reflect.deleteProperty(Element.prototype, "scrollIntoView");
				}
			}
		});

		test("keeps local Plan nonces disjoint from positive external pendingTransfer nonces", () => {
			const onPendingTransferHandled = vi.fn();
			const formPlayers = market.map((player) =>
				makeForm({
					...player,
					web_name: player.web_name ?? "",
					expected_points: player.element === 20 ? 8 : 3,
					expected_points_gw: 18,
				}),
			);
			const currentPlayers = market.map((player) =>
				makeCurrent({
					...player,
					price: player.element === 20 ? 8.2 : 7.5,
					next_fixture_gw: 18,
					scheduled_fixture_gws: [18],
				}),
			);
			const baseProps = {
				picks: squad,
				formPlayers,
				currentPlayers,
				defconPlayers: [],
				window: 5,
				asOfGw: null,
				latestGw: 17,
				picksGw: 17,
				nextGw: 18,
				importedBank: 0.5,
				freeTransfers: 2,
				onPendingTransferHandled,
				loading: false,
				error: false,
				onPlayerClick: () => {},
				onFindReplacement: () => {},
			};

			// External transfer with nonce 1.
			const { rerender } = render(
				<SquadInspection
					{...baseProps}
					pendingTransfer={{
						outElement: 8,
						inElement: 20,
						nonce: 1,
					}}
				/>,
			);
			const planner = within(
				screen.getByRole("region", { name: "Transfer Planner" }),
			);
			expect(onPendingTransferHandled).toHaveBeenCalledTimes(1);
			expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
				"Player 8 - Club 8 - MID",
			);

			// Clear external pendingTransfer, then click local Squad Overview Plan button.
			rerender(<SquadInspection {...baseProps} pendingTransfer={null} />);
			fireEvent.click(
				screen.getByRole("button", { name: "Plan transfer out for Player 9" }),
			);
			expect(planner.getByRole("combobox", { name: "Out 2" })).toHaveValue(
				"Player 9 - Club 9 - MID",
			);

			// Subsequent external transfer with nonce 2 must not collide with the local click.
			rerender(
				<SquadInspection
					{...baseProps}
					pendingTransfer={{
						outElement: 10,
						inElement: 21,
						nonce: 2,
					}}
				/>,
			);
			expect(onPendingTransferHandled).toHaveBeenCalledTimes(2);
			expect(planner.getByRole("combobox", { name: "Out 3" })).toHaveValue(
				"Player 10 - Club 10 - MID",
			);
			expect(planner.getByRole("combobox", { name: "In 3" })).toHaveValue(
				"Budget - Fulham - MID",
			);
		});

		test("hides the planner once the season is over", () => {
			render(
				<SquadInspection
					picks={squad}
					formPlayers={[]}
					currentPlayers={[]}
					defconPlayers={[]}
					window={5}
					asOfGw={null}
					latestGw={38}
					nextGw={null}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
			expect(screen.queryByText("Transfer Planner")).not.toBeInTheDocument();
		});
	});

	// Archived metrics can trail the live Free Hit gameweek, so both are normal.
	test.each([
		17, 18,
	])("explains that planning uses the permanent squad after a Free Hit with GW%i metrics", (latestGw) => {
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={null}
				latestGw={latestGw}
				picksGw={17}
				freeHitGw={18}
				activeChip="freehit"
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByRole("status")).toHaveTextContent(
			"Free Hit played in GW18: that squad lasted one gameweek, so planning uses the permanent squad returning from GW17.",
		);
		expect(screen.getByText("Picks GW 17 (3)")).toBeInTheDocument();
		expect(screen.getByText(`As Of GW ${latestGw}`)).toBeInTheDocument();
	});

	test("renders neutral badge for non-Free-Hit chips without a Free Hit warning", () => {
		const { rerender } = render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				picksGw={10}
				activeChip="wildcard"
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByTitle("Wildcard chip played in GW10")).toHaveTextContent(
			"Wildcard",
		);
		expect(screen.queryByRole("status")).not.toBeInTheDocument();

		rerender(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				picksGw={10}
				activeChip="3xc"
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(
			screen.getByTitle("Triple Captain chip played in GW10"),
		).toHaveTextContent("Triple Captain");
		expect(screen.queryByRole("status")).not.toBeInTheDocument();

		rerender(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				picksGw={10}
				activeChip="  MysteryChip  "
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("mysterychip")).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();

		rerender(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				picksGw={10}
				activeChip="constructor"
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("constructor")).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	test("falls back cleanly when picksGw is omitted", () => {
		render(
			<SquadInspection
				picks={picks}
				formPlayers={[]}
				currentPlayers={[]}
				defconPlayers={[]}
				window={5}
				asOfGw={null}
				latestGw={10}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={() => {}}
			/>,
		);

		expect(screen.getByText("Imported Picks (3)")).toBeInTheDocument();
		expect(screen.getByText("As Of GW 10")).toBeInTheDocument();
		expect(
			screen.getByText(
				"Picks and bank reflect the imported deadline snapshot. Later transfers and picks appear once FPL publishes them after the next deadline.",
			),
		).toBeInTheDocument();
	});

	test("populates ReplacementRequest with current teamName and price metadata for mid-season transfers", () => {
		const onFindReplacement = vi.fn();
		const squadPicks = [
			makePick({
				element: 10,
				web_name: "Marmoush",
				position: "FWD",
				team_name: "Old Club",
				squad_position: 1,
				is_starting: true,
			}),
		];
		const currentPlayers = [
			makeCurrent({
				element: 10,
				web_name: "Marmoush",
				position: "FWD",
				team_name: "Man City",
				price: 8.1,
			}),
		];

		render(
			<SquadInspection
				picks={squadPicks}
				formPlayers={[]}
				currentPlayers={currentPlayers}
				defconPlayers={[]}
				window={5}
				asOfGw={10}
				latestGw={10}
				importedBank={0.2}
				loading={false}
				error={false}
				onPlayerClick={() => {}}
				onFindReplacement={onFindReplacement}
			/>,
		);

		fireEvent.click(
			screen.getByRole("button", { name: "Find replacement for Marmoush" }),
		);
		expect(onFindReplacement).toHaveBeenCalledWith({
			element: 10,
			webName: "Marmoush",
			position: "FWD",
			teamName: "Man City",
			marketPrice: 8.1,
			sellingPrice: 8.1,
			bank: 0.2,
			maxPrice: 8.3,
		});
	});

	describe("Squad Overview table sorting", () => {
		const sortableLabels = [
			"Player",
			"Pos",
			"Team",
			"Price",
			"Fixtures",
			"FDR",
			"xPts",
			"xPts/\u00a3m",
			"3-GW xPts",
			"5-GW xPts",
			"Projected xGI",
			"Est. xGI/90",
			"Window xGI/90",
			"Season xGI/90",
			"Window xG/90",
			"Window xA/90",
			"Mins/App",
			"Start %",
			"P(Hit | 60+ Mins)",
			"Owned %",
			"Flags",
		];

		function renderSortableSquad() {
			const squadPicks: FplTeamPick[] = [
				makePick({
					element: 1,
					web_name: "Raya",
					position: "GK",
					team_name: "Arsenal",
					squad_position: 1,
					is_starting: true,
				}),
				makePick({
					element: 2,
					web_name: "Gabriel",
					position: "DEF",
					team_name: "Arsenal",
					squad_position: 3,
					is_starting: true,
				}),
				makePick({
					element: 3,
					web_name: "Saka",
					position: "MID",
					team_name: "Arsenal",
					squad_position: 7,
					is_starting: true,
				}),
				makePick({
					element: 4,
					web_name: "Bruno",
					position: "MID",
					team_name: "Man Utd",
					squad_position: 8,
					is_starting: true,
				}),
				makePick({
					element: 5,
					web_name: "Watkins",
					position: "FWD",
					team_name: "Aston Villa",
					squad_position: 10,
					is_starting: true,
				}),
				makePick({
					element: 12,
					web_name: "Fabianski",
					position: "GK",
					team_name: "West Ham",
					squad_position: 12,
					multiplier: 0,
					is_starting: false,
				}),
				makePick({
					element: 13,
					web_name: "Rogers",
					position: "MID",
					team_name: "Aston Villa",
					squad_position: 13,
					multiplier: 0,
					is_starting: false,
				}),
				makePick({
					element: 14,
					web_name: "Greaves",
					position: "DEF",
					team_name: "Ipswich",
					squad_position: 14,
					multiplier: 0,
					is_starting: false,
				}),
				makePick({
					element: 15,
					web_name: "HaalandBench",
					position: "FWD",
					team_name: "Man City",
					squad_position: 15,
					multiplier: 0,
					is_starting: false,
				}),
			];

			const currentPlayers: CurrentPlayerContext[] = [
				makeCurrent({
					element: 1,
					web_name: "Raya",
					position: "GK",
					team_name: "Arsenal",
					price: 5.5,
					next_fdr: 3,
					next_fixtures: [
						{
							gw: 11,
							opponent_name: "Chelsea",
							opponent_short_name: "CHE",
							was_home: false,
							fdr: 3,
						},
						{
							gw: 12,
							opponent_name: "Forest",
							opponent_short_name: "NFO",
							was_home: true,
							fdr: 3,
						},
					],
					status: "a",
				}),
				makeCurrent({
					element: 2,
					web_name: "Gabriel",
					position: "DEF",
					team_name: "Arsenal",
					price: 6.2,
					next_fdr: 4,
					next_fixtures: [
						{
							gw: 11,
							opponent_name: "Liverpool",
							opponent_short_name: "LIV",
							was_home: false,
							fdr: 4,
						},
						{
							gw: 12,
							opponent_name: "Man City",
							opponent_short_name: "MCI",
							was_home: false,
							fdr: 5,
						},
					],
					status: "a",
				}),
				makeCurrent({
					element: 3,
					web_name: "Saka",
					position: "MID",
					team_name: "Arsenal",
					price: 10.1,
					next_fdr: 2,
					next_fixtures: [
						{
							gw: 11,
							opponent_name: "Everton",
							opponent_short_name: "EVE",
							was_home: true,
							fdr: 2,
						},
						{
							gw: 12,
							opponent_name: "Wolves",
							opponent_short_name: "WOL",
							was_home: true,
							fdr: 2,
						},
					],
					status: "i",
				}),
				makeCurrent({
					element: 4,
					web_name: "Bruno",
					position: "MID",
					team_name: "Man Utd",
					price: null,
					next_fdr: null,
					next_fixtures: [],
					avg_fdr: null,
					status: "d",
				}),
				makeCurrent({
					element: 5,
					web_name: "Watkins",
					position: "FWD",
					team_name: "Aston Villa",
					price: 9.0,
					next_fdr: 5,
					next_fixtures: [
						{
							gw: 11,
							opponent_name: "Man City",
							opponent_short_name: "MCI",
							was_home: false,
							fdr: 5,
						},
						{
							gw: 12,
							opponent_name: "Chelsea",
							opponent_short_name: "CHE",
							was_home: false,
							fdr: 3,
						},
					],
					status: "a",
				}),
				makeCurrent({
					element: 12,
					web_name: "Fabianski",
					position: "GK",
					team_name: "West Ham",
					price: 4.0,
					next_fdr: 4,
					next_fixtures: [],
					avg_fdr: 4.0,
					status: "a",
				}),
				makeCurrent({
					element: 13,
					web_name: "Rogers",
					position: "MID",
					team_name: "Aston Villa",
					price: 5.4,
					next_fdr: 2,
					next_fixtures: [],
					avg_fdr: 2.0,
					status: "a",
				}),
				makeCurrent({
					element: 14,
					web_name: "Greaves",
					position: "DEF",
					team_name: "Ipswich",
					price: null,
					next_fdr: null,
					next_fixtures: [],
					avg_fdr: null,
					status: "a",
				}),
				makeCurrent({
					element: 15,
					web_name: "HaalandBench",
					position: "FWD",
					team_name: "Man City",
					price: 15.0,
					next_fdr: 3,
					next_fixtures: [],
					avg_fdr: 3.0,
					status: "a",
				}),
			];

			const formPlayers: FormPlayer[] = [
				makeForm({
					element: 1,
					web_name: "Raya",
					position: "GK",
					projected_xgi: null,
					est_xgi90: null,
					window_start_rate: 1.0,
					window_mins_per_appearance: 90,
				}),
				makeForm({
					element: 2,
					web_name: "Gabriel",
					position: "DEF",
					projected_xgi: 0.25,
					est_xgi90: 0.25,
					window_start_rate: 1.0,
					window_mins_per_appearance: 90,
				}),
				makeForm({
					element: 3,
					web_name: "Saka",
					position: "MID",
					projected_xgi: 0.85,
					est_xgi90: 0.85,
					window_start_rate: 1.0,
					window_mins_per_appearance: 88,
				}),
				makeForm({
					element: 4,
					web_name: "Bruno",
					position: "MID",
					projected_xgi: 0.55,
					est_xgi90: 0.55,
					window_start_rate: 1.0,
					window_mins_per_appearance: 86,
				}),
				makeForm({
					element: 5,
					web_name: "Watkins",
					position: "FWD",
					projected_xgi: 0.7,
					est_xgi90: 0.7,
					window_start_rate: 1.0,
					window_mins_per_appearance: 84,
				}),
				makeForm({
					element: 12,
					web_name: "Fabianski",
					position: "GK",
					projected_xgi: null,
					est_xgi90: null,
				}),
				makeForm({
					element: 13,
					web_name: "Rogers",
					position: "MID",
					projected_xgi: 0.4,
					est_xgi90: 0.4,
				}),
				makeForm({
					element: 14,
					web_name: "Greaves",
					position: "DEF",
					projected_xgi: 0.1,
					est_xgi90: 0.1,
				}),
				makeForm({
					element: 15,
					web_name: "HaalandBench",
					position: "FWD",
					projected_xgi: 1.15,
					est_xgi90: 1.15,
				}),
			];

			render(
				<SquadInspection
					picks={squadPicks}
					formPlayers={formPlayers}
					currentPlayers={currentPlayers}
					defconPlayers={[makeDefcon({ element: 2, prob: 0.6 })]}
					window={5}
					asOfGw={10}
					latestGw={10}
					nextGw={11}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
		}

		function sectionNames(section: "Starting XI" | "Bench") {
			const body = screen.getByRole("rowgroup", { name: section });
			return within(body)
				.getAllByRole("row")
				.slice(1)
				.map((row) => within(row).getAllByRole("button")[0].textContent);
		}

		function benchSlotsAndNames() {
			const body = screen.getByRole("rowgroup", { name: "Bench" });
			return within(body)
				.getAllByRole("row")
				.slice(1)
				.map((row) => ({
					badge: within(row).getByTitle(/^Bench order/).textContent,
					name: within(row).getAllByRole("button")[0].textContent,
				}));
		}

		test("exposes aria-sort and scope on every sortable column only and hides Reset order initially", () => {
			renderSortableSquad();

			for (const label of sortableLabels) {
				const header = screen.getByRole("columnheader", { name: label });
				expect(header).toHaveAttribute("scope", "col");
				expect(header).toHaveAttribute("aria-sort", "none");
				const button = within(header).getByRole("button", { name: label });
				expect(button).toBeInTheDocument();
				expect(button.querySelectorAll("span")).toHaveLength(1);
			}

			const actionHeader = screen.getByRole("columnheader", { name: "Action" });
			expect(actionHeader).toHaveAttribute("scope", "col");
			expect(actionHeader).not.toHaveAttribute("aria-sort");
			expect(
				within(actionHeader).queryByRole("button"),
			).not.toBeInTheDocument();

			expect(
				screen.queryByRole("button", { name: "Reset order" }),
			).not.toBeInTheDocument();
		});

		test("cycles desc -> asc -> default on numeric columns, separates Starting XI and Bench, preserves B1..B4 badges, and keeps nulls last", () => {
			renderSortableSquad();

			const defaultStarting = ["Raya", "Gabriel", "Bruno", "Saka", "Watkins"];
			const defaultBench = [
				{ badge: "B1", name: "Fabianski" },
				{ badge: "B2", name: "Rogers" },
				{ badge: "B3", name: "Greaves" },
				{ badge: "B4", name: "HaalandBench" },
			];
			expect(sectionNames("Starting XI")).toEqual(defaultStarting);
			expect(benchSlotsAndNames()).toEqual(defaultBench);

			const priceHeader = screen.getByRole("columnheader", { name: "Price" });
			const priceButton = within(priceHeader).getByRole("button", {
				name: "Price",
			});

			// Click 1: descending (highest price first, null Bruno and Greaves last).
			fireEvent.click(priceButton);
			expect(priceHeader).toHaveAttribute("aria-sort", "descending");
			expect(priceButton).toHaveTextContent("Pricev");
			expect(priceButton.querySelectorAll("span")).toHaveLength(2);
			expect(
				screen.getByRole("button", { name: "Reset order" }),
			).toBeInTheDocument();
			expect(sectionNames("Starting XI")).toEqual([
				"Saka",
				"Watkins",
				"Gabriel",
				"Raya",
				"Bruno",
			]);
			expect(benchSlotsAndNames()).toEqual([
				{ badge: "B4", name: "HaalandBench" },
				{ badge: "B2", name: "Rogers" },
				{ badge: "B1", name: "Fabianski" },
				{ badge: "B3", name: "Greaves" },
			]);

			// Click 2: ascending (lowest price first, null Bruno and Greaves still last).
			fireEvent.click(priceButton);
			expect(priceHeader).toHaveAttribute("aria-sort", "ascending");
			expect(priceButton).toHaveTextContent("Price^");
			expect(sectionNames("Starting XI")).toEqual([
				"Raya",
				"Gabriel",
				"Watkins",
				"Saka",
				"Bruno",
			]);
			expect(benchSlotsAndNames()).toEqual([
				{ badge: "B1", name: "Fabianski" },
				{ badge: "B2", name: "Rogers" },
				{ badge: "B4", name: "HaalandBench" },
				{ badge: "B3", name: "Greaves" },
			]);

			// Click 3: resets back to default FPL order and hides Reset order.
			fireEvent.click(priceButton);
			expect(priceHeader).toHaveAttribute("aria-sort", "none");
			expect(priceButton.querySelectorAll("span")).toHaveLength(1);
			expect(
				screen.queryByRole("button", { name: "Reset order" }),
			).not.toBeInTheDocument();
			expect(sectionNames("Starting XI")).toEqual(defaultStarting);
			expect(benchSlotsAndNames()).toEqual(defaultBench);
		});

		test("cycles asc -> desc -> default on text and FDR columns and resets via Reset order", () => {
			renderSortableSquad();

			const playerHeader = screen.getByRole("columnheader", { name: "Player" });
			const playerButton = within(playerHeader).getByRole("button", {
				name: "Player",
			});

			// Click 1: ascending A-Z.
			fireEvent.click(playerButton);
			expect(playerHeader).toHaveAttribute("aria-sort", "ascending");
			expect(sectionNames("Starting XI")).toEqual([
				"Bruno",
				"Gabriel",
				"Raya",
				"Saka",
				"Watkins",
			]);
			expect(sectionNames("Bench")).toEqual([
				"Fabianski",
				"Greaves",
				"HaalandBench",
				"Rogers",
			]);

			// Click 2: descending Z-A.
			fireEvent.click(playerButton);
			expect(playerHeader).toHaveAttribute("aria-sort", "descending");
			expect(sectionNames("Starting XI")).toEqual([
				"Watkins",
				"Saka",
				"Raya",
				"Gabriel",
				"Bruno",
			]);

			// Switching to FDR resets Player aria-sort and activates FDR ascending (easiest first, null last).
			const fdrHeader = screen.getByRole("columnheader", { name: "FDR" });
			fireEvent.click(within(fdrHeader).getByRole("button", { name: "FDR" }));
			expect(playerHeader).toHaveAttribute("aria-sort", "none");
			expect(fdrHeader).toHaveAttribute("aria-sort", "ascending");
			expect(sectionNames("Starting XI")).toEqual([
				"Saka",
				"Raya",
				"Gabriel",
				"Watkins",
				"Bruno",
			]);

			// Clicking Reset order restores default order and clears aria-sort.
			fireEvent.click(screen.getByRole("button", { name: "Reset order" }));
			expect(fdrHeader).toHaveAttribute("aria-sort", "none");
			expect(
				screen.queryByRole("button", { name: "Reset order" }),
			).not.toBeInTheDocument();
			expect(sectionNames("Starting XI")).toEqual([
				"Raya",
				"Gabriel",
				"Bruno",
				"Saka",
				"Watkins",
			]);
		});

		test("sorts Fixtures by average strip FDR, Projected xGI with nulls last, and Flags by severity", () => {
			renderSortableSquad();

			// Fixtures ascending: Saka (2.0), Raya (3.0), Watkins (4.0), Gabriel (4.5), Bruno (null last).
			const fixturesHeader = screen.getByRole("columnheader", {
				name: "Fixtures",
			});
			fireEvent.click(
				within(fixturesHeader).getByRole("button", { name: "Fixtures" }),
			);
			expect(fixturesHeader).toHaveAttribute("aria-sort", "ascending");
			expect(sectionNames("Starting XI")).toEqual([
				"Saka",
				"Raya",
				"Watkins",
				"Gabriel",
				"Bruno",
			]);

			// Projected xGI descending: Saka (0.85), Watkins (0.70), Bruno (0.55), Gabriel (0.25), Raya (null last).
			const projHeader = screen.getByRole("columnheader", {
				name: "Projected xGI",
			});
			const projButton = within(projHeader).getByRole("button", {
				name: "Projected xGI",
			});
			fireEvent.click(projButton);
			expect(projHeader).toHaveAttribute("aria-sort", "descending");
			expect(sectionNames("Starting XI")).toEqual([
				"Saka",
				"Watkins",
				"Bruno",
				"Gabriel",
				"Raya",
			]);
			expect(sectionNames("Bench")).toEqual([
				"HaalandBench",
				"Rogers",
				"Greaves",
				"Fabianski",
			]);

			// Projected xGI ascending: Raya and Fabianski (null) remain last.
			fireEvent.click(projButton);
			expect(projHeader).toHaveAttribute("aria-sort", "ascending");
			expect(sectionNames("Starting XI")).toEqual([
				"Gabriel",
				"Bruno",
				"Watkins",
				"Saka",
				"Raya",
			]);
			expect(sectionNames("Bench")).toEqual([
				"Greaves",
				"Rogers",
				"HaalandBench",
				"Fabianski",
			]);

			// Flags descending: Saka (Injured -> risk) first, then watch players, then Good Hold (Raya).
			const flagsHeader = screen.getByRole("columnheader", { name: "Flags" });
			fireEvent.click(
				within(flagsHeader).getByRole("button", { name: "Flags" }),
			);
			expect(flagsHeader).toHaveAttribute("aria-sort", "descending");
			const flagOrder = sectionNames("Starting XI");
			expect(flagOrder[0]).toBe("Saka");
			expect(flagOrder[flagOrder.length - 1]).toBe("Raya");
		});

		test("renders and sorts xPts and xPts per million consistently with availability, blanks, missing data, unanchored nextGw, and season end", () => {
			const xptsPicks: FplTeamPick[] = [
				makePick({
					element: 1,
					web_name: "Salah",
					position: "MID",
					squad_position: 1,
					is_starting: true,
				}),
				makePick({
					element: 2,
					web_name: "Rogers",
					position: "MID",
					squad_position: 2,
					is_starting: true,
				}),
				makePick({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					squad_position: 3,
					is_starting: true,
				}),
				makePick({
					element: 4,
					web_name: "NoXpts",
					position: "DEF",
					squad_position: 4,
					is_starting: true,
				}),
				makePick({
					element: 12,
					web_name: "BenchValue",
					position: "DEF",
					squad_position: 12,
					multiplier: 0,
					is_starting: false,
				}),
				makePick({
					element: 13,
					web_name: "BenchBlank",
					position: "MID",
					squad_position: 13,
					multiplier: 0,
					is_starting: false,
				}),
			];
			const xptsCurrent: CurrentPlayerContext[] = [
				makeCurrent({
					element: 1,
					web_name: "Salah",
					position: "MID",
					price: 12.5,
				}),
				makeCurrent({
					element: 2,
					web_name: "Rogers",
					position: "MID",
					price: 5.0,
				}),
				makeCurrent({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					price: 9.0,
					status: "i",
				}),
				makeCurrent({
					element: 4,
					web_name: "NoXpts",
					position: "DEF",
					price: 5.0,
				}),
				makeCurrent({
					element: 12,
					web_name: "BenchValue",
					position: "DEF",
					price: 4.5,
				}),
				makeCurrent({
					element: 13,
					web_name: "BenchBlank",
					position: "MID",
					price: 6.0,
					next_fixture_gw: 12,
					next_fixtures: [
						{
							gw: 12,
							opponent_name: "Chelsea",
							opponent_short_name: "CHE",
							was_home: true,
							fdr: 3,
						},
					],
				}),
			];
			const xptsForm: FormPlayer[] = [
				makeForm({
					element: 1,
					web_name: "Salah",
					price: 12.5,
					expected_points: 7.5,
					expected_points_gw: 11,
				}),
				makeForm({
					element: 2,
					web_name: "Rogers",
					price: 5.0,
					expected_points: 5.0,
					expected_points_gw: 11,
				}),
				makeForm({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					price: 9.0,
					expected_points: 8.5,
					expected_points_gw: 11,
					status: "i",
				}),
				makeForm({
					element: 4,
					web_name: "NoXpts",
					position: "DEF",
					price: 5.0,
					expected_points: null,
					expected_points_gw: 11,
				}),
				makeForm({
					element: 12,
					web_name: "BenchValue",
					position: "DEF",
					price: 4.5,
					expected_points: 4.5,
					expected_points_gw: 11,
				}),
				makeForm({
					element: 13,
					web_name: "BenchBlank",
					position: "MID",
					price: 6.0,
					expected_points: 4.0,
					expected_points_gw: 11,
				}),
			];

			// Omit nextGw prop so anchorGw is null while planningGw resolves to 11.
			const { rerender } = render(
				<SquadInspection
					picks={xptsPicks}
					formPlayers={xptsForm}
					currentPlayers={xptsCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={10}
					latestGw={10}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);

			const squadTable = screen
				.getByRole("rowgroup", { name: "Starting XI" })
				.closest("table") as HTMLElement;
			const headers = within(squadTable).getAllByRole("columnheader");
			const xptsIdx = headers.findIndex((h) => h.textContent === "xPts");
			const xptsPerMIdx = headers.findIndex(
				(h) => h.textContent === "xPts/\u00a3m",
			);
			const xpts3gwIdx = headers.findIndex(
				(h) => h.textContent === "3-GW xPts",
			);
			const xpts5gwIdx = headers.findIndex(
				(h) => h.textContent === "5-GW xPts",
			);
			const fdrIdx = headers.findIndex((h) => h.textContent === "FDR");
			const projXgiIdx = headers.findIndex(
				(h) => h.textContent === "Projected xGI",
			);
			expect(xptsIdx).toBe(fdrIdx + 1);
			expect(xptsPerMIdx).toBe(xptsIdx + 1);
			expect(xpts3gwIdx).toBe(xptsPerMIdx + 1);
			expect(xpts5gwIdx).toBe(xpts3gwIdx + 1);
			expect(projXgiIdx).toBe(xpts5gwIdx + 1);
			expect(headers[xptsIdx]).toHaveAttribute("title");
			expect(headers[xptsPerMIdx]).toHaveAttribute("title");
			expect(headers[xpts3gwIdx]).toHaveAttribute("title");
			expect(headers[xpts5gwIdx]).toHaveAttribute("title");

			const cellText = (name: string, colIdx: number) => {
				const row = within(squadTable)
					.getByRole("button", { name })
					.closest("tr") as HTMLElement;
				return within(row).getAllByRole("cell")[colIdx].textContent;
			};

			// Rendered values: Salah 7.5 / 0.60, Rogers 5.0 / 1.00, InjuredStar 0.0 / 0.00, NoXpts - / -, BenchBlank 0.0 / 0.00.
			expect(cellText("Salah", xptsIdx)).toBe("7.5");
			expect(cellText("Salah", xptsPerMIdx)).toBe("0.60");
			expect(cellText("Rogers", xptsIdx)).toBe("5.0");
			expect(cellText("Rogers", xptsPerMIdx)).toBe("1.00");
			expect(cellText("InjuredStar", xptsIdx)).toBe("0.0");
			expect(cellText("InjuredStar", xptsPerMIdx)).toBe("0.00");
			expect(cellText("NoXpts", xptsIdx)).toBe("-");
			expect(cellText("NoXpts", xptsPerMIdx)).toBe("-");
			expect(cellText("BenchValue", xptsIdx)).toBe("4.5");
			expect(cellText("BenchValue", xptsPerMIdx)).toBe("1.00");
			expect(cellText("BenchBlank", xptsIdx)).toBe("0.0");
			expect(cellText("BenchBlank", xptsPerMIdx)).toBe("0.00");

			// Sort by xPts desc then asc: NoXpts always stays last.
			const xptsButton = within(headers[xptsIdx]).getByRole("button", {
				name: "xPts",
			});
			fireEvent.click(xptsButton);
			expect(sectionNames("Starting XI")).toEqual([
				"Salah",
				"Rogers",
				"InjuredStar",
				"NoXpts",
			]);
			expect(sectionNames("Bench")).toEqual(["BenchValue", "BenchBlank"]);

			fireEvent.click(xptsButton);
			expect(sectionNames("Starting XI")).toEqual([
				"InjuredStar",
				"Rogers",
				"Salah",
				"NoXpts",
			]);

			// Sort by xPts per million desc: Rogers (1.00) beats Salah (0.60), InjuredStar (0.00), NoXpts (null last).
			const xptsPerMButton = within(headers[xptsPerMIdx]).getByRole("button", {
				name: "xPts/\u00a3m",
			});
			fireEvent.click(xptsPerMButton);
			expect(sectionNames("Starting XI")).toEqual([
				"Rogers",
				"Salah",
				"InjuredStar",
				"NoXpts",
			]);

			// Post-season (nextGw=null -> seasonOver) renders "-" instead of misleading 0.0.
			rerender(
				<SquadInspection
					picks={xptsPicks}
					formPlayers={xptsForm}
					currentPlayers={xptsCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={38}
					latestGw={38}
					nextGw={null}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
			expect(cellText("Salah", xptsIdx)).toBe("-");
			expect(cellText("Salah", xptsPerMIdx)).toBe("-");
			expect(cellText("InjuredStar", xptsIdx)).toBe("-");
		});

		test("shows xPts breakdown tooltips only when xPts matches projectionGw and season is active", () => {
			const breakdownPicks: FplTeamPick[] = [
				makePick({
					element: 1,
					web_name: "Salah",
					position: "MID",
					squad_position: 1,
				}),
				makePick({
					element: 2,
					web_name: "InjuredStar",
					position: "FWD",
					squad_position: 2,
				}),
				makePick({
					element: 3,
					web_name: "StaleGw",
					position: "DEF",
					squad_position: 3,
				}),
			];
			const breakdownCurrent: CurrentPlayerContext[] = [
				makeCurrent({
					element: 1,
					web_name: "Salah",
					position: "MID",
					next_fixture_gw: 11,
					scheduled_fixture_gws: [11],
				}),
				makeCurrent({
					element: 2,
					web_name: "InjuredStar",
					position: "FWD",
					status: "i",
					next_fixture_gw: 11,
					scheduled_fixture_gws: [11],
				}),
				makeCurrent({
					element: 3,
					web_name: "StaleGw",
					position: "DEF",
					next_fixture_gw: 11,
					scheduled_fixture_gws: [11],
				}),
			];
			const breakdownForm: FormPlayer[] = [
				makeForm({
					element: 1,
					web_name: "Salah",
					expected_points: 6.7,
					expected_points_gw: 11,
					expected_points_breakdown: {
						appearance: 1.9,
						goals: 2.4,
						assists: 1.1,
						clean_sheet: 0.4,
						conceded: -0.3,
						defcon: 0.5,
						bonus: 0.7,
						saves: 0,
					},
				}),
				makeForm({
					element: 2,
					web_name: "InjuredStar",
					position: "FWD",
					expected_points: 5.5,
					expected_points_gw: 11,
					expected_points_breakdown: {
						appearance: 2.0,
						goals: 2.5,
						assists: 0.5,
						clean_sheet: 0,
						conceded: 0,
						defcon: 0,
						bonus: 0.5,
						saves: 0,
					},
				}),
				makeForm({
					element: 3,
					web_name: "StaleGw",
					position: "DEF",
					expected_points: 4.5,
					expected_points_gw: 10,
					expected_points_breakdown: {
						appearance: 2.0,
						goals: 0.2,
						assists: 0.3,
						clean_sheet: 1.6,
						conceded: -0.4,
						defcon: 0.5,
						bonus: 0.3,
						saves: 0,
					},
				}),
			];

			const { rerender } = render(
				<SquadInspection
					picks={breakdownPicks}
					formPlayers={breakdownForm}
					currentPlayers={breakdownCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={10}
					latestGw={10}
					nextGw={11}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);

			const squadTable = screen
				.getByRole("rowgroup", { name: "Starting XI" })
				.closest("table") as HTMLElement;
			const xptsIdx = within(squadTable)
				.getAllByRole("columnheader")
				.findIndex((header) => header.textContent === "xPts");
			const xptsCell = (name: string) => {
				const row = within(squadTable)
					.getByRole("button", { name })
					.closest("tr") as HTMLElement;
				return within(row).getAllByRole("cell")[xptsIdx];
			};

			expect(xptsCell("Salah")).toHaveAttribute(
				"title",
				"xPts breakdown: App 1.9, Goals 2.4, Assists 1.1, CS 0.4, Conceded -0.3, DefCon 0.5, Bonus 0.7",
			);
			expect(xptsCell("InjuredStar")).toHaveAttribute(
				"title",
				"0.0 xPts (blank or ruled out)",
			);
			expect(xptsCell("StaleGw")).not.toHaveAttribute("title");

			// Post-season hides both xPts and its breakdown tooltip.
			rerender(
				<SquadInspection
					picks={breakdownPicks}
					formPlayers={breakdownForm}
					currentPlayers={breakdownCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={38}
					latestGw={38}
					nextGw={null}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
			expect(xptsCell("Salah")).not.toHaveAttribute("title");
		});

		test("renders and sorts 3-GW xPts and 5-GW xPts consistently with availability, GW1 blanks, stale GW gating, and season end", () => {
			const horizonPicks: FplTeamPick[] = [
				makePick({
					element: 1,
					web_name: "Salah",
					position: "MID",
					squad_position: 1,
					is_starting: true,
				}),
				makePick({
					element: 2,
					web_name: "Gw1Blank",
					position: "MID",
					squad_position: 2,
					is_starting: true,
				}),
				makePick({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					squad_position: 3,
					is_starting: true,
				}),
				makePick({
					element: 4,
					web_name: "StaleGw",
					position: "DEF",
					squad_position: 4,
					is_starting: true,
				}),
				makePick({
					element: 12,
					web_name: "BenchGood",
					position: "DEF",
					squad_position: 12,
					multiplier: 0,
					is_starting: false,
				}),
				makePick({
					element: 13,
					web_name: "BenchMissing",
					position: "MID",
					squad_position: 13,
					multiplier: 0,
					is_starting: false,
				}),
			];
			const horizonCurrent: CurrentPlayerContext[] = [
				makeCurrent({
					element: 1,
					web_name: "Salah",
					position: "MID",
					price: 12.5,
				}),
				makeCurrent({
					element: 2,
					web_name: "Gw1Blank",
					position: "MID",
					price: 7.5,
					next_fixture_gw: 12,
					next_fixtures: [
						{
							gw: 12,
							opponent_name: "Chelsea",
							opponent_short_name: "CHE",
							was_home: true,
							fdr: 3,
						},
					],
				}),
				makeCurrent({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					price: 9.0,
					status: "i",
				}),
				makeCurrent({
					element: 4,
					web_name: "StaleGw",
					position: "DEF",
					price: 5.0,
				}),
				makeCurrent({
					element: 12,
					web_name: "BenchGood",
					position: "DEF",
					price: 4.5,
				}),
				makeCurrent({
					element: 13,
					web_name: "BenchMissing",
					position: "MID",
					price: 5.5,
				}),
			];
			const horizonForm: FormPlayer[] = [
				makeForm({
					element: 1,
					web_name: "Salah",
					expected_points: 7.5,
					expected_points_gw: 11,
					expected_points_3gw: 18.4,
					expected_points_5gw: 28.0,
				}),
				makeForm({
					element: 2,
					web_name: "Gw1Blank",
					expected_points: null,
					expected_points_gw: null,
					expected_points_3gw: 12.2,
					expected_points_5gw: 30.5,
				}),
				makeForm({
					element: 3,
					web_name: "InjuredStar",
					position: "FWD",
					expected_points: 8.5,
					expected_points_gw: 11,
					expected_points_3gw: 22.0,
					expected_points_5gw: 35.0,
					status: "i",
				}),
				makeForm({
					element: 4,
					web_name: "StaleGw",
					position: "DEF",
					expected_points: 5.0,
					expected_points_gw: 10,
					expected_points_3gw: 15.0,
					expected_points_5gw: 25.0,
				}),
				makeForm({
					element: 12,
					web_name: "BenchGood",
					position: "DEF",
					expected_points: 4.5,
					expected_points_gw: 11,
					expected_points_3gw: 13.1,
					expected_points_5gw: 21.4,
				}),
				makeForm({
					element: 13,
					web_name: "BenchMissing",
					position: "MID",
					expected_points: 4.0,
					expected_points_gw: 11,
					expected_points_3gw: null,
					expected_points_5gw: null,
				}),
			];

			// Omit nextGw prop so anchorGw is null while planningGw resolves to 11.
			const { rerender } = render(
				<SquadInspection
					picks={horizonPicks}
					formPlayers={horizonForm}
					currentPlayers={horizonCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={10}
					latestGw={10}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);

			const squadTable = screen
				.getByRole("rowgroup", { name: "Starting XI" })
				.closest("table") as HTMLElement;
			const headers = within(squadTable).getAllByRole("columnheader");
			const col3Idx = headers.findIndex((h) => h.textContent === "3-GW xPts");
			const col5Idx = headers.findIndex((h) => h.textContent === "5-GW xPts");
			expect(headers[col3Idx]).toHaveClass("text-right");
			expect(headers[col5Idx]).toHaveClass("text-right");

			const cellFor = (name: string, colIdx: number) => {
				const row = within(squadTable)
					.getByRole("button", { name })
					.closest("tr") as HTMLElement;
				return within(row).getAllByRole("cell")[colIdx];
			};

			expect(cellFor("Salah", col3Idx)).toHaveTextContent("18.4");
			expect(cellFor("Salah", col3Idx)).toHaveClass(
				"text-right",
				"tabular-nums",
			);
			expect(cellFor("Salah", col5Idx)).toHaveTextContent("28.0");
			expect(cellFor("Salah", col5Idx)).toHaveClass(
				"text-right",
				"tabular-nums",
			);
			expect(cellFor("Gw1Blank", col3Idx)).toHaveTextContent("12.2");
			expect(cellFor("Gw1Blank", col5Idx)).toHaveTextContent("30.5");
			expect(cellFor("InjuredStar", col3Idx)).toHaveTextContent("0.0");
			expect(cellFor("InjuredStar", col5Idx)).toHaveTextContent("0.0");
			expect(cellFor("StaleGw", col3Idx)).toHaveTextContent("-");
			expect(cellFor("StaleGw", col5Idx)).toHaveTextContent("-");
			expect(cellFor("BenchGood", col3Idx)).toHaveTextContent("13.1");
			expect(cellFor("BenchGood", col5Idx)).toHaveTextContent("21.4");
			expect(cellFor("BenchMissing", col3Idx)).toHaveTextContent("-");
			expect(cellFor("BenchMissing", col5Idx)).toHaveTextContent("-");

			// Sort by 3-GW xPts desc then asc: StaleGw (null) stays last in both directions.
			const col3Button = within(headers[col3Idx]).getByRole("button", {
				name: "3-GW xPts",
			});
			fireEvent.click(col3Button);
			expect(sectionNames("Starting XI")).toEqual([
				"Salah",
				"Gw1Blank",
				"InjuredStar",
				"StaleGw",
			]);
			expect(sectionNames("Bench")).toEqual(["BenchGood", "BenchMissing"]);

			fireEvent.click(col3Button);
			expect(sectionNames("Starting XI")).toEqual([
				"InjuredStar",
				"Gw1Blank",
				"Salah",
				"StaleGw",
			]);

			// Sort by 5-GW xPts desc: Gw1Blank (30.5) beats Salah (28.0), InjuredStar (0.0), StaleGw (-).
			const col5Button = within(headers[col5Idx]).getByRole("button", {
				name: "5-GW xPts",
			});
			fireEvent.click(col5Button);
			expect(sectionNames("Starting XI")).toEqual([
				"Gw1Blank",
				"Salah",
				"InjuredStar",
				"StaleGw",
			]);
			expect(sectionNames("Bench")).toEqual(["BenchGood", "BenchMissing"]);

			// Post-season hides 3-GW and 5-GW xPts as "-".
			rerender(
				<SquadInspection
					picks={horizonPicks}
					formPlayers={horizonForm}
					currentPlayers={horizonCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={38}
					latestGw={38}
					nextGw={null}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);
			expect(cellFor("Salah", col3Idx)).toHaveTextContent("-");
			expect(cellFor("Salah", col5Idx)).toHaveTextContent("-");
			expect(cellFor("Gw1Blank", col3Idx)).toHaveTextContent("-");
			expect(cellFor("InjuredStar", col3Idx)).toHaveTextContent("-");
		});

		test("gates null-GW horizon rows on as_of_gw and zeroes doubtful players with 0% chance", () => {
			const edgePicks: FplTeamPick[] = [
				makePick({
					element: 1,
					web_name: "WholeRoundBlank",
					position: "MID",
					squad_position: 1,
					is_starting: true,
				}),
				makePick({
					element: 2,
					web_name: "StaleNullGw",
					position: "MID",
					squad_position: 2,
					is_starting: true,
				}),
				makePick({
					element: 3,
					web_name: "SinglePlayerBlank",
					position: "FWD",
					squad_position: 3,
					is_starting: true,
				}),
				makePick({
					element: 4,
					web_name: "DoubtfulZeroCurrent",
					position: "MID",
					squad_position: 4,
					is_starting: true,
				}),
				makePick({
					element: 5,
					web_name: "DoubtfulZeroForm",
					position: "DEF",
					squad_position: 5,
					is_starting: true,
				}),
			];
			const edgeCurrent: CurrentPlayerContext[] = [
				makeCurrent({
					element: 1,
					web_name: "WholeRoundBlank",
					position: "MID",
					next_fixture_gw: 7,
					next_fixtures: [
						{
							gw: 7,
							opponent_name: "Everton",
							opponent_short_name: "EVE",
							was_home: true,
							fdr: 2,
						},
					],
				}),
				makeCurrent({
					element: 2,
					web_name: "StaleNullGw",
					position: "MID",
					next_fixture_gw: 6,
					scheduled_fixture_gws: [6],
				}),
				makeCurrent({
					element: 3,
					web_name: "SinglePlayerBlank",
					position: "FWD",
					next_fixture_gw: 7,
					next_fixtures: [
						{
							gw: 7,
							opponent_name: "Chelsea",
							opponent_short_name: "CHE",
							was_home: false,
							fdr: 3,
						},
					],
				}),
				makeCurrent({
					element: 4,
					web_name: "DoubtfulZeroCurrent",
					position: "MID",
					status: "d",
					chance_of_playing_next_round: 0,
					next_fixture_gw: 6,
					scheduled_fixture_gws: [6],
				}),
			];
			const edgeForm: FormPlayer[] = [
				makeForm({
					element: 1,
					web_name: "WholeRoundBlank",
					as_of_gw: 5,
					expected_points: null,
					expected_points_gw: null,
					expected_points_3gw: 11.7,
					expected_points_5gw: 17.6,
				}),
				makeForm({
					element: 2,
					web_name: "StaleNullGw",
					as_of_gw: 4,
					expected_points: null,
					expected_points_gw: null,
					expected_points_3gw: 5.9,
					expected_points_5gw: 11.7,
				}),
				makeForm({
					element: 3,
					web_name: "SinglePlayerBlank",
					position: "FWD",
					as_of_gw: 5,
					expected_points: 0,
					expected_points_gw: 6,
					expected_points_3gw: 12.4,
					expected_points_5gw: 21.0,
				}),
				makeForm({
					element: 4,
					web_name: "DoubtfulZeroCurrent",
					position: "MID",
					as_of_gw: 5,
					expected_points: 6.2,
					expected_points_gw: 6,
					expected_points_3gw: 18.0,
					expected_points_5gw: 29.0,
				}),
				makeForm({
					element: 5,
					web_name: "DoubtfulZeroForm",
					position: "DEF",
					as_of_gw: 5,
					status: "d",
					chance_of_playing_next_round: 0,
					expected_points: 4.8,
					expected_points_gw: 6,
					expected_points_3gw: 13.5,
					expected_points_5gw: 22.5,
				}),
			];

			render(
				<SquadInspection
					picks={edgePicks}
					formPlayers={edgeForm}
					currentPlayers={edgeCurrent}
					defconPlayers={[]}
					window={5}
					asOfGw={5}
					latestGw={5}
					nextGw={6}
					loading={false}
					error={false}
					onPlayerClick={() => {}}
					onFindReplacement={() => {}}
				/>,
			);

			const squadTable = screen
				.getByRole("rowgroup", { name: "Starting XI" })
				.closest("table") as HTMLElement;
			const headers = within(squadTable).getAllByRole("columnheader");
			const xptsIdx = headers.findIndex((h) => h.textContent === "xPts");
			const col3Idx = headers.findIndex((h) => h.textContent === "3-GW xPts");
			const col5Idx = headers.findIndex((h) => h.textContent === "5-GW xPts");
			const cellFor = (name: string, colIdx: number) => {
				const row = within(squadTable)
					.getByRole("button", { name })
					.closest("tr") as HTMLElement;
				return within(row).getAllByRole("cell")[colIdx];
			};

			expect(cellFor("WholeRoundBlank", col3Idx)).toHaveTextContent("11.7");
			expect(cellFor("WholeRoundBlank", col5Idx)).toHaveTextContent("17.6");
			expect(cellFor("StaleNullGw", col3Idx)).toHaveTextContent("-");
			expect(cellFor("StaleNullGw", col5Idx)).toHaveTextContent("-");
			expect(cellFor("SinglePlayerBlank", xptsIdx)).toHaveTextContent("0.0");
			expect(cellFor("SinglePlayerBlank", col3Idx)).toHaveTextContent("12.4");
			expect(cellFor("SinglePlayerBlank", col5Idx)).toHaveTextContent("21.0");
			expect(cellFor("DoubtfulZeroCurrent", col3Idx)).toHaveTextContent("0.0");
			expect(cellFor("DoubtfulZeroCurrent", col5Idx)).toHaveTextContent("0.0");
			expect(cellFor("DoubtfulZeroForm", col3Idx)).toHaveTextContent("0.0");
			expect(cellFor("DoubtfulZeroForm", col5Idx)).toHaveTextContent("0.0");
		});
	});
});
