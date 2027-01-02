import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { cloneElement, isValidElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FormPlayer } from "../api";
import { FormScatter } from "./FormScatter";
import {
	type FormScatterPlotProps,
	type ScatterPoint,
	ScatterTooltip,
} from "./FormScatterPlot";

const scatterPlotState = vi.hoisted(() => ({
	failureEnabled: false,
	lastProps: null as FormScatterPlotProps | null,
}));

vi.mock("./FormScatterPlot", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./FormScatterPlot")>();
	return {
		...actual,
		FormScatterPlot: (props: FormScatterPlotProps) => {
			scatterPlotState.lastProps = props;
			if (scatterPlotState.failureEnabled) {
				throw new Error("Simulated chart failure");
			}
			return <actual.FormScatterPlot {...props} />;
		},
	};
});

vi.mock("recharts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("recharts")>();
	return {
		...actual,
		// JSDOM has no layout engine, so give Recharts fixed dimensions in tests.
		ResponsiveContainer: ({
			children,
		}: {
			children: ReactElement<{ width?: number; height?: number }>;
		}) =>
			isValidElement(children) ? (
				<div style={{ width: 640, height: 340 }}>
					{cloneElement(children, { width: 640, height: 340 })}
				</div>
			) : null,
	};
});

function makePlayer(overrides: Partial<FormPlayer> = {}): FormPlayer {
	return {
		element: 1,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10.2,
		window_games: 5,
		window_minutes: 450,
		window_xg90: 0.45,
		window_xa90: 0.35,
		window_xgi90: 0.8,
		season_xg90: 0.4,
		season_xa90: 0.3,
		season_xgi90: 0.7,
		delta_xg90: 0.05,
		delta_xa90: 0.05,
		delta_xgi90: 0.1,
		window_goals: 1,
		window_assists: 0,
		season_goals: 5,
		season_assists: 2,
		window_goals90: 0.2,
		window_assists90: 0,
		season_goals90: 0.5,
		season_assists90: 0.2,
		window_goals_minus_xg: 0.4,
		season_goals_minus_xg: 1.2,
		window_assists_minus_xa: -0.3,
		season_assists_minus_xa: 0.6,
		window_goals_minus_xg90: 0.08,
		season_goals_minus_xg90: 0.12,
		window_assists_minus_xa90: -0.06,
		season_assists_minus_xa90: 0.06,
		est_xg90: 0.42,
		est_xa90: 0.32,
		est_xgi90: 0.74,
		projected_minutes: 84,
		projected_xgi: 0.69,
		expected_points: 6.0,
		expected_points_3gw: 17.8,
		expected_points_5gw: 29.0,
		window_xg90_per_million: 0.04,
		window_xa90_per_million: 0.03,
		window_xgi90_per_million: 0.08,
		season_points_per_million: 12.5,
		window_start_rate: 1,
		window_mins_per_appearance: 90,
		upcoming_fixtures: 5,
		avg_fdr: 2.6,
		next_fixture_gw: 10,
		next_opponent_name: "Fulham",
		next_was_home: true,
		next_fdr: 2,
		next_fixtures: [],
		current_ownership: 35.4,
		status: "a",
		chance_of_playing_next_round: null,
		news: null,
		yellow_cards: 0,
		penalties_order: null,
		corners_order: null,
		direct_freekicks_order: null,
		as_of_gw: 9,
		...overrides,
	};
}

const samplePlayers: FormPlayer[] = [
	makePlayer({
		element: 1,
		web_name: "Raya",
		position: "GK",
		team_name: "Arsenal",
		price: 5.5,
		projected_xgi: 0.02,
		est_xgi90: 0.02,
		projected_minutes: 90,
		window_xgi90: 0.01,
		season_xgi90: 0.02,
		expected_points: 4.4,
		expected_points_3gw: 12.6,
		expected_points_5gw: 20.5,
	}),
	makePlayer({
		element: 2,
		web_name: "Gabriel",
		position: "DEF",
		team_name: "Arsenal",
		price: 6.2,
		projected_xgi: 0.18,
		est_xgi90: 0.19,
		projected_minutes: 86,
		window_xgi90: 0.22,
		season_xgi90: 0.17,
		expected_points: 5.2,
		expected_points_3gw: 15.4,
		expected_points_5gw: 25.0,
	}),
	makePlayer({
		element: 3,
		web_name: "Saka",
		position: "MID",
		team_name: "Arsenal",
		price: 10.2,
		projected_xgi: 0.69,
		est_xgi90: 0.74,
		projected_minutes: 84,
		window_xgi90: 0.8,
		season_xgi90: 0.7,
		expected_points: 6.0,
		expected_points_3gw: 17.8,
		expected_points_5gw: 29.0,
	}),
	makePlayer({
		element: 4,
		web_name: "Haaland",
		position: "FWD",
		team_name: "Man City",
		price: 15.0,
		projected_xgi: 0.92,
		est_xgi90: 0.96,
		projected_minutes: 86,
		window_xgi90: 1.05,
		season_xgi90: 0.95,
		expected_points: 7.4,
		expected_points_3gw: 21.6,
		expected_points_5gw: 34.5,
	}),
];

