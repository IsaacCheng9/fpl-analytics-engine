import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { cloneElement, isValidElement, type ReactNode, useState } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import type {
	ClubForm,
	FormPlayer,
	PlayerDetail,
	PlayerGameweek,
	UpcomingFixture,
} from "../api";
import { createQueryClient } from "../queryClient";
import type { PlayerOption } from "./PlayerCombobox";
import { PlayerComparePanel } from "./PlayerComparePanel";
import { PlayerPanel } from "./PlayerPanel";

vi.mock("recharts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("recharts")>();
	return {
		...actual,
		// Supply fixed dimensions in jsdom so Recharts renders SVG series.
		ResponsiveContainer: ({ children }: { children: ReactNode }) =>
			isValidElement<{ width?: number; height?: number }>(children)
				? cloneElement(children, { width: 500, height: 180 })
				: children,
	};
});

const options: PlayerOption[] = [
	{ element: 1, web_name: "Mbeumo", position: "MID", team_name: "Man Utd" },
	{ element: 2, web_name: "Saka", position: "MID", team_name: "Arsenal" },
];

const leftFixtures: UpcomingFixture[] = [
	{
		gw: 11,
		opponent_name: "Bournemouth",
		opponent_short_name: "BOU",
		was_home: true,
		fdr: 2,
	},
	{
		gw: 13,
		opponent_name: "Chelsea",
		opponent_short_name: "CHE",
		was_home: false,
		fdr: 4,
	},
];

const rightFixtures: UpcomingFixture[] = [
	{
		gw: 11,
		opponent_name: "Everton",
		opponent_short_name: "EVE",
		was_home: false,
		fdr: 2,
	},
	{
		gw: 11,
		opponent_name: "Fulham",
		opponent_short_name: "FUL",
		was_home: true,
		fdr: 2,
	},
];

function makeGameweek(
	round: number,
	overrides: Partial<PlayerGameweek> = {},
): PlayerGameweek {
	return {
		round,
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

function makeDetail(
	element: number,
	webName: string,
	teamName: string | null,
	gameweeks: PlayerGameweek[],
	{
		asOfGw = 5,
		nextFixtures = [],
	}: { asOfGw?: number; nextFixtures?: UpcomingFixture[] } = {},
): PlayerDetail {
	return {
		element,
		code: element * 100,
		as_of_gw: asOfGw,
		web_name: webName,
		position: "MID",
		team_name: teamName,
		rolling_window: 5,
		selected_season: "2026-27",
		available_seasons: ["2026-27"],
		next_fixtures: nextFixtures,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		gameweeks,
		seasons: [],
	};
}

function makeFormPlayer(
	element: number,
	webName: string,
	teamName: string,
	nextFixtures: UpcomingFixture[],
	avgFdr: number,
): FormPlayer {
	return {
		element,
		web_name: webName,
		position: "MID",
		team_name: teamName,
		price: 9.0,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.5,
		window_xa90: 0.3,
		window_xgi90: 0.8,
		season_xg90: 0.45,
		season_xa90: 0.25,
		season_xgi90: 0.7,
		delta_xg90: 0.05,
		delta_xa90: 0.05,
		delta_xgi90: 0.1,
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
		est_xg90: 0.48,
		est_xa90: 0.28,
		est_xgi90: 0.76,
		projected_minutes: 85,
		projected_xgi: 0.72,
		window_xg90_per_million: 0.055,
		window_xa90_per_million: 0.033,
		window_xgi90_per_million: 0.089,
		season_points_per_million: 7.5,
		window_start_rate: 1.0,
		window_mins_per_appearance: 90,
		upcoming_fixtures: nextFixtures.length,
		avg_fdr: avgFdr,
		next_fixture_gw: 11,
		next_opponent_name: nextFixtures[0]?.opponent_name ?? null,
		next_was_home: nextFixtures[0]?.was_home ?? null,
		next_fdr: nextFixtures[0]?.fdr ?? null,
		next_fixtures: nextFixtures,
		current_ownership: 25,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		as_of_gw: 10,
	};
}

function renderCompare({
	leftElement = 1,
	rightElement = 2,
	asOfGw = 5,
	clubForms = [],
	onLeftChange,
	onRightChange,
	onSwap,
	onOpenPlayer = vi.fn(),
}: {
	leftElement?: number | null;
	rightElement?: number | null;
	asOfGw?: number | null;
	clubForms?: ClubForm[];
	onLeftChange?: (element: number | null) => void;
	onRightChange?: (element: number | null) => void;
	onSwap?: () => void;
	onOpenPlayer?: (element: number) => void;
} = {}) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});

	function Wrapper() {
		const [left, setLeft] = useState<number | null>(leftElement);
		const [right, setRight] = useState<number | null>(rightElement);
		return (
			<PlayerComparePanel
				playerOptions={options}
				formPlayers={[]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={clubForms}
				contextLoading={false}
				contextError={false}
				leftElement={left}
				rightElement={right}
				window={5}
				asOfGw={asOfGw}
				latestGw={5}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={(element) => {
					onLeftChange?.(element);
					setLeft(element);
				}}
				onRightChange={(element) => {
					onRightChange?.(element);
					setRight(element);
				}}
				onSwap={() => {
					onSwap?.();
					setLeft(right);
					setRight(left);
				}}
				onOpenPlayer={onOpenPlayer}
				onClose={() => {}}
			/>
		);
	}

	render(
		<QueryClientProvider client={client}>
			<Wrapper />
		</QueryClientProvider>,
	);

	return { onOpenPlayer };
}

