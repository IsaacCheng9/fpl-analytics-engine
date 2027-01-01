import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type {
	ClubForm,
	DefconPlayer,
	DefconProbabilityPlayer,
	FormPlayer,
} from "./api";
import {
	buildClubColumns,
	buildDefconColumns,
	buildDefconProbColumns,
	buildFormColumns,
	CLUB_HEAT_KEYS,
	computeRanges,
	DEFCON_HEAT_KEYS,
	DEFCON_PROB_HEAT_KEYS,
	expectedPointsPerMillion,
	FORM_HEAT_KEYS,
	heatReferenceRows,
} from "./columns";
import { DataTable } from "./components/DataTable";
import { DEFAULT_ATTACKING_METRICS, DEFAULT_CLUB_COLUMNS } from "./state";

function makeFormPlayer(
	overrides: Partial<FormPlayer> & { element: number; web_name: string },
): FormPlayer {
	return {
		position: "MID",
		team_name: "Arsenal",
		price: 7.5,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.4,
		window_xa90: 0.2,
		window_xgi90: 0.6,
		season_xg90: 0.4,
		season_xa90: 0.2,
		season_xgi90: 0.6,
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
		est_xg90: 0.4,
		est_xa90: 0.2,
		est_xgi90: 0.6,
		projected_minutes: 85,
		projected_xgi: 0.5,
		window_xg90_per_million: 0.05,
		window_xa90_per_million: 0.03,
		window_xgi90_per_million: 0.08,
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

function makeClubForm(
	overrides: Partial<ClubForm> & { team: number; team_name: string },
): ClubForm {
	return {
		window_matches: 5,
		season_matches: 10,
		window_xg_per_match: 1.5,
		season_xg_per_match: 1.5,
		delta_xg_per_match: 0,
		window_goals_for_per_match: 1.5,
		season_goals_for_per_match: 1.5,
		delta_goals_for_per_match: 0,
		window_xgc_per_match: 1.2,
		season_xgc_per_match: 1.2,
		delta_xgc_per_match: 0,
		window_xgd_per_match: 0.3,
		season_xgd_per_match: 0.3,
		window_goals_against_per_match: 1.2,
		season_goals_against_per_match: 1.2,
		delta_goals_against_per_match: 0,
		window_finishing_delta: 0,
		season_finishing_delta: 0,
		window_concession_delta: 0,
		season_concession_delta: 0,
		window_finishing_delta_total: 0,
		season_finishing_delta_total: 0,
		window_concession_delta_total: 0,
		season_concession_delta_total: 0,
		window_goal_difference_delta: 0,
		season_goal_difference_delta: 0,
		window_goal_difference_delta_total: 0,
		season_goal_difference_delta_total: 0,
		attack_form: 0,
		defence_form: 0,
		upcoming_fixtures: 5,
		avg_fdr: 3.0,
		next_fixtures: [],
		as_of_gw: 10,
		...overrides,
	};
}

function firstColumnTexts(): string[] {
	const rows = screen.getAllByRole("row").slice(1);
	return rows.map(
		(row) => within(row).getAllByRole("cell")[0].textContent ?? "",
	);
}

describe("nullable numeric column sorting", () => {
	test("sorts null projected_xgi and avg_fdr last in both directions", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Missing",
				projected_xgi: null,
				avg_fdr: null,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Low",
				projected_xgi: 0.1,
				avg_fdr: 2.0,
			}),
			makeFormPlayer({
				element: 3,
				web_name: "High",
				projected_xgi: 0.9,
				avg_fdr: 4.5,
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
		);
		render(<DataTable data={players} columns={columns} />);

		const projectedButton = screen.getByRole("button", {
			name: /^Projected xGI/,
		});
		fireEvent.click(projectedButton);
		expect(firstColumnTexts()).toEqual(["High", "Low", "Missing"]);
		fireEvent.click(projectedButton);
		expect(firstColumnTexts()).toEqual(["Low", "High", "Missing"]);

		const fdrButton = screen.getByRole("button", {
			name: /^FDR \(Next 5\)/,
		});
		fireEvent.click(fdrButton);
		expect(firstColumnTexts()).toEqual(["High", "Low", "Missing"]);
		fireEvent.click(fdrButton);
		expect(firstColumnTexts()).toEqual(["Low", "High", "Missing"]);
	});

	test("sorts null prob last in DefCon probability columns", () => {
		const players: DefconProbabilityPlayer[] = [
			{
				element: 1,
				web_name: "NullProb",
				position: "DEF",
				team_name: "Arsenal",
				price: 5.0,
				window_minutes: 360,
				window_defcon: 10,
				games: 4,
				hits: 2,
				raw_rate: 0.5,
				prob: null,
				upcoming_fixtures: 5,
				avg_fdr: 3,
				next_fixture_gw: 11,
				next_opponent_name: "Chelsea",
				next_was_home: true,
				next_fdr: 3,
				next_fixtures: [],
				current_ownership: 10,
				status: "a",
				chance_of_playing_next_round: null,
				news: null,
				yellow_cards: 0,
				penalties_order: null,
				corners_order: null,
				direct_freekicks_order: null,
				window_xgi90_per_million: 0.02,
				season_points_per_million: 10,
				window_start_rate: 1,
				window_mins_per_appearance: 90,
				as_of_gw: 10,
			},
			{
				element: 2,
				web_name: "Lower",
				position: "DEF",
				team_name: "Arsenal",
				price: 5.0,
				window_minutes: 360,
				window_defcon: 9,
				games: 4,
				hits: 1,
				raw_rate: 0.25,
				prob: 0.25,
				upcoming_fixtures: 5,
				avg_fdr: 3,
				next_fixture_gw: 11,
				next_opponent_name: "Chelsea",
				next_was_home: true,
				next_fdr: 3,
				next_fixtures: [],
				current_ownership: 10,
				status: "a",
				chance_of_playing_next_round: null,
				news: null,
				yellow_cards: 0,
				penalties_order: null,
				corners_order: null,
				direct_freekicks_order: null,
				window_xgi90_per_million: 0.02,
				season_points_per_million: 10,
				window_start_rate: 1,
				window_mins_per_appearance: 90,
				as_of_gw: 10,
			},
			{
				element: 3,
				web_name: "Higher",
				position: "DEF",
				team_name: "Arsenal",
				price: 5.0,
				window_minutes: 360,
				window_defcon: 12,
				games: 4,
				hits: 3,
				raw_rate: 0.75,
				prob: 0.72,
				upcoming_fixtures: 5,
				avg_fdr: 3,
				next_fixture_gw: 11,
				next_opponent_name: "Chelsea",
				next_was_home: true,
				next_fdr: 3,
				next_fixtures: [],
				current_ownership: 10,
				status: "a",
				chance_of_playing_next_round: null,
				news: null,
				yellow_cards: 0,
				penalties_order: null,
				corners_order: null,
				direct_freekicks_order: null,
				window_xgi90_per_million: 0.02,
				season_points_per_million: 10,
				window_start_rate: 1,
				window_mins_per_appearance: 90,
				as_of_gw: 10,
			},
		];
		const columns = buildDefconProbColumns(
			computeRanges(players, DEFCON_PROB_HEAT_KEYS),
		);
		render(<DataTable data={players} columns={columns} />);

		const probButton = screen.getByRole("button", {
			name: /^P\(Hit \| 60\+ Mins\)/,
		});
		fireEvent.click(probButton);
		expect(firstColumnTexts()).toEqual(["Higher", "Lower", "NullProb"]);
		fireEvent.click(probButton);
		expect(firstColumnTexts()).toEqual(["Lower", "Higher", "NullProb"]);
	});

	test("sorts null signed club deltas and overperformance last in both directions", () => {
		const clubs = [
			makeClubForm({
				team: 1,
				team_name: "Negative",
				delta_xg_per_match: -0.5,
				window_finishing_delta_total: -2.0,
			}),
			makeClubForm({
				team: 2,
				team_name: "Missing",
				delta_xg_per_match: null,
				window_finishing_delta_total: null,
			}),
			makeClubForm({
				team: 3,
				team_name: "Positive",
				delta_xg_per_match: 0.6,
				window_finishing_delta_total: 1.5,
			}),
		];
		const columns = buildClubColumns(computeRanges(clubs, CLUB_HEAT_KEYS), {
			...DEFAULT_CLUB_COLUMNS,
			finishing_total: true,
		});
		render(<DataTable data={clubs} columns={columns} />);

		const deltaButton = screen.getByRole("button", {
			name: /^Delta xG(\s|$)/,
		});
		fireEvent.click(deltaButton);
		expect(firstColumnTexts()).toEqual(["Positive", "Negative", "Missing"]);
		fireEvent.click(deltaButton);
		expect(firstColumnTexts()).toEqual(["Negative", "Positive", "Missing"]);

		const overperfButton = screen.getByRole("button", {
			name: /^Window xG \+\/- Total/,
		});
		fireEvent.click(overperfButton);
		expect(firstColumnTexts()).toEqual(["Positive", "Negative", "Missing"]);
		fireEvent.click(overperfButton);
		expect(firstColumnTexts()).toEqual(["Negative", "Positive", "Missing"]);
	});

	test("renders the Next 5 club fixture strip alongside FDR and toggles with the FDR group", () => {
		const clubs = [
			makeClubForm({
				team: 1,
				team_name: "Arsenal",
				as_of_gw: 10,
				next_fixtures: [
					{
						gw: 11,
						opponent_name: "Bournemouth",
						opponent_short_name: "BOU",
						was_home: true,
						fdr: 2,
					},
					{
						gw: 12,
						opponent_name: "Man City",
						opponent_short_name: "MCI",
						was_home: false,
						fdr: 5,
					},
				],
			}),
		];
		const columns = buildClubColumns(
			computeRanges(clubs, CLUB_HEAT_KEYS),
			DEFAULT_CLUB_COLUMNS,
		);
		const { rerender } = render(<DataTable data={clubs} columns={columns} />);

		expect(
			screen.getByRole("columnheader", { name: /^Next 5/ }),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /^Next 5/ }),
		).not.toBeInTheDocument();
		expect(screen.getByText("BOU (H)")).toHaveAttribute(
			"title",
			"GW11: Bournemouth (H) - FDR 2",
		);
		expect(screen.getByText("MCI (A)")).toHaveAttribute(
			"title",
			"GW12: Man City (A) - FDR 5",
		);

		const hiddenColumns = buildClubColumns(
			computeRanges(clubs, CLUB_HEAT_KEYS),
			{ ...DEFAULT_CLUB_COLUMNS, fdr: false },
		);
		rerender(<DataTable data={clubs} columns={hiddenColumns} />);
		expect(
			screen.queryByRole("columnheader", { name: /^Next 5/ }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("columnheader", { name: /FDR \(Next 5\)/ }),
		).not.toBeInTheDocument();
	});

	test("renders availability, card-risk, and primary penalty badges in player cells", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Saka",
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Hamstring injury",
				penalties_order: 1,
				corners_order: 1,
				direct_freekicks_order: 1,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Palmer",
				status: "d",
				chance_of_playing_next_round: 75,
				news: "Knock",
				yellow_cards: 4,
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
		);
		render(<DataTable data={players} columns={columns} />);

		expect(
			screen.getByTitle("Injured - 0% chance: Hamstring injury"),
		).toBeInTheDocument();
		expect(screen.getByText("Inj")).toHaveAttribute("aria-hidden", "true");
		expect(screen.getByTitle("Primary penalty taker")).toBeInTheDocument();
		expect(screen.getByText("P")).toHaveAttribute("aria-hidden", "true");
		expect(screen.queryByText("C")).not.toBeInTheDocument();
		expect(screen.queryByText("FK")).not.toBeInTheDocument();
		expect(
			screen.getByTitle("Doubtful - 75% chance: Knock"),
		).toBeInTheDocument();
		expect(screen.getByText("75%")).toHaveAttribute("aria-hidden", "true");
		expect(
			screen.getByTitle(
				"4 yellow cards - 1 away from suspension (through club match 19)",
			),
		).toBeInTheDocument();
		expect(screen.getByText("4 YC")).toHaveAttribute("aria-hidden", "true");
		expect(screen.getByText("Saka")).toHaveClass("min-w-0", "truncate");
	});
});

