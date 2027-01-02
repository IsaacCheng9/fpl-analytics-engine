import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import {
	broadFormRows,
	defconRows,
	formRows,
	mockApiFetch,
	openMoreFilters,
	setupAppTestEnvironment,
	withProviders,
} from "./test/appTestFixtures";

beforeEach(() => {
	setupAppTestEnvironment();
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

	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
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

	// Filter presets are surfaced directly without opening the Filters drawer.
	fireEvent.click(screen.getByRole("button", { name: "Value Attack" }));
	openMoreFilters();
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

test("folds advanced filters behind a toggle that counts the ones in use", async () => {
	window.history.replaceState(null, "", "/?max_price=7&min_window_xgi90=0.3");
	render(withProviders(<App />));

	const toggle = await screen.findByRole("button", {
		name: "Filters (2)",
	});
	expect(toggle).toHaveAttribute("aria-expanded", "false");
	expect(screen.queryByLabelText("Max Price")).not.toBeInTheDocument();
	expect(screen.getByLabelText("Position")).toBeInTheDocument();

	fireEvent.click(toggle);

	expect(screen.getByRole("button", { name: "Filters (2)" })).toHaveAttribute(
		"aria-expanded",
		"true",
	);
	expect(screen.getByLabelText("Max Price")).toHaveValue(7);
	expect(screen.getByLabelText("Min Window xGI/90")).toHaveValue(0.3);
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
		screen.getByRole("button", { name: "Filters (1)" }),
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
		screen.getByRole("button", { name: "Filters (2)" }),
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

test("resets actual comparison toggles on Clear Active Filters, chip clear, and filter presets", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	const lensButton = screen.getByRole("button", { name: "Goals vs xG" });
	expect(lensButton).toHaveAttribute("aria-pressed", "false");
	expect(
		screen.queryByRole("button", { name: "Clear Active Filters" }),
	).not.toBeInTheDocument();

	// Switching to the Goals vs xG lens enables both actual comparison groups.
	fireEvent.click(lensButton);
	expect(lensButton).toHaveAttribute("aria-pressed", "true");
	const goalsToggle = screen.getByLabelText("Goals vs xG");
	const assistsToggle = screen.getByLabelText("Assists vs xA");
	expect(goalsToggle).toBeChecked();
	expect(assistsToggle).toBeChecked();
	expect(
		screen.getByRole("button", { name: /Goals vs xG, Assists vs xA/ }),
	).toBeInTheDocument();
	expect(new URLSearchParams(window.location.search).get("lens")).toBe(
		"actuals",
	);
	expect(new URLSearchParams(window.location.search).get("form_actuals")).toBe(
		"goals,assists",
	);

	fireEvent.click(screen.getByRole("button", { name: "Clear Active Filters" }));
	expect(lensButton).toHaveAttribute("aria-pressed", "false");
	expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(
		screen.queryByRole("button", { name: "Clear Active Filters" }),
	).not.toBeInTheDocument();
	expect(new URLSearchParams(window.location.search).get("lens")).toBeNull();
	expect(
		new URLSearchParams(window.location.search).get("form_actuals"),
	).toBeNull();

	// Clicking the active filter chip directly also resets actual comparisons and returns to Overview.
	fireEvent.click(lensButton);
	fireEvent.click(screen.getByLabelText("Assists vs xA"));
	expect(screen.getByLabelText("Goals vs xG")).toBeChecked();
	expect(screen.getByLabelText("Assists vs xA")).not.toBeChecked();
	fireEvent.click(screen.getByRole("button", { name: /Clear Goals vs xG/ }));
	expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);

	// Applying a filter preset also resets actual comparisons and exits the actuals lens.
	fireEvent.click(lensButton);
	expect(screen.getByLabelText("Goals vs xG")).toBeChecked();
	expect(screen.getByLabelText("Assists vs xA")).toBeChecked();
	fireEvent.click(screen.getByRole("button", { name: "Value Attack" }));
	expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(
		new URLSearchParams(window.location.search).get("form_actuals"),
	).toBeNull();
});

test("resets actual comparisons when switching from Goals vs xG to Deep Rates", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	fireEvent.click(screen.getByRole("button", { name: "Goals vs xG" }));
	expect(screen.getByText("Window Goals")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: /Goals vs xG, Assists vs xA/ }),
	).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
	expect(screen.getByRole("button", { name: "Deep Rates" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByText("Window xGI Per 90")).toBeInTheDocument();
	expect(screen.queryByText("Window Goals")).not.toBeInTheDocument();
	expect(screen.queryByText("Window Assists")).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /Goals vs xG, Assists vs xA/ }),
	).not.toBeInTheDocument();
	expect(
		new URLSearchParams(window.location.search).get("form_actuals"),
	).toBeNull();
});

test("prevents unchecking the last remaining actual comparison in Goals vs xG", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	fireEvent.click(screen.getByRole("button", { name: "Goals vs xG" }));
	const goalsCheckbox = screen.getByLabelText("Goals vs xG");
	const assistsCheckbox = screen.getByLabelText("Assists vs xA");
	expect(goalsCheckbox).toBeEnabled();
	expect(assistsCheckbox).toBeEnabled();

	fireEvent.click(assistsCheckbox);
	expect(assistsCheckbox).not.toBeChecked();
	expect(goalsCheckbox).toBeChecked();
	expect(goalsCheckbox).toBeDisabled();

	fireEvent.click(goalsCheckbox);
	expect(goalsCheckbox).toBeChecked();
	expect(screen.getByText("Window Goals")).toBeInTheDocument();
});

test("clears stale lens sort on chip clear, Clear Active Filters, and filter presets", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	const sortByWindowGoals = async () => {
		fireEvent.click(screen.getByRole("button", { name: "Goals vs xG" }));
		fireEvent.click(
			within(screen.getByRole("table")).getByRole("button", {
				name: /^Window Goals$/,
			}),
		);
		await waitFor(() => {
			expect(new URLSearchParams(window.location.search).get("sort")).toBe(
				"window_goals:desc",
			);
		});
	};

	await sortByWindowGoals();
	fireEvent.click(
		screen.getByRole("button", { name: /Clear Goals vs xG, Assists vs xA/ }),
	);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBeNull();
	});

	await sortByWindowGoals();
	fireEvent.click(screen.getByRole("button", { name: "Clear Active Filters" }));
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBeNull();
	});

	await sortByWindowGoals();
	fireEvent.click(screen.getByRole("button", { name: "Value Attack" }));
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBeNull();
	});
});
