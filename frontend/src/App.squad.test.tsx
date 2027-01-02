import {
	focusManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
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
import { LIVE_OVERLAY_STALE_TIME_MS } from "./queryClient";
import {
	broadFormRows,
	currentPlayerContexts,
	importedTeam,
	meta,
	mockApiFetch,
	setupAppTestEnvironment,
	withHistoricalFixtureContext,
	withProviders,
} from "./test/appTestFixtures";

beforeEach(() => {
	setupAppTestEnvironment();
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

	fireEvent.click(screen.getByRole("tab", { name: "My Squad (2)" }));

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
	fireEvent.click(await screen.findByRole("tab", { name: "My Squad (2)" }));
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

	fireEvent.click(screen.getByRole("tab", { name: "My Squad (2)" }));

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

test("promotes My Squad to top nav, prompts import when empty, and opens squad when imported", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	const mySquadTab = screen.getByRole("tab", { name: "My Squad" });
	expect(mySquadTab).toHaveAttribute("aria-selected", "false");

	fireEvent.click(mySquadTab);
	expect(screen.getByLabelText("FPL Team ID")).toHaveFocus();
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter your FPL Team ID and click Import to open My Squad.",
	);

	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));

	const importedTab = await screen.findByRole("tab", { name: "My Squad (2)" });
	expect(screen.getByRole("button", { name: /ID 123/ })).toBeInTheDocument();

	fireEvent.click(importedTab);
	expect(
		await screen.findByText("Next-GW Squad Inspection"),
	).toBeInTheDocument();
	expect(importedTab).toHaveAttribute("aria-selected", "true");
	expect(screen.getByRole("tab", { name: "Attacking Form" })).toHaveAttribute(
		"aria-selected",
		"false",
	);

	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	expect(importedTab).toHaveAttribute("aria-selected", "false");
	expect(screen.getByRole("tab", { name: "Attacking Form" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
});

test("keeps the My Squad import prompt and form visible while typing until import completes", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	fireEvent.click(screen.getByRole("tab", { name: "My Squad" }));
	const teamInput = screen.getByLabelText("FPL Team ID");
	const teamForm = teamInput.closest("form") as HTMLFormElement;
	expect(teamForm).toHaveClass("flex");
	expect(teamForm).not.toHaveClass("hidden");
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter your FPL Team ID and click Import to open My Squad.",
	);

	// Typing digits must not dismiss the prompt or hide the mobile form mid-entry.
	fireEvent.change(teamInput, { target: { value: "1" } });
	fireEvent.change(teamInput, { target: { value: "123" } });
	expect(teamForm).toHaveClass("flex");
	expect(teamForm).not.toHaveClass("hidden");
	expect(screen.getByRole("status")).toHaveTextContent(
		"Enter your FPL Team ID and click Import to open My Squad.",
	);

	fireEvent.click(screen.getByRole("button", { name: "Import" }));
	await screen.findByRole("tab", { name: "My Squad (2)" });
	await waitFor(() => {
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});
});

test("refocuses FPL Team ID on repeat My Squad clicks and opens My Squad after prompt-driven import", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	const mySquadTab = screen.getByRole("tab", { name: "My Squad" });
	const teamInput = screen.getByLabelText("FPL Team ID");
	const playerSearch = screen.getByPlaceholderText("e.g. Saka");

	fireEvent.click(mySquadTab);
	expect(teamInput).toHaveFocus();

	// Moving focus elsewhere and clicking My Squad again re-focuses FPL Team ID.
	playerSearch.focus();
	expect(playerSearch).toHaveFocus();
	fireEvent.click(mySquadTab);
	expect(teamInput).toHaveFocus();

	// Importing while the My Squad prompt is active opens My Squad directly.
	fireEvent.change(teamInput, { target: { value: "123" } });
	fireEvent.click(screen.getByRole("button", { name: "Import" }));

	expect(
		await screen.findByText("Next-GW Squad Inspection"),
	).toBeInTheDocument();
	expect(screen.getByRole("tab", { name: "My Squad (2)" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("fpl_team")).toBe("123");
		expect(params.get("squad_view")).toBe("1");
	});
});

test("hides Attacking Form presets while My Squad view is active", async () => {
	window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
	render(withProviders(<App />));
	await screen.findByText("Next-GW Squad Inspection");

	expect(screen.queryByText("Presets")).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Value Attack" }),
	).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("tab", { name: "Attacking Form" }));
	await screen.findByText("Haaland");
	expect(screen.getByText("Presets")).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Value Attack" }),
	).toBeInTheDocument();
});

test("clears shortlist_only on prompt-driven squad import and lets Shortlisted re-enter", async () => {
	render(withProviders(<App />));
	await screen.findByText("Haaland");

	fireEvent.click(
		screen.getByRole("button", { name: "Add Mbeumo to shortlist" }),
	);
	const shortlistButton = await screen.findByRole("button", {
		name: "Shortlisted (1)",
	});
	fireEvent.click(shortlistButton);
	await waitFor(() => {
		expect(
			new URLSearchParams(window.location.search).get("shortlist_only"),
		).toBe("1");
	});
	expect(screen.getByText("Showing 1 shortlisted player")).toBeInTheDocument();

	fireEvent.click(screen.getByRole("tab", { name: "My Squad" }));
	fireEvent.change(screen.getByLabelText("FPL Team ID"), {
		target: { value: "123" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Import" }));

	expect(
		await screen.findByText("Next-GW Squad Inspection"),
	).toBeInTheDocument();
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("squad_view")).toBe("1");
		expect(params.get("shortlist_only")).toBeNull();
	});

	fireEvent.click(screen.getByRole("button", { name: "Shortlisted (1)" }));
	await waitFor(() => {
		expect(
			screen.queryByText("Next-GW Squad Inspection"),
		).not.toBeInTheDocument();
	});
	expect(screen.getByText("Showing 1 shortlisted player")).toBeInTheDocument();
	expect(screen.getByText("Mbeumo")).toBeInTheDocument();
	expect(screen.queryByText("Haaland")).not.toBeInTheDocument();
	await waitFor(() => {
		const params = new URLSearchParams(window.location.search);
		expect(params.get("squad_view")).toBeNull();
		expect(params.get("shortlist_only")).toBe("1");
	});
});