function mockLocalStorage(overrides?: Partial<Storage>) {
	const storage = new Map<string, string>();
	const localStorageMock: Storage = {
		get length() {
			return storage.size;
		},
		clear: () => storage.clear(),
		getItem: (key) => storage.get(key) ?? null,
		key: (index) => Array.from(storage.keys())[index] ?? null,
		removeItem: (key) => {
			storage.delete(key);
		},
		setItem: (key, value) => {
			storage.set(key, value);
		},
		...overrides,
	};
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
}

beforeEach(() => {
	mockLocalStorage();
	scatterPlotState.failureEnabled = false;
	scatterPlotState.lastProps = null;
});

afterEach(() => {
	vi.restoreAllMocks();
});

test("starts collapsed by default and hides mode switcher until expanded", async () => {
	render(<FormScatter players={samplePlayers} />);

	const showButton = screen.getByRole("button", { name: "Show Chart" });
	expect(showButton).toHaveAttribute("aria-expanded", "false");
	expect(
		screen.queryByRole("region", { name: "Attacking Form Scatter Chart" }),
	).not.toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	).not.toBeInTheDocument();

	fireEvent.click(showButton);

	expect(
		await screen.findByRole("button", { name: "Hide Chart" }),
	).toHaveAttribute("aria-expanded", "true");
	expect(
		await screen.findByRole("region", { name: "Attacking Form Scatter Chart" }),
	).toBeInTheDocument();
	expect(
		await screen.findByRole("button", { name: "Projected xGI vs Price" }),
	).toHaveAttribute("aria-pressed", "true");
	expect(window.localStorage.getItem("fpl-form-scatter-collapsed")).toBe(
		"false",
	);
	// Let the lazy FormScatterPlot chunk settle inside the test.
	await screen.findByText("Projected xGI");
});

test("skips chart computation until the chart is expanded", async () => {
	const readProjectedXgi = vi.fn(() => 0.69);
	const player = Object.defineProperty(makePlayer(), "projected_xgi", {
		get: readProjectedXgi,
	});

	const view = render(<FormScatter players={[player]} />);
	view.rerender(<FormScatter players={[player, ...samplePlayers]} />);
	expect(readProjectedXgi).not.toHaveBeenCalled();

	fireEvent.click(screen.getByRole("button", { name: "Show Chart" }));
	await waitFor(() => {
		expect(readProjectedXgi).toHaveBeenCalled();
	});
	await screen.findByText("Projected xGI");
});

test("contains a chart failure and recovers on retry", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	scatterPlotState.failureEnabled = true;
	try {
		render(<FormScatter players={samplePlayers} />);

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Unable to load Attacking Form Chart",
		);

		scatterPlotState.failureEnabled = false;
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("Projected xGI")).toBeInTheDocument();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	} finally {
		scatterPlotState.failureEnabled = false;
		consoleError.mockRestore();
	}
});

test("contains a rejected lazy FormScatterPlot chunk import", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
	vi.resetModules();
	vi.doMock("./FormScatterPlot", () =>
		Promise.reject(
			new TypeError(
				"Failed to fetch dynamically imported module: https://test/assets/FormScatterPlot-old.js",
			),
		),
	);
	try {
		const { FormScatter: FreshFormScatter } = await import("./FormScatter");
		render(<FreshFormScatter players={samplePlayers} />);

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Unable to load Attacking Form Chart",
		);
		expect(scatterPlotState.lastProps).toBeNull();
		expect(
			screen.getByRole("button", { name: "Reload page" }),
		).toBeInTheDocument();
	} finally {
		vi.doMock("./FormScatterPlot", async (importOriginal) => {
			const actual = await importOriginal<typeof import("./FormScatterPlot")>();
			return {
				...actual,
				FormScatterPlot: (props: FormScatterPlotProps) => {
					scatterPlotState.lastProps = props;
					if (scatterPlotState.failureEnabled) {
						throw new Error("Simulated chart failure");
					}
					return <actual.FormScatterPlot {...props} />;
				},
			};
		});
		vi.resetModules();
		consoleError.mockRestore();
	}
});

