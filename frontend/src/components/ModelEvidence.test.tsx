import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import type {
	ClubFormValidation,
	DefconProbabilityValidation,
	ExpectedPointsValidation,
	FormValidation,
} from "../api";
import { ModelEvidence } from "./ModelEvidence";

const validation: DefconProbabilityValidation = {
	n_predictions: 3002,
	model_brier: 0.138,
	binary_model_brier: 0.14,
	count_model_brier: 0.138,
	raw_rate_brier: 0.15,
	constant_brier: 0.162,
	model_ece: 0.008,
	binary_model_ece: 0.012,
	count_model_ece: 0.032,
	raw_rate_ece: 0.063,
	model_improvement_vs_raw: 0.08,
	model_improvement_vs_binary: 0.014,
	model_improvement_vs_count: 0,
	model_improvement_vs_constant: 0.15,
	calibration: [
		{
			bin: 0,
			n: 3000,
			mean_predicted: 0.07,
			observed_rate: 0.06,
			abs_error: 0.01,
		},
		{
			bin: 7,
			n: 2,
			mean_predicted: 0.71,
			observed_rate: 0,
			abs_error: 0.71,
		},
	],
};

function renderEvidence(
	defconValidation = validation,
	formValidation: FormValidation | undefined = undefined,
	overrides: Partial<ComponentProps<typeof ModelEvidence>> = {},
) {
	render(
		<ModelEvidence
			formValidation={formValidation}
			expectedPointsValidation={undefined}
			defconValidation={defconValidation}
			clubValidation={[]}
			season="2025-26"
			seasons={["2026-27", "2025-26"]}
			liveSeason="2026-27"
			onSeasonChange={vi.fn()}
			formHorizon={4}
			onFormHorizonChange={vi.fn()}
			expectedPointsHorizon={1}
			onExpectedPointsHorizonChange={vi.fn()}
			{...overrides}
		/>,
	);
}

test("greys out calibration buckets with too few predictions", () => {
	renderEvidence();

	const smallRow = screen.getByText("2 (small sample)").closest("tr");
	const largeRow = screen.getByText("3000").closest("tr");
	expect(smallRow).toHaveClass("text-zinc-400");
	expect(largeRow).not.toHaveClass("text-zinc-400");
	expect(
		screen.getByText(/Greyed buckets have fewer than 30/),
	).toBeInTheDocument();
});

test("plots a reliability diagram beside the calibration table", () => {
	renderEvidence();

	// CalibrationChart mounts once the DefCon Calibration tab is selected.
	fireEvent.click(screen.getByRole("tab", { name: "DefCon Calibration" }));
	const chart = screen.getByRole("region", {
		name: "DefCon Reliability Diagram",
	});
	expect(within(chart).getByText("Perfect Calibration")).toBeInTheDocument();
	expect(
		within(chart).getByText("Fewer Than 30 Predictions"),
	).toBeInTheDocument();
});

test("omits the diagram and small-sample note when nothing is scored", () => {
	renderEvidence({ ...validation, n_predictions: 0, calibration: [] });

	fireEvent.click(screen.getByRole("tab", { name: "DefCon Calibration" }));
	expect(
		screen.queryByRole("region", { name: "DefCon Reliability Diagram" }),
	).not.toBeInTheDocument();
	expect(screen.queryByText(/Greyed buckets/)).not.toBeInTheDocument();
	expect(
		screen.getByText(/No predictions can be scored yet/),
	).toBeInTheDocument();
});

test("explains when no form-signal gameweeks can be scored", () => {
	renderEvidence(validation, {
		window: 5,
		horizon: 4,
		top_k: 20,
		n_predictions: 0,
		n_gameweeks: 0,
		swing_persistence: null,
		swing_persistence_low: null,
		swing_persistence_high: null,
		minutes_persistence: null,
		minutes_forecast: [],
		signals: [],
	});

	expect(
		screen.getByText(/results start once GW10 is complete/),
	).toBeInTheDocument();
	expect(
		screen.getByText("Not enough scored gameweeks yet"),
	).toBeInTheDocument();
});

