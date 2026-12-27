import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { CurrentPlayerContext, FormPlayer, FplTeamPick } from "../api";
import type { SquadInsightRow } from "../lib/squadInsights";
import { TransferPlanner } from "./TransferPlanner";

const NEXT_GW = 18;

const POSITIONS = [
	...Array(2).fill("GK"),
	...Array(5).fill("DEF"),
	...Array(5).fill("MID"),
	...Array(3).fill("FWD"),
] as string[];

type PlayerSpec = {
	element: number;
	webName?: string;
	position?: string;
	team?: string;
	price?: number | null;
	sell?: number | null;
	points?: number | null;
};

function makeRow(spec: PlayerSpec): SquadInsightRow {
	const {
		element,
		webName = `Player ${element}`,
		position = "MID",
		team = `Club ${element}`,
		price = 7.5,
		sell = null,
		points = 3,
	} = spec;
	const identity = {
		element,
		web_name: webName,
		position,
		team_name: team,
	};
	return {
		pick: {
			...identity,
			squad_position: element,
			multiplier: 1,
			is_captain: false,
			is_vice_captain: false,
			is_starting: element <= 11,
			selling_price: sell,
		} as FplTeamPick,
		current: {
			...identity,
			price,
			status: "a",
			next_fixture_gw: NEXT_GW,
			scheduled_fixture_gws: [NEXT_GW],
		} as CurrentPlayerContext,
		form: {
			...identity,
			price: price ?? 0,
			status: "a",
			expected_points: points,
			expected_points_gw: points === null ? null : NEXT_GW,
			projected_xgi: 0.3,
		} as FormPlayer,
	};
}

function renderPlanner({
	squadOverrides = {},
	bank = 0.5,
	freeTransfers = 2,
}: {
	squadOverrides?: Record<number, Partial<PlayerSpec>>;
	bank?: number;
	freeTransfers?: number | null;
} = {}) {
	const squadRows = POSITIONS.map((position, index) => {
		const element = index + 1;
		return makeRow({ element, position, ...squadOverrides[element] });
	});
	const market = [
		...squadRows,
		makeRow({
			element: 20,
			webName: "Star",
			position: "MID",
			team: "Leeds",
			price: 8.0,
			points: 8,
		}),
		makeRow({
			element: 21,
			webName: "Budget",
			position: "MID",
			team: "Fulham",
			price: 6.5,
			points: 5,
		}),
	];

	render(
		<TransferPlanner
			squadRows={squadRows}
			currentPlayers={market.flatMap((row) =>
				row.current ? [row.current] : [],
			)}
			formPlayers={market.flatMap((row) => (row.form ? [row.form] : []))}
			bank={bank}
			freeTransfers={freeTransfers}
			nextGw={NEXT_GW}
		/>,
	);
	return within(screen.getByRole("region", { name: "Transfer Planner" }));
}

function choose(
	planner: ReturnType<typeof within>,
	label: string,
	option: RegExp,
) {
	fireEvent.focus(planner.getByRole("combobox", { name: label }));
	fireEvent.mouseDown(planner.getByRole("option", { name: option }));
}

function comparisonRow(planner: ReturnType<typeof within>, label: string) {
	const row = planner.getByRole("rowheader", { name: label }).closest("tr");
	return within(row as HTMLElement)
		.getAllByRole("cell")
		.map((cell) => cell.textContent);
}

