// @vitest-environment node
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	fetchClubForm,
	fetchClubFormValidation,
	fetchCurrentPlayerContext,
	fetchDefcon,
	fetchDefconProbability,
	fetchDefconProbabilityValidation,
	fetchForm,
	fetchFormValidation,
	fetchFplTeam,
	fetchMeta,
	fetchPlayerDetail,
} from "./api";

function okJson(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

describe("API fetcher AbortSignal forwarding", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	test("forwards AbortSignal to fetch across every API helper", async () => {
		const fetchSpy = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
			Promise.resolve(okJson({})),
		);
		vi.stubGlobal("fetch", fetchSpy);
		const controller = new AbortController();
		const { signal } = controller;

		await fetchMeta(signal);
		await fetchForm(
			{ window: 5, position: "", minMinutes: 90, asOfGw: 10 },
			signal,
		);
		await fetchCurrentPlayerContext(signal);
		await fetchDefcon(
			{ window: 5, position: "", minMinutes: 90, minHitRate: 0, asOfGw: 10 },
			signal,
		);
		await fetchDefconProbability(
			{ position: "", minGames: 0, asOfGw: 10 },
			signal,
		);
		await fetchClubForm({ window: 5, asOfGw: 10 }, signal);
		await fetchFormValidation({ season: "2025-26" }, signal);
		await fetchClubFormValidation({ season: "2025-26" }, signal);
		await fetchDefconProbabilityValidation({ season: "2025-26" }, signal);
		await fetchPlayerDetail(7, 5, "2025-26", 10, signal);
		await fetchFplTeam(123, 10, signal);

		expect(fetchSpy).toHaveBeenCalledTimes(11);
		for (const call of fetchSpy.mock.calls) {
			expect(call[1]).toEqual({ signal });
		}
	});

	test("omits RequestInit when no signal is passed", async () => {
		const fetchSpy = vi.fn(() => Promise.resolve(okJson({})));
		vi.stubGlobal("fetch", fetchSpy);

		await fetchMeta();

		expect(fetchSpy).toHaveBeenCalledWith("/api/");
	});
});