function makeDefconPlayer(
	overrides: Partial<DefconPlayer> & { element: number; web_name: string },
): DefconPlayer {
	return {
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

function makeDefconProbPlayer(
	overrides: Partial<DefconProbabilityPlayer> & {
		element: number;
		web_name: string;
	},
): DefconProbabilityPlayer {
	return {
		position: "DEF",
		team_name: "Arsenal",
		price: 5.0,
		window_minutes: 360,
		window_defcon: 10,
		games: 4,
		hits: 2,
		raw_rate: 0.5,
		prob: 0.55,
		upcoming_fixtures: 5,
		avg_fdr: 3.0,
		next_fixture_gw: 11,
		next_opponent_name: "Chelsea",
		next_was_home: true,
		next_fdr: 3,
		next_fixtures: [],
		current_ownership: 10,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		window_xgi90_per_million: 0.02,
		season_points_per_million: 10,
		window_start_rate: 1,
		window_mins_per_appearance: 90,
		as_of_gw: 10,
		...overrides,
	};
}

describe("DefCon form games column", () => {
	test("shows and sorts on the eligible games behind the hit rate", () => {
		const players = [
			makeDefconPlayer({
				element: 1,
				web_name: "Gabriel",
				window_games: 5,
				window_defcon_games: 2,
				window_defcon_hits: 2,
				window_defcon_hit_rate: 1,
			}),
			makeDefconPlayer({
				element: 2,
				web_name: "Saliba",
				window_games: 3,
				window_defcon_games: 3,
				window_defcon_hits: 1,
				window_defcon_hit_rate: 1 / 3,
			}),
			makeDefconPlayer({
				element: 3,
				web_name: "Timber",
				window_games: 4,
				window_defcon_games: 1,
				window_defcon_hits: 0,
				window_defcon_hit_rate: 0,
			}),
		];
		render(
			<DataTable
				data={players}
				columns={buildDefconColumns(computeRanges(players, DEFCON_HEAT_KEYS))}
			/>,
		);
		const gamesIndex = screen
			.getAllByRole("columnheader")
			.findIndex((header) => header.textContent?.startsWith("Games"));
		const games = () =>
			screen
				.getAllByRole("row")
				.slice(1)
				.map((row) => within(row).getAllByRole("cell")[gamesIndex].textContent);

		expect(games()).toEqual(["2", "3", "1"]);
		const button = screen.getByRole("button", { name: /^Games/ });
		fireEvent.click(button);
		expect(games()).toEqual(["3", "2", "1"]);
		fireEvent.click(button);
		expect(games()).toEqual(["1", "2", "3"]);
	});
});

describe("player Next 5 fixture strip column", () => {
	test("places Next 5 right after FDR (Next 5) with sorting disabled across all player tables", () => {
		const sampleFixtures = [
			{
				gw: 11,
				opponent_name: "Bournemouth",
				opponent_short_name: "BOU",
				was_home: true,
				fdr: 2,
			},
		];
		const formPlayers = [
			makeFormPlayer({
				element: 1,
				web_name: "Saka",
				as_of_gw: 10,
				next_fixtures: sampleFixtures,
			}),
		];
		const defconPlayers = [
			makeDefconPlayer({
				element: 1,
				web_name: "Gabriel",
				as_of_gw: 10,
				next_fixtures: sampleFixtures,
			}),
		];
		const defconProbPlayers = [
			makeDefconProbPlayer({
				element: 1,
				web_name: "Saliba",
				as_of_gw: 10,
				next_fixtures: sampleFixtures,
			}),
		];

		const tables = [
			() =>
				render(
					<DataTable
						data={formPlayers}
						columns={buildFormColumns(
							computeRanges(formPlayers, FORM_HEAT_KEYS),
							DEFAULT_ATTACKING_METRICS,
						)}
					/>,
				),
			() =>
				render(
					<DataTable
						data={defconPlayers}
						columns={buildDefconColumns(
							computeRanges(defconPlayers, DEFCON_HEAT_KEYS),
						)}
					/>,
				),
			() =>
				render(
					<DataTable
						data={defconProbPlayers}
						columns={buildDefconProbColumns(
							computeRanges(defconProbPlayers, DEFCON_PROB_HEAT_KEYS),
						)}
					/>,
				),
		];

		for (const renderTable of tables) {
			const { unmount } = renderTable();
			const headers = screen
				.getAllByRole("columnheader")
				.map((header) => header.textContent ?? "");
			const fdrIndex = headers.findIndex((text) =>
				text.startsWith("FDR (Next 5)"),
			);
			const next5Index = headers.findIndex((text) => text.startsWith("Next 5"));

			expect(fdrIndex).toBeGreaterThanOrEqual(0);
			expect(next5Index).toBe(fdrIndex + 1);
			expect(
				screen.getByRole("columnheader", { name: /^Next 5/ }),
			).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: /^Next 5/ }),
			).not.toBeInTheDocument();
			expect(screen.getByText("BOU (H)")).toHaveAttribute(
				"title",
				"GW11: Bournemouth (H) - FDR 2",
			);
			unmount();
		}
	});

	test("anchors FixtureStrip at as_of_gw + 1 with BGW gaps, DGW stacks, and empty fallback", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Saka",
				as_of_gw: 10,
				next_fixtures: [
					{
						gw: 12,
						opponent_name: "Bournemouth",
						opponent_short_name: "BOU",
						was_home: true,
						fdr: 2,
					},
					{
						gw: 13,
						opponent_name: "Man City",
						opponent_short_name: "MCI",
						was_home: false,
						fdr: 5,
					},
					{
						gw: 13,
						opponent_name: "Everton",
						opponent_short_name: "EVE",
						was_home: true,
						fdr: 2,
					},
					{
						gw: 15,
						opponent_name: "Chelsea",
						opponent_short_name: "CHE",
						was_home: true,
						fdr: 3,
					},
				],
			}),
			makeFormPlayer({
				element: 2,
				web_name: "EmptyRun",
				as_of_gw: 10,
				next_fixtures: [],
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
		);
		render(<DataTable data={players} columns={columns} />);

		const headers = screen
			.getAllByRole("columnheader")
			.map((header) => header.textContent ?? "");
		const next5Index = headers.findIndex((text) => text.startsWith("Next 5"));
		expect(next5Index).toBeGreaterThanOrEqual(0);

		const sakaRow = screen.getByText("Saka").closest("tr") as HTMLElement;
		const sakaCell = within(sakaRow).getAllByRole("cell")[next5Index];
		expect(
			within(sakaCell).getByRole("list", {
				name: "Upcoming fixtures GW11 to GW15",
			}),
		).toBeInTheDocument();
		expect(
			within(sakaCell).getByTitle("GW11: Blank gameweek"),
		).toHaveTextContent("BGW");
		expect(within(sakaCell).getByText("BOU (H)")).toHaveAttribute(
			"title",
			"GW12: Bournemouth (H) - FDR 2",
		);
		const dgwPill = within(sakaCell).getByTitle(
			"GW13 (DGW): Man City (A) - FDR 5 / Everton (H) - FDR 2",
		);
		expect(within(dgwPill).getByText("MCI (A)")).toBeInTheDocument();
		expect(within(dgwPill).getByText("EVE (H)")).toBeInTheDocument();
		expect(
			within(sakaCell).getByTitle("GW14: Blank gameweek"),
		).toHaveTextContent("BGW");
		expect(within(sakaCell).getByText("CHE (H)")).toHaveAttribute(
			"title",
			"GW15: Chelsea (H) - FDR 3",
		);

		const emptyRow = screen.getByText("EmptyRun").closest("tr") as HTMLElement;
		const emptyCell = within(emptyRow).getAllByRole("cell")[next5Index];
		expect(emptyCell).toHaveTextContent("-");
		expect(within(emptyCell).queryByRole("list")).not.toBeInTheDocument();
	});
});

