import {
	focusManager,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
	ExpectedPointsBreakdown,
	PlayerDetail,
	PlayerGameweek,
} from "../api";
import {
	NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN,
	NO_PROJECTED_RETURNS_BREAKDOWN,
} from "../lib/xptsBreakdown";
import { createQueryClient, LIVE_OVERLAY_STALE_TIME_MS } from "../queryClient";
import { PlayerPanel } from "./PlayerPanel";

const currentSeason = "2026-27";
const previousSeason = "2025-26";
const olderSeason = "2024-25";

function mockApiFetch(input: RequestInfo | URL): Promise<Response> {
	const url = new URL(String(input), "http://test");
	const season = url.searchParams.get("season") ?? currentSeason;
	const detail: PlayerDetail = {
		element: 7,
		code: 500,
		as_of_gw:
			season === currentSeason
				? Number(url.searchParams.get("as_of_gw") ?? 2)
				: 38,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		rolling_window: Number(url.searchParams.get("window") ?? 5),
		selected_season: season,
		available_seasons: [olderSeason, previousSeason, currentSeason],
		next_fixtures:
			season === currentSeason
				? [
						{
							gw: Number(url.searchParams.get("as_of_gw") ?? 2) + 1,
							opponent_name: "Bournemouth",
							opponent_short_name: "BOU",
							was_home: true,
							fdr: 2,
						},
					]
				: [],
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
	return Promise.resolve(
		new Response(
			JSON.stringify(
				url.pathname === "/api/"
					? { season: currentSeason, latest_gw: 2, data_status: "ready" }
					: detail,
			),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		),
	);
}

function Panel({
	initialSeason = null,
	asOfGw = 2,
}: {
	initialSeason?: string | null;
	asOfGw?: number | null;
}) {
	const [season, setSeason] = useState(initialSeason);
	const [window, setWindow] = useState(5);
	return (
		<PlayerPanel
			element={7}
			window={window}
			season={season}
			asOfGw={asOfGw}
			onWindowChange={setWindow}
			onSeasonChange={setSeason}
			onClose={() => {}}
		/>
	);
}

function renderPanel(
	initialSeason: string | null = null,
	client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	}),
	asOfGw: number | null = 2,
) {
	render(
		<QueryClientProvider client={client}>
			<Panel initialSeason={initialSeason} asOfGw={asOfGw} />
		</QueryClientProvider>,
	);
	return client;
}

beforeEach(() => {
	vi.stubGlobal("fetch", vi.fn(mockApiFetch));
});

afterEach(() => {
	focusManager.setFocused(undefined);
	vi.useRealTimers();
});

const withSignal = expect.objectContaining({
	signal: expect.any(AbortSignal),
});

function requestedUrls() {
	return vi.mocked(fetch).mock.calls.map(([input]) => String(input));
}

test("uses the historical season's latest cutoff and restores the current cutoff", async () => {
	renderPanel();
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=2",
		withSignal,
	);

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&season=2025-26",
		withSignal,
	);
	expect(screen.getByText(/As Of GW 38/)).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Rolling Window (Gameweeks)"), {
		target: { value: "6" },
	});
	await waitFor(() => {
		expect(fetch).toHaveBeenCalledWith(
			"/api/players/7?window=6&season=2025-26",
			withSignal,
		);
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=6&as_of_gw=2",
		withSignal,
	);
	expect(screen.getByText(/As Of GW 2/)).toBeInTheDocument();
});

test.each([
	[0, 1],
	[1, 1],
	[12, 12],
	[25, 20],
])("clamps a window of %i to the API bounds and lists it as an option", async (window, expected) => {
	render(
		<QueryClientProvider
			client={
				new QueryClient({ defaultOptions: { queries: { retry: false } } })
			}
		>
			<PlayerPanel
				element={7}
				window={window}
				season={null}
				asOfGw={null}
				onWindowChange={() => {}}
				onSeasonChange={() => {}}
				onClose={() => {}}
			/>
		</QueryClientProvider>,
	);
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(requestedUrls()).toContain(`/api/players/7?window=${expected}`);
	expect(screen.getByLabelText("Rolling Window (Gameweeks)")).toHaveValue(
		String(expected),
	);
});

test("omits an unknown club from the header", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		return new Response(
			JSON.stringify({
				...(await response.json()),
				team_name: null,
				next_fixtures: [],
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});
	renderPanel();

	expect(await screen.findByText("MID - As Of GW 2")).toBeInTheDocument();
});

test("preserves the cutoff when opening an explicitly selected current season", async () => {
	renderPanel(currentSeason);
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=2",
		withSignal,
	);
	expect(requestedUrls()).not.toContain("/api/players/7?window=5");
	expect(requestedUrls()).not.toContain(
		"/api/players/7?window=5&season=2026-27",
	);
});

