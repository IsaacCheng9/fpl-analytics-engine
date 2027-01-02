import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, expect, test, vi } from "vitest";
import App from "./App";
import {
	broadFormRows,
	defconRows,
	meta,
	mockApiFetch,
	mockEarlySeasonFetch,
	openMoreFilters,
	setupAppTestEnvironment,
	withProviders,
} from "./test/appTestFixtures";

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

beforeEach(() => {
	setupAppTestEnvironment();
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
	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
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

	// Default Overview lens surfaces high-signal columns including Next 5 and Start %.
	expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getAllByRole("columnheader")).toHaveLength(12);
	expect(screen.getByText("Next 5")).toBeInTheDocument();
	expect(screen.getByText("Start %")).toBeInTheDocument();
	expect(screen.queryByText("Window xGI Per 90")).not.toBeInTheDocument();

	// Switching to Deep Rates unlocks the full rate columns and metric checkboxes.
	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));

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
	const modelTabs = within(
		screen.getByRole("tablist", { name: "Research Models" }),
	);
	expect(screen.getByText("Expected Points (xPts) Model")).toBeVisible();

	fireEvent.click(modelTabs.getByRole("tab", { name: "Form & Minutes" }));
	expect(screen.getByText("Player Form Signals")).toBeVisible();
	expect(screen.getByText("+2.8%")).toBeVisible();
	expect(screen.getByText("95% interval -3.4% to +8.3%")).toBeVisible();
	expect(screen.getByText("+42.8%")).toBeVisible();
	expect(screen.getByText("Projected xGI (Default Sort)")).toBeVisible();
	expect(
		screen.getByText("Projected xGI (Ignoring Recent Minutes)"),
	).toBeVisible();
	expect(screen.getByText("Recency Blend (Projected Mins)")).toBeVisible();
	expect(screen.getByText("14.8")).toBeVisible();

	fireEvent.click(modelTabs.getByRole("tab", { name: "DefCon Calibration" }));
	expect(screen.getByText("DefCon Probability Model")).toBeVisible();
	expect(screen.getByText("Calibrated Count Brier")).toBeVisible();
	expect(screen.getByText("0.139")).toBeVisible();
	expect(screen.getByText("+1.4% vs binary")).toBeVisible();
	const bucketHeader = screen.getByRole("columnheader", { name: /Bucket/ });
	fireEvent.click(
		within(bucketHeader).getByRole("button", { name: "Show explanation" }),
	);
	expect(
		screen.getByText(/Buckets group predicted probabilities/),
	).toBeVisible();

	fireEvent.click(modelTabs.getByRole("tab", { name: "Club Form" }));
	expect(screen.getByText("Recent Club Form")).toBeVisible();
	expect(screen.getByText("Future Club xG")).toBeVisible();
	expect(screen.getByText("Future Club xGC")).toBeVisible();
	expect(screen.getByText("Baseline MAE")).toBeVisible();
	expect(screen.getByText(/Historical FDR is excluded/)).toBeVisible();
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

	fireEvent.click(
		within(screen.getByRole("tablist", { name: "Research Models" })).getByRole(
			"tab",
			{ name: "Form & Minutes" },
		),
	);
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
	fireEvent.click(
		screen.getByRole("button", { name: "Methodology and point-in-time notes" }),
	);
	expect(screen.getByRole("tooltip")).toHaveTextContent(
		/replaying historic as-of gameweeks/,
	);
	expect(
		screen.queryByText(/Figures are point-in-time as of GW 20/),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: /As Of GW 20/ }),
	).not.toBeInTheDocument();
	expect(screen.queryByText(/^GW \d+$/)).not.toBeInTheDocument();
	await waitFor(() => {
		expect(
			new URLSearchParams(window.location.search).get("as_of_gw"),
		).toBeNull();
	});
	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	expect(await screen.findByText("GW 20")).toBeInTheDocument();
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
	if (tab === "form") {
		fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
	}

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

test("exposes the dashboard views as a tab list", async () => {
	render(withProviders(<App />));
	const tabs = within(
		await screen.findByRole("tablist", { name: "Dashboard Views" }),
	).getAllByRole("tab");
	expect(tabs).toHaveLength(6);
	expect(tabs[0]).toHaveTextContent("My Squad");
	const selected = () =>
		screen
			.getAllByRole("tab", { selected: true })
			.map((tab) => tab.textContent);
	expect(selected()).toEqual(["Attacking Form"]);
	fireEvent.click(screen.getByRole("tab", { name: "Club Form" }));
	expect(selected()).toEqual(["Club Form"]);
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
	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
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

test("clears stale sort when switching Attacking Form lenses drops the sorted column", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
	fireEvent.click(
		within(screen.getByRole("table")).getByRole("button", {
			name: /^Window xGI Per 90/,
		}),
	);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBe(
			"window_xgi90:desc",
		);
	});

	fireEvent.click(screen.getByRole("button", { name: "Overview" }));
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBeNull();
	});

	// Sorting by a column present in both lenses is preserved across lens switches.
	fireEvent.click(screen.getByRole("button", { name: "Deep Rates" }));
	fireEvent.click(
		within(screen.getByRole("table")).getByRole("button", { name: /^Price/ }),
	);
	await waitFor(() => {
		expect(new URLSearchParams(window.location.search).get("sort")).toBe(
			"price:desc",
		);
	});
	fireEvent.click(screen.getByRole("button", { name: "Overview" }));
	expect(new URLSearchParams(window.location.search).get("sort")).toBe(
		"price:desc",
	);
});