describe("TransferPlanner selling-price overrides", () => {
	test("edits an estimated selling price, recomputes bank, clears estimatedBudget, and resets", () => {
		const planner = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: null } },
			bank: 0.5,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		expect(sellInput).toHaveAttribute("step", "0.1");
		expect(sellInput).toHaveAttribute("min", "0");
		expect(sellInput).toHaveAttribute("max", "100");
		expect(sellInput).toHaveValue(7.5);
		expect(
			planner.queryByRole("button", { name: /Reset sell price/ }),
		).not.toBeInTheDocument();
		expect(
			planner.getByText("Sell \u00a37.5m (est.) \u00b7 Buy \u00a38.0m"),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"\u00a30.0m (est.)",
		]);
		expect(
			planner.getByText(
				"Player 8's selling price is estimated from the market price, so it may be lower.",
			),
		).toBeInTheDocument();

		// Lowering the selling price below 7.5m puts the transfer over budget and
		// clears the estimated markers.
		fireEvent.change(sellInput, { target: { value: "7.2" } });

		expect(
			planner.getByText("Sell \u00a37.2m \u00b7 Buy \u00a38.0m"),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"-\u00a30.3m",
		]);
		expect(planner.getByText("Over budget by \u00a30.3m.")).toBeInTheDocument();
		expect(
			planner.queryByText(/estimated from the market price/),
		).not.toBeInTheDocument();

		const resetButton = planner.getByRole("button", {
			name: "Reset sell price for transfer 1",
		});
		fireEvent.click(resetButton);

		expect(sellInput).toHaveValue(7.5);
		expect(
			planner.queryByRole("button", { name: /Reset sell price/ }),
		).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"\u00a30.0m (est.)",
		]);
		expect(
			planner.getByText(/estimated from the market price/),
		).toBeInTheDocument();
	});

	test("clamps out-of-range overrides and rounds to nearest 0.1 on blur", () => {
		const planner = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: 7.2 } },
			bank: 1.0,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		expect(sellInput).toHaveValue(7.2);

		// Rounding 7.26 -> 7.3 updates budget immediately and formats on blur.
		fireEvent.change(sellInput, { target: { value: "7.26" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.3m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(7.3);

		// Clamping below 0 -> 0.0.
		fireEvent.change(sellInput, { target: { value: "-5" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"-\u00a37.0m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(0);

		// Clamping above 100 -> 100.0.
		fireEvent.change(sellInput, { target: { value: "125" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a393.0m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(100);
	});

	test("resolves unknown outgoing prices with an override and clears on player change", () => {
		const planner = renderPlanner({
			squadOverrides: {
				8: { price: null, sell: null },
				9: { price: 7.0, sell: 6.8 },
			},
			bank: 0.5,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		expect(
			planner.getByText("Player 8 has no price, so the budget is unknown."),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual(["\u00a30.5m", "-"]);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.8" } });

		expect(planner.queryByText(/budget is unknown/)).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"\u00a30.3m",
		]);

		// Switching the outgoing player clears the previous manual override.
		choose(planner, "Out 1", /^Player 9 /);
		expect(sellInput).toHaveValue(6.8);
		expect(
			planner.queryByRole("button", { name: /Reset sell price/ }),
		).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"-\u00a30.7m",
		]);
	});

	test("keeps bank estimated until every queued estimated transfer is overridden", () => {
		const planner = renderPlanner({
			squadOverrides: {
				8: { price: 7.5, sell: null },
				9: { price: 6.5, sell: null },
			},
			bank: 1.0,
			freeTransfers: 2,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		choose(planner, "Out 2", /^Player 9 /);
		choose(planner, "In 2", /^Budget /);

		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.5m (est.)",
		]);

		fireEvent.change(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
			{
				target: { value: "7.4" },
			},
		);
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.4m (est.)",
		]);

		fireEvent.change(
			planner.getByLabelText(/Sell \u00a3 price for transfer 2/),
			{
				target: { value: "6.4" },
			},
		);
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.3m",
		]);
	});

	test("preserves selling-price override and raw input when re-selecting the same outgoing player", () => {
		const planner = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: null } },
			bank: 0.5,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.20" } });

		choose(planner, "Out 1", /^Player 8 /);

		expect(sellInput).toHaveDisplayValue("7.20");
		expect(
			planner.getByRole("button", { name: "Reset sell price for transfer 1" }),
		).toBeInTheDocument();
		expect(
			planner.getByText("Sell \u00a37.2m \u00b7 Buy \u00a38.0m"),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"-\u00a30.3m",
		]);
	});

	test("preserves override while sell-price input is cleared mid-edit and resets on blur", () => {
		const planner = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: null } },
			bank: 0.5,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.2" } });

		// Clearing to "" while focused keeps the override and Reset button intact.
		fireEvent.change(sellInput, { target: { value: "" } });

		expect(sellInput).toHaveValue(null);
		expect(
			planner.getByRole("button", { name: "Reset sell price for transfer 1" }),
		).toBeInTheDocument();
		expect(
			planner.getByText("Sell \u00a37.2m \u00b7 Buy \u00a38.0m"),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"-\u00a30.3m",
		]);
		expect(
			planner.queryByText(/estimated from the market price/),
		).not.toBeInTheDocument();

		// Blurring an empty input clears the override and restores the default price.
		fireEvent.blur(sellInput);

		expect(sellInput).toHaveValue(7.5);
		expect(
			planner.queryByRole("button", { name: /Reset sell price/ }),
		).not.toBeInTheDocument();
		expect(
			planner.getByText("Sell \u00a37.5m (est.) \u00b7 Buy \u00a38.0m"),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"\u00a30.0m (est.)",
		]);
		expect(
			planner.getByText(/estimated from the market price/),
		).toBeInTheDocument();
	});
});