test("keeps selectors usable after a failed season request without stale charts", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			if (String(input).includes(`season=${previousSeason}`)) {
				return Promise.resolve(new Response(null, { status: 404 }));
			}
			return mockApiFetch(input);
		}),
	);
	renderPanel();
	await screen.findByText("Season History");
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByText("Failed to load player.");
	expect(screen.getByLabelText("Season")).toHaveValue(previousSeason);
	expect(screen.getByLabelText("Season")).toBeEnabled();
	expect(screen.getByRole("option", { name: olderSeason })).toBeInTheDocument();
	expect(screen.queryByText("Season History")).not.toBeInTheDocument();
	expect(screen.queryByText("Rolling xG Per 90")).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Rolling Window (Gameweeks)"), {
		target: { value: "6" },
	});
	await waitFor(() => {
		expect(fetch).toHaveBeenCalledWith(
			"/api/players/7?window=6&season=2025-26",
			withSignal,
		);
	});
	await screen.findByText("Failed to load player.");
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: olderSeason },
	});
	await screen.findByRole("heading", { name: `${olderSeason} by Gameweek` });
	expect(screen.queryByText("Failed to load player.")).not.toBeInTheDocument();
});

test("can return to the current season after an initial historical request fails", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			if (String(input).includes(`season=${previousSeason}`)) {
				return Promise.resolve(new Response(null, { status: 422 }));
			}
			return mockApiFetch(input);
		}),
	);
	renderPanel(previousSeason);
	await screen.findByText("Failed to load player.");
	expect(screen.getByLabelText("Season")).toHaveValue(previousSeason);
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=2",
		withSignal,
	);
});

test("shows current detail and its selected season when metadata fails", async () => {
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) =>
			String(input) === "/api/"
				? Promise.resolve(new Response(null, { status: 503 }))
				: mockApiFetch(input),
		),
	);
	const client = renderPanel();
	await waitFor(() => {
		expect(client.getQueryState(["meta"])?.status).toBe("error");
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(screen.getByLabelText("Season")).toHaveValue(currentSeason);
	expect(screen.queryByText("Failed to load player.")).not.toBeInTheDocument();
});

test("keeps cached metadata usable after a failed refetch", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	client.setQueryData(["meta"], { season: currentSeason, latest_gw: 2 });
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) =>
			String(input) === "/api/"
				? Promise.resolve(new Response(null, { status: 503 }))
				: mockApiFetch(input),
		),
	);
	renderPanel(previousSeason, client);
	await waitFor(() => {
		expect(client.getQueryState(["meta"])?.status).toBe("error");
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=2",
		withSignal,
	);
});

test("retries missing metadata before requesting an explicit current season", async () => {
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockImplementation(mockApiFetch),
	);
	renderPanel(currentSeason);
	await screen.findByText("Failed to load player.");
	expect(fetch).toHaveBeenCalledTimes(1);
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=2",
		withSignal,
	);
	expect(requestedUrls()).not.toContain("/api/players/7?window=5");
	expect(requestedUrls()).not.toContain(
		"/api/players/7?window=5&season=2026-27",
	);
});

test("keeps selectors usable while loading and aborts a superseded request", async () => {
	let resolvePrevious!: (response: Response) => void;
	let previousSignal: AbortSignal | undefined;
	const previousResponse = new Promise<Response>((resolve) => {
		resolvePrevious = resolve;
	});
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input).includes(`season=${previousSeason}`)) {
				previousSignal = init?.signal ?? undefined;
				return previousResponse;
			}
			return mockApiFetch(input);
		}),
	);
	const client = renderPanel();
	await screen.findByText("Season History");
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByText("Loading...");
	expect(previousSignal?.aborted).toBe(false);
	expect(screen.getByLabelText("Season")).toHaveValue(previousSeason);
	expect(screen.getByLabelText("Season")).toBeEnabled();
	expect(screen.getByLabelText("Rolling Window (Gameweeks)")).toBeEnabled();
	expect(screen.queryByText("Season History")).not.toBeInTheDocument();
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: olderSeason },
	});
	await screen.findByRole("heading", { name: `${olderSeason} by Gameweek` });
	expect(previousSignal?.aborted).toBe(true);
	await act(async () => {
		resolvePrevious(await mockApiFetch("/api/players/7?season=2025-26"));
	});
	expect(
		client.getQueryState(["player", 7, 5, previousSeason, null, currentSeason])
			?.status,
	).toBe("pending");
	expect(screen.getByLabelText("Season")).toHaveValue(olderSeason);
	expect(
		screen.getByRole("heading", { name: `${olderSeason} by Gameweek` }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("heading", { name: `${previousSeason} by Gameweek` }),
	).not.toBeInTheDocument();
});

