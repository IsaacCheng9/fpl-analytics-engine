import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_PLAYER_WINDOW } from "./state";
import {
	DEFAULT_URL_STATE,
	readHistoryUrlState,
	readUrlState,
	useUrlState,
	writeUrlState,
} from "./urlState";

beforeEach(() => {
	window.history.replaceState(null, "", "/");
});

describe("urlState integer parsing and evidence season sync", () => {
	test("rejects float values for integer query parameters and does not open Compare on invalid IDs", () => {
		window.history.replaceState(
			null,
			"",
			"/?fpl_team=12.5&as_of_gw=4.5&player=7.2&compare_a=1.1&compare_b=2.9&compare_as_of_gw=3.5&min_games=2.5&window=5.5&min_minutes=90.5&player_window=4.2",
		);

		const state = readUrlState();
		expect(state.fplTeamId).toBeNull();
		expect(state.asOfGw).toBeNull();
		expect(state.selectedElement).toBeNull();
		expect(state.compareOpen).toBe(false);
		expect(state.compareLeftElement).toBeNull();
		expect(state.compareRightElement).toBeNull();
		expect(state.compareAsOfGw).toBeNull();
		expect(state.minGames).toBeNull();
		expect(state.windowSize).toBeNull();
		expect(state.minMinutes).toBeNull();
		expect(state.playerWindow).toBe(DEFAULT_PLAYER_WINDOW);
	});

	test("round-trips the Player Detail cutoff override only while Detail is open", () => {
		for (const playerAsOfGw of ["latest", 12] as const) {
			writeUrlState({ ...DEFAULT_URL_STATE, selectedElement: 7, playerAsOfGw });
			expect(readUrlState().playerAsOfGw).toBe(playerAsOfGw);
		}
		writeUrlState({ ...DEFAULT_URL_STATE, playerAsOfGw: 12 });
		expect(window.location.search).toBe("");

		window.history.replaceState(null, "", "/?player=7&player_as_of_gw=1.5");
		expect(readUrlState().playerAsOfGw).toBeNull();
	});

	test("still allows decimals for float threshold parameters", () => {
		window.history.replaceState(
			null,
			"",
			"/?max_price=7.5&max_fdr=2.5&min_hit_rate=0.4&min_window_xgi90=0.35",
		);

		const state = readUrlState();
		expect(state.transferFilters.maxPrice).toBe(7.5);
		expect(state.transferFilters.maxFdr).toBe(2.5);
		expect(state.minHitRate).toBe(0.4);
		expect(state.attackingThreatFilters.xgi.window).toBe(0.35);
	});

	test("omits the automatic min_minutes and round-trips explicit values including zero", () => {
		expect(readUrlState().minMinutes).toBeNull();
		writeUrlState(DEFAULT_URL_STATE);
		expect(window.location.search).toBe("");

		for (const minMinutes of [0, 180, 270]) {
			writeUrlState({ ...DEFAULT_URL_STATE, minMinutes });
			expect(window.location.search).toBe(`?min_minutes=${minMinutes}`);
			expect(readUrlState().minMinutes).toBe(minMinutes);
		}

		window.history.replaceState(null, "", "/?min_minutes=-1");
		expect(readUrlState().minMinutes).toBeNull();
	});

	test("round-trips valid evidence_season only on the evidence tab and rejects non-consecutive or pre-2023 seasons", () => {
		for (const evidenceSeason of ["2023-24", "2024-25", "2025-26"]) {
			writeUrlState({ ...DEFAULT_URL_STATE, tab: "evidence", evidenceSeason });
			expect(
				new URLSearchParams(window.location.search).get("evidence_season"),
			).toBe(evidenceSeason);
			expect(readUrlState().evidenceSeason).toBe(evidenceSeason);
		}

		writeUrlState({
			...DEFAULT_URL_STATE,
			tab: "form",
			evidenceSeason: "2025-26",
		});
		expect(
			new URLSearchParams(window.location.search).get("evidence_season"),
		).toBeNull();

		for (const invalid of ["bad", "2025-99", "2019-20", "2022-23"]) {
			window.history.replaceState(
				null,
				"",
				`/?tab=evidence&evidence_season=${invalid}`,
			);
			expect(readUrlState().evidenceSeason).toBeNull();
		}
	});

	test("round-trips exclude_unavailable and penalties_only on player tabs only", () => {
		writeUrlState({
			...DEFAULT_URL_STATE,
			tab: "form",
			transferFilters: {
				...DEFAULT_URL_STATE.transferFilters,
				excludeUnavailable: true,
				penaltiesOnly: true,
			},
		});
		const params = new URLSearchParams(window.location.search);
		expect(params.get("exclude_unavailable")).toBe("1");
		expect(params.get("penalties_only")).toBe("1");

		const parsed = readUrlState();
		expect(parsed.transferFilters.excludeUnavailable).toBe(true);
		expect(parsed.transferFilters.penaltiesOnly).toBe(true);

		writeUrlState({
			...DEFAULT_URL_STATE,
			tab: "clubs",
			transferFilters: {
				...DEFAULT_URL_STATE.transferFilters,
				excludeUnavailable: true,
				penaltiesOnly: true,
			},
		});
		const clubParams = new URLSearchParams(window.location.search);
		expect(clubParams.get("exclude_unavailable")).toBeNull();
		expect(clubParams.get("penalties_only")).toBeNull();

		window.history.replaceState(
			null,
			"",
			"/?exclude_unavailable=0&penalties_only=yes",
		);
		const invalid = readUrlState();
		expect(invalid.transferFilters.excludeUnavailable).toBe(false);
		expect(invalid.transferFilters.penaltiesOnly).toBe(false);
	});

	test("round-trips replacement mode only in an imported squad's player tables", () => {
		const replacing = {
			...DEFAULT_URL_STATE,
			fplTeamId: 123,
			replaceElement: 7,
			sellPrice: 6.4,
		};
		writeUrlState(replacing);
		expect(readUrlState()).toMatchObject({ replaceElement: 7, sellPrice: 6.4 });

		for (const inactive of [
			{ fplTeamId: null },
			{ showSquadView: true },
			{ tab: "clubs" as const },
		]) {
			writeUrlState({ ...replacing, ...inactive });
			const params = new URLSearchParams(window.location.search);
			expect(params.get("replace")).toBeNull();
			expect(params.get("sell")).toBeNull();
		}

		for (const [query, replaceElement] of [
			["replace=7&sell=6.4", null],
			["fpl_team=123&squad_view=1&replace=7&sell=6.4", null],
			["fpl_team=123&replace=0&sell=6.4", null],
			["fpl_team=123&replace=7&sell=-1", 7],
			["fpl_team=123&replace=7&sell=101", 7],
		] as const) {
			window.history.replaceState(null, "", `/?${query}`);
			expect(readUrlState()).toMatchObject({ replaceElement, sellPrice: null });
		}
	});

	test("round-trips squad bank only when fpl_team is set and validates [0, 100] bounds", () => {
		writeUrlState({
			...DEFAULT_URL_STATE,
			fplTeamId: 123,
			squadBank: 1.5,
		});
		expect(new URLSearchParams(window.location.search).get("bank")).toBe("1.5");
		expect(readUrlState().squadBank).toBe(1.5);

		writeUrlState({
			...DEFAULT_URL_STATE,
			fplTeamId: 123,
			squadBank: 0,
		});
		expect(new URLSearchParams(window.location.search).get("bank")).toBe("0");
		expect(readUrlState().squadBank).toBe(0);

		writeUrlState({
			...DEFAULT_URL_STATE,
			fplTeamId: null,
			squadBank: 2.5,
		});
		expect(new URLSearchParams(window.location.search).get("bank")).toBeNull();

		window.history.replaceState(null, "", "/?bank=2.5");
		expect(readUrlState().squadBank).toBeNull();

		for (const invalid of ["-0.1", "100.1", "abc", ""]) {
			window.history.replaceState(null, "", `/?fpl_team=123&bank=${invalid}`);
			expect(readUrlState().squadBank).toBeNull();
		}
	});

	test("accepts both squad_view=1 and view=squad for squad view URL compatibility", () => {
		window.history.replaceState(null, "", "/?fpl_team=123&view=squad");
		expect(readUrlState().showSquadView).toBe(true);

		window.history.replaceState(null, "", "/?fpl_team=123&squad_view=1");
		expect(readUrlState().showSquadView).toBe(true);

		window.history.replaceState(null, "", "/?view=squad");
		expect(readUrlState().showSquadView).toBe(false);
	});

	test("stores a validated UrlState snapshot in history.state and rejects malformed snapshots", () => {
		const stateWithOffTabFilter = {
			...DEFAULT_URL_STATE,
			tab: "defcon" as const,
			attackingThreatFilters: {
				...DEFAULT_URL_STATE.attackingThreatFilters,
				xgi: { window: 0.3, season: null },
			},
		};
		writeUrlState(stateWithOffTabFilter, { push: true });
		expect(window.location.search).toBe("?tab=defcon");
		expect(readHistoryUrlState(window.history.state)).toEqual(
			stateWithOffTabFilter,
		);

		expect(readHistoryUrlState(null)).toBeNull();
		expect(readHistoryUrlState({ fplUrlState: { tab: "form" } })).toBeNull();
		expect(
			readHistoryUrlState({
				fplUrlState: { ...DEFAULT_URL_STATE, tab: "unknown" },
			}),
		).toBeNull();
		expect(
			readHistoryUrlState({
				fplUrlState: { ...DEFAULT_URL_STATE, shortlist: ["1"] },
			}),
		).toBeNull();
	});
});

