// @vitest-environment node
import { focusManager, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./api";
import {
	createQueryClient,
	LIVE_OVERLAY_GC_TIME_MS,
	LIVE_OVERLAY_STALE_TIME_MS,
	SNAPSHOT_GC_TIME_MS,
	SNAPSHOT_QUERY_OPTIONS,
	shouldRetryQuery,
} from "./queryClient";

afterEach(() => {
	focusManager.setFocused(undefined);
	vi.useRealTimers();
});

describe("queryClient defaults", () => {
	test("defaults to live-overlay freshness with 30-minute gcTime and window-focus refetching", () => {
		const client = createQueryClient();
		const defaults = client.getDefaultOptions().queries;

		expect(defaults?.staleTime).toBe(LIVE_OVERLAY_STALE_TIME_MS);
		expect(defaults?.gcTime).toBe(LIVE_OVERLAY_GC_TIME_MS);
		expect(defaults?.gcTime).toBe(30 * 60_000);
		expect(defaults?.refetchOnWindowFocus).toBe(true);
		expect(defaults?.retry).toBe(shouldRetryQuery);
	});

	test("marks immutable snapshot options as infinitely fresh with 60-minute gcTime", () => {
		expect(SNAPSHOT_QUERY_OPTIONS.staleTime).toBe(Number.POSITIVE_INFINITY);
		expect(SNAPSHOT_QUERY_OPTIONS.gcTime).toBe(SNAPSHOT_GC_TIME_MS);
		expect(SNAPSHOT_QUERY_OPTIONS.gcTime).toBe(60 * 60_000);
		expect(SNAPSHOT_QUERY_OPTIONS.refetchOnWindowFocus).toBe(false);
	});

	test("skips retries on 4xx ApiError responses but retries transient failures", () => {
		expect(shouldRetryQuery(0, new ApiError(404))).toBe(false);
		expect(shouldRetryQuery(0, new ApiError(422))).toBe(false);
		expect(shouldRetryQuery(0, new ApiError(502))).toBe(true);
		expect(shouldRetryQuery(1, new ApiError(503))).toBe(true);
		expect(shouldRetryQuery(2, new ApiError(503))).toBe(false);
		expect(shouldRetryQuery(0, new Error("network"))).toBe(true);
	});

	test("keeps live-overlay queries cached while fresh and refetches on focus once stale", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T12:00:00Z");
		vi.setSystemTime(start);

		const client = createQueryClient();
		client.mount();
		const queryFn = vi
			.fn()
			.mockResolvedValueOnce("v1")
			.mockResolvedValueOnce("v2");
		const observer = new QueryObserver<string>(client, {
			queryKey: ["form", 5, 0, null],
			queryFn,
		});
		const unsubscribe = observer.subscribe(() => {});

		await vi.waitFor(() => {
			expect(observer.getCurrentResult().data).toBe("v1");
		});
		expect(queryFn).toHaveBeenCalledTimes(1);

		// Stay cached while still within the 15-minute live-bootstrap TTL.
		vi.setSystemTime(
			new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS - 1),
		);
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(queryFn).toHaveBeenCalledTimes(1);

		// Refetch on window focus once the TTL has elapsed.
		vi.setSystemTime(new Date(start.getTime() + LIVE_OVERLAY_STALE_TIME_MS));
		focusManager.setFocused(false);
		focusManager.setFocused(true);

		await vi.waitFor(() => {
			expect(observer.getCurrentResult().data).toBe("v2");
		});
		expect(queryFn).toHaveBeenCalledTimes(2);

		unsubscribe();
		client.unmount();
		client.clear();
	});

	test("never refetches immutable snapshot queries on focus or after long idle periods", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T12:00:00Z");
		vi.setSystemTime(start);

		const client = createQueryClient();
		client.mount();
		const queryFn = vi.fn().mockResolvedValue("snapshot-v1");
		const observer = new QueryObserver<string>(client, {
			queryKey: ["formValidation", "2025-26"],
			queryFn,
			...SNAPSHOT_QUERY_OPTIONS,
		});
		const unsubscribe = observer.subscribe(() => {});

		await vi.waitFor(() => {
			expect(observer.getCurrentResult().data).toBe("snapshot-v1");
		});
		expect(queryFn).toHaveBeenCalledTimes(1);

		vi.setSystemTime(new Date(start.getTime() + 24 * 60 * 60_000));
		focusManager.setFocused(false);
		focusManager.setFocused(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(queryFn).toHaveBeenCalledTimes(1);

		// Remounting an observer after 24 hours still reuses the cached snapshot.
		unsubscribe();
		const remounted = new QueryObserver<string>(client, {
			queryKey: ["formValidation", "2025-26"],
			queryFn,
			...SNAPSHOT_QUERY_OPTIONS,
		});
		const unsubscribeRemounted = remounted.subscribe(() => {});
		expect(remounted.getCurrentResult().data).toBe("snapshot-v1");
		expect(queryFn).toHaveBeenCalledTimes(1);

		unsubscribeRemounted();
		client.unmount();
		client.clear();
	});

	test("retains inactive live-overlay and snapshot queries past the 5-minute default gcTime", async () => {
		vi.useFakeTimers();
		const client = createQueryClient();
		client.mount();

		const liveQueryFn = vi.fn().mockResolvedValue("live-v1");
		const liveObserver = new QueryObserver<string>(client, {
			queryKey: ["form", 5, 0, null],
			queryFn: liveQueryFn,
		});
		const unsubLive = liveObserver.subscribe(() => {});
		await vi.waitFor(() => {
			expect(liveObserver.getCurrentResult().data).toBe("live-v1");
		});
		unsubLive();

		const snapshotQueryFn = vi.fn().mockResolvedValue("snap-v1");
		const snapshotObserver = new QueryObserver<string>(client, {
			queryKey: ["clubs", "2025-26", 5, 30],
			queryFn: snapshotQueryFn,
			...SNAPSHOT_QUERY_OPTIONS,
		});
		const unsubSnap = snapshotObserver.subscribe(() => {});
		await vi.waitFor(() => {
			expect(snapshotObserver.getCurrentResult().data).toBe("snap-v1");
		});
		unsubSnap();

		// Past TanStack Query's 5-minute default (10 min): both stay cached.
		vi.advanceTimersByTime(10 * 60_000);
		expect(client.getQueryData(["form", 5, 0, null])).toBe("live-v1");
		expect(client.getQueryData(["clubs", "2025-26", 5, 30])).toBe("snap-v1");

		// Past live-overlay gcTime (35 min total): live query evicted, snapshot kept.
		vi.advanceTimersByTime(25 * 60_000);
		expect(client.getQueryData(["form", 5, 0, null])).toBeUndefined();
		expect(client.getQueryData(["clubs", "2025-26", 5, 30])).toBe("snap-v1");

		// Past snapshot gcTime (65 min total): snapshot evicted.
		vi.advanceTimersByTime(30 * 60_000);
		expect(client.getQueryData(["clubs", "2025-26", 5, 30])).toBeUndefined();

		client.unmount();
		client.clear();
	});
});
