import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, test, vi } from "vitest";
import type {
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
		forecastRow("Even Blend (Projected Mins)").getByText("21.5"),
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

test("explains missing DefCon and club backtests for earlier seasons", () => {
	renderEvidence(undefined, emptyFormValidation, {
		season: "2024-25",
		seasons: ["2026-27", "2025-26", "2024-25", "2023-24"],
	});

	expect(screen.getByText("Player Form Signals")).toBeInTheDocument();
	expect(
		screen.getAllByText(/Not available for 2024-25\./).map((note) => {
			return note.closest("section")?.querySelector("h3")?.textContent;
		}),
	).toEqual([
		"Expected Points (xPts) Model",
		"DefCon Probability Model",
		"Recent Club Form",
	]);
	expect(screen.queryByText("Calibrated Count Brier")).not.toBeInTheDocument();
	expect(screen.queryByText("Baseline MAE")).not.toBeInTheDocument();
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