describe("actual comparison visibility", () => {
	test("round-trips form_actuals only when it differs from the default", () => {
		writeUrlState({
			...DEFAULT_URL_STATE,
			formLens: "actuals",
			actualComparisons: { goals: true, assists: false },
		});
		expect(
			new URLSearchParams(window.location.search).get("form_actuals"),
		).toBe("goals");
		expect(readUrlState().actualComparisons).toEqual({
			goals: true,
			assists: false,
		});

		writeUrlState({
			...DEFAULT_URL_STATE,
			formLens: "actuals",
			actualComparisons: { goals: true, assists: true },
		});
		expect(
			new URLSearchParams(window.location.search).get("form_actuals"),
		).toBe("goals,assists");

		writeUrlState(DEFAULT_URL_STATE);
		expect(
			new URLSearchParams(window.location.search).get("form_actuals"),
		).toBeNull();

		window.history.replaceState(null, "", "/?form_actuals=assists,bogus");
		expect(readUrlState().actualComparisons).toEqual({
			goals: false,
			assists: true,
		});
		expect(readUrlState().formLens).toBe("actuals");

		window.history.replaceState(null, "", "/?actual=goals");
		expect(readUrlState().actualComparisons).toEqual({
			goals: true,
			assists: false,
		});
		expect(readUrlState().formLens).toBe("actuals");

		window.history.replaceState(null, "", "/?metrics=xgi,xg,xa");
		expect(readUrlState().formLens).toBe("rates");

		window.history.replaceState(null, "", "/?lens=actuals");
		expect(readUrlState().formLens).toBe("actuals");
		expect(readUrlState().actualComparisons).toEqual({
			goals: true,
			assists: true,
		});

		window.history.replaceState(null, "", "/?lens=actuals&form_actuals=bogus");
		expect(readUrlState().formLens).toBe("actuals");
		expect(readUrlState().actualComparisons).toEqual({
			goals: true,
			assists: true,
		});

		writeUrlState({ ...DEFAULT_URL_STATE, formLens: "rates" });
		expect(new URLSearchParams(window.location.search).get("lens")).toBe(
			"rates",
		);
		expect(readUrlState().formLens).toBe("rates");
	});

	test("normalises contradictory non-actuals lens URLs by clearing form_actuals", () => {
		for (const query of [
			"lens=rates&form_actuals=goals",
			"lens=overview&form_actuals=goals,assists",
		]) {
			window.history.replaceState(null, "", `/?${query}`);
			expect(readUrlState().actualComparisons).toEqual({
				goals: false,
				assists: false,
			});
		}
	});

	test("preserves Overview lens round-trip when custom metrics are set while keeping default URLs clean", () => {
		writeUrlState(DEFAULT_URL_STATE);
		expect(window.location.search).toBe("");

		writeUrlState({
			...DEFAULT_URL_STATE,
			formLens: "overview",
			attackingMetrics: { xgi: true, xg: true, xa: true },
		});
		const params = new URLSearchParams(window.location.search);
		expect(params.get("lens")).toBe("overview");
		expect(params.get("metrics")).toBe("xgi,xg,xa");
		expect(readUrlState()).toMatchObject({
			formLens: "overview",
			attackingMetrics: { xgi: true, xg: true, xa: true },
		});

		// Reloading on another tab keeps lens=overview when custom metrics are in the URL.
		writeUrlState({
			...DEFAULT_URL_STATE,
			tab: "defcon",
			formLens: "overview",
			attackingMetrics: { xgi: true, xg: true, xa: true },
		});
		const offTabParams = new URLSearchParams(window.location.search);
		expect(offTabParams.get("tab")).toBe("defcon");
		expect(offTabParams.get("lens")).toBe("overview");
		expect(offTabParams.get("metrics")).toBe("xgi,xg,xa");
		expect(readUrlState()).toMatchObject({
			tab: "defcon",
			formLens: "overview",
			attackingMetrics: { xgi: true, xg: true, xa: true },
		});
	});
});

