import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

// Match the backend LIVE_BOOTSTRAP_TTL_SECONDS (900s) and CDN edge cache TTL
// for endpoints overlaid with live FPL bootstrap data.
export const LIVE_OVERLAY_STALE_TIME_MS = 15 * 60_000;

// Keep inactive live-overlay queries cached past their 15-minute staleTime so
// switching tabs or views reuses cached payloads instead of evicting after the
// 5-minute React Query default.
export const LIVE_OVERLAY_GC_TIME_MS = 30 * 60_000;

// Keep live FPL team imports fresher because entry picks hit the FPL API
// directly with no edge caching.
export const LIVE_TEAM_STALE_TIME_MS = 60_000;

// Retain immutable snapshot payloads for an hour after unmount so revisiting
// Model Evidence or Club Form does not refetch archived data.
export const SNAPSHOT_GC_TIME_MS = 60 * 60_000;

// Keep immutable snapshot queries (club form, backtest validation, and
// archived-season player detail) fresh for the lifetime of a deployment.
export const SNAPSHOT_QUERY_OPTIONS = {
	staleTime: Number.POSITIVE_INFINITY,
	gcTime: SNAPSHOT_GC_TIME_MS,
	refetchOnWindowFocus: false,
} as const;

// Skip retries on 4xx client errors (e.g. unknown FPL team ID) and cap
// retries for transient network or 5xx failures.
export function shouldRetryQuery(
	failureCount: number,
	error: unknown,
): boolean {
	if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
		return false;
	}
	return failureCount < 2;
}

// Default to the 15-minute live-overlay TTL and refetch stale queries on
// window focus so idle tabs pick up refreshed prices, availability, and new
// deployment metadata without redundant fetches while fresh. Immutable
// snapshot endpoints override these defaults with SNAPSHOT_QUERY_OPTIONS.
export function createQueryClient(): QueryClient {
	return new QueryClient({
		defaultOptions: {
			queries: {
				staleTime: LIVE_OVERLAY_STALE_TIME_MS,
				gcTime: LIVE_OVERLAY_GC_TIME_MS,
				refetchOnWindowFocus: true,
				retry: shouldRetryQuery,
			},
		},
	});
}