describe("heatReferenceRows", () => {
	const regulars = [
		makeFormPlayer({ element: 1, web_name: "Saka", window_xgi90: 0.8 }),
		makeFormPlayer({ element: 2, web_name: "Rice", window_xgi90: 0.2 }),
	];
	const cameo = makeFormPlayer({
		element: 3,
		web_name: "Cameo",
		window_minutes: 1,
		window_xgi90: 5.29,
	});
	const unused = makeFormPlayer({
		element: 4,
		web_name: "Unused",
		window_minutes: 0,
		window_xgi90: null,
	});
	const rows = [...regulars, cameo, unused];

	test("keeps a one-minute cameo from stretching the scale at any minutes floor", () => {
		for (const minMinutes of [180, 90, 0]) {
			const { window_xgi90 } = computeRanges(
				heatReferenceRows(rows, minMinutes, 20),
				FORM_HEAT_KEYS,
			);
			expect(window_xgi90).toEqual({ min: 0.2, max: 0.8 });
		}

		// The scale matches a table that never contained the cameo.
		const shadeOf = (players: FormPlayer[], name: string) => {
			const view = render(
				<DataTable
					data={players}
					columns={buildFormColumns(
						computeRanges(heatReferenceRows(players, 0, 20), FORM_HEAT_KEYS),
						DEFAULT_ATTACKING_METRICS,
					)}
				/>,
			);
			const row = screen.getByText(name).closest("tr") as HTMLElement;
			const shade = within(row).getByText("0.80").closest("td")
				?.style.backgroundColor;
			view.unmount();
			return shade;
		};
		expect(shadeOf(regulars, "Saka")).toBeTruthy();
		expect(shadeOf(rows, "Saka")).toBe(shadeOf(regulars, "Saka"));
	});

	test("raises the cohort with a stricter explicit floor", () => {
		const rotation = makeFormPlayer({
			element: 5,
			web_name: "Rotation",
			window_minutes: 200,
		});
		expect(heatReferenceRows([...rows, rotation], 270, 20)).toEqual(regulars);
	});

	test("protects GW1 heat scales from one-minute cameos when default min minutes is zero", () => {
		const gw1Regulars = [
			makeFormPlayer({
				element: 1,
				web_name: "Saka",
				window_minutes: 90,
				window_xgi90: 0.8,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Rice",
				window_minutes: 45,
				window_xgi90: 0.2,
			}),
		];
		const gw1Rows = [...gw1Regulars, cameo, unused];
		expect(heatReferenceRows(gw1Rows, 0, 1)).toEqual(gw1Regulars);
		const { window_xgi90 } = computeRanges(
			heatReferenceRows(gw1Rows, 0, 1),
			FORM_HEAT_KEYS,
		);
		expect(window_xgi90).toEqual({ min: 0.2, max: 0.8 });
	});

	test("falls back to the regular floor before all rows when an explicit floor is unreachable", () => {
		expect(heatReferenceRows(rows, 500, 20)).toEqual(regulars);
		const { window_xgi90 } = computeRanges(
			heatReferenceRows(rows, 500, 20),
			FORM_HEAT_KEYS,
		);
		expect(window_xgi90).toEqual({ min: 0.2, max: 0.8 });
	});

	test("falls back to the chosen floor, then to every row", () => {
		const substitute = makeFormPlayer({
			element: 6,
			web_name: "Substitute",
			window_minutes: 60,
		});
		expect(heatReferenceRows([substitute, cameo], 30, 20)).toEqual([
			substitute,
		]);
		expect(heatReferenceRows([substitute, cameo], 90, 20)).toEqual([
			substitute,
			cameo,
		]);
	});
});