test("switches across all four modes and persists mode selection", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const firstRender = render(<FormScatter players={samplePlayers} />);

	expect(
		screen.getByRole("heading", { name: "Projected xGI vs Price" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("group", { name: "Horizon" }),
	).not.toBeInTheDocument();
	await waitFor(() => {
		expect(screen.getByText("Projected xGI")).toBeInTheDocument();
	});
	expect(screen.getByText("Price (\u00a3m)")).toBeInTheDocument();
	expect(screen.getByText(/Median \(/)).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "xPts vs Price" }));
	expect(
		screen.getByRole("heading", { name: "xPts vs Price" }),
	).toBeInTheDocument();
	expect(
		screen.getByText(/all positions, including clean sheets and DefCon/i),
	).toBeInTheDocument();
	expect(screen.getByRole("group", { name: "Horizon" })).toBeInTheDocument();
	expect(screen.getByText("Expected Points (1 GW)")).toBeInTheDocument();
	expect(screen.getByText("Median (\u00a38.2m, 5.6 xPts)")).toBeInTheDocument();
	expect(window.localStorage.getItem("fpl-form-scatter-mode")).toBe("xpts");

	fireEvent.click(
		screen.getByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	);
	expect(
		screen.getByRole("heading", { name: "Est. xGI/90 vs Projected Minutes" }),
	).toBeInTheDocument();
	expect(
		screen.queryByRole("group", { name: "Horizon" }),
	).not.toBeInTheDocument();
	expect(screen.getByText("Projected Minutes")).toBeInTheDocument();
	expect(screen.getByText("Est. xGI/90")).toBeInTheDocument();
	expect(screen.getByText(/60 Mins & Median \(/)).toBeInTheDocument();
	expect(window.localStorage.getItem("fpl-form-scatter-mode")).toBe("role");

	fireEvent.click(
		screen.getByRole("button", { name: "Recent vs Season xGI/90" }),
	);
	expect(
		screen.getByRole("heading", { name: "Recent vs Season xGI/90" }),
	).toBeInTheDocument();
	expect(screen.getByText("Season xGI/90")).toBeInTheDocument();
	expect(screen.getByText("Window xGI/90")).toBeInTheDocument();
	expect(screen.getByText("Equal Rate (y = x)")).toBeInTheDocument();
	expect(window.localStorage.getItem("fpl-form-scatter-mode")).toBe("swing");

	firstRender.unmount();
	render(<FormScatter players={samplePlayers} />);
	expect(
		screen.getByRole("heading", { name: "Recent vs Season xGI/90" }),
	).toBeInTheDocument();
	expect(
		screen.getByRole("button", { name: "Recent vs Season xGI/90" }),
	).toHaveAttribute("aria-pressed", "true");
});

test("switches xPts horizons (1 GW / 3 GW / 5 GW), updates metrics, domain, and persists selection", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const firstRender = render(<FormScatter players={samplePlayers} />);

	fireEvent.click(screen.getByRole("button", { name: "xPts vs Price" }));
	await waitFor(() => {
		expect(screen.getByText("Expected Points (1 GW)")).toBeInTheDocument();
	});

	const horizonGroup = within(screen.getByRole("group", { name: "Horizon" }));
	expect(horizonGroup.getByRole("button", { name: "1 GW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(horizonGroup.getByRole("button", { name: "3 GW" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	expect(horizonGroup.getByRole("button", { name: "5 GW" })).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	expect(screen.getByText("Median (\u00a38.2m, 5.6 xPts)")).toBeInTheDocument();
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 8]);
	expect(scatterPlotState.lastProps?.xptsHorizon).toBe(1);
	const points1Gw =
		scatterPlotState.lastProps?.series.flatMap((s) => s.points) ?? [];
	expect(points1Gw).toHaveLength(4);
	const raya1Gw = points1Gw.find((p) => p.name === "Raya");
	expect(raya1Gw?.y).toBe(4.4);
	expect(raya1Gw?.xptsPerMillion).toBeCloseTo(4.4 / 5.5, 5);
	// Y-axis ticks in xPts mode use clean integer or 1-decimal formatting, not 2 decimals.
	expect(screen.queryByText("8.00")).not.toBeInTheDocument();
	expect(screen.getByText("8")).toBeInTheDocument();

	fireEvent.click(horizonGroup.getByRole("button", { name: "3 GW" }));
	expect(horizonGroup.getByRole("button", { name: "3 GW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByText("Expected Points (3 GW)")).toBeInTheDocument();
	expect(
		screen.getByText("Median (\u00a38.2m, 16.6 xPts)"),
	).toBeInTheDocument();
	expect(window.localStorage.getItem("fpl-form-scatter-xpts-horizon")).toBe(
		"3",
	);
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 23]);
	expect(scatterPlotState.lastProps?.xptsHorizon).toBe(3);
	const raya3Gw = scatterPlotState.lastProps?.series
		.flatMap((s) => s.points)
		.find((p) => p.name === "Raya");
	expect(raya3Gw?.y).toBe(12.6);
	expect(raya3Gw?.xptsPerMillion).toBeCloseTo(12.6 / 5.5, 5);

	fireEvent.click(horizonGroup.getByRole("button", { name: "5 GW" }));
	expect(horizonGroup.getByRole("button", { name: "5 GW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	expect(screen.getByText("Expected Points (5 GW)")).toBeInTheDocument();
	expect(
		screen.getByText("Median (\u00a38.2m, 27.0 xPts)"),
	).toBeInTheDocument();
	expect(window.localStorage.getItem("fpl-form-scatter-xpts-horizon")).toBe(
		"5",
	);
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 37]);
	expect(scatterPlotState.lastProps?.xptsHorizon).toBe(5);
	const haaland5Gw = scatterPlotState.lastProps?.series
		.flatMap((s) => s.points)
		.find((p) => p.name === "Haaland");
	expect(haaland5Gw?.y).toBe(34.5);
	expect(haaland5Gw?.xptsPerMillion).toBeCloseTo(34.5 / 15.0, 5);

	firstRender.unmount();
	render(<FormScatter players={samplePlayers} />);
	expect(
		screen.getByRole("heading", { name: "xPts vs Price" }),
	).toBeInTheDocument();
	const restoredHorizons = within(
		screen.getByRole("group", { name: "Horizon" }),
	);
	expect(
		restoredHorizons.getByRole("button", { name: "5 GW" }),
	).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("Expected Points (5 GW)")).toBeInTheDocument();
});

test("shows helpful empty state when an xPts horizon is unavailable and lets users switch horizons", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", "xpts");
	const oneGwOnlyPlayers: FormPlayer[] = [
		makePlayer({
			element: 1,
			web_name: "Raya",
			position: "GK",
			price: 5.5,
			expected_points: 4.5,
			expected_points_3gw: null,
			expected_points_5gw: undefined,
		}),
		makePlayer({
			element: 2,
			web_name: "Gabriel",
			position: "DEF",
			price: 6.2,
			expected_points: 5.1,
			expected_points_3gw: null,
			expected_points_5gw: null,
		}),
	];

	const { container } = render(<FormScatter players={oneGwOnlyPlayers} />);
	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			2,
		);
	});

	const horizonGroup = within(screen.getByRole("group", { name: "Horizon" }));
	fireEvent.click(horizonGroup.getByRole("button", { name: "3 GW" }));
	expect(
		screen.getByText(
			"Expected points for 3 GW are unavailable for the current filter.",
		),
	).toBeInTheDocument();
	expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
		0,
	);

	fireEvent.click(horizonGroup.getByRole("button", { name: "5 GW" }));
	expect(
		screen.getByText(
			"Expected points for 5 GW are unavailable for the current filter.",
		),
	).toBeInTheDocument();

	// Horizon toggle stays visible in the empty state so the user can return to 1 GW.
	fireEvent.click(horizonGroup.getByRole("button", { name: "1 GW" }));
	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			2,
		);
	});
});

