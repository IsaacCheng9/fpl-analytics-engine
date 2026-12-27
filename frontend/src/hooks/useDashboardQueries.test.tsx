import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	createQueryClient,
	LIVE_OVERLAY_STALE_TIME_MS,
	LIVE_TEAM_STALE_TIME_MS,
} from "../queryClient";
import { readUrlState, type UrlState } from "../urlState";
import { useDashboardQueries } from "./useDashboardQueries";

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

function mockDashboardFetch(input: RequestInfo | URL): Promise<Response> {
	const url = new URL(String(input), "http://test");
	if (url.pathname === "/api/") {
		return Promise.resolve(
			jsonResponse({
				name: "fpl-analytics-engine",
				season: "2025-26",
				latest_gw: 28,
				data_status: "ready",
				next_deadline: null,
			}),
		);
	}
	if (url.pathname === "/api/fpl-team/123") {
		return Promise.resolve(
			jsonResponse({
				entry_id: 123,
				as_of_gw: 28,
				bank: 1.5,
				owned_elements: [1],
				picks: [],
			}),
		);
	}
	if (url.pathname === "/api/players/form-validation") {
		return Promise.resolve(
			jsonResponse({
				window: 5,
				horizon: 5,
				top_k: 20,
				n_predictions: 100,
				n_gameweeks: 10,
				swing_persistence: null,
				swing_persistence_low: null,
				swing_persistence_high: null,
				minutes_persistence: null,
				minutes_forecast: [],
				signals: [],
			}),
		);
	}
	if (url.pathname === "/api/players/defcon-probability-validation") {
		return Promise.resolve(
			jsonResponse({
				n_predictions: 100,
				model_brier: 0.2,
				binary_model_brier: 0.21,
				count_model_brier: 0.22,
				raw_rate_brier: 0.25,
				constant_brier: 0.24,
				model_ece: 0.02,
				binary_model_ece: 0.03,
				count_model_ece: 0.03,
				raw_rate_ece: 0.05,
				model_improvement_vs_raw: 0.2,
				model_improvement_vs_binary: 0.05,
				model_improvement_vs_count: 0.09,
				model_improvement_vs_constant: 0.16,
				calibration: [],
			}),
		);
	}
	if (url.pathname === "/api/players/expected-points-validation") {
		return Promise.resolve(
			jsonResponse({
				horizon: 1,
				top_k: 11,
				n_predictions: 100,
				n_gameweeks: 10,
				signals: [],
				ep_next_n_predictions: 0,
				ep_next_n_gameweeks: 0,
				ep_next_signals: [],
			}),
		);
	}
	return Promise.resolve(jsonResponse([]));
}

function DashboardHarness({ urlState }: { urlState: UrlState }) {
	useDashboardQueries(urlState);
	return null;
}

function countRequests(
	fetchSpy: ReturnType<typeof vi.fn>,
	pathname: string,
	season?: string,
) {
	return fetchSpy.mock.calls.filter(([input]) => {
		const url = new URL(String(input), "http://test");
		return (
			url.pathname === pathname &&
			(season === undefined || url.searchParams.get("season") === season)
		);
	}).length;
}

function deferredResponse() {
	let resolve!: (response: Response) => void;
	const promise = new Promise<Response>((settle) => {
		resolve = settle;
	});
	return { promise, resolve };
}