describe("Attacking Form xPts and xPts per million columns", () => {
	test("places xPts and xPts per million immediately after Projected Mins and before Est. xGI Per 90 with heat shading and tooltips", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Salah",
				price: 12.5,
				expected_points: 7.5,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Rogers",
				price: 5.0,
				expected_points: 5.0,
			}),
			makeFormPlayer({
				element: 3,
				web_name: "Blanking",
				price: 6.0,
				expected_points: 0,
			}),
			makeFormPlayer({
				element: 4,
				web_name: "NoXpts",
				price: 7.0,
				expected_points: null,
			}),
			makeFormPlayer({
				element: 5,
				web_name: "ZeroPrice",
				price: 0,
				expected_points: 4.0,
			}),
		];
		const ranges = computeRanges(players, FORM_HEAT_KEYS);
		expect(ranges.expected_points).toEqual({ min: 0, max: 7.5 });
		expect(ranges.expected_points_per_million).toEqual({ min: 0, max: 1.0 });

		const columns = buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS);
		render(<DataTable data={players} columns={columns} />);

		const headers = screen
			.getAllByRole("columnheader")
			.map((header) => header.textContent ?? "");
		const idx = (prefix: string) =>
			headers.findIndex((text) => text.startsWith(prefix));
		expect(idx("Price")).toBe(idx("Projected xGI") - 1);
		expect(idx("Projected xGI")).toBe(idx("Projected Mins") - 1);
		expect(idx("xPts")).toBe(idx("Projected Mins") + 1);
		expect(idx("xPts Per \u00a3m")).toBe(idx("xPts") + 1);
		expect(idx("xPts (3 GW)")).toBe(idx("xPts Per \u00a3m") + 1);
		expect(idx("xPts (5 GW)")).toBe(idx("xPts (3 GW)") + 1);
		expect(idx("xPts (5 GW)")).toBeLessThan(idx("Est. xGI Per 90"));

		const projectedMinsColumn = columns.find(
			(col) => col.id === "projected_minutes",
		);
		expect(projectedMinsColumn?.meta?.tooltip).toMatch(/recency blend/i);

		const xptsColumn = columns.find((col) => col.id === "expected_points");
		expect(xptsColumn?.meta?.tooltip).toMatch(/clean sheets/i);
		expect(xptsColumn?.meta?.tooltip).toMatch(/DefCon/i);
		expect(xptsColumn?.meta?.tooltip).toMatch(/saves/i);

		const xptsPerMColumn = columns.find(
			(col) => col.id === "expected_points_per_million",
		);
		expect(xptsPerMColumn?.meta?.tooltip).toMatch(/divided by price/i);

		const xptsHeader = screen.getAllByRole("columnheader")[idx("xPts")];
		fireEvent.click(
			within(xptsHeader).getByRole("button", { name: "Show explanation" }),
		);
		expect(screen.getByRole("tooltip")).toHaveTextContent(/clean sheets/i);

		const cellFor = (name: string, colIndex: number) => {
			const row = screen.getByText(name).closest("tr") as HTMLElement;
			return within(row).getAllByRole("cell")[colIndex];
		};
		const xptsCol = idx("xPts");
		const xptsPerMCol = idx("xPts Per \u00a3m");

		expect(cellFor("Salah", xptsCol)).toHaveTextContent("7.5");
		expect(cellFor("Salah", xptsPerMCol)).toHaveTextContent("0.60");
		expect(cellFor("Rogers", xptsCol)).toHaveTextContent("5.0");
		expect(cellFor("Rogers", xptsPerMCol)).toHaveTextContent("1.00");
		expect(cellFor("Blanking", xptsCol)).toHaveTextContent("0.0");
		expect(cellFor("Blanking", xptsPerMCol)).toHaveTextContent("0.00");
		expect(cellFor("NoXpts", xptsCol)).toHaveTextContent("-");
		expect(cellFor("NoXpts", xptsPerMCol)).toHaveTextContent("-");
		expect(cellFor("ZeroPrice", xptsCol)).toHaveTextContent("4.0");
		expect(cellFor("ZeroPrice", xptsPerMCol)).toHaveTextContent("-");

		// Heat shading applies to highest values and omits missing values.
		expect(cellFor("Salah", xptsCol).style.backgroundColor).toBeTruthy();
		expect(cellFor("Rogers", xptsPerMCol).style.backgroundColor).toBeTruthy();
		expect(cellFor("NoXpts", xptsCol).style.backgroundColor).toBe("");
		expect(cellFor("NoXpts", xptsPerMCol).style.backgroundColor).toBe("");
	});

	test("sorts xPts and xPts per million with missing values always last in both directions", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Missing",
				price: 6.0,
				expected_points: null,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Premium",
				price: 12.0,
				expected_points: 7.2,
			}),
			makeFormPlayer({
				element: 3,
				web_name: "Budget",
				price: 5.0,
				expected_points: 5.0,
			}),
			makeFormPlayer({
				element: 4,
				web_name: "ZeroPrice",
				price: 0,
				expected_points: 3.0,
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
		);
		render(<DataTable data={players} columns={columns} />);

		const xptsButton = screen.getByRole("button", { name: /^xPts$/ });
		fireEvent.click(xptsButton);
		expect(firstColumnTexts()).toEqual([
			"Premium",
			"Budget",
			"ZeroPrice",
			"Missing",
		]);
		fireEvent.click(xptsButton);
		expect(firstColumnTexts()).toEqual([
			"ZeroPrice",
			"Budget",
			"Premium",
			"Missing",
		]);

		const xptsPerMButton = screen.getByRole("button", {
			name: /^xPts Per \u00a3m$/,
		});
		fireEvent.click(xptsPerMButton);
		expect(firstColumnTexts()).toEqual([
			"Budget",
			"Premium",
			"Missing",
			"ZeroPrice",
		]);
		fireEvent.click(xptsPerMButton);
		expect(firstColumnTexts()).toEqual([
			"Premium",
			"Budget",
			"Missing",
			"ZeroPrice",
		]);
	});

	test("prefers an explicit expected_points_per_million field over derived ratio", () => {
		const explicit = {
			...makeFormPlayer({
				element: 1,
				web_name: "Explicit",
				price: 10.0,
				expected_points: 5.0,
			}),
			expected_points_per_million: 0.75,
		};
		const derived = makeFormPlayer({
			element: 2,
			web_name: "Derived",
			price: 10.0,
			expected_points: 4.0,
		});
		expect(expectedPointsPerMillion(explicit)).toBe(0.75);
		expect(expectedPointsPerMillion(derived)).toBeCloseTo(0.4);
		const ranges = computeRanges([explicit, derived], FORM_HEAT_KEYS);
		expect(ranges.expected_points_per_million).toEqual({ min: 0.4, max: 0.75 });
	});

	test("renders per-component xPts breakdown tooltips on Attacking Form xPts cells", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Salah",
				expected_points: 6.7,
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
			makeFormPlayer({
				element: 2,
				web_name: "Blanking",
				expected_points: 0,
				expected_points_breakdown: {
					appearance: 0,
					goals: 0,
					assists: 0,
					clean_sheet: 0,
					conceded: 0,
					defcon: 0,
					bonus: 0,
					saves: 0,
				},
			}),
			makeFormPlayer({
				element: 3,
				web_name: "NoBreakdown",
				expected_points: 4.1,
				expected_points_breakdown: null,
			}),
			makeFormPlayer({
				element: 4,
				web_name: "MissingXpts",
				expected_points: null,
				expected_points_breakdown: {
					appearance: 2.0,
					goals: 1.0,
					assists: 0,
					clean_sheet: 0,
					conceded: 0,
					defcon: 0,
					bonus: 0,
					saves: 0,
				},
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
		);
		render(<DataTable data={players} columns={columns} />);

		const xptsIdx = screen
			.getAllByRole("columnheader")
			.findIndex((header) => header.textContent?.startsWith("xPts"));
		const xptsCellFor = (name: string) => {
			const row = screen.getByText(name).closest("tr") as HTMLElement;
			return within(row).getAllByRole("cell")[xptsIdx];
		};

		expect(within(xptsCellFor("Salah")).getByText("6.7")).toHaveAttribute(
			"title",
			"xPts breakdown: App 1.9, Goals 2.4, Assists 1.1, CS 0.4, Conceded -0.3, DefCon 0.5, Bonus 0.7",
		);
		expect(within(xptsCellFor("Blanking")).getByText("0.0")).toHaveAttribute(
			"title",
			"xPts breakdown: 0.0 (no projected returns)",
		);
		expect(
			within(xptsCellFor("NoBreakdown")).getByText("4.1"),
		).not.toHaveAttribute("title");
		expect(
			within(xptsCellFor("MissingXpts")).getByText("-"),
		).not.toHaveAttribute("title");
	});

	test("places xPts (3 GW) and xPts (5 GW) after xPts per million with heat shading, tooltips, and null-last sorting", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Missing",
				expected_points_3gw: null,
				expected_points_5gw: null,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Salah",
				expected_points_3gw: 21.4,
				expected_points_5gw: 34.8,
			}),
			makeFormPlayer({
				element: 3,
				web_name: "Saka",
				expected_points_3gw: 14.2,
				expected_points_5gw: 26.5,
			}),
			makeFormPlayer({
				element: 4,
				web_name: "Blanking",
				expected_points_3gw: 0,
				expected_points_5gw: 0,
			}),
			makeFormPlayer({
				element: 5,
				web_name: "NaNVal",
				expected_points_3gw: Number.NaN,
				expected_points_5gw: Number.NaN,
			}),
		];
		const ranges = computeRanges(players, FORM_HEAT_KEYS);
		expect(ranges.expected_points_3gw).toEqual({ min: 0, max: 21.4 });
		expect(ranges.expected_points_5gw).toEqual({ min: 0, max: 34.8 });

		const columns = buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS);
		render(<DataTable data={players} columns={columns} />);

		const headers = screen
			.getAllByRole("columnheader")
			.map((header) => header.textContent ?? "");
		const idx = (prefix: string) =>
			headers.findIndex((text) => text.startsWith(prefix));
		const col3 = idx("xPts (3 GW)");
		const col5 = idx("xPts (5 GW)");
		expect(col3).toBe(idx("xPts Per \u00a3m") + 1);
		expect(col5).toBe(col3 + 1);
		expect(col5).toBeLessThan(idx("Est. xGI Per 90"));

		const col3Def = columns.find((col) => col.id === "expected_points_3gw");
		const col5Def = columns.find((col) => col.id === "expected_points_5gw");
		expect(col3Def?.meta?.tooltip).toMatch(/next 3 gameweeks/i);
		expect(col5Def?.meta?.tooltip).toMatch(/next 5 gameweeks/i);

		const col3Header = screen.getAllByRole("columnheader")[col3];
		fireEvent.click(
			within(col3Header).getByRole("button", { name: "Show explanation" }),
		);
		expect(screen.getByRole("tooltip")).toHaveTextContent(/next 3 gameweeks/i);

		const cellFor = (name: string, colIndex: number) => {
			const row = screen.getByText(name).closest("tr") as HTMLElement;
			return within(row).getAllByRole("cell")[colIndex];
		};

		expect(cellFor("Salah", col3)).toHaveTextContent("21.4");
		expect(cellFor("Salah", col5)).toHaveTextContent("34.8");
		expect(cellFor("Saka", col3)).toHaveTextContent("14.2");
		expect(cellFor("Saka", col5)).toHaveTextContent("26.5");
		expect(cellFor("Blanking", col3)).toHaveTextContent("0.0");
		expect(cellFor("Blanking", col5)).toHaveTextContent("0.0");
		expect(cellFor("Missing", col3)).toHaveTextContent("-");
		expect(cellFor("Missing", col5)).toHaveTextContent("-");
		expect(cellFor("NaNVal", col3)).toHaveTextContent("-");
		expect(cellFor("NaNVal", col5)).toHaveTextContent("-");

		// Heat shading applies to populated values and omits missing/NaN cells.
		expect(cellFor("Salah", col3).style.backgroundColor).toBeTruthy();
		expect(cellFor("Salah", col5).style.backgroundColor).toBeTruthy();
		expect(cellFor("Missing", col3).style.backgroundColor).toBe("");
		expect(cellFor("Missing", col5).style.backgroundColor).toBe("");
		expect(cellFor("NaNVal", col3).style.backgroundColor).toBe("");
		expect(cellFor("NaNVal", col5).style.backgroundColor).toBe("");

		const btn3 = screen.getByRole("button", { name: /^xPts \(3 GW\)$/ });
		fireEvent.click(btn3);
		expect(firstColumnTexts()).toEqual([
			"Salah",
			"Saka",
			"Blanking",
			"Missing",
			"NaNVal",
		]);
		fireEvent.click(btn3);
		expect(firstColumnTexts()).toEqual([
			"Blanking",
			"Saka",
			"Salah",
			"Missing",
			"NaNVal",
		]);

		const btn5 = screen.getByRole("button", { name: /^xPts \(5 GW\)$/ });
		fireEvent.click(btn5);
		expect(firstColumnTexts()).toEqual([
			"Salah",
			"Saka",
			"Blanking",
			"Missing",
			"NaNVal",
		]);
		fireEvent.click(btn5);
		expect(firstColumnTexts()).toEqual([
			"Blanking",
			"Saka",
			"Salah",
			"Missing",
			"NaNVal",
		]);
	});
});