test("handles single-point, zero-xPts, and non-positive price edge cases in xPts mode", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", "xpts");

	const { rerender } = render(
		<FormScatter
			players={[
				makePlayer({
					element: 50,
					web_name: "Solo",
					price: 6.5,
					expected_points: 4.8,
				}),
			]}
		/>,
	);
	await waitFor(() => {
		expect(screen.getByText("Expected Points (1 GW)")).toBeInTheDocument();
	});
	expect(screen.queryByText(/Median/)).not.toBeInTheDocument();
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 6]);

	rerender(
		<FormScatter
			players={[
				makePlayer({
					element: 51,
					web_name: "BlankGw",
					price: 0,
					expected_points: 0,
				}),
			]}
		/>,
	);
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 1]);
	const zeroPricePoint = scatterPlotState.lastProps?.series[0]?.points[0];
	expect(zeroPricePoint?.xptsPerMillion).toBeNull();
});

test("falls back safely when localStorage is invalid or throws", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", "unknown-mode");
	window.localStorage.setItem("fpl-form-scatter-xpts-horizon", "99");

	const { unmount } = render(<FormScatter players={samplePlayers} />);
	expect(
		await screen.findByRole("heading", { name: "Projected xGI vs Price" }),
	).toBeInTheDocument();
	fireEvent.click(await screen.findByRole("button", { name: "xPts vs Price" }));
	expect(
		within(screen.getByRole("group", { name: "Horizon" })).getByRole("button", {
			name: "1 GW",
		}),
	).toHaveAttribute("aria-pressed", "true");
	unmount();

	mockLocalStorage({
		getItem: () => {
			throw new Error("storage blocked");
		},
		setItem: () => {
			throw new Error("storage blocked");
		},
	});

	render(<FormScatter players={samplePlayers} />);
	fireEvent.click(screen.getByRole("button", { name: "Show Chart" }));
	fireEvent.click(screen.getByRole("button", { name: "xPts vs Price" }));
	fireEvent.click(
		within(screen.getByRole("group", { name: "Horizon" })).getByRole("button", {
			name: "3 GW",
		}),
	);
	expect(
		within(screen.getByRole("group", { name: "Horizon" })).getByRole("button", {
			name: "3 GW",
		}),
	).toHaveAttribute("aria-pressed", "true");
	fireEvent.click(
		screen.getByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	);
	expect(
		screen.getByRole("heading", { name: "Est. xGI/90 vs Projected Minutes" }),
	).toBeInTheDocument();
});

