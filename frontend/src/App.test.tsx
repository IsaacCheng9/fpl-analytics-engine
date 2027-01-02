import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import {
	meta,
	mockApiFetch,
	mockEarlySeasonFetch,
	mockLowMinutesFetch,
	openMoreFilters,
	probRows,
	setupAppTestEnvironment,
	withProviders,
} from "./test/appTestFixtures";

beforeEach(() => {
	setupAppTestEnvironment();
});

// jsdom traverses history asynchronously and fires popstate when it lands.
async function goBack(search: string) {
	act(() => window.history.back());
	await waitFor(() => expect(window.location.search).toBe(search));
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
	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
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
	expect(screen.getByRole("button", { name: "Filters" })).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Min Minutes"), {
		target: { value: "200" },
	});
	expect(minMinutesParam()).toBe("200");
	expect(
		screen.getByRole("button", { name: "Filters (1)" }),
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