function flushFocusQueue() {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

afterEach(() => {
	focusManager.setFocused(undefined);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("useDashboardQueries freshness", () => {
	test("refetches stale live-overlay and live-team queries on focus while staying cached when fresh", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T12:00:00Z");
		vi.setSystemTime(start);

		const fetchSpy = vi.fn(mockDashboardFetch);
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const urlState: UrlState = {
			...readUrlState(),
			tab: "form",
			fplTeamId: 123,
			showSquadView: true,
		};

		render(
			<QueryClientProvider client={client}>
				<DashboardHarness urlState={urlState} />
			</QueryClientProvider>,
		);

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/defcon-probability")).toBe(
				1,
			);
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);
		});

		// Within 60s, neither live team nor live-overlay queries refetch on focus.
		vi.setSystemTime(new Date(start.getTime() + LIVE_TEAM_STALE_TIME_MS - 1));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await flushFocusQueue();
		expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);
		expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
		expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
		expect(countRequests(fetchSpy, "/api/")).toBe(1);

		// Past 60s (but under 15m), only fplTeam refetches on focus.
		vi.setSystemTime(new Date(start.getTime() + LIVE_TEAM_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(2);
		});
		await flushFocusQueue();
		expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
		expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
		expect(countRequests(fetchSpy, "/api/")).toBe(1);

		// Past 15m, live-overlay queries and meta refetch on window focus.
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(2);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(2);
			expect(countRequests(fetchSpy, "/api/players/defcon-probability")).toBe(
				2,
			);
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(3);
		});

		client.clear();
	});

	test("keeps club form and validation snapshots infinitely fresh without focus refetches", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T12:00:00Z");
		vi.setSystemTime(start);

		const fetchSpy = vi.fn(mockDashboardFetch);
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const view = render(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{ ...baseState, tab: "evidence", compareOpen: true }}
				/>
			</QueryClientProvider>,
		);

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/form-validation")).toBe(1);
			expect(
				countRequests(fetchSpy, "/api/players/expected-points-validation"),
			).toBe(1);
			expect(
				countRequests(fetchSpy, "/api/players/defcon-probability-validation"),
			).toBe(1);
			expect(countRequests(fetchSpy, "/api/clubs/form-validation")).toBe(1);
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
		});

		// Advance 24 hours and refocus; live compare queries refetch, snapshots do not.
		vi.setSystemTime(new Date(start.getTime() + 24 * 60 * 60_000));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
		});
		await flushFocusQueue();
		expect(countRequests(fetchSpy, "/api/players/form-validation")).toBe(1);
		expect(
			countRequests(fetchSpy, "/api/players/expected-points-validation"),
		).toBe(1);
		expect(
			countRequests(fetchSpy, "/api/players/defcon-probability-validation"),
		).toBe(1);
		expect(countRequests(fetchSpy, "/api/clubs/form-validation")).toBe(1);
		expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(1);

		// Switch to the main clubs tab with a distinct window and verify clubQuery
		// also stays immutable across focus after 48 hours.
		view.rerender(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "clubs",
						windowSize: 6,
						compareOpen: false,
					}}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(2);
		});

		vi.setSystemTime(new Date(start.getTime() + 48 * 60 * 60_000));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(3);
		});
		await flushFocusQueue();
		expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(2);

		client.clear();
	});

	test("refetches fresh squad fixtures, form, and DefCon probabilities when meta advances next_gw", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-12-26T10:50:00Z");
		vi.setSystemTime(start);

		let nextGw = 17;
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						season: "2026-27",
						latest_gw: 16,
						data_status: "ready",
						next_deadline: null,
						next_gw: nextGw,
					}),
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const renderHarness = (showSquadView: boolean) => (
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "defcon",
						fplTeamId: 123,
						showSquadView,
					}}
				/>
			</QueryClientProvider>
		);
		const contextPath = "/api/players/current-context";
		const defconProbPath = "/api/players/defcon-probability";
		const countSquadForm = () =>
			fetchSpy.mock.calls.filter(([input]) => {
				const url = new URL(String(input), "http://test");
				return (
					url.pathname === "/api/players/form" &&
					url.searchParams.get("min_minutes") === "0"
				);
			}).length;
		const view = render(renderHarness(false));
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(1);
		});

		// Open Squad View just before the deadline, then refocus once the older
		// metadata is stale while the squad queries are still fresh.
		vi.setSystemTime(new Date(start.getTime() + 9 * 60_000));
		view.rerender(renderHarness(true));
		await waitFor(() => {
			expect(countRequests(fetchSpy, contextPath)).toBe(1);
			expect(countSquadForm()).toBe(1);
			expect(countRequests(fetchSpy, defconProbPath)).toBe(1);
		});
		nextGw = 18;
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, contextPath)).toBe(2);
			expect(countSquadForm()).toBe(2);
			expect(countRequests(fetchSpy, defconProbPath)).toBe(2);
		});

		client.clear();
	});

	test("refetches club form and live-season validation when meta advances latest_gw", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T12:00:00Z");
		vi.setSystemTime(start);

		let currentLatestGw = 28;
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						season: "2026-27",
						latest_gw: currentLatestGw,
						data_status: "ready",
						next_deadline: null,
					}),
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const view = render(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{ ...baseState, tab: "evidence", compareOpen: true }}
				/>
			</QueryClientProvider>,
		);

		await waitFor(() => {
			expect(
				countRequests(fetchSpy, "/api/players/form-validation", "2026-27"),
			).toBe(1);
			expect(
				countRequests(
					fetchSpy,
					"/api/players/expected-points-validation",
					"2026-27",
				),
			).toBe(1);
			expect(
				countRequests(
					fetchSpy,
					"/api/players/defcon-probability-validation",
					"2026-27",
				),
			).toBe(1);
			expect(
				countRequests(fetchSpy, "/api/clubs/form-validation", "2026-27"),
			).toBe(1);
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(1);
		});

		// Cache an archived evidence season as well so we can verify it does not
		// refetch when live latest_gw advances.
		view.rerender(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "evidence",
						evidenceSeason: "2025-26",
						compareOpen: true,
					}}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => {
			expect(
				countRequests(fetchSpy, "/api/players/form-validation", "2025-26"),
			).toBe(1);
		});

		// Return to the live evidence season, deploy GW29, and refocus past TTL.
		view.rerender(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "evidence",
						evidenceSeason: "2026-27",
						compareOpen: true,
					}}
				/>
			</QueryClientProvider>,
		);
		currentLatestGw = 29;
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await waitFor(() => {
			expect(
				countRequests(fetchSpy, "/api/players/form-validation", "2026-27"),
			).toBe(2);
			expect(
				countRequests(
					fetchSpy,
					"/api/players/expected-points-validation",
					"2026-27",
				),
			).toBe(2);
			expect(
				countRequests(
					fetchSpy,
					"/api/players/defcon-probability-validation",
					"2026-27",
				),
			).toBe(2);
			expect(
				countRequests(fetchSpy, "/api/clubs/form-validation", "2026-27"),
			).toBe(2);
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(2);
		});

		// Archived evidence stays cached across the new GW deployment.
		view.rerender(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "evidence",
						evidenceSeason: "2025-26",
						compareOpen: false,
					}}
				/>
			</QueryClientProvider>,
		);
		await flushFocusQueue();
		expect(
			countRequests(fetchSpy, "/api/players/form-validation", "2025-26"),
		).toBe(1);

		// Main Clubs tab also refetches when latest_gw advances to GW30.
		view.rerender(
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{
						...baseState,
						tab: "clubs",
						windowSize: 6,
						compareOpen: false,
					}}
				/>
			</QueryClientProvider>,
		);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(3);
		});

		currentLatestGw = 30;
		vi.setSystemTime(
			new Date(start.getTime() + 2 * LIVE_OVERLAY_STALE_TIME_MS),
		);
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(4);
		});

		// Every club-form request sends the explicit resolved as_of_gw matching
		// its cache key so a mid-deployment refresh never stores a newer GW under
		// an older key.
		const clubUrls = fetchSpy.mock.calls
			.map(([input]) => new URL(String(input), "http://test"))
			.filter((url) => url.pathname === "/api/clubs/form");
		expect(clubUrls.map((url) => url.searchParams.get("as_of_gw"))).toEqual([
			"28",
			"29",
			"29",
			"30",
		]);

		client.clear();
	});

	test("refetches live player, squad, and compare queries when meta advances latest_gw or season", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-12-26T12:00:00Z");
		vi.setSystemTime(start);

		let currentSeason = "2026-27";
		let currentLatestGw = 16;
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						season: currentSeason,
						latest_gw: currentLatestGw,
						data_status: "ready",
						next_deadline: null,
						next_gw: currentLatestGw + 1,
					}),
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const renderState = (overrides: Partial<UrlState>) => (
			<QueryClientProvider client={client}>
				<DashboardHarness urlState={{ ...baseState, ...overrides }} />
			</QueryClientProvider>
		);

		// Start on form tab so meta is fetched at t=0, with a window that later
		// steps never reuse so this entry's staleness cannot add refetches.
		const view = render(renderState({ tab: "form", windowSize: 7 }));
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
		});

		// Open squad view and compare at t=14m30s so all live queries (including
		// fplTeam with its 60s staleTime) are still fresh when meta expires at t=15m.
		vi.setSystemTime(
			new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS - 30_000),
		);
		view.rerender(
			renderState({
				tab: "form",
				fplTeamId: 123,
				showSquadView: true,
				compareOpen: true,
				windowSize: 6,
				compareWindow: 5,
			}),
		);
		await waitFor(() => {
			// Initial form (w=7) + form and squadForm (w=6) + compareForm (w=5).
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(3);
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(1);
			expect(countRequests(fetchSpy, "/api/players/defcon-probability")).toBe(
				1,
			);
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);
		});

		// Also visit defcon tab at t=10m so the main defcon query is cached fresh.
		view.rerender(
			renderState({
				tab: "defcon",
				fplTeamId: 123,
				showSquadView: false,
				compareOpen: true,
				windowSize: 6,
				compareWindow: 5,
			}),
		);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(2);
		});

		// Switch back to form + squad + compare, advance latest_gw to 17, and
		// refocus right when meta expires (t=15m) while the t=10m queries are
		// still within their 15m staleTime.
		view.rerender(
			renderState({
				tab: "form",
				fplTeamId: 123,
				showSquadView: true,
				compareOpen: true,
				windowSize: 6,
				compareWindow: 5,
			}),
		);
		currentLatestGw = 17;
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(2);
			// form and squadForm (w=6) + compareForm (w=5)
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(5);
			// compareDefcon (w=5)
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(3);
			// squadDefconProbability + compareDefconProbability share ["defconProb", season, 17, null]
			expect(countRequests(fetchSpy, "/api/players/defcon-probability")).toBe(
				2,
			);
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(2);
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(2);
		});

		// Returning to the defcon tab must also refetch for GW17 rather than
		// serving the fresh GW16 entry.
		view.rerender(
			renderState({
				tab: "defcon",
				fplTeamId: 123,
				showSquadView: false,
				compareOpen: true,
				windowSize: 6,
				compareWindow: 5,
			}),
		);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(4);
		});

		// Roll over to a new season with the same latest_gw while all live queries
		// are still fresh and confirm every live query refetches under the new
		// season snapshot key.
		view.rerender(
			renderState({
				tab: "form",
				fplTeamId: 123,
				showSquadView: true,
				compareOpen: true,
				windowSize: 6,
				compareWindow: 5,
			}),
		);
		currentSeason = "2027-28";
		await client.invalidateQueries({ queryKey: ["meta"] });

		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(3);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(7);
			expect(countRequests(fetchSpy, "/api/players/defcon")).toBe(5);
			expect(countRequests(fetchSpy, "/api/players/defcon-probability")).toBe(
				3,
			);
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(3);
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(3);
		});

		client.clear();
	});

	test.each([
		["next_gw", { latest_gw: 16, next_gw: 18 }],
		["latest_gw", { latest_gw: 17, next_gw: 17 }],
	])("refetches the imported squad when %s advances and keeps it cached if that fails", async (_field, advancedMeta) => {
		let gameweeks = { latest_gw: 16, next_gw: 17 };
		let teamResponse: "initial" | "failed" | "updated" = "initial";
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						season: "2026-27",
						data_status: "ready",
						next_deadline: null,
						...gameweeks,
					}),
				);
			}
			if (url.pathname === "/api/fpl-team/123") {
				if (teamResponse === "failed") {
					return Promise.resolve(new Response(null, { status: 502 }));
				}
				return Promise.resolve(
					jsonResponse({
						entry_id: 123,
						as_of_gw: 16,
						bank: 1.5,
						owned_elements: teamResponse === "initial" ? [1, 2] : [3],
						picks: [],
					}),
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const defaults = client.getDefaultOptions();
		client.setDefaultOptions({
			...defaults,
			queries: { ...defaults.queries, retry: false },
		});
		const urlState: UrlState = {
			...readUrlState(),
			tab: "form",
			fplTeamId: 123,
		};
		const { result } = renderHook(() => useDashboardQueries(urlState), {
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={client}>{children}</QueryClientProvider>
			),
		});
		await waitFor(() => {
			expect(result.current.ownedElementList).toEqual([1, 2]);
		});
		await flushFocusQueue();
		// Loading metadata for the first time must not trigger a second import.
		expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);

		gameweeks = advancedMeta;
		teamResponse = "failed";
		await client.invalidateQueries({ queryKey: ["meta"] });
		await waitFor(() => {
			expect(result.current.fplTeamQuery.isRefetchError).toBe(true);
		});
		expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(2);
		expect(result.current.importedTeam?.entry_id).toBe(123);
		expect(result.current.ownedElements).toEqual(new Set([1, 2]));

		// A later healthy refetch on focus replaces the cached squad, even though
		// the failed attempt left it younger than the live-team stale time.
		teamResponse = "updated";
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(result.current.ownedElementList).toEqual([3]);
		});

		client.clear();
	});

	test("invalidates inactive cached teams when meta advances latest_gw", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-12-26T12:00:00Z");
		vi.setSystemTime(start);

		let currentLatestGw = 16;
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						season: "2026-27",
						latest_gw: currentLatestGw,
						data_status: "ready",
						next_deadline: null,
						next_gw: currentLatestGw + 1,
					}),
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const renderTeam = (fplTeamId: number | null) => (
			<QueryClientProvider client={client}>
				<DashboardHarness urlState={{ ...baseState, tab: "form", fplTeamId }} />
			</QueryClientProvider>
		);

		const view = render(renderTeam(123));
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);
		});

		// Clear the active team before the gameweek advances so it stays inactive.
		view.rerender(renderTeam(null));
		currentLatestGw = 17;
		await client.invalidateQueries({ queryKey: ["meta"] });
		await waitFor(() => {
			expect(
				client.getQueryState(["fplTeam", "2026-27", 123])?.isInvalidated,
			).toBe(true);
		});
		await flushFocusQueue();
		expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(1);

		// Switching back within the 60s staleTime refetches the invalidated team.
		vi.setSystemTime(
			new Date(start.getTime() + LIVE_TEAM_STALE_TIME_MS - 1_000),
		);
		view.rerender(renderTeam(123));
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/fpl-team/123")).toBe(2);
		});

		client.clear();
	});

	test.each([
		["latest_gw", { season: "2026-27", latest_gw: 17 }],
		["season", { season: "2027-28", latest_gw: 16 }],
	])("keeps form rows across window changes but clears them when %s advances", async (_field, advancedSnapshot) => {
		let snapshot = { season: "2026-27", latest_gw: 16 };
		let pendingForm: ReturnType<typeof deferredResponse> | null = null;
		const fetchSpy = vi.fn((input: RequestInfo | URL) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/") {
				return Promise.resolve(
					jsonResponse({
						name: "fpl-analytics-engine",
						data_status: "ready",
						next_deadline: null,
						next_gw: 17,
						...snapshot,
					}),
				);
			}
			if (url.pathname === "/api/players/form") {
				return (
					pendingForm?.promise ??
					Promise.resolve(jsonResponse([{ web_name: "Old" }]))
				);
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const { result, rerender } = renderHook(
			({ windowSize }: { windowSize: number }) =>
				useDashboardQueries({ ...baseState, tab: "form", windowSize }),
			{
				initialProps: { windowSize: 5 },
				wrapper: ({ children }: { children: ReactNode }) => (
					<QueryClientProvider client={client}>{children}</QueryClientProvider>
				),
			},
		);
		await waitFor(() => {
			expect(result.current.formQuery.data).toEqual([{ web_name: "Old" }]);
		});

		// Keep the old rows as placeholders while a new window loads.
		pendingForm = deferredResponse();
		rerender({ windowSize: 6 });
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
		});
		expect(result.current.formQuery.isPlaceholderData).toBe(true);
		expect(result.current.formQuery.data).toEqual([{ web_name: "Old" }]);
		pendingForm.resolve(jsonResponse([{ web_name: "Old" }]));
		await waitFor(() => {
			expect(result.current.formQuery.isPlaceholderData).toBe(false);
		});

		// Clear them while the first response for a new snapshot is pending.
		pendingForm = deferredResponse();
		snapshot = advancedSnapshot;
		await client.invalidateQueries({ queryKey: ["meta"] });
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(3);
		});
		expect(result.current.formQuery.isFetching).toBe(true);
		expect(result.current.formQuery.isPlaceholderData).toBe(false);
		expect(result.current.formQuery.data).toBeUndefined();

		pendingForm.resolve(jsonResponse([{ web_name: "New" }]));
		await waitFor(() => {
			expect(result.current.formQuery.data).toEqual([{ web_name: "New" }]);
		});

		client.clear();
	});

	test("forwards TanStack Query AbortSignal and aborts superseded in-flight requests", async () => {
		const signalsByWindow = new Map<string, AbortSignal>();
		const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input), "http://test");
			if (url.pathname === "/api/players/form") {
				const windowParam = url.searchParams.get("window") ?? "";
				if (init?.signal) {
					signalsByWindow.set(windowParam, init.signal);
				}
				if (windowParam === "6") {
					return new Promise<Response>(() => {});
				}
			}
			return mockDashboardFetch(input);
		});
		vi.stubGlobal("fetch", fetchSpy);

		const client = createQueryClient();
		const baseState = readUrlState();
		const renderWithWindow = (windowSize: number) => (
			<QueryClientProvider client={client}>
				<DashboardHarness
					urlState={{ ...baseState, tab: "form", windowSize }}
				/>
			</QueryClientProvider>
		);

		const view = render(renderWithWindow(6));
		await waitFor(() => {
			expect(signalsByWindow.has("6")).toBe(true);
		});
		const pendingSignal = signalsByWindow.get("6");
		expect(pendingSignal?.aborted).toBe(false);

		// Supersede the in-flight window=6 query by switching to window=7.
		view.rerender(renderWithWindow(7));
		await waitFor(() => {
			expect(signalsByWindow.has("7")).toBe(true);
			expect(pendingSignal?.aborted).toBe(true);
		});
		expect(signalsByWindow.get("7")?.aborted).toBe(false);

		client.clear();
	});
});