test("filters out players with null or non-finite values for the active mode", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const partialPlayers: FormPlayer[] = [
		makePlayer({
			element: 10,
			web_name: "MissingProjected",
			position: "MID",
			projected_xgi: null,
			expected_points: 5.5,
			est_xgi90: 0.5,
			season_xgi90: 0.4,
			window_xgi90: 0.5,
		}),
		makePlayer({
			element: 11,
			web_name: "MissingEst",
			position: "FWD",
			projected_xgi: 0.6,
			expected_points: null,
			est_xgi90: null,
			season_xgi90: 0.4,
			window_xgi90: 0.5,
		}),
		makePlayer({
			element: 12,
			web_name: "MissingSwing",
			position: "DEF",
			projected_xgi: 0.2,
			expected_points: 4.9,
			est_xgi90: 0.22,
			season_xgi90: null,
			window_xgi90: 0.25,
		}),
		makePlayer({
			element: 13,
			web_name: "NonFinite",
			position: "GK",
			price: Number.NaN,
			projected_xgi: Number.POSITIVE_INFINITY,
			expected_points: Number.POSITIVE_INFINITY,
			est_xgi90: Number.NaN,
			projected_minutes: Number.POSITIVE_INFINITY,
			season_xgi90: Number.NaN,
			window_xgi90: Number.POSITIVE_INFINITY,
		}),
	];

	const { container } = render(<FormScatter players={partialPlayers} />);

	// Value mode excludes MissingProjected and NonFinite -> 2 dots plotted (DEF, FWD).
	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			2,
		);
	});
	expect(screen.queryByText("GK")).not.toBeInTheDocument();
	expect(screen.queryByText("MID")).not.toBeInTheDocument();
	expect(screen.getByText("DEF")).toBeInTheDocument();
	expect(screen.getByText("FWD")).toBeInTheDocument();

	// xPts mode excludes MissingEst (null xPts) and NonFinite -> 2 dots plotted (DEF, MID).
	fireEvent.click(screen.getByRole("button", { name: "xPts vs Price" }));
	expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
		2,
	);
	expect(screen.getByText("MID")).toBeInTheDocument();
	expect(screen.getByText("DEF")).toBeInTheDocument();
	expect(screen.queryByText("GK")).not.toBeInTheDocument();
	expect(screen.queryByText("FWD")).not.toBeInTheDocument();

	// Role mode excludes MissingEst and NonFinite -> 2 dots plotted (DEF, MID).
	fireEvent.click(
		screen.getByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	);
	expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
		2,
	);
	expect(screen.getByText("MID")).toBeInTheDocument();
	expect(screen.getByText("DEF")).toBeInTheDocument();
	expect(screen.queryByText("GK")).not.toBeInTheDocument();
	expect(screen.queryByText("FWD")).not.toBeInTheDocument();

	// Swing mode excludes MissingSwing and NonFinite -> 2 dots plotted (MID, FWD).
	fireEvent.click(
		screen.getByRole("button", { name: "Recent vs Season xGI/90" }),
	);
	expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
		2,
	);
	expect(screen.getByText("MID")).toBeInTheDocument();
	expect(screen.getByText("FWD")).toBeInTheDocument();
	expect(screen.queryByText("GK")).not.toBeInTheDocument();
	expect(screen.queryByText("DEF")).not.toBeInTheDocument();
});

test("handles single-point geometry cleanly across all three modes", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const solo = [makePlayer({ element: 50, web_name: "Solo", price: 6.5 })];
	const { container } = render(<FormScatter players={solo} />);

	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			1,
		);
	});
	// Value mode omits median reference lines when fewer than 2 players qualify.
	expect(screen.queryByText(/Median/)).not.toBeInTheDocument();
	expect(screen.getByText("\u00a36m")).toBeInTheDocument();
	expect(screen.getByText("\u00a37m")).toBeInTheDocument();

	// Role mode keeps the 60-minute threshold line without a median line.
	fireEvent.click(
		screen.getByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	);
	expect(screen.getByText("60 Mins")).toBeInTheDocument();
	expect(screen.queryByText(/60 Mins & Median/)).not.toBeInTheDocument();

	// Swing mode keeps the equal-rate diagonal.
	fireEvent.click(
		screen.getByRole("button", { name: "Recent vs Season xGI/90" }),
	);
	expect(screen.getByText("Equal Rate (y = x)")).toBeInTheDocument();
});

test("renders empty state when no players qualify for the active mode", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const { rerender } = render(<FormScatter players={[]} />);

	expect(
		await screen.findByText("No qualifying players for this mode and filter."),
	).toBeInTheDocument();

	rerender(
		<FormScatter
			players={[
				makePlayer({
					element: 99,
					projected_xgi: null,
					est_xgi90: 0.4,
				}),
			]}
		/>,
	);
	expect(
		screen.getByText("No qualifying players for this mode and filter."),
	).toBeInTheDocument();

	// Switching to a mode where the player has valid data renders the chart.
	fireEvent.click(
		screen.getByRole("button", { name: "Est. xGI/90 vs Projected Minutes" }),
	);
	expect(
		screen.queryByText("No qualifying players for this mode and filter."),
	).not.toBeInTheDocument();
});