beforeEach(() => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			const detail = url.includes("/api/players/1?")
				? makeDetail(1, "Mbeumo", "Man Utd", [
						makeGameweek(1, { rolling_xgi90: 0.4, rolling_defcon: 7 }),
						makeGameweek(2, { rolling_xgi90: 0.55, rolling_defcon: 8.5 }),
					])
				: makeDetail(2, "Saka", "Arsenal", [
						makeGameweek(1, { rolling_xgi90: 0.65, rolling_defcon: 5 }),
						makeGameweek(2, { rolling_xgi90: 0.72, rolling_defcon: 6 }),
					]);
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);
});

test("renders overlaid rolling trend charts and legend when two players are loaded", async () => {
	renderCompare();

	const trendsSection = await screen.findByRole("region", {
		name: "Rolling Trend Comparison",
	});
	const xgiHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling xGI Per 90",
	});
	const defconHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling DefCon (Mean Per Game)",
	});
	expect(xgiHeading).toBeInTheDocument();
	expect(defconHeading).toBeInTheDocument();
	expect(within(trendsSection).getByText("Mbeumo")).toBeInTheDocument();
	expect(within(trendsSection).getByText("Saka")).toBeInTheDocument();
	expect(
		within(trendsSection).queryByText(
			"No rolling data available for either player.",
		),
	).not.toBeInTheDocument();

	const xgiStrokes = Array.from(
		xgiHeading.parentElement?.querySelectorAll("path.recharts-line-curve") ??
			[],
	).map((path) => path.getAttribute("stroke"));
	const defconStrokes = Array.from(
		defconHeading.parentElement?.querySelectorAll("path.recharts-line-curve") ??
			[],
	).map((path) => path.getAttribute("stroke"));
	expect(xgiStrokes).toEqual(["#2563eb", "#ea580c"]);
	expect(defconStrokes).toEqual(["#2563eb", "#ea580c"]);
});