test("does not reuse cached live detail after the main cutoff changes", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: Infinity } },
	});
	const view = render(
		<QueryClientProvider client={client}>
			<Panel initialSeason={currentSeason} />
		</QueryClientProvider>,
	);
	await screen.findByText(/As Of GW 2/);
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByText(/As Of GW 38/);
	view.rerender(
		<QueryClientProvider client={client}>
			<Panel initialSeason={currentSeason} asOfGw={1} />
		</QueryClientProvider>,
	);
	expect(screen.getByText(/As Of GW 38/)).toBeInTheDocument();
	expect(requestedUrls()).not.toContain(
		"/api/players/7?window=5&season=2025-26&as_of_gw=1",
	);
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByText(/As Of GW 1/);
	expect(fetch).toHaveBeenCalledWith(
		"/api/players/7?window=5&as_of_gw=1",
		withSignal,
	);
});

test("retries a failed player request without changing the selection", async () => {
	let failed = false;
	vi.stubGlobal(
		"fetch",
		vi.fn((input: RequestInfo | URL) => {
			if (String(input).includes("/api/players/") && !failed) {
				failed = true;
				return Promise.resolve(new Response(null, { status: 503 }));
			}
			return mockApiFetch(input);
		}),
	);
	renderPanel(previousSeason);
	await screen.findByText("Failed to load player.");
	fireEvent.click(screen.getByRole("button", { name: "Retry" }));
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(screen.getByLabelText("Season")).toHaveValue(previousSeason);
});