test("groups points by position, supports squad/shortlist colour mode, and handles edge cases", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const withUnknownPos = [
		...samplePlayers,
		makePlayer({
			element: 5,
			web_name: "Manager",
			position: null,
			price: 4.5,
			projected_xgi: 0.1,
		}),
	];
	const { container, rerender } = render(
		<FormScatter players={withUnknownPos} />,
	);

	const region = screen.getByRole("region", {
		name: "Attacking Form Scatter Chart",
	});
	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			5,
		);
	});
	expect(within(region).getByText("GK")).toBeInTheDocument();
	expect(within(region).getByText("DEF")).toBeInTheDocument();
	expect(within(region).getByText("MID")).toBeInTheDocument();
	expect(within(region).getByText("FWD")).toBeInTheDocument();
	expect(within(region).getByText("Other")).toBeInTheDocument();
	expect(
		screen.queryByRole("button", { name: "Squad / Shortlist" }),
	).not.toBeInTheDocument();

	// Owned/shortlisted elements outside the plotted filter do not show the ring legend.
	rerender(
		<FormScatter players={samplePlayers} ownedElements={new Set([999])} />,
	);
	expect(
		screen.getByRole("button", { name: "Squad / Shortlist" }),
	).toBeInTheDocument();
	expect(
		within(region).queryByText("In Squad / Shortlist"),
	).not.toBeInTheDocument();

	// Matching owned/shortlisted players get a dark highlight ring in position mode.
	rerender(
		<FormScatter
			players={samplePlayers}
			ownedElements={new Set([2, 3])}
			shortlist={[3, 4]}
		/>,
	);

	expect(within(region).getByText("In Squad / Shortlist")).toBeInTheDocument();
	const circles = Array.from(
		container.querySelectorAll(".recharts-scatter-symbol circle"),
	);
	expect(circles.filter((c) => c.getAttribute("r") === "6")).toHaveLength(3);
	expect(
		circles.filter(
			(c) => c.getAttribute("stroke") === "var(--chart-tooltip-text)",
		),
	).toHaveLength(3);
	expect(circles.filter((c) => c.getAttribute("r") === "5")).toHaveLength(1);

	const squadButton = screen.getByRole("button", {
		name: "Squad / Shortlist",
	});
	fireEvent.click(squadButton);

	expect(squadButton).toHaveAttribute("aria-pressed", "true");
	expect(within(region).getByText("In Picks")).toBeInTheDocument();
	expect(within(region).getByText("Shortlisted")).toBeInTheDocument();
	expect(within(region).getByText("Picks & Shortlisted")).toBeInTheDocument();
	expect(within(region).getByText("Other")).toBeInTheDocument();
	expect(within(region).queryByText("MID")).not.toBeInTheDocument();

	// Clearing both squad and shortlist falls back to position colour mode.
	rerender(
		<FormScatter
			players={samplePlayers}
			ownedElements={new Set()}
			shortlist={[]}
		/>,
	);
	expect(
		screen.queryByRole("button", { name: "Squad / Shortlist" }),
	).not.toBeInTheDocument();
	expect(within(region).getByText("MID")).toBeInTheDocument();
	expect(within(region).queryByText("In Picks")).not.toBeInTheDocument();
});

test("preserves colourBy selection across Hide Chart and Show Chart", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	render(
		<FormScatter
			players={samplePlayers}
			ownedElements={new Set([2, 3])}
			shortlist={[3, 4]}
		/>,
	);

	const squadButton = await screen.findByRole("button", {
		name: "Squad / Shortlist",
	});
	fireEvent.click(squadButton);
	expect(squadButton).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("In Picks")).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Hide Chart" }));
	expect(
		screen.queryByRole("region", { name: "Attacking Form Scatter Chart" }),
	).not.toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: "Show Chart" }));
	const restoredSquadButton = await screen.findByRole("button", {
		name: "Squad / Shortlist",
	});
	expect(restoredSquadButton).toHaveAttribute("aria-pressed", "true");
	expect(screen.getByText("In Picks")).toBeInTheDocument();
});

test("applies CSS hover class without React hover state churn and handles hover-then-click", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const onPlayerClick = vi.fn();
	const { container } = render(
		<FormScatter players={samplePlayers} onPlayerClick={onPlayerClick} />,
	);

	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			4,
		);
	});
	expect(screen.getByText(/Click any dot for details\./)).toBeInTheDocument();

	const getCircles = () =>
		Array.from(container.querySelectorAll(".recharts-scatter-symbol circle"));
	expect(getCircles().every((c) => c.getAttribute("r") === "5")).toBe(true);
	expect(getCircles().every((c) => c.classList.contains("scatter-dot"))).toBe(
		true,
	);
	expect(getCircles()[0]).toHaveStyle({ cursor: "pointer" });

	// Hover styling is CSS-driven, so mouseEnter/mouseLeave never mutates SVG
	// radii or triggers React state updates across series.
	fireEvent.mouseEnter(getCircles()[0]);
	expect(getCircles().every((c) => c.getAttribute("r") === "5")).toBe(true);

	fireEvent.mouseEnter(getCircles()[2]);
	fireEvent.mouseLeave(getCircles()[0]);
	expect(getCircles().every((c) => c.getAttribute("r") === "5")).toBe(true);

	// Clicking a hovered dot still fires onPlayerClick with the right element.
	fireEvent.click(getCircles()[2]);
	expect(onPlayerClick).toHaveBeenCalledTimes(1);
	expect(onPlayerClick).toHaveBeenCalledWith(3);

	fireEvent.mouseLeave(getCircles()[2]);
	expect(getCircles().every((c) => c.getAttribute("r") === "5")).toBe(true);
});