test("shows an empty note when neither player has rolling data and plots only the populated series when one has data", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			const detail = url.includes("/api/players/1?")
				? makeDetail(1, "Mbeumo", "Man Utd", [
						makeGameweek(1, { rolling_xgi90: 0.4, rolling_defcon: null }),
						makeGameweek(2, { rolling_xgi90: 0.5, rolling_defcon: null }),
					])
				: makeDetail(2, "Saka", "Arsenal", [
						makeGameweek(1, { rolling_xgi90: null, rolling_defcon: null }),
						makeGameweek(2, { rolling_xgi90: null, rolling_defcon: null }),
					]);
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);

	renderCompare();

	const trendsSection = await screen.findByRole("region", {
		name: "Rolling Trend Comparison",
	});
	const xgiHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling xGI Per 90",
	});
	const defconHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling DefCon (Mean Per Game)",
	});

	// DefCon has no values for either player, while xGI plots only Mbeumo.
	const xgiStrokes = Array.from(
		xgiHeading.parentElement?.querySelectorAll("path.recharts-line-curve") ??
			[],
	).map((path) => path.getAttribute("stroke"));
	expect(xgiStrokes).toEqual(["#2563eb"]);
	expect(
		within(defconHeading.parentElement as HTMLElement).getByText(
			"No rolling data available for either player.",
		),
	).toBeInTheDocument();
	expect(
		defconHeading.parentElement?.querySelectorAll("path.recharts-line-curve"),
	).toHaveLength(0);
});

test("breaks a trend line across gameweeks the player missed", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const isLeft = String(input).includes("/api/players/1?");
			const rounds = isLeft ? [1, 2, 4, 5] : [1, 2, 3, 4, 5];
			return Promise.resolve(
				Response.json(
					makeDetail(
						isLeft ? 1 : 2,
						isLeft ? "Mbeumo" : "Saka",
						"Arsenal",
						rounds.map((round) =>
							makeGameweek(round, { rolling_xgi90: 0.4, rolling_defcon: 7 }),
						),
					),
				),
			);
		}),
	);
	renderCompare();

	const heading = await screen.findByRole("heading", {
		name: "Rolling xGI Per 90",
	});
	const segments = Array.from(
		heading.parentElement?.querySelectorAll("path.recharts-line-curve") ?? [],
	).map((path) => path.getAttribute("d")?.match(/M/g)?.length);
	expect(segments).toEqual([2, 1]);
});

test("swaps left and right players", async () => {
	const onSwap = vi.fn();
	renderCompare({ onSwap });

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await within(dialog).findByRole("region", {
		name: "Rolling Trend Comparison",
	});

	expect(within(dialog).getByLabelText("First Player")).toHaveValue(
		"Mbeumo - Man Utd - MID",
	);
	expect(within(dialog).getByLabelText("Second Player")).toHaveValue(
		"Saka - Arsenal - MID",
	);

	const swapButton = within(dialog).getByRole("button", { name: "Swap" });
	expect(swapButton).toBeEnabled();
	fireEvent.click(swapButton);

	expect(onSwap).toHaveBeenCalledTimes(1);
	expect(within(dialog).getByLabelText("First Player")).toHaveValue(
		"Saka - Arsenal - MID",
	);
	expect(within(dialog).getByLabelText("Second Player")).toHaveValue(
		"Mbeumo - Man Utd - MID",
	);

	const headers = within(dialog).getAllByRole("columnheader");
	expect(headers[1]).toHaveTextContent("Saka");
	expect(headers[2]).toHaveTextContent("Mbeumo");
});

test("traps Tab inside the dialog", async () => {
	renderCompare();
	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	const lastButton = await within(dialog).findByRole("button", {
		name: "Saka",
	});
	const close = within(dialog).getByRole("button", { name: "Close" });

	close.focus();
	fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
	expect(dialog).toContainElement(document.activeElement as HTMLElement);
	expect(close).not.toHaveFocus();
	expect(
		lastButton.compareDocumentPosition(document.activeElement as Element) &
			Node.DOCUMENT_POSITION_PRECEDING,
	).toBe(0);
	fireEvent.keyDown(document.activeElement as Element, { key: "Tab" });
	expect(close).toHaveFocus();
});

test("disables Swap when only one player is selected", () => {
	renderCompare({ leftElement: 1, rightElement: null });
	expect(screen.getByRole("button", { name: "Swap" })).toBeDisabled();
});

