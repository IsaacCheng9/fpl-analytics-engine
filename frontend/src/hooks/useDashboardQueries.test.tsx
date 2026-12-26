import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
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
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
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
		expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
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
		expect(countRequests(fetchSpy, "/api/players/form")).toBe(2);
		expect(countRequests(fetchSpy, "/api/players/current-context")).toBe(1);
		expect(countRequests(fetchSpy, "/api/")).toBe(1);

		// Past 15m, live-overlay queries and meta refetch on window focus.
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/")).toBe(2);
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(4);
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

	test("refetches fresh squad fixtures when meta advances next_gw", async () => {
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
						tab: "form",
						fplTeamId: 123,
						showSquadView,
					}}
				/>
			</QueryClientProvider>
		);
		const contextPath = "/api/players/current-context";
		const view = render(renderHarness(false));
		await waitFor(() => {
			expect(countRequests(fetchSpy, "/api/players/form")).toBe(1);
		});

		// Open Squad View just before the deadline, then refocus once the older
		// metadata is stale but the fixtures are still fresh.
		vi.setSystemTime(new Date(start.getTime() + 9 * 60_000));
		view.rerender(renderHarness(true));
		await waitFor(() => {
			expect(countRequests(fetchSpy, contextPath)).toBe(1);
		});
		nextGw = 18;
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await waitFor(() => {
			expect(countRequests(fetchSpy, contextPath)).toBe(2);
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
});
