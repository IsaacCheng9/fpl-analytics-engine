import { QueryClientProvider } from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import { createQueryClient } from "./queryClient";
import {
	broadFormRows,
	currentPlayerContexts,
	importedTeam,
	mockApiFetch,
	playerDetail,
	playerDetails,
	setupAppTestEnvironment,
	withProviders,
} from "./test/appTestFixtures";

beforeEach(() => {
	setupAppTestEnvironment();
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
