// @vitest-environment node
import { describe, expect, test, vi } from "vitest";
import { SNAPSHOT_QUERY_OPTIONS } from "../queryClient";
import { playerDetailQuery } from "./playerDetailQuery";

describe("playerDetailQuery", () => {
	test("normalises season === liveSeason to null for key and request", async () => {
		const fetchSpy = vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ element: 7 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			),
		);
		vi.stubGlobal("fetch", fetchSpy);

		const implicit = playerDetailQuery({
			element: 7,
			window: 5,
			season: null,
			asOfGw: 10,
			liveSeason: "2026-27",
			latestGw: 16,
		});
		const explicit = playerDetailQuery({
			element: 7,
			window: 5,
			season: "2026-27",
			asOfGw: 10,
			liveSeason: "2026-27",
			latestGw: 16,
		});

		expect(explicit.queryKey).toEqual(implicit.queryKey);
		expect(explicit.queryKey).toEqual([
			"player",
			7,
			5,
			null,
			10,
			"2026-27",
			16,
		]);
		expect(explicit.staleTime).toBeUndefined();

		const signal = new AbortController().signal;
		await explicit.queryFn?.({
			queryKey: explicit.queryKey,
			signal,
			meta: undefined,
			client: undefined as never,
		});
		expect(fetchSpy).toHaveBeenCalledWith(
			"/api/players/7?window=5&as_of_gw=10",
			{ signal },
		);
	});

	test("keeps archived seasons immutable and keyed without latestGw", async () => {
		const fetchSpy = vi.fn(() =>
			Promise.resolve(
				new Response(JSON.stringify({ element: 7 }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			),
		);
		vi.stubGlobal("fetch", fetchSpy);

		const archived = playerDetailQuery({
			element: 7,
			window: 5,
			season: "2025-26",
			asOfGw: null,
			liveSeason: "2026-27",
			latestGw: 16,
		});

		expect(archived.queryKey).toEqual([
			"player",
			7,
			5,
			"2025-26",
			null,
			"2026-27",
		]);
		expect(archived.staleTime).toBe(SNAPSHOT_QUERY_OPTIONS.staleTime);

		const signal = new AbortController().signal;
		await archived.queryFn?.({
			queryKey: archived.queryKey,
			signal,
			meta: undefined,
			client: undefined as never,
		});
		expect(fetchSpy).toHaveBeenCalledWith(
			"/api/players/7?window=5&season=2025-26",
			{ signal },
		);
	});
});