test("labels each chart's season average beside its title", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		const gameweek = {
			round: 1,
			kickoff_time: null,
			opponent_name: "Bournemouth",
			opponent_short_name: "BOU",
			was_home: true,
			minutes: 90,
			total_points: 2,
			goals_scored: 0,
			assists: 0,
			bonus: 0,
			price: 10,
			expected_goals: 0.3,
			expected_assists: 0.2,
			expected_goal_involvements: 0.5,
			defensive_contribution: 6,
			defcon_hit: false,
			rolling_xg90: 0.3,
			rolling_xa90: 0.2,
			rolling_xgi90: 0.5,
			rolling_defcon: 6,
		};
		return new Response(
			JSON.stringify({
				...detail,
				gameweeks: [
					gameweek,
					{ ...gameweek, round: 2, defensive_contribution: 10 },
				],
				seasons: [
					{
						season: currentSeason,
						games: 2,
						appearances: 2,
						minutes: 180,
						points: 4,
						xg90: 0.32,
						xa90: 0.21,
						xgi90: 0.53,
						points_per_million: 0.4,
						defcon_hit_rate: 0,
					},
				],
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	expect(await screen.findByText("Season 0.32")).toBeInTheDocument();
	expect(screen.getByText("Season 0.21")).toBeInTheDocument();
	expect(screen.getByText("Season 0.53")).toBeInTheDocument();
	expect(screen.getByText("Season 8.00")).toBeInTheDocument();
});

test("counts season history appearances rather than club fixtures", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		return new Response(
			JSON.stringify({
				...detail,
				seasons: [
					{
						season: previousSeason,
						games: 38,
						appearances: 25,
						minutes: 1724,
						points: 127,
						xg90: 0.32,
						xa90: 0.21,
						xgi90: 0.53,
						points_per_million: 12.2,
						defcon_hit_rate: null,
					},
				],
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	const header = await screen.findByRole("columnheader", { name: "Apps" });
	expect(header).toHaveAttribute(
		"title",
		"Appearances: fixtures with at least one minute played, not every club fixture",
	);
	const table = header.closest("table") as HTMLTableElement;
	expect(within(table).getByRole("cell", { name: "25" })).toBeInTheDocument();
	expect(
		within(table).queryByRole("cell", { name: "38" }),
	).not.toBeInTheDocument();
});

test("exposes dialog semantics and closes on Escape", async () => {
	const onClose = vi.fn();
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<QueryClientProvider client={client}>
			<PlayerPanel
				element={7}
				window={5}
				season={null}
				asOfGw={2}
				onWindowChange={() => {}}
				onSeasonChange={() => {}}
				onClose={onClose}
			/>
		</QueryClientProvider>,
	);

	const dialog = await screen.findByRole("dialog", { name: "Saka" });
	expect(dialog).toHaveAttribute("aria-modal", "true");
	fireEvent.keyDown(document, { key: "Escape" });
	expect(onClose).toHaveBeenCalledTimes(1);

	const table = await within(dialog).findByRole("region", {
		name: `${currentSeason} Gameweek Table`,
	});
	table.focus();
	fireEvent.keyDown(table, { key: "Tab" });
	expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
	fireEvent.keyDown(document.activeElement as Element, {
		key: "Tab",
		shiftKey: true,
	});
	expect(table).toHaveFocus();
});

test("shows upcoming fixture strip on live season and match context or dashes by season", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		const url = new URL(String(input), "http://test");
		if (url.pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		const isOlder = detail.selected_season === olderSeason;
		return new Response(
			JSON.stringify({
				...detail,
				gameweeks: [
					{
						round: 1,
						kickoff_time: "2026-08-15T15:00:00Z",
						opponent_name: isOlder ? null : "Bournemouth",
						opponent_short_name: isOlder ? null : "BOU",
						was_home: isOlder ? null : true,
						minutes: 90,
						total_points: 11,
						goals_scored: isOlder ? null : 1,
						assists: isOlder ? null : 1,
						bonus: isOlder ? null : 3,
						price: 10,
						expected_goals: 0.5,
						expected_assists: 0.3,
						expected_goal_involvements: 0.8,
						defensive_contribution: isOlder ? null : 6,
						defcon_hit: isOlder ? null : false,
						rolling_xg90: 0.5,
						rolling_xa90: 0.3,
						rolling_xgi90: 0.8,
						rolling_defcon: isOlder ? null : 6,
					},
				],
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	expect(
		await screen.findByText("Upcoming Fixtures (Next 5)"),
	).toBeInTheDocument();
	expect(screen.getAllByText("BOU (H)").length).toBeGreaterThanOrEqual(2);
	expect(screen.getByTitle("Bournemouth (H)")).toBeInTheDocument();
	expect(screen.getByRole("columnheader", { name: "Opp" })).toBeInTheDocument();
	expect(screen.getByRole("columnheader", { name: "G" })).toBeInTheDocument();
	expect(screen.getByRole("columnheader", { name: "A" })).toBeInTheDocument();
	expect(
		screen.getByRole("columnheader", { name: "Bonus" }),
	).toBeInTheDocument();

	const liveTables = screen.getAllByRole("table");
	const gwRows = liveTables[1].querySelectorAll("tbody tr");
	const liveCells = Array.from(gwRows[0].querySelectorAll("td")).map(
		(cell) => cell.textContent,
	);
	expect(liveCells.slice(0, 7)).toEqual([
		"1",
		"BOU (H)",
		"90",
		"11",
		"1",
		"1",
		"3",
	]);

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: olderSeason },
	});
	await screen.findByRole("heading", { name: `${olderSeason} by Gameweek` });
	expect(
		screen.queryByText("Upcoming Fixtures (Next 5)"),
	).not.toBeInTheDocument();
	const olderTables = screen.getAllByRole("table");
	const olderCells = Array.from(
		olderTables[1].querySelectorAll("tbody tr")[0].querySelectorAll("td"),
	).map((cell) => cell.textContent);
	expect(olderCells.slice(0, 7)).toEqual(["1", "-", "90", "11", "-", "-", "-"]);
});

test("displays live availability banner, set-piece duties, and yellow cards", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		return new Response(
			JSON.stringify({
				...detail,
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Hamstring injury - Expected back in GW14",
				yellow_cards: 4,
				penalties_order: 1,
				corners_order: 1,
				direct_freekicks_order: 1,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	const banner = await screen.findByRole("status");
	expect(banner).toHaveTextContent("Injured - 0% chance of playing");
	expect(banner).toHaveTextContent("Hamstring injury - Expected back in GW14");
	expect(screen.getByTitle("Primary penalty taker")).toBeInTheDocument();
	expect(
		screen.getByTitle("Primary corner and indirect free-kick taker"),
	).toBeInTheDocument();
	expect(
		screen.getByTitle("Primary direct free-kick taker"),
	).toBeInTheDocument();
	expect(screen.getByText("Live snapshot:")).toBeInTheDocument();
	expect(
		screen.getByText("Set Pieces: Penalties, Corners, Free Kicks"),
	).toBeInTheDocument();
	expect(
		screen.getByText("Yellow Cards: 4 (suspension watch)"),
	).toBeInTheDocument();
});

test("hides live availability, badges, cards, and set pieces on archived seasons", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		// Even if a payload includes live fields on an archived season, the UI
		// gates live-snapshot presentation strictly to the current season.
		return new Response(
			JSON.stringify({
				...detail,
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Hamstring injury",
				yellow_cards: 4,
				penalties_order: 1,
				corners_order: 1,
				direct_freekicks_order: 1,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	expect(await screen.findByRole("status")).toHaveTextContent(
		"Injured - 0% chance of playing",
	);
	expect(screen.getByTitle("Primary penalty taker")).toBeInTheDocument();
	expect(screen.getByText("Live snapshot:")).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(screen.queryByRole("status")).not.toBeInTheDocument();
	expect(screen.queryByTitle("Primary penalty taker")).not.toBeInTheDocument();
	expect(screen.queryByText("Live snapshot:")).not.toBeInTheDocument();
	expect(screen.queryByText(/Yellow Cards:/)).not.toBeInTheDocument();
	expect(screen.queryByText(/Set Pieces:/)).not.toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(screen.getByRole("status")).toHaveTextContent(
		"Injured - 0% chance of playing",
	);
	expect(screen.getByTitle("Primary penalty taker")).toBeInTheDocument();
});

test("clears yellow-card suspension watch once club passes the 19-match cutoff", async () => {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		return new Response(
			JSON.stringify({
				...detail,
				status: "a",
				yellow_cards: 4,
				club_matches_played: 19,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	renderPanel();

	expect(await screen.findByText("Yellow Cards: 4")).toBeInTheDocument();
	expect(screen.queryByText(/suspension watch/)).not.toBeInTheDocument();
	expect(screen.queryByText("4 YC")).not.toBeInTheDocument();
});

test("refetches stale live-season player detail on focus but keeps archived seasons immutable", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = new Date("2026-09-01T12:00:00Z");
	vi.setSystemTime(start);

	let liveFetches = 0;
	let archivedFetches = 0;
	vi.mocked(fetch).mockImplementation(async (input) => {
		const url = new URL(String(input), "http://test");
		const response = await mockApiFetch(input);
		if (url.pathname === "/api/") {
			return response;
		}
		if (url.searchParams.get("season") === previousSeason) {
			archivedFetches += 1;
			return response;
		}
		liveFetches += 1;
		const detail = (await response.json()) as PlayerDetail;
		return new Response(
			JSON.stringify({
				...detail,
				status: liveFetches === 1 ? "d" : "i",
				chance_of_playing_next_round: liveFetches === 1 ? 75 : 0,
				news: liveFetches === 1 ? "Knock" : "Hamstring injury",
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	const client = renderPanel(null, createQueryClient());
	expect(await screen.findByRole("status")).toHaveTextContent("Knock");
	expect(liveFetches).toBe(1);

	// Stay cached on window focus while fresh.
	vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS - 1));
	focusManager.setFocused(false);
	focusManager.setFocused(true);
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(liveFetches).toBe(1);

	// Refetch live-season detail once the 15-minute TTL expires.
	vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
	focusManager.setFocused(false);
	focusManager.setFocused(true);
	await waitFor(() => {
		expect(screen.getByRole("status")).toHaveTextContent("Hamstring injury");
	});
	expect(liveFetches).toBe(2);

	// Switch to an archived season and verify it stays immutable on focus.
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(archivedFetches).toBe(1);

	vi.setSystemTime(new Date(start.getTime() + 24 * 60 * 60_000));
	focusManager.setFocused(false);
	focusManager.setFocused(true);
	await waitFor(() => {
		expect(
			vi
				.mocked(fetch)
				.mock.calls.filter(
					([input]) =>
						new URL(String(input), "http://test").pathname === "/api/",
				).length,
		).toBeGreaterThanOrEqual(3);
	});
	expect(archivedFetches).toBe(1);

	client.clear();
});

test("refetches live-season detail when meta advances latest_gw without refetches for archived seasons", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const start = new Date("2026-09-01T12:00:00Z");
	vi.setSystemTime(start);

	let currentLatestGw = 16;
	let liveFetches = 0;
	let archivedFetches = 0;
	vi.mocked(fetch).mockImplementation(async (input) => {
		const url = new URL(String(input), "http://test");
		if (url.pathname === "/api/") {
			return new Response(
				JSON.stringify({
					season: currentSeason,
					latest_gw: currentLatestGw,
					data_status: "ready",
				}),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			);
		}
		const response = await mockApiFetch(input);
		if (url.searchParams.get("season") === previousSeason) {
			archivedFetches += 1;
			return response;
		}
		liveFetches += 1;
		const detail = (await response.json()) as PlayerDetail;
		return new Response(
			JSON.stringify({
				...detail,
				as_of_gw: currentLatestGw,
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	const client = createQueryClient();
	render(
		<QueryClientProvider client={client}>
			<Panel initialSeason={previousSeason} asOfGw={null} />
		</QueryClientProvider>,
	);
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(archivedFetches).toBe(1);
	expect(liveFetches).toBe(0);

	// Switch to live season at t=10m so the live detail is still fresh (5m old)
	// when meta expires at t=15m and advances latest_gw to 17.
	vi.setSystemTime(new Date(start.getTime() + 10 * 60_000));
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByText(/As Of GW 16/);
	expect(liveFetches).toBe(1);

	currentLatestGw = 17;
	vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
	focusManager.setFocused(false);
	focusManager.setFocused(true);

	await waitFor(() => {
		expect(screen.getByText(/As Of GW 17/)).toBeInTheDocument();
	});
	expect(liveFetches).toBe(2);

	// Switching back to the archived season reuses the cached entry.
	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(archivedFetches).toBe(1);

	client.clear();
});

test("reuses the cached live detail when switching back from an archived season", async () => {
	const client = renderPanel(null, createQueryClient());
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: currentSeason },
	});
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });

	const playerRequests = requestedUrls().filter((url) =>
		url.includes("/api/players/"),
	);
	expect(playerRequests).toEqual([
		"/api/players/7?window=5&as_of_gw=2",
		"/api/players/7?window=5&season=2025-26",
	]);

	client.clear();
});

test("refetches archived detail after a season rollover but not after a gameweek advance", async () => {
	let liveMeta = {
		season: currentSeason,
		latest_gw: 16,
		data_status: "ready",
	};
	let archivedFetches = 0;
	vi.mocked(fetch).mockImplementation(async (input) => {
		const url = new URL(String(input), "http://test");
		if (url.pathname === "/api/") {
			return new Response(JSON.stringify(liveMeta), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}
		archivedFetches += 1;
		const detail = (await (await mockApiFetch(input)).json()) as PlayerDetail;
		// The API resolves the element through the live season, so the same ID
		// can identify a different player after a rollover.
		return new Response(
			JSON.stringify({
				...detail,
				web_name: liveMeta.season === currentSeason ? "Saka" : "Palmer",
			}),
			{ status: 200, headers: { "Content-Type": "application/json" } },
		);
	});

	const client = renderPanel(previousSeason, createQueryClient());
	expect(await screen.findByRole("heading", { name: "Saka" })).toBeVisible();
	expect(archivedFetches).toBe(1);

	liveMeta = { ...liveMeta, latest_gw: 17 };
	await act(() => client.invalidateQueries({ queryKey: ["meta"] }));
	expect(client.getQueryData(["meta"])).toMatchObject({ latest_gw: 17 });
	expect(archivedFetches).toBe(1);

	liveMeta = { ...liveMeta, season: "2027-28" };
	await act(() => client.invalidateQueries({ queryKey: ["meta"] }));
	expect(await screen.findByRole("heading", { name: "Palmer" })).toBeVisible();
	expect(archivedFetches).toBe(2);

	client.clear();
});

function makeGameweek(overrides: Partial<PlayerGameweek> = {}): PlayerGameweek {
	return {
		round: 1,
		kickoff_time: "2026-08-15T15:00:00Z",
		opponent_name: "Bournemouth",
		opponent_short_name: "BOU",
		was_home: true,
		minutes: 90,
		total_points: 6,
		goals_scored: 0,
		assists: 0,
		bonus: 0,
		price: 6.0,
		expected_goals: 0.1,
		expected_assists: 0.1,
		expected_goal_involvements: 0.2,
		defensive_contribution: 8,
		defcon_hit: false,
		rolling_xg90: 0.1,
		rolling_xa90: 0.1,
		rolling_xgi90: 0.2,
		rolling_defcon: 8,
		...overrides,
	};
}

function makeBreakdown(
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

function mockDetailOverride(overrides: Partial<PlayerDetail>) {
	vi.mocked(fetch).mockImplementation(async (input) => {
		const response = await mockApiFetch(input);
		if (new URL(String(input), "http://test").pathname === "/api/") {
			return response;
		}
		const detail = (await response.json()) as PlayerDetail;
		return new Response(JSON.stringify({ ...detail, ...overrides }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	});
}

function tileValue(card: HTMLElement, label: string): string | null {
	const term = within(card).getByText(label);
	return term.parentElement?.querySelector("dd")?.textContent ?? null;
}

test("renders Expected Points card with horizon tiles, xPts per million, and proportional breakdown bars", async () => {
	mockDetailOverride({
		position: "DEF",
		gameweeks: [
			makeGameweek({ round: 1, price: 5.5 }),
			makeGameweek({ round: 2, price: 6.0 }),
		],
		expected_points: 5.4,
		expected_points_gw: 3,
		expected_points_3gw: 14.8,
		expected_points_5gw: 24.5,
		expected_points_breakdown: makeBreakdown({
			appearance: 2.0,
			goals: 0.6,
			assists: 0.4,
			clean_sheet: 1.8,
			conceded: -0.44,
			defcon: 0.7,
			bonus: 0.34,
			saves: 0,
		}),
	});

	renderPanel();

	const card = await screen.findByRole("region", { name: "Expected Points" });
	expect(tileValue(card, "GW3")).toBe("5.4");
	expect(tileValue(card, "3 GW")).toBe("14.8");
	expect(tileValue(card, "5 GW")).toBe("24.5");
	expect(tileValue(card, "xPts/\u00a3m")).toBe("0.90");

	const items = within(card).getAllByRole("listitem");
	expect(items.map((item) => item.textContent)).toEqual([
		"Appearance+2.0",
		"Goals+0.6",
		"Assists+0.4",
		"Clean Sheet+1.8",
		"Conceded-0.4",
		"DefCon+0.7",
		"Bonus+0.3",
	]);
	expect(within(card).queryByText("Saves")).not.toBeInTheDocument();

	const appearanceBar = card.querySelector<HTMLElement>(
		'[data-component="appearance"]',
	);
	const concededBar = card.querySelector<HTMLElement>(
		'[data-component="conceded"]',
	);
	expect(appearanceBar).toHaveAttribute("data-sign", "positive");
	expect(appearanceBar?.style.width).toBe("100%");
	expect(concededBar).toHaveAttribute("data-sign", "negative");
	expect(concededBar?.style.width).toBe("22%");
	expect(
		within(card).queryByText(/Next-GW expected points/),
	).not.toBeInTheDocument();
});

test("omits negligible components and distinguishes tiny non-zero projections from all-zero returns", async () => {
	mockDetailOverride({
		position: "GK",
		expected_points: 3.7,
		expected_points_gw: 3,
		expected_points_breakdown: makeBreakdown({
			appearance: 2.0,
			clean_sheet: 1.2,
			conceded: -0.04,
			saves: 0.5,
			goals: 0.03,
			assists: 0.01,
		}),
	});

	renderPanel();
	const card = await screen.findByRole("region", { name: "Expected Points" });
	const items = within(card).getAllByRole("listitem");
	expect(items.map((item) => item.textContent)).toEqual([
		"Appearance+2.0",
		"Clean Sheet+1.2",
		"Saves+0.5",
	]);
	expect(within(card).queryByText("Conceded")).not.toBeInTheDocument();
	expect(within(card).queryByText("Goals")).not.toBeInTheDocument();
	expect(within(card).queryByText("Assists")).not.toBeInTheDocument();
	cleanup();

	// Fit player with tiny positive components must render negligible copy and
	// never claim the player is ruled out.
	mockDetailOverride({
		status: "a",
		chance_of_playing_next_round: null,
		expected_points: 0.04,
		expected_points_gw: 3,
		expected_points_breakdown: makeBreakdown({
			appearance: 0.03,
			saves: 0.0099,
		}),
	});

	renderPanel();
	const tinyCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(
		within(tinyCard).getByText(NEGLIGIBLE_EXPECTED_POINTS_BREAKDOWN),
	).toBeInTheDocument();
	expect(within(tinyCard).queryByText(/ruled out/i)).not.toBeInTheDocument();
	expect(
		within(tinyCard).queryByText(/unavailability/i),
	).not.toBeInTheDocument();
	cleanup();

	mockDetailOverride({
		status: "a",
		chance_of_playing_next_round: null,
		expected_points: 0,
		expected_points_gw: 3,
		expected_points_breakdown: makeBreakdown(),
	});

	renderPanel();
	const zeroCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(
		within(zeroCard).getByText(NO_PROJECTED_RETURNS_BREAKDOWN),
	).toBeInTheDocument();
	expect(within(zeroCard).queryByText(/ruled out/i)).not.toBeInTheDocument();
});

test("shows availability scaling note for doubtful players with explicit and default chance", async () => {
	mockDetailOverride({
		status: "d",
		chance_of_playing_next_round: 75,
		expected_points: 3.6,
		expected_points_gw: 3,
		expected_points_3gw: 13.2,
		expected_points_5gw: 22.8,
		expected_points_breakdown: makeBreakdown({
			appearance: 1.5,
			goals: 1.4,
			assists: 0.7,
		}),
	});

	renderPanel(null, undefined, null);
	const card = await screen.findByRole("region", { name: "Expected Points" });
	expect(
		within(card).getByText(
			"Next-GW expected points are scaled by 75% chance of playing (only GW1 is discounted in 3-GW and 5-GW totals).",
		),
	).toBeInTheDocument();
	cleanup();

	mockDetailOverride({
		status: "d",
		chance_of_playing_next_round: null,
		expected_points: 2.4,
		expected_points_gw: 3,
		expected_points_3gw: 12.0,
		expected_points_5gw: 21.6,
	});

	renderPanel(null, undefined, null);
	const defaultChanceCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(
		within(defaultChanceCard).getByText(
			"Next-GW expected points are scaled by 50% chance of playing (only GW1 is discounted in 3-GW and 5-GW totals).",
		),
	).toBeInTheDocument();
});

test("shows unavailable zeroing note for injured players and doubtful players at 0% chance", async () => {
	mockDetailOverride({
		status: "i",
		chance_of_playing_next_round: 0,
		expected_points: 0,
		expected_points_gw: 3,
		expected_points_3gw: 0,
		expected_points_5gw: 0,
		expected_points_breakdown: makeBreakdown(),
	});

	renderPanel(null, undefined, null);
	const injuredCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(
		within(injuredCard).getByText(
			"Next-GW expected points are zeroed due to current unavailability.",
		),
	).toBeInTheDocument();
	cleanup();

	mockDetailOverride({
		status: "d",
		chance_of_playing_next_round: 0,
		expected_points: 0,
		expected_points_gw: 3,
		expected_points_3gw: 0,
		expected_points_5gw: 0,
		expected_points_breakdown: makeBreakdown(),
	});

	renderPanel(null, undefined, null);
	const zeroChanceCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(
		within(zeroChanceCard).getByText(
			"Next-GW expected points are zeroed due to current unavailability.",
		),
	).toBeInTheDocument();
	expect(
		within(zeroChanceCard).queryByText(/scaled by/),
	).not.toBeInTheDocument();
});

test("omits live availability scaling note on point-in-time asOfGw cutoffs", async () => {
	mockDetailOverride({
		status: "i",
		chance_of_playing_next_round: 0,
		expected_points: 5.4,
		expected_points_gw: 3,
		expected_points_3gw: 14.8,
		expected_points_5gw: 24.5,
		expected_points_breakdown: makeBreakdown({ appearance: 2.0, goals: 3.4 }),
	});

	renderPanel(null, undefined, 2);
	const card = await screen.findByRole("region", { name: "Expected Points" });
	expect(tileValue(card, "GW3")).toBe("5.4");
	expect(
		within(card).queryByText(/Next-GW expected points/),
	).not.toBeInTheDocument();
});

test("hides Expected Points card when projections are missing or on archived seasons", async () => {
	// Default mockApiFetch omits expected-points fields.
	renderPanel();
	await screen.findByRole("heading", { name: `${currentSeason} by Gameweek` });
	expect(
		screen.queryByRole("region", { name: "Expected Points" }),
	).not.toBeInTheDocument();
	cleanup();

	mockDetailOverride({
		expected_points: 5.5,
		expected_points_gw: 3,
		expected_points_3gw: 15.2,
		expected_points_5gw: 25.0,
		expected_points_breakdown: makeBreakdown({ appearance: 2.0, goals: 3.5 }),
	});

	renderPanel();
	expect(
		await screen.findByRole("region", { name: "Expected Points" }),
	).toBeInTheDocument();

	fireEvent.change(screen.getByLabelText("Season"), {
		target: { value: previousSeason },
	});
	await screen.findByRole("heading", { name: `${previousSeason} by Gameweek` });
	expect(
		screen.queryByRole("region", { name: "Expected Points" }),
	).not.toBeInTheDocument();
});

test("handles partial projection availability and zero price cleanly", async () => {
	mockDetailOverride({
		gameweeks: [makeGameweek({ round: 1, price: 0 })],
		expected_points: null,
		expected_points_gw: null,
		expected_points_3gw: 10.4,
		expected_points_5gw: 18.2,
		expected_points_breakdown: null,
	});

	renderPanel();
	const partialCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(tileValue(partialCard, "1 GW")).toBe("-");
	expect(tileValue(partialCard, "3 GW")).toBe("10.4");
	expect(tileValue(partialCard, "5 GW")).toBe("18.2");
	expect(tileValue(partialCard, "xPts/\u00a3m")).toBe("-");
	expect(within(partialCard).queryByText(/Breakdown/)).not.toBeInTheDocument();
	cleanup();

	mockDetailOverride({
		gameweeks: [makeGameweek({ round: 1, price: 0 })],
		expected_points: 6.2,
		expected_points_gw: null,
		expected_points_3gw: 16.0,
		expected_points_5gw: null,
		expected_points_breakdown: makeBreakdown({ appearance: 2.0, goals: 4.2 }),
	});

	renderPanel();
	const zeroPriceCard = await screen.findByRole("region", {
		name: "Expected Points",
	});
	expect(tileValue(zeroPriceCard, "1 GW")).toBe("6.2");
	expect(tileValue(zeroPriceCard, "3 GW")).toBe("16.0");
	expect(tileValue(zeroPriceCard, "5 GW")).toBe("-");
	expect(tileValue(zeroPriceCard, "xPts/\u00a3m")).toBe("-");
	expect(within(zeroPriceCard).getByText("1-GW Breakdown")).toBeInTheDocument();
});