test("opens player detail when clicking either player column header", async () => {
	const onOpenPlayer = vi.fn();
	renderCompare({ onOpenPlayer });

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	const leftButton = await within(dialog).findByRole("button", {
		name: "Mbeumo",
	});
	const rightButton = within(dialog).getByRole("button", { name: "Saka" });
	expect(leftButton).toHaveAttribute("title", "Open player detail");
	expect(rightButton).toHaveAttribute("title", "Open player detail");

	fireEvent.click(leftButton);
	fireEvent.click(rightButton);

	expect(onOpenPlayer).toHaveBeenNthCalledWith(1, 1);
	expect(onOpenPlayer).toHaveBeenNthCalledWith(2, 2);
});

test("renders both players' 5-GW fixture strips side by side in the Fixtures section", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			const detail = url.includes("/players/1")
				? makeDetail(1, "Saka", "Arsenal", [], {
						asOfGw: 10,
						nextFixtures: leftFixtures,
					})
				: makeDetail(2, "Palmer", "Chelsea", [], {
						asOfGw: 10,
						nextFixtures: rightFixtures,
					});
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);

	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<PlayerComparePanel
				playerOptions={[
					{
						element: 1,
						web_name: "Saka",
						position: "MID",
						team_name: "Arsenal",
					},
					{
						element: 2,
						web_name: "Palmer",
						position: "MID",
						team_name: "Chelsea",
					},
				]}
				formPlayers={[
					makeFormPlayer(1, "Saka", "Arsenal", leftFixtures, 3.0),
					makeFormPlayer(2, "Palmer", "Chelsea", rightFixtures, 2.0),
				]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={[]}
				contextLoading={false}
				contextError={false}
				leftElement={1}
				rightElement={2}
				window={5}
				asOfGw={10}
				latestGw={10}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={() => {}}
				onRightChange={() => {}}
				onSwap={() => {}}
				onOpenPlayer={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>,
	);

	const dialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	const row = (await within(dialog).findByText("Next 5 Fixtures")).closest(
		"tr",
	);
	expect(row).not.toBeNull();
	expect(within(dialog).getByText("Fixtures")).toBeInTheDocument();

	const cells = within(row as HTMLElement).getAllByRole("cell");
	expect(within(cells[0]).getByText("BOU (H)")).toHaveAttribute(
		"title",
		"GW11: Bournemouth (H) - FDR 2",
	);
	expect(within(cells[0]).getByText("CHE (A)")).toHaveAttribute(
		"title",
		"GW13: Chelsea (A) - FDR 4",
	);
	expect(within(cells[0]).getAllByText("BGW")).toHaveLength(3);

	expect(within(cells[1]).getByText("EVE (A)")).toBeInTheDocument();
	expect(within(cells[1]).getByText("FUL (H)")).toBeInTheDocument();
	expect(within(cells[1]).getByText("EVE (A)").parentElement).toHaveAttribute(
		"title",
		"GW11 (DGW): Everton (A) - FDR 2 / Fulham (H) - FDR 2",
	);
});

test("caps the compare window selector to gameweeks played and clamps oversized window props", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<PlayerComparePanel
				playerOptions={options}
				formPlayers={[]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={[]}
				contextLoading={false}
				contextError={false}
				leftElement={1}
				rightElement={2}
				window={10}
				asOfGw={3}
				latestGw={5}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={() => {}}
				onRightChange={() => {}}
				onSwap={() => {}}
				onOpenPlayer={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>,
	);

	const dialog = await screen.findByRole("dialog", {
		name: "Compare Players",
	});
	const windowSelect = within(dialog).getByLabelText("Window (Gameweeks)");
	const optionValues = within(windowSelect)
		.getAllByRole("option")
		.map((option) => option.textContent);

	expect(optionValues).toEqual(["2", "3"]);
	expect(windowSelect).toHaveValue("3");
	expect(
		within(dialog).getByText("As Of GW 3, Window 3 Gameweeks"),
	).toBeInTheDocument();
	await waitFor(() => {
		const calls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
		expect(calls).toContain("/api/players/1?window=3&as_of_gw=3");
		expect(calls).toContain("/api/players/2?window=3&as_of_gw=3");
	});
});