test("shows a single-slate persistence estimate without an interval", () => {
	renderEvidence(validation, {
		window: 5,
		horizon: 4,
		top_k: 20,
		n_predictions: 250,
		n_gameweeks: 1,
		swing_persistence: -0.0004,
		swing_persistence_low: null,
		swing_persistence_high: null,
		minutes_persistence: 0.5,
		minutes_forecast: [
			{ forecast: "season_mpg", mean_absolute_error: 22.83 },
			{ forecast: "projected_minutes", mean_absolute_error: 21.46 },
		],
		signals: [
			{
				signal: "projected_xgi",
				mean_rank_correlation: 0.6,
				top_future_xgi: 1.5,
				top_future_points: 15,
			},
		],
	});

	const card = (label: string) =>
		within(screen.getByText(label).parentElement as HTMLElement);
	const swing = card("Recent xGI Per 90 Swing That Persists");
	// A near-zero estimate reads as 0.0%, not -0.0%.
	expect(swing.getByText("0.0%")).toBeInTheDocument();
	expect(
		swing.getByText("Too few gameweeks for an interval"),
	).toBeInTheDocument();
	expect(
		card("Recent Minutes Swing That Persists").getByText("+50.0%"),
	).toBeInTheDocument();
	const forecastRow = (label: string) =>
		within(screen.getByText(label).closest("tr") as HTMLElement);
	expect(
		forecastRow("Season Average Only").getByText("22.8"),
	).toBeInTheDocument();
	expect(
		forecastRow("Recency Blend (Projected Mins)").getByText("21.5"),
	).toBeInTheDocument();
});

const emptyFormValidation: FormValidation = {
	window: 5,
	horizon: 1,
	top_k: 20,
	n_predictions: 0,
	n_gameweeks: 0,
	swing_persistence: null,
	swing_persistence_low: null,
	swing_persistence_high: null,
	minutes_persistence: null,
	minutes_forecast: [],
	signals: [],
};

const sampleClubValidation: ClubFormValidation[] = [
	{
		target: "future_xg_per_match",
		n_predictions: 460,
		baseline_mae: 0.342,
		baseline_plus_form_mae: 0.35,
		mae_improvement: -0.008,
		mae_improvement_pct: -0.025,
		baseline_rmse: 0.428,
		baseline_plus_form_rmse: 0.439,
		rmse_improvement: -0.011,
		rmse_improvement_pct: -0.025,
	},
];

test.each([
	"2023-24",
	"2024-25",
])("renders Expected Points and Club Form for %s while marking only DefCon unavailable", (season) => {
	renderEvidence(undefined, emptyFormValidation, {
		season,
		seasons: ["2026-27", "2025-26", "2024-25", "2023-24"],
		expectedPointsValidation: {
			...expectedPoints1Gw,
			ep_next_n_predictions: 0,
			ep_next_n_gameweeks: 0,
			ep_next_signals: [],
		},
		clubValidation: sampleClubValidation,
	});

	expect(screen.getByText("Player Form Signals")).toBeInTheDocument();
	expect(
		screen
			.getAllByText(new RegExp(`Not available for ${season}\\.`))
			.map((note) => note.closest("section")?.querySelector("h3")?.textContent),
	).toEqual(["DefCon Probability Model"]);
	expect(screen.queryByText("Calibrated Count Brier")).not.toBeInTheDocument();

	const xptsSection = screen
		.getByText("Expected Points (xPts) Model")
		.closest("section") as HTMLElement;
	expect(
		within(xptsSection).getByText("xPts Rank Correlation"),
	).toBeInTheDocument();
	expect(
		within(xptsSection).getByText(/DefCon points are excluded/),
	).toBeInTheDocument();
	expect(
		within(xptsSection).queryByText(/calibrated DefCon probabilities/),
	).not.toBeInTheDocument();
	expect(
		within(xptsSection).queryByText("Vs FPL ep_next (Snapshot-Matched Subset)"),
	).not.toBeInTheDocument();

	const clubSection = screen
		.getByText("Recent Club Form")
		.closest("section") as HTMLElement;
	expect(within(clubSection).getByText("Baseline MAE")).toBeInTheDocument();
	expect(within(clubSection).getByText("Future Club xG")).toBeInTheDocument();
});

