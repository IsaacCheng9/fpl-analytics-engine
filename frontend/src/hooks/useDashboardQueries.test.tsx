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

function countRequests(fetchSpy: ReturnType<typeof vi.fn>, pathname: string) {
	return fetchSpy.mock.calls.filter(
		([input]) => new URL(String(input), "http://test").pathname === pathname,
	).length;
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
		expect(countRequests(fetchSpy, "/api/clubs/form")).toBe(2);

		client.clear();
	});
});