test("renders per-side no-appearances notice and dashes for metadata-only 200 detail", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			const detail = url.includes("/api/players/1?")
				? makeDetail(1, "Mbeumo", "Man Utd", [], { asOfGw: 2 })
				: makeDetail(
						2,
						"Saka",
						"Arsenal",
						[
							makeGameweek(1, {
								total_points: 9,
								rolling_xgi90: 0.65,
								rolling_defcon: 5,
							}),
							makeGameweek(2, {
								total_points: 6,
								rolling_xgi90: 0.72,
								rolling_defcon: 6,
							}),
						],
						{ asOfGw: 2 },
					);
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);

	renderCompare({ asOfGw: 2 });

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	const trendsSection = await within(dialog).findByRole("region", {
		name: "Rolling Trend Comparison",
	});
	expect(
		within(dialog).queryByText("Failed to load player comparison."),
	).not.toBeInTheDocument();

	const headers = within(dialog).getAllByRole("columnheader");
	expect(
		within(headers[1]).getByText("No gameweek data by GW 2"),
	).toBeInTheDocument();
	expect(
		within(headers[2]).queryByText("No gameweek data by GW 2"),
	).not.toBeInTheDocument();

	const seasonPointsRow = within(dialog)
		.getByText("Season Points")
		.closest("tr") as HTMLElement;
	const cells = within(seasonPointsRow).getAllByRole("cell");
	expect(cells[0]).toHaveTextContent("-");
	expect(cells[1]).toHaveTextContent("15");

	const xgiHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling xGI Per 90",
	});
	const xgiStrokes = Array.from(
		xgiHeading.parentElement?.querySelectorAll("path.recharts-line-curve") ??
			[],
	).map((path) => path.getAttribute("stroke"));
	expect(xgiStrokes).toEqual(["#ea580c"]);
});

test("never fills a historical detail's unknown club from the present-day option", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const detail = String(input).includes("/api/players/1?")
				? makeDetail(1, "Mbeumo", null, [], { asOfGw: 2 })
				: makeDetail(2, "Saka", "Arsenal", [makeGameweek(1)], { asOfGw: 2 });
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);
	const clubForms = ["Man Utd", "Arsenal"].map(
		(team_name) =>
			({
				team_name,
				as_of_gw: 2,
				avg_fdr: 3.4,
				upcoming_fixtures: 5,
				window_xg_per_match: 1.75,
			}) as ClubForm,
	);

	renderCompare({ asOfGw: 2, clubForms });

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	await within(dialog).findByText("No gameweek data by GW 2");
	const cells = (label: string) =>
		within(
			within(dialog).getByText(label).closest("tr") as HTMLElement,
		).getAllByRole("cell");
	for (const [label, expected] of [
		["Team", "Arsenal"],
		["FDR (Next 5)", "3.4"],
		["Upcoming Fixtures", "5"],
	]) {
		expect(cells(label)[0], label).toHaveTextContent(/^-$/);
		expect(cells(label)[1], label).toHaveTextContent(expected);
	}
});