describe("useUrlState search debouncing", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test("coalesces rapid playerSearch edits into a single replaceState after 150 ms", () => {
		const replaceSpy = vi.spyOn(window.history, "replaceState");
		const pushSpy = vi.spyOn(window.history, "pushState");
		const { result } = renderHook(() => useUrlState());
		replaceSpy.mockClear();
		pushSpy.mockClear();

		act(() => {
			result.current[1].playerSearch("s");
		});
		act(() => {
			vi.advanceTimersByTime(50);
		});
		act(() => {
			result.current[1].playerSearch("sa");
		});
		act(() => {
			vi.advanceTimersByTime(50);
		});
		act(() => {
			result.current[1].playerSearch("saka");
		});
		act(() => {
			vi.advanceTimersByTime(149);
		});

		expect(replaceSpy).not.toHaveBeenCalled();
		expect(pushSpy).not.toHaveBeenCalled();
		expect(window.location.search).toBe("");

		act(() => {
			vi.advanceTimersByTime(1);
		});

		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(pushSpy).not.toHaveBeenCalled();
		expect(window.location.search).toBe("?q=saka");
	});

	test("flushes pending search query onto departing history entry before pushState on navigation", () => {
		const replaceSpy = vi.spyOn(window.history, "replaceState");
		const pushSpy = vi.spyOn(window.history, "pushState");
		const { result } = renderHook(() => useUrlState());
		replaceSpy.mockClear();
		pushSpy.mockClear();

		act(() => {
			result.current[1].playerSearch("saka");
		});
		act(() => {
			vi.advanceTimersByTime(50);
		});
		expect(replaceSpy).not.toHaveBeenCalled();
		expect(pushSpy).not.toHaveBeenCalled();

		act(() => {
			result.current[1].selectedElement(7);
		});

		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(replaceSpy.mock.calls[0]?.[2]).toBe("/?q=saka");
		expect(pushSpy).toHaveBeenCalledTimes(1);
		expect(pushSpy.mock.calls[0]?.[2]).toBe("/?q=saka&player=7");
		expect(replaceSpy.mock.invocationCallOrder[0]).toBeLessThan(
			pushSpy.mock.invocationCallOrder[0],
		);
		expect(window.location.search).toBe("?q=saka&player=7");

		act(() => {
			vi.advanceTimersByTime(200);
		});
		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(pushSpy).toHaveBeenCalledTimes(1);
	});

	test("cancels pending search timer and writes both immediately on non-search filter change", () => {
		const replaceSpy = vi.spyOn(window.history, "replaceState");
		const pushSpy = vi.spyOn(window.history, "pushState");
		const { result } = renderHook(() => useUrlState());
		replaceSpy.mockClear();
		pushSpy.mockClear();

		act(() => {
			result.current[1].playerSearch("saka");
		});
		act(() => {
			vi.advanceTimersByTime(50);
		});
		expect(replaceSpy).not.toHaveBeenCalled();

		act(() => {
			result.current[1].position("MID");
		});

		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(pushSpy).not.toHaveBeenCalled();
		const params = new URLSearchParams(window.location.search);
		expect(params.get("q")).toBe("saka");
		expect(params.get("position")).toBe("MID");

		act(() => {
			vi.advanceTimersByTime(200);
		});
		expect(replaceSpy).toHaveBeenCalledTimes(1);
		expect(pushSpy).not.toHaveBeenCalled();
	});

	test("cancels pending search timer on popstate so restored URL stays untouched", () => {
		const replaceSpy = vi.spyOn(window.history, "replaceState");
		const pushSpy = vi.spyOn(window.history, "pushState");
		const { result } = renderHook(() => useUrlState());
		replaceSpy.mockClear();
		pushSpy.mockClear();

		act(() => {
			result.current[1].playerSearch("saka");
		});
		act(() => {
			vi.advanceTimersByTime(50);
		});
		expect(replaceSpy).not.toHaveBeenCalled();

		const restoredState = { ...DEFAULT_URL_STATE, tab: "defcon" as const };
		window.history.replaceState(
			{ fplUrlState: restoredState },
			"",
			"/?tab=defcon",
		);
		replaceSpy.mockClear();

		act(() => {
			window.dispatchEvent(
				new PopStateEvent("popstate", {
					state: { fplUrlState: restoredState },
				}),
			);
		});

		expect(result.current[0].tab).toBe("defcon");
		expect(result.current[0].playerSearch).toBe("");
		expect(window.location.search).toBe("?tab=defcon");
		replaceSpy.mockClear();
		pushSpy.mockClear();

		act(() => {
			vi.advanceTimersByTime(200);
		});

		expect(replaceSpy).not.toHaveBeenCalled();
		expect(pushSpy).not.toHaveBeenCalled();
		expect(window.location.search).toBe("?tab=defcon");
		expect(result.current[0].playerSearch).toBe("");
	});
});
