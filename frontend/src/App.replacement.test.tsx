import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import type { CurrentPlayerContext } from "./api";
import {
	broadFormRows,
	currentPlayerContexts,
	defconRows,
	formRows,
	importedTeam,
	mockApiFetch,
	openMoreFilters,
	probRows,
	setupAppTestEnvironment,
	withProviders,
} from "./test/appTestFixtures";

beforeEach(() => {
	setupAppTestEnvironment();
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