test("omits click affordances when onPlayerClick is not provided", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	const { container } = render(<FormScatter players={[samplePlayers[0]]} />);

	await waitFor(() => {
		expect(container.querySelectorAll(".recharts-scatter-symbol")).toHaveLength(
			1,
		);
	});
	expect(
		screen.queryByText(/Click any dot for details/),
	).not.toBeInTheDocument();
	const dot = container.querySelector(".recharts-scatter-symbol circle");
	expect(dot).not.toBeNull();
	expect((dot as HTMLElement).style.cursor).toBe("");
});

test("renders rich tooltip metrics across all modes and handles inactive state", () => {
	const point: ScatterPoint = {
		element: 3,
		name: "Saka",
		team: "Arsenal",
		position: "MID",
		price: 10.0,
		projectedXgi: 0.69,
		estXgi90: 0.74,
		projectedMinutes: 84,
		windowXgi90: 0.8,
		seasonXgi90: 0.7,
		expectedPoints: 6.2,
		expectedPoints3gw: 17.5,
		expectedPoints5gw: 28.4,
		xptsPerMillion: 0.62,
		isOwned: true,
		isShortlisted: true,
		x: 10.0,
		y: 0.69,
	};

	const { container, rerender } = render(
		<ScatterTooltip
			active
			payload={[{ payload: point }]}
			mode="value"
			clickable
		/>,
	);
	const tooltip = within(container);

	expect(tooltip.getByText("Saka")).toBeInTheDocument();
	expect(tooltip.getByText("In Picks")).toBeInTheDocument();
	expect(tooltip.getByText("Shortlisted")).toBeInTheDocument();
	expect(tooltip.getByText("Arsenal / MID / \u00a310.0m")).toBeInTheDocument();
	expect(tooltip.getByText("Projected xGI")).toBeInTheDocument();
	expect(tooltip.getByText("0.69")).toBeInTheDocument();
	expect(tooltip.getByText("Est. xGI/90")).toBeInTheDocument();
	expect(tooltip.getByText("0.74")).toBeInTheDocument();
	expect(tooltip.getByText("Projected Mins")).toBeInTheDocument();
	expect(tooltip.getByText("84")).toBeInTheDocument();
	expect(
		tooltip.getByText("Click dot to open player details"),
	).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active
			payload={[{ payload: { ...point, y: 6.2 } }]}
			mode="xpts"
			xptsHorizon={1}
			clickable
		/>,
	);
	expect(tooltip.getByText("xPts (1 GW)")).toBeInTheDocument();
	expect(tooltip.getByText("6.2")).toBeInTheDocument();
	expect(tooltip.getByText("xPts/\u00a3m")).toBeInTheDocument();
	expect(tooltip.getByText("0.62")).toBeInTheDocument();
	expect(tooltip.getByText("Price")).toBeInTheDocument();
	expect(tooltip.getByText("\u00a310.0m")).toBeInTheDocument();
	expect(tooltip.getByText("Projected Mins")).toBeInTheDocument();
	expect(tooltip.getByText("84")).toBeInTheDocument();
	expect(tooltip.getByText("Est. xGI/90")).toBeInTheDocument();
	expect(tooltip.getByText("0.74")).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active
			payload={[{ payload: { ...point, y: 17.5, xptsPerMillion: 1.75 } }]}
			mode="xpts"
			xptsHorizon={3}
		/>,
	);
	expect(tooltip.getByText("xPts (3 GW)")).toBeInTheDocument();
	expect(tooltip.getByText("17.5")).toBeInTheDocument();
	expect(tooltip.getByText("1.75")).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active
			payload={[{ payload: { ...point, y: 28.4, xptsPerMillion: 2.84 } }]}
			mode="xpts"
			xptsHorizon={5}
		/>,
	);
	expect(tooltip.getByText("xPts (5 GW)")).toBeInTheDocument();
	expect(tooltip.getByText("28.4")).toBeInTheDocument();
	expect(tooltip.getByText("2.84")).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active
			payload={[
				{
					payload: {
						...point,
						price: 0,
						y: 6.2,
						xptsPerMillion: null,
					},
				},
			]}
			mode="xpts"
			xptsHorizon={1}
		/>,
	);
	expect(tooltip.getByText("xPts/\u00a3m")).toBeInTheDocument();
	expect(tooltip.getByText("-")).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active
			payload={[{ payload: point }]}
			mode="role"
			clickable={false}
		/>,
	);
	expect(tooltip.getByText("Est. xGI/90")).toBeInTheDocument();
	expect(tooltip.getByText("0.74")).toBeInTheDocument();
	expect(tooltip.getByText("Projected Mins")).toBeInTheDocument();
	expect(tooltip.getByText("84")).toBeInTheDocument();
	expect(
		tooltip.queryByText("Click dot to open player details"),
	).not.toBeInTheDocument();

	rerender(
		<ScatterTooltip active payload={[{ payload: point }]} mode="swing" />,
	);
	expect(tooltip.getByText("Window xGI/90")).toBeInTheDocument();
	expect(tooltip.getByText("0.80")).toBeInTheDocument();
	expect(tooltip.getByText("Season xGI/90")).toBeInTheDocument();
	expect(tooltip.getByText("0.70")).toBeInTheDocument();

	rerender(
		<ScatterTooltip
			active={false}
			payload={[{ payload: point }]}
			mode="value"
		/>,
	);
	expect(container).toBeEmptyDOMElement();

	rerender(<ScatterTooltip active payload={[]} mode="value" />);
	expect(container).toBeEmptyDOMElement();
});