test("switches the form horizon and describes a single gameweek", () => {
	const onFormHorizonChange = vi.fn();
	renderEvidence(validation, emptyFormValidation, {
		formHorizon: 1,
		onFormHorizonChange,
	});

	const horizons = within(
		screen.getByRole("group", { name: "Form Backtest Horizon" }),
	);
	expect(
		horizons.getAllByRole("button").map((button) => button.textContent),
	).toEqual(["1 GW", "4 GW"]);
	expect(horizons.getByRole("button", { name: "1 GW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	fireEvent.click(horizons.getByRole("button", { name: "4 GW" }));
	expect(onFormHorizonChange).toHaveBeenCalledWith(4);

	const formSection = screen
		.getByText("Player Form Signals")
		.closest("section") as HTMLElement;
	expect(
		within(formSection).getByText(/xGI over the next gameweek\./),
	).toHaveTextContent("270+ window minutes and 45+ later minutes");
	expect(
		within(formSection).getByText("Top 20 Next-GW xGI"),
	).toBeInTheDocument();
	expect(
		within(formSection).getByText(/results start once GW7 is complete/),
	).toHaveTextContent("Each needs the following gameweek of results");
});

const expectedPoints1Gw: ExpectedPointsValidation = {
	horizon: 1,
	top_k: 11,
	n_predictions: 2103,
	n_gameweeks: 10,
	signals: [
		{
			signal: "expected_points",
			rank_correlation: 0.269,
			top_points: 5.15,
			pair_accuracy: 0.615,
		},
		{
			signal: "projected_xgi",
			rank_correlation: 0.092,
			top_points: 4.09,
			pair_accuracy: 0.563,
		},
		{
			signal: "est_xgi90",
			rank_correlation: 0.033,
			top_points: 3.28,
			pair_accuracy: 0.542,
		},
	],
	ep_next_n_predictions: 2103,
	ep_next_n_gameweeks: 10,
	ep_next_signals: [
		{
			signal: "available_expected_points",
			rank_correlation: 0.327,
			top_points: 5.15,
			pair_accuracy: 0.643,
		},
		{
			signal: "expected_points",
			rank_correlation: 0.269,
			top_points: 5.15,
			pair_accuracy: 0.615,
		},
		{
			signal: "ep_next",
			rank_correlation: 0.285,
			top_points: 4.32,
			pair_accuracy: 0.629,
		},
		{
			signal: "projected_xgi",
			rank_correlation: 0.092,
			top_points: 4.09,
			pair_accuracy: 0.563,
		},
	],
};

test("renders Expected Points comparison, switches horizons, and shows ep_next subset", () => {
	const onExpectedPointsHorizonChange = vi.fn();
	renderEvidence(validation, emptyFormValidation, {
		expectedPointsValidation: expectedPoints1Gw,
		expectedPointsHorizon: 1,
		onExpectedPointsHorizonChange,
	});

	const section = screen
		.getByText("Expected Points (xPts) Model")
		.closest("section") as HTMLElement;
	const horizons = within(
		within(section).getByRole("group", {
			name: "Expected Points Backtest Horizon",
		}),
	);
	expect(horizons.getByRole("button", { name: "1 GW" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	fireEvent.click(horizons.getByRole("button", { name: "3 GW" }));
	expect(onExpectedPointsHorizonChange).toHaveBeenCalledWith(3);
	fireEvent.click(horizons.getByRole("button", { name: "5 GW" }));
	expect(onExpectedPointsHorizonChange).toHaveBeenCalledWith(5);

	const rhoCard = within(section).getByText("xPts Rank Correlation")
		.parentElement as HTMLElement;
	expect(within(rhoCard).getByText("0.269")).toBeInTheDocument();
	expect(
		within(section).getByText("Vs FPL ep_next (Snapshot-Matched Subset)"),
	).toBeInTheDocument();
	expect(
		within(section).getByText("Expected Points (With Availability)"),
	).toBeInTheDocument();
	expect(within(section).getByText("FPL ep_next")).toBeInTheDocument();
	expect(within(section).getByText("64.3%")).toBeInTheDocument();
});

test("uses horizon-aware labels and hides ep_next table when empty", () => {
	renderEvidence(validation, emptyFormValidation, {
		expectedPointsValidation: {
			horizon: 3,
			top_k: 11,
			n_predictions: 0,
			n_gameweeks: 0,
			signals: [],
			ep_next_n_predictions: 0,
			ep_next_n_gameweeks: 0,
			ep_next_signals: [],
		},
		expectedPointsHorizon: 3,
	});

	const section = screen
		.getByText("Expected Points (xPts) Model")
		.closest("section") as HTMLElement;
	expect(
		within(section).getAllByText("Top 11 Next-3 Points").length,
	).toBeGreaterThanOrEqual(1);
	expect(
		within(section).getByText(/results start once GW9 is complete/),
	).toBeInTheDocument();
	expect(
		within(section).queryByText("Vs FPL ep_next (Snapshot-Matched Subset)"),
	).not.toBeInTheDocument();
});

test("highlights the best-performing rows across expected points, form, and minutes tables", () => {
	renderEvidence(
		validation,
		{
			window: 5,
			horizon: 4,
			top_k: 20,
			n_predictions: 7498,
			n_gameweeks: 29,
			swing_persistence: 0.028,
			swing_persistence_low: -0.051,
			swing_persistence_high: 0.095,
			minutes_persistence: 0.42,
			minutes_forecast: [
				{ forecast: "season_mpg", mean_absolute_error: 22.5 },
				{ forecast: "projected_minutes", mean_absolute_error: 19.8 },
				{ forecast: "window_mpg", mean_absolute_error: 21.9 },
			],
			signals: [
				{
					signal: "projected_xgi",
					mean_rank_correlation: 0.592,
					top_future_xgi: 1.61,
					top_future_points: 15.45,
				},
				{
					signal: "season_xgi90",
					mean_rank_correlation: 0.489,
					top_future_xgi: 1.36,
					top_future_points: 13.03,
				},
			],
		},
		{
			expectedPointsValidation: expectedPoints1Gw,
		},
	);

	// Expected Points main table highlights Expected Points (xPts).
	const xptsSection = screen
		.getByText("Expected Points (xPts) Model")
		.closest("section") as HTMLElement;
	const [mainTable, epNextTable] = within(xptsSection).getAllByRole("table");
	const bestMainRow = within(mainTable)
		.getByText("Expected Points (xPts)")
		.closest("tr") as HTMLElement;
	const otherMainRow = within(mainTable)
		.getByText("Projected xGI")
		.closest("tr") as HTMLElement;
	expect(bestMainRow).toHaveClass("bg-emerald-50/70");
	expect(within(bestMainRow).getByText("Best")).toBeInTheDocument();
	expect(otherMainRow).not.toHaveClass("bg-emerald-50/70");
	expect(within(otherMainRow).queryByText("Best")).not.toBeInTheDocument();

	// Snapshot-matched ep_next table highlights Expected Points (With Availability).
	const bestEpRow = within(epNextTable)
		.getByText("Expected Points (With Availability)")
		.closest("tr") as HTMLElement;
	const epNextRow = within(epNextTable)
		.getByText("FPL ep_next")
		.closest("tr") as HTMLElement;
	expect(bestEpRow).toHaveClass("bg-emerald-50/70");
	expect(within(bestEpRow).getByText("Best")).toBeInTheDocument();
	expect(epNextRow).not.toHaveClass("bg-emerald-50/70");

	// Player Form Signals highlights Projected xGI (Default Sort) and Minutes
	// Forecast highlights the lowest MAE row (Recency Blend).
	const formSection = screen
		.getByText("Player Form Signals")
		.closest("section") as HTMLElement;
	const bestFormRow = within(formSection)
		.getByText("Projected xGI (Default Sort)")
		.closest("tr") as HTMLElement;
	const otherFormRow = within(formSection)
		.getByText("Season xGI Per 90")
		.closest("tr") as HTMLElement;
	expect(bestFormRow).toHaveClass("bg-emerald-50/70");
	expect(within(bestFormRow).getByText("Best")).toBeInTheDocument();
	expect(otherFormRow).not.toHaveClass("bg-emerald-50/70");

	const bestMinutesRow = within(formSection)
		.getByText("Recency Blend (Projected Mins)")
		.closest("tr") as HTMLElement;
	const worseMinutesRow = within(formSection)
		.getByText("Season Average Only")
		.closest("tr") as HTMLElement;
	expect(bestMinutesRow).toHaveClass("bg-emerald-50/70");
	expect(within(bestMinutesRow).getByText("Best")).toBeInTheDocument();
	expect(worseMinutesRow).not.toHaveClass("bg-emerald-50/70");
	expect(within(worseMinutesRow).queryByText("Best")).not.toBeInTheDocument();
});

test("renders dynamic verdict strip headlines and payload metrics", () => {
	renderEvidence(
		validation,
		{
			window: 5,
			horizon: 4,
			top_k: 20,
			n_predictions: 7498,
			n_gameweeks: 29,
			swing_persistence: 0.028,
			swing_persistence_low: -0.051,
			swing_persistence_high: 0.095,
			minutes_persistence: 0.42,
			minutes_forecast: [],
			signals: [],
		},
		{
			expectedPointsValidation: expectedPoints1Gw,
			clubValidation: [
				{
					target: "future_xg_per_match",
					n_predictions: 460,
					baseline_mae: 0.263,
					baseline_plus_form_mae: 0.27,
					mae_improvement: -0.007,
					mae_improvement_pct: -0.028,
					baseline_rmse: 0.327,
					baseline_plus_form_rmse: 0.345,
					rmse_improvement: -0.018,
					rmse_improvement_pct: -0.055,
				},
				{
					target: "future_xgc_per_match",
					n_predictions: 460,
					baseline_mae: 0.266,
					baseline_plus_form_mae: 0.265,
					mae_improvement: 0.001,
					mae_improvement_pct: 0.001,
					baseline_rmse: 0.33,
					baseline_plus_form_rmse: 0.333,
					rmse_improvement: -0.003,
					rmse_improvement_pct: -0.01,
				},
			],
		},
	);

	const strip = screen.getByRole("region", {
		name: "What works and what doesn't",
	});

	const xptsCard = within(strip).getByRole("button", {
		name: /Expected points beat projected xGI/,
	});
	expect(xptsCard).toHaveTextContent("0.269 rank correlation");
	expect(xptsCard).toHaveTextContent("vs 0.092 for Projected xGI");
	expect(xptsCard).toHaveTextContent("61.5% DEF-vs-Attacker pair accuracy");

	const formCard = within(strip).getByRole("button", {
		name: /Minutes persist, xGI swings revert/,
	});
	expect(formCard).toHaveTextContent("+42.0% of recent minutes swings");
	expect(formCard).toHaveTextContent("+2.8% of xGI/90 swings persist");

	const defconCard = within(strip).getByRole("button", {
		name: /DefCon is well-calibrated/,
	});
	expect(defconCard).toHaveTextContent("Calibrated Count Brier 0.138");
	expect(defconCard).toHaveTextContent("0.008 calibration error (ECE)");

	const clubCard = within(strip).getByRole("button", {
		name: /Recent club form does not beat the season baseline/,
	});
	expect(clubCard).toHaveTextContent("Future Club xG MAE shifts by -2.8%");
	expect(clubCard).toHaveTextContent("xGC +0.1%");
	expect(clubCard).toHaveTextContent("context rather than xPts weighting");
});

test("switches model tabs via the tab bar, keyboard arrows, and verdict cards", () => {
	renderEvidence(validation, emptyFormValidation, {
		expectedPointsValidation: expectedPoints1Gw,
		clubValidation: sampleClubValidation,
	});

	const tablist = screen.getByRole("tablist", { name: "Research Models" });
	const tabs = within(tablist).getAllByRole("tab");
	expect(tabs.map((tab) => tab.textContent)).toEqual([
		"Expected Points",
		"Form & Minutes",
		"DefCon Calibration",
		"Club Form",
	]);

	const panelFor = (name: string) =>
		screen.getByRole("tabpanel", { name }) as HTMLElement;

	// Expected Points starts active; all other panels are hidden.
	expect(tabs[0]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("Expected Points")).not.toHaveClass("hidden");
	expect(panelFor("Form & Minutes")).toHaveClass("hidden");
	expect(panelFor("DefCon Calibration")).toHaveClass("hidden");
	expect(panelFor("Club Form")).toHaveClass("hidden");

	// Clicking a tab activates its panel.
	fireEvent.click(tabs[1]);
	expect(tabs[1]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("Expected Points")).toHaveClass("hidden");
	expect(panelFor("Form & Minutes")).not.toHaveClass("hidden");

	// Keyboard ArrowRight moves to DefCon Calibration, End jumps to Club Form.
	fireEvent.keyDown(tabs[1], { key: "ArrowRight" });
	expect(tabs[2]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("DefCon Calibration")).not.toHaveClass("hidden");
	fireEvent.keyDown(tabs[2], { key: "End" });
	expect(tabs[3]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("Club Form")).not.toHaveClass("hidden");
	fireEvent.keyDown(tabs[3], { key: "Home" });
	expect(tabs[0]).toHaveAttribute("aria-selected", "true");

	// Clicking a verdict card jumps to its matching model tab.
	const strip = screen.getByRole("region", {
		name: "What works and what doesn't",
	});
	fireEvent.click(
		within(strip).getByRole("button", {
			name: /Recent club form does not beat the season baseline/,
		}),
	);
	expect(tabs[3]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("Club Form")).not.toHaveClass("hidden");

	fireEvent.click(
		within(strip).getByRole("button", {
			name: /DefCon is well-calibrated/,
		}),
	);
	expect(tabs[2]).toHaveAttribute("aria-selected", "true");
	expect(panelFor("DefCon Calibration")).not.toHaveClass("hidden");
});

test("shows a clean pre-2025-26 DefCon verdict fallback", () => {
	renderEvidence(undefined, emptyFormValidation, {
		season: "2024-25",
		seasons: ["2026-27", "2025-26", "2024-25", "2023-24"],
		expectedPointsValidation: expectedPoints1Gw,
		clubValidation: sampleClubValidation,
	});

	const strip = screen.getByRole("region", {
		name: "What works and what doesn't",
	});
	const defconCard = within(strip).getByRole("button", {
		name: /DefCon is well-calibrated/,
	});
	expect(defconCard).toHaveTextContent("Unavailable");
	expect(defconCard).toHaveTextContent(
		"N/A for 2024-25; FPL introduced defensive contribution points in 2025-26.",
	);
});