describe("useDashboardQueries shared payloads", () => {
	const playerDataPaths = [
		"/api/players/form",
		"/api/players/defcon",
		"/api/players/defcon-probability",
		"/api/clubs/form",
	];

	function renderHarness(initial: Partial<UrlState>) {
		const fetchSpy = vi.fn(mockDashboardFetch);
		vi.stubGlobal("fetch", fetchSpy);
		const client = createQueryClient();
		const baseState = readUrlState();
		const harness = renderHook(
			(overrides: Partial<UrlState>) =>
				useDashboardQueries({ ...baseState, ...overrides }),
			{
				initialProps: initial,
				wrapper: ({ children }: { children: ReactNode }) => (
					<QueryClientProvider client={client}>{children}</QueryClientProvider>
				),
			},
		);
		return { ...harness, client, fetchSpy };
	}

	test.each([
		["form", "/api/players/form"],
		["defcon", "/api/players/defcon"],
	] as const)("fetches the %s table once with min_minutes=0 as Min Minutes changes", async (tab, path) => {
		const { result, rerender, client, fetchSpy } = renderHarness({ tab });
		await waitFor(() => {
			expect(result.current.active?.isSuccess).toBe(true);
		});
		expect(result.current.minMinutes).toBe(180);
		const requests = fetchSpy.mock.calls.length;

		for (const minMinutes of [0, 90, 270]) {
			rerender({ tab, minMinutes });
			expect(result.current.minMinutes).toBe(minMinutes);
			expect(result.current.active?.isPlaceholderData).toBe(false);
			await flushFocusQueue();
		}

		expect(fetchSpy).toHaveBeenCalledTimes(requests);
		expect(countRequests(fetchSpy, path)).toBe(1);
		const url = fetchSpy.mock.calls
			.map(([input]) => new URL(String(input), "http://test"))
			.find((candidate) => candidate.pathname === path);
		expect(url?.searchParams.get("min_minutes")).toBe("0");

		client.clear();
	});

	test.each([
		["the latest gameweek", null],
		["a historical gameweek", 20],
	])("opens Squad View and Compare from cached tables at %s", async (_label, asOfGw) => {
		const shared = { asOfGw, windowSize: 6, fplTeamId: 123 };
		const { result, rerender, client, fetchSpy } = renderHarness({
			...shared,
			tab: "form",
		});
		for (const tab of ["form", "defcon", "defconProb", "clubs"] as const) {
			rerender({ ...shared, tab });
			await waitFor(() => {
				expect(result.current.active?.isSuccess).toBe(true);
			});
		}
		for (const path of playerDataPaths) {
			expect(countRequests(fetchSpy, path)).toBe(1);
		}

		rerender({
			...shared,
			tab: "form",
			showSquadView: true,
			compareOpen: true,
			compareWindow: 6,
			compareAsOfGw: asOfGw,
		});
		// Cached rows are available on the first render, with no loading state.
		expect(result.current.squadFormQuery.isSuccess).toBe(true);
		expect(result.current.squadDefconProbabilityQuery.isSuccess).toBe(true);
		expect(result.current.compareFormQuery.isSuccess).toBe(true);
		expect(result.current.compareDefconQuery.isSuccess).toBe(true);
		expect(result.current.compareDefconProbabilityQuery.isSuccess).toBe(true);
		expect(result.current.compareClubQuery.isSuccess).toBe(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
		});
		await flushFocusQueue();
		for (const path of playerDataPaths) {
			expect(countRequests(fetchSpy, path)).toBe(1);
		}

		client.clear();
	});
});