test("preserves 2-decimal fractional ticks on small [0, 1] xPts domains", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", "xpts");

	render(
		<FormScatter
			players={[
				makePlayer({
					element: 60,
					web_name: "BenchFodder",
					price: 4.0,
					expected_points: 0.4,
				}),
			]}
		/>,
	);
	await waitFor(() => {
		expect(screen.getByText("Expected Points (1 GW)")).toBeInTheDocument();
	});
	expect(scatterPlotState.lastProps?.yDomain).toEqual([0, 1]);
	expect(screen.getByText("0.25")).toBeInTheDocument();
	expect(screen.getByText("0.5")).toBeInTheDocument();
	expect(screen.getByText("0.75")).toBeInTheDocument();
	expect(screen.getByText("1")).toBeInTheDocument();
	expect(screen.queryByText("0.3")).not.toBeInTheDocument();
});

test("renders safely during SSR when window is undefined", () => {
	vi.stubGlobal("window", undefined);
	try {
		const html = renderToString(<FormScatter players={samplePlayers} />);
		expect(html).toContain("Projected xGI vs Price");
		expect(html).toContain("Show Chart");
	} finally {
		vi.unstubAllGlobals();
	}
});

test.each([
	{ mode: "value" as const, axisLabel: "Projected xGI" },
	{ mode: "xpts" as const, axisLabel: "Expected Points (1 GW)" },
])("rejects negative prices while preserving zero-price rows in $mode mode", async ({
	mode,
	axisLabel,
}) => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", mode);

	render(
		<FormScatter
			players={[
				makePlayer({
					element: 70,
					web_name: "NegativePrice",
					price: -1.5,
					projected_xgi: 0.5,
					expected_points: 4.0,
				}),
				makePlayer({
					element: 73,
					web_name: "ZeroPrice",
					price: 0,
					projected_xgi: 0.25,
					expected_points: 2.0,
				}),
				makePlayer({
					element: 74,
					web_name: "ValidPrice",
					price: 8.0,
					projected_xgi: 0.65,
					expected_points: 6.0,
				}),
			]}
		/>,
	);
	await waitFor(() => {
		expect(screen.getByText(axisLabel)).toBeInTheDocument();
	});

	const plotted =
		scatterPlotState.lastProps?.series.flatMap((s) => s.points) ?? [];
	expect(plotted.map((p) => p.name)).not.toContain("NegativePrice");
	expect(plotted.map((p) => p.name)).toContain("ZeroPrice");
	expect(plotted.map((p) => p.name)).toContain("ValidPrice");
});

test("supports negative xPts domains and prefers explicit 1-GW xPts per million", async () => {
	window.localStorage.setItem("fpl-form-scatter-collapsed", "false");
	window.localStorage.setItem("fpl-form-scatter-mode", "xpts");

	render(
		<FormScatter
			players={[
				makePlayer({
					element: 71,
					web_name: "NegativeXpts",
					price: 4.5,
					expected_points: -0.4,
					expected_points_per_million: -0.09,
				}),
				makePlayer({
					element: 72,
					web_name: "ExplicitRatio",
					price: 8.0,
					expected_points: 6.0,
					expected_points_per_million: 0.82,
				}),
			]}
		/>,
	);
	await waitFor(() => {
		expect(screen.getByText("Expected Points (1 GW)")).toBeInTheDocument();
	});

	const plotted =
		scatterPlotState.lastProps?.series.flatMap((s) => s.points) ?? [];
	expect(plotted.map((p) => p.name)).toContain("NegativeXpts");
	expect(scatterPlotState.lastProps?.yDomain).toEqual([-1, 7]);
	expect(plotted.find((p) => p.name === "ExplicitRatio")?.xptsPerMillion).toBe(
		0.82,
	);
});

test("ScatterTooltip does not fall back to stale xptsPerMillion when horizon xPts is null", () => {
	const point: ScatterPoint = {
		element: 3,
		name: "Saka",
		team: "Arsenal",
		position: "MID",
		price: 10.0,
		projectedXgi: 0.69,
		estXgi90: 0.74,
		projectedMinutes: 84,
		windowXgi90: 0.8,
		seasonXgi90: 0.7,
		expectedPoints: 6.2,
		expectedPoints3gw: null,
		expectedPoints5gw: 28.4,
		xptsPerMillion: 0.62,
		isOwned: false,
		isShortlisted: false,
		x: 10.0,
		y: 6.2,
	};

	const { container } = render(
		<ScatterTooltip
			active
			payload={[{ payload: point }]}
			mode="xpts"
			xptsHorizon={3}
		/>,
	);
	const tooltip = within(container);
	expect(tooltip.getByText("xPts (3 GW)")).toBeInTheDocument();
	expect(tooltip.getByText("xPts/\u00a3m")).toBeInTheDocument();
	expect(tooltip.getAllByText("-")).toHaveLength(2);
	expect(tooltip.queryByText("0.62")).not.toBeInTheDocument();
});