test("handles an independent 404 on one side without failing the comparison modal", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/players/1?")) {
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
			return Promise.resolve(
				new Response(
					JSON.stringify(
						makeDetail(
							2,
							"Saka",
							"Arsenal",
							[
								makeGameweek(1, {
									total_points: 11,
									rolling_xgi90: 0.72,
									rolling_defcon: 6,
								}),
							],
							{ asOfGw: 1 },
						),
					),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}),
	);

	renderCompare({ asOfGw: 1 });

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	const trendsSection = await within(dialog).findByRole("region", {
		name: "Rolling Trend Comparison",
	});
	expect(
		within(dialog).queryByText("Failed to load player comparison."),
	).not.toBeInTheDocument();

	const headers = within(dialog).getAllByRole("columnheader");
	expect(within(headers[1]).getByText("Mbeumo")).toBeInTheDocument();
	expect(
		within(headers[1]).getByText("No gameweek data by GW 1"),
	).toBeInTheDocument();
	expect(
		within(headers[2]).queryByText("No gameweek data by GW 1"),
	).not.toBeInTheDocument();

	const teamRow = within(dialog).getByText("Team").closest("tr") as HTMLElement;
	expect(within(teamRow).getAllByRole("cell")[0]).toHaveTextContent("Man Utd");

	const seasonPointsRow = within(dialog)
		.getByText("Season Points")
		.closest("tr") as HTMLElement;
	const cells = within(seasonPointsRow).getAllByRole("cell");
	expect(cells[0]).toHaveTextContent("-");
	expect(cells[1]).toHaveTextContent("11");

	const xgiHeading = within(trendsSection).getByRole("heading", {
		name: "Rolling xGI Per 90",
	});
	expect(
		within(xgiHeading.parentElement as HTMLElement).queryByText(
			"No rolling data available for either player.",
		),
	).not.toBeInTheDocument();
	const xgiDotFills = Array.from(
		xgiHeading.parentElement?.querySelectorAll("circle.recharts-dot") ?? [],
	).map((dot) => dot.getAttribute("fill"));
	expect(xgiDotFills).toEqual(["#ea580c"]);
});