describe("actual comparison columns", () => {
	const ids = (columns: ReturnType<typeof buildFormColumns>) =>
		columns.map((column) => column.id);

	test("pins all sixteen actual comparison keys in FORM_HEAT_KEYS", () => {
		for (const key of [
			"window_goals",
			"window_goals_minus_xg",
			"window_goals90",
			"window_goals_minus_xg90",
			"season_goals",
			"season_goals_minus_xg",
			"season_goals90",
			"season_goals_minus_xg90",
			"window_assists",
			"window_assists_minus_xa",
			"window_assists90",
			"window_assists_minus_xa90",
			"season_assists",
			"season_assists_minus_xa",
			"season_assists90",
			"season_assists_minus_xa90",
		]) {
			expect(FORM_HEAT_KEYS).toContain(key);
		}
	});

	test("are hidden by default and shown per comparison when enabled", () => {
		const ranges = computeRanges([], FORM_HEAT_KEYS);
		expect(
			ids(buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS)),
		).not.toContain("window_goals_minus_xg");
		expect(
			ids(buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS)),
		).not.toContain("window_goals90");

		const goalsOnly = ids(
			buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS, undefined, {
				goals: true,
				assists: false,
			}),
		);
		expect(goalsOnly).toContain("window_goals");
		expect(goalsOnly).toContain("window_goals90");
		expect(goalsOnly).toContain("season_goals_minus_xg");
		expect(goalsOnly).toContain("season_goals_minus_xg90");
		expect(goalsOnly).not.toContain("window_assists");
		expect(goalsOnly).not.toContain("window_assists90");

		const both = ids(
			buildFormColumns(ranges, DEFAULT_ATTACKING_METRICS, undefined, {
				goals: true,
				assists: true,
			}),
		);
		for (const id of [
			"window_goals",
			"window_goals_minus_xg",
			"window_goals90",
			"window_goals_minus_xg90",
			"season_goals",
			"season_goals_minus_xg",
			"season_goals90",
			"season_goals_minus_xg90",
			"window_assists",
			"window_assists_minus_xa",
			"window_assists90",
			"window_assists_minus_xa90",
			"season_assists",
			"season_assists_minus_xa",
			"season_assists90",
			"season_assists_minus_xa90",
		]) {
			expect(both).toContain(id);
		}
	});

	test("render counts, per-90 rates, and signed deltas with diverging delta shading", () => {
		const players = [
			makeFormPlayer({
				element: 1,
				web_name: "Over",
				window_goals: 3,
				window_goals90: 0.75,
				window_goals_minus_xg: 1.2,
				window_goals_minus_xg90: 0.35,
				season_goals: 8,
				season_goals90: 0.64,
				season_goals_minus_xg: 0,
				season_goals_minus_xg90: 0,
				window_assists: 2,
				window_assists90: 0.45,
				window_assists_minus_xa: 0.6,
				window_assists_minus_xa90: 0.15,
				season_assists: 5,
				season_assists90: 0.38,
				season_assists_minus_xa: -0.4,
				season_assists_minus_xa90: -0.09,
			}),
			makeFormPlayer({
				element: 2,
				web_name: "Under",
				window_goals: 0,
				window_goals90: 0.1,
				window_goals_minus_xg: -1.1,
				window_goals_minus_xg90: -0.32,
				season_goals: 1,
				season_goals90: 0.12,
				season_goals_minus_xg: -0.5,
				season_goals_minus_xg90: -0.14,
				window_assists: 0,
				window_assists90: 0.05,
				window_assists_minus_xa: -0.5,
				window_assists_minus_xa90: -0.12,
				season_assists: 1,
				season_assists90: 0.08,
				season_assists_minus_xa: 0.7,
				season_assists_minus_xa90: 0.18,
			}),
		];
		const columns = buildFormColumns(
			computeRanges(players, FORM_HEAT_KEYS),
			DEFAULT_ATTACKING_METRICS,
			undefined,
			{ goals: true, assists: true },
		);
		render(<DataTable data={players} columns={columns} />);
		expect(
			screen.getByRole("button", { name: "Window Goals" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Window Goals Per 90" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Window Goals +/- xG" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Window Goals +/- xG Per 90" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Window Assists Per 90" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Season Assists +/- xA Per 90" }),
		).toBeInTheDocument();

		const cellBg = (text: string) =>
			screen.getByText(text).closest("td")?.style.backgroundColor ?? "";

		// Counts format as integers and use sequential green shading.
		expect(cellBg("8")).toContain("rgba(34, 197, 94");
		expect(cellBg("5")).toContain("rgba(34, 197, 94");
		// Per-90 rates format to two decimals and use sequential green shading.
		expect(cellBg("0.75")).toContain("rgba(34, 197, 94");
		expect(cellBg("0.45")).toContain("rgba(34, 197, 94");
		// Deltas (total and per-90) use zero-centred diverging green/red shading.
		expect(cellBg("+1.20")).toContain("rgba(34, 197, 94");
		expect(cellBg("+0.35")).toContain("rgba(34, 197, 94");
		expect(cellBg("-1.10")).toContain("rgba(239, 68, 68");
		expect(cellBg("-0.32")).toContain("rgba(239, 68, 68");
		expect(cellBg("+0.60")).toContain("rgba(34, 197, 94");
		expect(cellBg("-0.09")).toContain("rgba(239, 68, 68");
		// Zero delta sits at the neutral centre with no tint.
		const headerCells = Array.from(document.querySelectorAll("thead th"));
		const overRow = screen.getByText("Over").closest("tr");
		expect(overRow).not.toBeNull();
		const overCells = Array.from(
			(overRow as HTMLTableRowElement).querySelectorAll("td"),
		);
		for (const header of [
			"Season Goals +/- xG",
			"Season Goals +/- xG Per 90",
		]) {
			const th = screen.getByRole("button", { name: header }).closest("th");
			expect(th).not.toBeNull();
			const idx = headerCells.indexOf(th as HTMLTableCellElement);
			expect(idx).toBeGreaterThan(-1);
			expect(overCells[idx]?.textContent).toBe("0.00");
			expect(overCells[idx]?.style.backgroundColor).toBe("");
		}
	});
});