test("clears an unknown Compare player ID via onLeftChange when detail returns 404", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			if (String(input).includes("/api/players/999999?")) {
				return Promise.resolve(
					new Response(JSON.stringify({ detail: "Player not found" }), {
						status: 404,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(
					JSON.stringify(makeDetail(2, "Saka", "Arsenal", [makeGameweek(1)])),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}),
	);

	const onLeftChange = vi.fn();
	const onRightChange = vi.fn();
	renderCompare({
		leftElement: 999999,
		rightElement: 2,
		onLeftChange,
		onRightChange,
	});

	await waitFor(() => {
		expect(onLeftChange).toHaveBeenCalledWith(null);
	});
	expect(onRightChange).not.toHaveBeenCalled();
});

test("still renders the whole-panel error state on non-404 player detail failures", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/players/1?")) {
				return Promise.resolve(
					new Response(JSON.stringify({ detail: "Internal server error" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(
					JSON.stringify(makeDetail(2, "Saka", "Arsenal", [makeGameweek(1)])),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}),
	);

	renderCompare();

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	expect(
		await within(dialog).findByText("Failed to load player comparison."),
	).toBeInTheDocument();
	expect(
		within(dialog).getByRole("button", { name: "Retry" }),
	).toBeInTheDocument();
});

test("refetches compared player details when latestGw or liveSeason advances", async () => {
	let currentGw = 16;
	const fetchSpy = vi.fn((input: RequestInfo | URL) => {
		const url = String(input);
		const element = url.includes("/api/players/1?") ? 1 : 2;
		const webName = element === 1 ? "Mbeumo" : "Saka";
		const teamName = element === 1 ? "Man Utd" : "Arsenal";
		return Promise.resolve(
			new Response(
				JSON.stringify(
					makeDetail(element, webName, teamName, [makeGameweek(currentGw)], {
						asOfGw: currentGw,
					}),
				),
				{
					status: 200,
					headers: { "Content-Type": "application/json" },
				},
			),
		);
	});
	vi.stubGlobal("fetch", fetchSpy);

	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
		},
	});
	const renderPanel = (latestGw: number, liveSeason: string) => (
		<QueryClientProvider client={client}>
			<PlayerComparePanel
				playerOptions={options}
				formPlayers={[]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={[]}
				contextLoading={false}
				contextError={false}
				leftElement={1}
				rightElement={2}
				window={5}
				asOfGw={null}
				latestGw={latestGw}
				liveSeason={liveSeason}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={() => {}}
				onRightChange={() => {}}
				onSwap={() => {}}
				onOpenPlayer={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>
	);

	const view = render(renderPanel(16, "2026-27"));
	await waitFor(() => {
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	currentGw = 17;
	view.rerender(renderPanel(17, "2026-27"));
	await waitFor(() => {
		expect(fetchSpy).toHaveBeenCalledTimes(4);
	});

	view.rerender(renderPanel(17, "2027-28"));
	await waitFor(() => {
		expect(fetchSpy).toHaveBeenCalledTimes(6);
	});

	client.clear();
});

test("shares cached player details with Player Detail in both directions", async () => {
	const meta = { season: "2026-27", latest_gw: 16, data_status: "ready" };
	const fetchSpy = vi.fn((input: RequestInfo | URL) => {
		const url = String(input);
		const body =
			url === "/api/"
				? meta
				: url.includes("/api/players/1?")
					? makeDetail(1, "Mbeumo", "Man Utd", [makeGameweek(16)])
					: makeDetail(2, "Saka", "Arsenal", [makeGameweek(16)]);
		return Promise.resolve(
			new Response(JSON.stringify(body), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		);
	});
	vi.stubGlobal("fetch", fetchSpy);
	const detailRequests = () =>
		fetchSpy.mock.calls
			.map(([input]) => String(input))
			.filter((url) => url.includes("/api/players/"));

	const client = createQueryClient();
	const renderDetail = (
		element: number,
		asOfGw: number | null,
		season: string | null = null,
	) => (
		<QueryClientProvider client={client}>
			<PlayerPanel
				element={element}
				window={5}
				season={season}
				asOfGw={asOfGw}
				onWindowChange={() => {}}
				onSeasonChange={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>
	);
	const renderComparison = (asOfGw: number | null) => (
		<QueryClientProvider client={client}>
			<PlayerComparePanel
				playerOptions={options}
				formPlayers={[]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={[]}
				contextLoading={false}
				contextError={false}
				leftElement={1}
				rightElement={2}
				window={5}
				asOfGw={asOfGw}
				latestGw={meta.latest_gw}
				liveSeason={meta.season}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={() => {}}
				onRightChange={() => {}}
				onSwap={() => {}}
				onOpenPlayer={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>
	);

	for (const [asOfGw, suffix] of [
		[null, ""],
		[10, "&as_of_gw=10"],
	] as const) {
		fetchSpy.mockClear();
		// Viewing a player first leaves only the other side for Compare to fetch.
		const view = render(renderDetail(1, asOfGw));
		await screen.findByRole("heading", { name: "Mbeumo" });
		view.rerender(renderComparison(asOfGw));
		await screen.findByRole("region", { name: "Rolling Trend Comparison" });
		expect(detailRequests()).toEqual([
			`/api/players/1?window=5${suffix}`,
			`/api/players/2?window=5${suffix}`,
		]);

		// Opening the other player from Compare renders at once from the cache,
		// including when Player Detail holds the explicit live season string.
		view.rerender(renderDetail(2, asOfGw));
		expect(screen.getByRole("heading", { name: "Saka" })).toBeInTheDocument();
		view.rerender(renderDetail(2, asOfGw, meta.season));
		expect(screen.getByRole("heading", { name: "Saka" })).toBeInTheDocument();
		await act(async () => {});
		expect(detailRequests()).toHaveLength(2);
		view.unmount();
	}

	client.clear();
});

test("renders Expected Points and Expected Points per million rows in Projection with higher-is-better highlighting", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			const detail = url.includes("/api/players/1?")
				? makeDetail(1, "Mbeumo", "Man Utd", [makeGameweek(10)], { asOfGw: 10 })
				: makeDetail(2, "Saka", "Arsenal", [makeGameweek(10)], { asOfGw: 10 });
			return Promise.resolve(
				new Response(JSON.stringify(detail), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}),
	);

	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<PlayerComparePanel
				playerOptions={options}
				formPlayers={[
					{
						...makeFormPlayer(1, "Mbeumo", "Man Utd", leftFixtures, 3.0),
						price: 5.0,
						expected_points: 5.0,
						expected_points_gw: 11,
						expected_points_3gw: 19.6,
						expected_points_5gw: 28.4,
						expected_points_breakdown: {
							appearance: 1.9,
							goals: 1.8,
							assists: 0.7,
							clean_sheet: 0.2,
							conceded: 0,
							defcon: 0,
							bonus: 0.4,
							saves: 0,
						},
					},
					{
						...makeFormPlayer(2, "Saka", "Arsenal", rightFixtures, 2.0),
						price: 12.5,
						expected_points: 7.5,
						expected_points_gw: 11,
						expected_points_3gw: 17.2,
						expected_points_5gw: 33.1,
						expected_points_breakdown: {
							appearance: 2.0,
							goals: 2.7,
							assists: 1.5,
							clean_sheet: 0.5,
							conceded: -0.1,
							defcon: 0.2,
							bonus: 0.7,
							saves: 0,
						},
					},
				]}
				defconPlayers={[]}
				defconProbabilityPlayers={[]}
				clubForms={[]}
				contextLoading={false}
				contextError={false}
				leftElement={1}
				rightElement={2}
				window={5}
				asOfGw={10}
				latestGw={10}
				onWindowChange={() => {}}
				onAsOfGwChange={() => {}}
				onLeftChange={() => {}}
				onRightChange={() => {}}
				onSwap={() => {}}
				onOpenPlayer={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>,
	);

	const dialog = await screen.findByRole("dialog", { name: "Compare Players" });
	const xptsHeader = await within(dialog).findByText("Expected Points (GW11)");
	expect(xptsHeader).toHaveAttribute("title");
	const xptsRow = xptsHeader.closest("tr") as HTMLElement;
	const xptsCells = within(xptsRow).getAllByRole("cell");
	expect(xptsCells[0]).toHaveTextContent("5.0");
	expect(xptsCells[1]).toHaveTextContent("7.5");
	expect(xptsCells[0]).toHaveAttribute(
		"title",
		"xPts breakdown: App 1.9, Goals 1.8, Assists 0.7, CS 0.2, Bonus 0.4",
	);
	expect(xptsCells[1]).toHaveAttribute(
		"title",
		"xPts breakdown: App 2.0, Goals 2.7, Assists 1.5, CS 0.5, Conceded -0.1, DefCon 0.2, Bonus 0.7",
	);
	expect(xptsCells[0]).not.toHaveClass("bg-emerald-50");
	expect(xptsCells[1]).toHaveClass("bg-emerald-50");

	const xptsPerMHeader = within(dialog).getByText(
		"Expected Points Per \u00a3m",
	);
	expect(xptsPerMHeader).toHaveAttribute("title");
	const xptsPerMRow = xptsPerMHeader.closest("tr") as HTMLElement;
	const xptsPerMCells = within(xptsPerMRow).getAllByRole("cell");
	expect(xptsPerMCells[0]).toHaveTextContent("1.00");
	expect(xptsPerMCells[1]).toHaveTextContent("0.60");
	expect(xptsPerMCells[0]).toHaveClass("bg-emerald-50");
	expect(xptsPerMCells[1]).not.toHaveClass("bg-emerald-50");

	const xpts3gwHeader = within(dialog).getByText("Expected Points (3 GW)");
	expect(xpts3gwHeader).toHaveAttribute("title");
	const xpts3gwCells = within(
		xpts3gwHeader.closest("tr") as HTMLElement,
	).getAllByRole("cell");
	expect(xpts3gwCells[0]).toHaveTextContent("19.6");
	expect(xpts3gwCells[1]).toHaveTextContent("17.2");
	expect(xpts3gwCells[0]).toHaveClass("bg-emerald-50");
	expect(xpts3gwCells[1]).not.toHaveClass("bg-emerald-50");

	const xpts5gwHeader = within(dialog).getByText("Expected Points (5 GW)");
	expect(xpts5gwHeader).toHaveAttribute("title");
	const xpts5gwCells = within(
		xpts5gwHeader.closest("tr") as HTMLElement,
	).getAllByRole("cell");
	expect(xpts5gwCells[0]).toHaveTextContent("28.4");
	expect(xpts5gwCells[1]).toHaveTextContent("33.1");
	expect(xpts5gwCells[0]).not.toHaveClass("bg-emerald-50");
	expect(xpts5gwCells[1]).toHaveClass("bg-emerald-50");
});
