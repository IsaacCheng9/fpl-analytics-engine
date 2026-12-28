import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
	FplTeamPick,
} from "../api";
import type { SquadInsightRow } from "../lib/squadInsights";
import { loadTransferPlan, saveTransferPlan } from "../lib/transferPlanner";
import * as transferSuggestionsModule from "../lib/transferSuggestions";
import {
	type PendingTransferRequest,
	TransferPlanner,
} from "./TransferPlanner";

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
	points3gw?: number | null;
	points5gw?: number | null;
	projectedMinutes?: number;
	status?: string;
	chance?: number | null;
	nextGw?: number;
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
		points3gw,
		points5gw,
		projectedMinutes,
		status = "a",
		chance,
		nextGw = NEXT_GW,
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
			status,
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			next_fixture_gw: nextGw,
			scheduled_fixture_gws: [nextGw],
		} as CurrentPlayerContext,
		form: {
			...identity,
			price: price ?? 0,
			status,
			...(chance !== undefined ? { chance_of_playing_next_round: chance } : {}),
			...(projectedMinutes !== undefined
				? { projected_minutes: projectedMinutes }
				: {}),
			expected_points: points,
			expected_points_gw: points === null ? null : nextGw,
			...(points3gw !== undefined ? { expected_points_3gw: points3gw } : {}),
			...(points5gw !== undefined ? { expected_points_5gw: points5gw } : {}),
			projected_xgi: 0.3,
		} as FormPlayer,
	};
}

function buildFixtures(
	squadOverrides: Record<number, Partial<PlayerSpec>> = {},
) {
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
		makeRow({
			element: 22,
			webName: "Winger",
			position: "MID",
			team: "Wolves",
			price: 7.0,
			points: 6,
		}),
		makeRow({
			element: 23,
			webName: "Creator",
			position: "MID",
			team: "Everton",
			price: 7.0,
			points: 5.5,
		}),
		makeRow({
			element: 24,
			webName: "Striker",
			position: "FWD",
			team: "Brentford",
			price: 7.5,
			points: 7,
		}),
	];
	return {
		squadRows,
		currentPlayers: market.flatMap((row) => (row.current ? [row.current] : [])),
		formPlayers: market.flatMap((row) => (row.form ? [row.form] : [])),
	};
}

function renderPlanner({
	squadOverrides = {},
	bank = 0.5,
	freeTransfers = 2,
	nextGw = NEXT_GW,
	chipsRemaining,
	storageKey,
	pendingTransfer,
	isLiveAvailabilityDiscounted,
	onPendingTransferHandled,
}: {
	squadOverrides?: Record<number, Partial<PlayerSpec>>;
	bank?: number;
	freeTransfers?: number | null;
	nextGw?: number | null;
	chipsRemaining?: readonly FplChipAvailability[] | null;
	storageKey?: string | null;
	pendingTransfer?: PendingTransferRequest | null;
	isLiveAvailabilityDiscounted?: boolean;
	onPendingTransferHandled?: () => void;
} = {}) {
	const fixtures = buildFixtures(squadOverrides);
	const view = render(
		<TransferPlanner
			{...fixtures}
			bank={bank}
			freeTransfers={freeTransfers}
			nextGw={nextGw}
			chipsRemaining={chipsRemaining}
			storageKey={storageKey}
			pendingTransfer={pendingTransfer}
			isLiveAvailabilityDiscounted={isLiveAvailabilityDiscounted}
			onPendingTransferHandled={onPendingTransferHandled}
		/>,
	);
	return {
		planner: within(screen.getByRole("region", { name: "Transfer Planner" })),
		fixtures,
		rerender: view.rerender,
		unmount: view.unmount,
	};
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

function mockLocalStorage() {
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
	};
	Object.defineProperty(window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
}

beforeEach(() => {
	mockLocalStorage();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("TransferPlanner selling-price overrides", () => {
	test("edits an estimated selling price, recomputes bank, clears estimatedBudget, and resets", () => {
		const { planner } = renderPlanner({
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
		const { planner } = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: 7.2 } },
			bank: 1.0,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		expect(sellInput).toHaveValue(7.2);

		fireEvent.change(sellInput, { target: { value: "7.26" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.3m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(7.3);

		fireEvent.change(sellInput, { target: { value: "-5" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"-\u00a37.0m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(0);

		fireEvent.change(sellInput, { target: { value: "125" } });
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a393.0m",
		]);
		fireEvent.blur(sellInput);
		expect(sellInput).toHaveValue(100);
	});

	test("resolves unknown outgoing prices with an override and clears on player change", () => {
		const { planner } = renderPlanner({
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
		const { planner } = renderPlanner({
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
		const { planner } = renderPlanner({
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
		const { planner } = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: null } },
			bank: 0.5,
		});

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.2" } });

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

describe("TransferPlanner chips and optimal captaincy", () => {
	test("includes optimal captaincy in scenario totals and displays the Optimal Captain row", () => {
		const { planner } = renderPlanner({
			squadOverrides: { 13: { webName: "Haaland", points: 7.4 } },
			bank: 5,
			freeTransfers: 1,
		});

		expect(planner.getByText("Next-GW Best XI + Captain")).toBeInTheDocument();
		// Roll: 10 x 3 + 7.4 + 7.4 (Haaland) = 44.8.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["44.8", "-"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Haaland (7.4)",
			"-",
		]);

		// Transferring in Star (8.0) upgrades captaincy from Haaland (7.4) to Star (8.0).
		// Planned: 9 x 3 + 7.4 + 8.0 + 8.0 = 50.4 -> +5.6 gross.
		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["44.8", "50.4"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Haaland (7.4)",
			"Star (8.0)",
		]);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+5.6"]);
	});

	test("supports zero-transfer Bench Boost and Triple Captain previews", () => {
		const { planner } = renderPlanner({
			squadOverrides: { 13: { webName: "Haaland", points: 7.4 } },
			freeTransfers: 2,
		});

		const chipGroup = planner.getByRole("group", { name: "Chip Simulation" });
		const noChipButton = within(chipGroup).getByRole("button", {
			name: "No Chip",
		});
		const bbButton = within(chipGroup).getByRole("button", {
			name: "Bench Boost",
		});
		const tcButton = within(chipGroup).getByRole("button", {
			name: "Triple Captain",
		});
		expect(noChipButton).toHaveAttribute("aria-pressed", "true");
		expect(bbButton).toHaveAttribute("aria-pressed", "false");

		fireEvent.click(bbButton);
		expect(bbButton).toHaveAttribute("aria-pressed", "true");
		expect(noChipButton).toHaveAttribute("aria-pressed", "false");
		expect(
			planner.getByText("Next-GW All 15 + Captain (Bench Boost)"),
		).toBeInTheDocument();
		expect(
			planner.getByRole("columnheader", { name: "Bench Boost" }),
		).toBeInTheDocument();
		// Four bench players of 3.0 each add +12.0 on Bench Boost.
		expect(comparisonRow(planner, "Projected xPts")).toEqual(["44.8", "56.8"]);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+12.0"]);

		fireEvent.click(tcButton);
		expect(tcButton).toHaveAttribute("aria-pressed", "true");
		expect(planner.getByText("Next-GW Best XI + Captain")).toBeInTheDocument();
		expect(
			planner.getByRole("columnheader", { name: "Triple Captain" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["44.8", "52.2"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Haaland (7.4)",
			"Haaland (7.4 x3)",
		]);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+7.4"]);
	});

	test("formats Bench Boost and Triple Captain labels for free and hit transfers", () => {
		const { planner } = renderPlanner({ bank: 10, freeTransfers: 1 });

		fireEvent.click(planner.getByRole("button", { name: "Bench Boost" }));
		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);
		expect(
			planner.getByRole("columnheader", { name: "Bench Boost (1 FT)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "0"]);

		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		choose(planner, "Out 2", /^Player 9 /);
		choose(planner, "In 2", /^Budget /);
		expect(
			planner.getByRole("columnheader", { name: "Bench Boost (2, -4)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "-4 pts"]);

		fireEvent.click(planner.getByRole("button", { name: "Triple Captain" }));
		expect(
			planner.getByRole("columnheader", { name: "Triple Captain (2, -4)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "-4 pts"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Player 1 (3.0)",
			"Star (8.0 x3)",
		]);

		fireEvent.click(planner.getByRole("button", { name: "Remove transfer 2" }));
		expect(
			planner.getByRole("columnheader", { name: "Triple Captain (1 FT)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "0"]);
	});

	test("allows >3 transfers on Wildcard/Free Hit and preserves excess drafts when switching back", () => {
		const { planner } = renderPlanner({ bank: 10, freeTransfers: 2 });

		fireEvent.click(planner.getByRole("button", { name: "Wildcard" }));

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		choose(planner, "Out 2", /^Player 9 /);
		choose(planner, "In 2", /^Budget /);
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		choose(planner, "Out 3", /^Player 10 /);
		choose(planner, "In 3", /^Winger /);
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		choose(planner, "Out 4", /^Player 11 /);
		choose(planner, "In 4", /^Creator /);

		expect(
			planner.getByRole("columnheader", { name: "Wildcard (4)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "0"]);
		expect(comparisonRow(planner, "Free Transfers Next GW")).toEqual([
			"3",
			"2",
		]);
		expect(
			planner.getByRole("button", { name: "Add Transfer" }),
		).toBeInTheDocument();

		// Switching back to No Chip keeps all 4 drafted transfers intact while
		// hiding Add Transfer until below the standard cap of 3.
		fireEvent.click(planner.getByRole("button", { name: "No Chip" }));
		expect(planner.getByRole("combobox", { name: "Out 4" })).toHaveValue(
			"Player 11 - Club 11 - MID",
		);
		expect(
			planner.queryByRole("button", { name: "Add Transfer" }),
		).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "-8 pts"]);
	});

	test("badges unavailable chips from chipsRemaining and still lets managers simulate with warnings", () => {
		const chipsRemaining: FplChipAvailability[] = [
			{
				name: "wildcard",
				label: "Wildcard",
				expires_gw: 19,
				available_from_gw: null,
			},
			{
				name: "freehit",
				label: "Free Hit",
				expires_gw: 19,
				available_from_gw: 21,
			},
		];
		const { planner } = renderPlanner({ chipsRemaining, nextGw: 18 });

		const freeHitButton = planner.getByRole("button", {
			name: /Free Hit \(GW21\)/,
		});
		expect(freeHitButton).toHaveAttribute(
			"title",
			"Free Hit is unavailable until GW21. Click to simulate anyway.",
		);
		const benchBoostButton = planner.getByRole("button", {
			name: /Bench Boost \(Used\)/,
		});
		expect(benchBoostButton).toHaveAttribute(
			"title",
			"Bench Boost has already been used for this half of the season. Click to simulate anyway.",
		);

		fireEvent.click(freeHitButton);
		expect(
			planner.getByText("Free Hit is unavailable until GW21."),
		).toBeInTheDocument();
		expect(
			planner.getByText(
				"Free Hit reverts to your permanent squad after this gameweek.",
			),
		).toBeInTheDocument();

		fireEvent.click(benchBoostButton);
		expect(
			planner.getByText(
				"Bench Boost has already been used for this half of the season.",
			),
		).toBeInTheDocument();
	});
});

describe("TransferPlanner persistence and Clear Plan", () => {
	test("loads, persists, clears, and switches cleanly across storageKey changes", () => {
		const teamAKey = "fpl:planner:team-a";
		const teamBKey = "fpl:planner:team-b";

		saveTransferPlan(teamAKey, {
			chip: "3xc",
			drafts: [{ outElement: 8, inElement: 20 }],
		});
		saveTransferPlan(teamBKey, {
			chip: "bboost",
			drafts: [{ outElement: 9, inElement: 21 }],
		});

		const { planner, fixtures, rerender } = renderPlanner({
			storageKey: teamAKey,
		});

		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);
		expect(
			planner.getByRole("button", { name: "Triple Captain" }),
		).toHaveAttribute("aria-pressed", "true");

		// User edits after mount persist to the active storageKey.
		choose(planner, "In 1", /^Winger /);
		fireEvent.click(planner.getByRole("button", { name: "Wildcard" }));
		expect(loadTransferPlan(teamAKey)).toEqual({
			chip: "wildcard",
			horizon: 1,
			drafts: [{ outElement: 8, inElement: 22 }],
		});

		// Switch storageKey to Team B: loads Team B without overwriting it with Team A.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={0.5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				storageKey={teamBKey}
			/>,
		);
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 9 - Club 9 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Budget - Fulham - MID",
		);
		expect(
			planner.getByRole("button", { name: "Bench Boost" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(loadTransferPlan(teamBKey)).toEqual({
			chip: "bboost",
			horizon: 1,
			drafts: [{ outElement: 9, inElement: 21 }],
		});

		// User edits after switching storageKey persist to Team B without touching Team A.
		choose(planner, "In 1", /^Creator /);
		fireEvent.click(planner.getByRole("button", { name: "Free Hit" }));
		expect(loadTransferPlan(teamBKey)).toEqual({
			chip: "freehit",
			horizon: 1,
			drafts: [{ outElement: 9, inElement: 23 }],
		});
		expect(loadTransferPlan(teamAKey)).toEqual({
			chip: "wildcard",
			horizon: 1,
			drafts: [{ outElement: 8, inElement: 22 }],
		});

		// Clicking Clear Plan resets drafts + chip and removes the storage entry.
		fireEvent.click(planner.getByRole("button", { name: "Clear Plan" }));
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue("");
		expect(planner.getByRole("button", { name: "No Chip" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(
			planner.queryByRole("button", { name: "Clear Plan" }),
		).not.toBeInTheDocument();
		expect(loadTransferPlan(teamBKey)).toBeNull();
		// Team A's persisted plan stays intact.
		expect(loadTransferPlan(teamAKey)).toEqual({
			chip: "wildcard",
			horizon: 1,
			drafts: [{ outElement: 8, inElement: 22 }],
		});
	});

	test("loads a persisted chip-only plan with an empty drafts array into one blank row", () => {
		const key = "fpl:planner:chip-only";
		saveTransferPlan(key, { chip: "bboost", drafts: [] });

		const { planner } = renderPlanner({ storageKey: key });

		expect(
			planner.getByRole("button", { name: "Bench Boost" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue("");
		expect(
			planner.getByRole("columnheader", { name: "Bench Boost" }),
		).toBeInTheDocument();
		expect(
			planner.getByRole("button", { name: "Clear Plan" }),
		).toBeInTheDocument();
	});
});

describe("TransferPlanner external pendingTransfer hook", () => {
	test("fills empty draft, updates matching outElement, appends, and replaces last draft at cap", () => {
		const onHandled = vi.fn();
		const { planner, fixtures, rerender } = renderPlanner({
			bank: 5,
			freeTransfers: 2,
			pendingTransfer: {
				outElement: 8,
				inElement: 20,
				sellingPriceOverride: 7.2,
				nonce: 1,
			},
			onPendingTransferHandled: onHandled,
		});

		expect(onHandled).toHaveBeenCalledTimes(1);
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);
		expect(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
		).toHaveValue(7.2);

		// Re-rendering with the same nonce is a no-op.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 8,
					inElement: 21,
					nonce: 1,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		expect(onHandled).toHaveBeenCalledTimes(1);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);

		// Same outElement with a new nonce updates inElement in place and keeps override when omitted.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 8,
					inElement: 21,
					nonce: 2,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		expect(onHandled).toHaveBeenCalledTimes(2);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Budget - Fulham - MID",
		);
		expect(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
		).toHaveValue(7.2);

		// Same outElement with inElement: null preserves the existing replacement
		// while applying an explicit sellingPriceOverride.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 8,
					inElement: null,
					sellingPriceOverride: 6.9,
					nonce: 3,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		expect(onHandled).toHaveBeenCalledTimes(3);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Budget - Fulham - MID",
		);
		expect(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
		).toHaveValue(6.9);

		// New outElement appends up to activeMaxTransfers (3).
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 9,
					inElement: 20,
					nonce: 4,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 10,
					inElement: 22,
					nonce: 5,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		expect(planner.getByRole("combobox", { name: "Out 3" })).toHaveValue(
			"Player 10 - Club 10 - MID",
		);

		// At cap (3), a 4th distinct outElement replaces the last draft.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 13,
					inElement: 24,
					nonce: 6,
				}}
				onPendingTransferHandled={onHandled}
			/>,
		);
		expect(onHandled).toHaveBeenCalledTimes(6);
		expect(planner.getByRole("combobox", { name: "Out 3" })).toHaveValue(
			"Player 13 - Club 13 - FWD",
		);
		expect(planner.getByRole("combobox", { name: "In 3" })).toHaveValue(
			"Striker - Brentford - FWD",
		);
	});

	test("clears duplicate inElement from existing drafts across pendingTransfer injections", () => {
		const { planner, fixtures, rerender } = renderPlanner({
			bank: 5,
			freeTransfers: 2,
			pendingTransfer: {
				outElement: 8,
				inElement: 20,
				nonce: 1,
			},
		});

		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);

		// Appending a transfer with the same inElement clears In 1 so row 2 holds Star cleanly.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 9,
					inElement: 20,
					nonce: 2,
				}}
			/>,
		);

		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue("");
		expect(planner.getByRole("combobox", { name: "Out 2" })).toHaveValue(
			"Player 9 - Club 9 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 2" })).toHaveValue(
			"Star - Leeds - MID",
		);
		// Roll: 11 x 3 + 3 = 36.0. Planned (only row 2 complete): 10 x 3 + 8 + 8 = 46.0 (+10.0).
		expect(
			planner.getByRole("columnheader", { name: "1 FT" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["36.0", "46.0"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Player 1 (3.0)",
			"Star (8.0)",
		]);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+10.0"]);

		// Updating existing outElement (row 1) with Star clears In 2.
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 8,
					inElement: 20,
					nonce: 3,
				}}
			/>,
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 2" })).toHaveValue("");

		// Filling an empty draft (row 3) with Star clears In 1.
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 10,
					inElement: 20,
					nonce: 4,
				}}
			/>,
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue("");
		expect(planner.getByRole("combobox", { name: "Out 3" })).toHaveValue(
			"Player 10 - Club 10 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 3" })).toHaveValue(
			"Star - Leeds - MID",
		);

		// Replacing the last draft at cap (3) with an incoming player held on row 1 clears In 1.
		choose(planner, "In 1", /^Budget /);
		rerender(
			<TransferPlanner
				{...fixtures}
				bank={5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				pendingTransfer={{
					outElement: 11,
					inElement: 21,
					nonce: 5,
				}}
			/>,
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue("");
		expect(planner.getByRole("combobox", { name: "Out 3" })).toHaveValue(
			"Player 11 - Club 11 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 3" })).toHaveValue(
			"Budget - Fulham - MID",
		);
	});
});

describe("TransferPlanner multi-GW horizon toggle", () => {
	function renderMultiGwPlanner({
		storageKey,
		bank = 5,
		freeTransfers = 2,
		nextGw = NEXT_GW,
	}: {
		storageKey?: string | null;
		bank?: number;
		freeTransfers?: number | null;
		nextGw?: number;
	} = {}) {
		const squadRows = POSITIONS.map((position, index) => {
			const element = index + 1;
			return makeRow({
				element,
				position,
				points: 3,
				points3gw: 9,
				points5gw: 15,
				nextGw,
			});
		});
		const market = [
			...squadRows,
			makeRow({
				element: 20,
				webName: "SprintStar",
				position: "MID",
				team: "Leeds",
				price: 8.0,
				points: 8,
				points3gw: 14,
				points5gw: 20,
				nextGw,
			}),
			makeRow({
				element: 21,
				webName: "FixtureRunner",
				position: "MID",
				team: "Fulham",
				price: 7.0,
				points: 4,
				points3gw: 21,
				points5gw: 35,
				nextGw,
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
				nextGw={nextGw}
				storageKey={storageKey}
			/>,
		);
		return within(screen.getByRole("region", { name: "Transfer Planner" }));
	}

	test("switches 1 GW / 3 GW / 5 GW horizons, re-sorts replacements, persists, and resets on Clear Plan", () => {
		const key = "fpl:planner:horizon";
		const planner = renderMultiGwPlanner({ storageKey: key });

		const horizonGroup = planner.getByRole("group", { name: "Horizon" });
		expect(
			within(horizonGroup).getByRole("button", { name: "1 GW" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(planner.getByText("Next-GW Best XI + Captain")).toBeInTheDocument();

		choose(planner, "Out 1", /^Player 8 /);
		fireEvent.focus(planner.getByRole("combobox", { name: "In 1" }));
		// On 1 GW, SprintStar (8) outranks FixtureRunner (4).
		expect(
			planner.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["SprintStar - Leeds - MID", "FixtureRunner - Fulham - MID"]);

		// Switch to 3 GW: FixtureRunner (21) outranks SprintStar (14).
		fireEvent.click(within(horizonGroup).getByRole("button", { name: "3 GW" }));
		expect(
			within(horizonGroup).getByRole("button", { name: "3 GW" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(
			planner.getByText("Next 3 GWs Best XI + Captain"),
		).toBeInTheDocument();
		fireEvent.focus(planner.getByRole("combobox", { name: "In 1" }));
		expect(
			planner.getAllByRole("option").map((option) => option.textContent),
		).toEqual(["FixtureRunner - Fulham - MID", "SprintStar - Leeds - MID"]);

		choose(planner, "In 1", /^FixtureRunner /);
		// Roll 3 GW: 11 x 9 + 9 = 108.0. Planned: 10 x 9 + 21 + 21 = 132.0 (+24.0).
		expect(comparisonRow(planner, "Best XI xPts (3 GW)")).toEqual([
			"108.0",
			"132.0",
		]);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+24.0"]);
		expect(loadTransferPlan(key)).toEqual({
			chip: "none",
			horizon: 3,
			drafts: [{ outElement: 8, inElement: 21 }],
		});

		// Triple Captain on 3 GW adds 1-GW captain bonus (4.0 for FixtureRunner) without misleading x3 suffix.
		fireEvent.click(planner.getByRole("button", { name: "Triple Captain" }));
		expect(comparisonRow(planner, "Best XI xPts (3 GW)")).toEqual([
			"108.0",
			"136.0",
		]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Player 1 (9.0)",
			"FixtureRunner (21.0)",
		]);
		expect(
			planner.getByText(
				"Triple Captain adds FixtureRunner (+4.0 xPts) in GW18 only (single-GW chip).",
			),
		).toBeInTheDocument();

		// Free Hit on 3 GW reverts evaluation to 1 GW with explanatory note.
		fireEvent.click(planner.getByRole("button", { name: "Free Hit" }));
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["36.0", "38.0"]);
		expect(
			planner.getByText(
				"Free Hit lasts one gameweek, so projections are evaluated over 1 GW.",
			),
		).toBeInTheDocument();

		// 5 GW with No Chip shows 5-GW label and totals.
		fireEvent.click(planner.getByRole("button", { name: "No Chip" }));
		fireEvent.click(within(horizonGroup).getByRole("button", { name: "5 GW" }));
		expect(
			planner.getByText("Next 5 GWs Best XI + Captain"),
		).toBeInTheDocument();
		// Roll 5 GW: 11 x 15 + 15 = 180.0. Planned: 10 x 15 + 35 + 35 = 220.0.
		expect(comparisonRow(planner, "Best XI xPts (5 GW)")).toEqual([
			"180.0",
			"220.0",
		]);

		// Clear Plan resets horizon back to 1 GW and clears storage.
		fireEvent.click(planner.getByRole("button", { name: "Clear Plan" }));
		expect(
			within(horizonGroup).getByRole("button", { name: "1 GW" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(loadTransferPlan(key)).toBeNull();
	});

	test("shows Clear Plan and fallback note when selecting 3 GW without multi-GW projections", () => {
		const { planner } = renderPlanner();
		const horizonGroup = planner.getByRole("group", { name: "Horizon" });
		fireEvent.click(within(horizonGroup).getByRole("button", { name: "3 GW" }));

		expect(
			planner.getByText(
				"3-GW expected points are unavailable for this squad, so showing 1-GW xPts.",
			),
		).toBeInTheDocument();
		expect(
			planner.getByRole("button", { name: "Clear Plan" }),
		).toBeInTheDocument();
	});

	test("caps displayed horizon labels at remaining gameweeks near season end and clamps GW38 to 1 GW", () => {
		const gw38Planner = renderMultiGwPlanner({ nextGw: 38 });
		const gw38Horizon = gw38Planner.getByRole("group", { name: "Horizon" });
		fireEvent.click(within(gw38Horizon).getByRole("button", { name: "5 GW" }));

		expect(
			gw38Planner.getByText("Next-GW Best XI + Captain"),
		).toBeInTheDocument();
		expect(gw38Planner.queryByText(/5 GWs/)).not.toBeInTheDocument();
		expect(gw38Planner.queryByText(/\(5 GW\)/)).not.toBeInTheDocument();
		expect(
			gw38Planner.getByRole("rowheader", { name: "Best XI xPts" }),
		).toBeInTheDocument();

		// Selecting Triple Captain at GW38 with 5 GW shows the x3 suffix and no
		// multi-GW single-GW chip note because effectiveHorizon is clamped to 1.
		fireEvent.click(
			gw38Planner.getByRole("button", { name: "Triple Captain" }),
		);
		expect(comparisonRow(gw38Planner, "Optimal Captain")).toEqual([
			"Player 1 (3.0)",
			"Player 1 (3.0 x3)",
		]);
		expect(gw38Planner.queryByText(/single-GW chip/)).not.toBeInTheDocument();
	});

	test("caps displayed 5-GW labels to remaining gameweeks at GW36", () => {
		const gw36Planner = renderMultiGwPlanner({ nextGw: 36 });
		const gw36Horizon = gw36Planner.getByRole("group", { name: "Horizon" });
		fireEvent.click(within(gw36Horizon).getByRole("button", { name: "5 GW" }));

		expect(
			gw36Planner.getByText("Next 3 GWs Best XI + Captain"),
		).toBeInTheDocument();
		expect(
			gw36Planner.getByRole("rowheader", { name: "Best XI xPts (3 GW)" }),
		).toBeInTheDocument();
	});

	test("displays both GW1 and remaining-GW captains when split single-GW chips pick different captains", () => {
		const squadRows = POSITIONS.map((position, index) => {
			const element = index + 1;
			if (element === 8) {
				return makeRow({
					element,
					position,
					points: 9,
					points3gw: 15,
					points5gw: 25,
				});
			}
			if (element === 13) {
				return makeRow({
					element,
					position,
					points: 5,
					points3gw: 18,
					points5gw: 30,
				});
			}
			return makeRow({
				element,
				position,
				points: 2,
				points3gw: 6,
				points5gw: 10,
			});
		});
		render(
			<TransferPlanner
				squadRows={squadRows}
				currentPlayers={squadRows.flatMap((row) =>
					row.current ? [row.current] : [],
				)}
				formPlayers={squadRows.flatMap((row) => (row.form ? [row.form] : []))}
				bank={2}
				freeTransfers={1}
				nextGw={NEXT_GW}
			/>,
		);
		const planner = within(
			screen.getByRole("region", { name: "Transfer Planner" }),
		);
		fireEvent.click(
			within(planner.getByRole("group", { name: "Horizon" })).getByRole(
				"button",
				{ name: "3 GW" },
			),
		);
		fireEvent.click(planner.getByRole("button", { name: "Triple Captain" }));

		expect(comparisonRow(planner, "Best XI xPts (3 GW)")).toEqual([
			"109.0",
			"118.0",
		]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Player 8 (9.0) / Player 13 (13.0)",
			"Player 8 (9.0 x3) / Player 13 (13.0)",
		]);
		expect(
			planner.getByText(
				"Triple Captain adds Player 8 (+9.0 xPts) in GW18 only (single-GW chip). Remaining gameweeks captain Player 13.",
			),
		).toBeInTheDocument();
	});

	test("omits stale Buy price when a restored incoming player is now owned in the squad", () => {
		const key = "fpl-transfer-plan:stale-buy-test";
		saveTransferPlan(key, {
			drafts: [{ outElement: 8, inElement: 20 }],
			chip: "none",
			horizon: 1,
		});
		const fixtures = buildFixtures();
		const starRow = makeRow({
			element: 20,
			webName: "Star",
			position: "MID",
			team: "Leeds",
			price: 8.0,
			points: 8,
		});
		const refreshedSquad = fixtures.squadRows.map((row) =>
			row.pick.element === 9
				? {
						...starRow,
						pick: { ...starRow.pick, squad_position: 9, is_starting: true },
					}
				: row,
		);
		render(
			<TransferPlanner
				squadRows={refreshedSquad}
				currentPlayers={fixtures.currentPlayers}
				formPlayers={fixtures.formPlayers}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				storageKey={key}
			/>,
		);
		const planner = within(
			screen.getByRole("region", { name: "Transfer Planner" }),
		);

		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue("");
		expect(planner.queryByText(/Buy /)).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["46.0", "-"]);
		window.localStorage.removeItem(key);
	});
});

describe("TransferPlanner suggested transfers", () => {
	test("stays collapsed by default, expands suggestions, and loads 1-transfer and 2-transfer moves into the planner", () => {
		const { planner } = renderPlanner({
			squadOverrides: {
				8: { price: 7.5, sell: 7.5, points: 2.0 },
				13: { price: 7.5, sell: 7.5, points: 2.5 },
			},
			bank: 0.5,
			freeTransfers: 1,
		});

		const suggestBtn = planner.getByRole("button", {
			name: "Suggest Transfers",
		});
		expect(suggestBtn).toHaveAttribute("aria-expanded", "false");
		expect(
			planner.queryByRole("list", { name: "Suggested transfers" }),
		).not.toBeInTheDocument();

		// Expand and inspect top 1-transfer suggestion: Player 8 -> Star (+10.0 xPts).
		fireEvent.click(suggestBtn);
		expect(planner.getByText("Ranked by 1-GW Net xPts")).toBeInTheDocument();

		const list = planner.getByRole("list", { name: "Suggested transfers" });
		const firstCard = within(list).getAllByRole("listitem")[0];
		expect(firstCard).toHaveTextContent("Player 8");
		expect(firstCard).toHaveTextContent("Star");
		expect(firstCard).toHaveTextContent("+10.0 xPts");

		// Click Load and verify Transfer Planner drafts + Scenario Comparison update immediately.
		fireEvent.click(within(firstCard).getByRole("button", { name: "Load" }));
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+10.0"]);
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a30.5m",
			"\u00a30.0m",
		]);

		// Switch to 2 Transfers: shows -4 hit on 1 FT and populates both rows on Load.
		fireEvent.click(planner.getByRole("button", { name: "2 Transfers" }));
		const pairList = planner.getByRole("list", { name: "Suggested transfers" });
		const topPair = within(pairList).getAllByRole("listitem")[0];
		expect(topPair).toHaveTextContent("Star");
		expect(topPair).toHaveTextContent("Striker");
		expect(topPair).toHaveTextContent("-4 hit");

		fireEvent.click(within(topPair).getByRole("button", { name: "Load" }));
		expect(planner.getByRole("combobox", { name: "Out 1" })).toHaveValue(
			"Player 8 - Club 8 - MID",
		);
		expect(planner.getByRole("combobox", { name: "In 1" })).toHaveValue(
			"Star - Leeds - MID",
		);
		expect(planner.getByRole("combobox", { name: "Out 2" })).toHaveValue(
			"Player 13 - Club 13 - FWD",
		);
		expect(planner.getByRole("combobox", { name: "In 2" })).toHaveValue(
			"Striker - Brentford - FWD",
		);
		expect(comparisonRow(planner, "Hit Cost")).toEqual(["0", "-4 pts"]);
		// Roll: 11 x 3 + 3 (cap) = 36.0 (Player 8 & 13 sit on bench).
		// Planned: 9 x 3 + 8 + 7 + 8 (cap) = 50.0 -> +14.0 gross, +10.0 net after -4 hit.
		expect(comparisonRow(planner, "Net xPts Change")).toEqual(["-", "+10.0"]);
	});

	test("preserves an existing sellingPriceOverride when loading a suggestion for that player", () => {
		const { planner } = renderPlanner({
			squadOverrides: {
				8: { price: 7.5, sell: null, points: 2.0 },
				9: { price: 6.0, sell: 6.0, points: 3.0 },
				10: { price: 6.0, sell: 6.0, points: 3.0 },
				11: { price: 6.0, sell: 6.0, points: 3.0 },
				12: { price: 6.0, sell: 6.0, points: 3.0 },
			},
			bank: 1.0,
			freeTransfers: 1,
		});

		choose(planner, "Out 1", /^Player 8 /);
		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.2" } });

		fireEvent.click(planner.getByRole("button", { name: "Suggest Transfers" }));
		const list = planner.getByRole("list", { name: "Suggested transfers" });
		const firstCard = within(list).getAllByRole("listitem")[0];
		expect(firstCard).toHaveTextContent("Bank \u00a30.2m");
		expect(firstCard).not.toHaveTextContent("(est.)");

		fireEvent.click(within(firstCard).getByRole("button", { name: "Load" }));
		expect(
			planner.getByLabelText(/Sell \u00a3 price for transfer 1/),
		).toHaveValue(7.2);
		expect(comparisonRow(planner, "Bank")).toEqual([
			"\u00a31.0m",
			"\u00a30.2m",
		]);
	});

	test("does not recompute suggestions on draft edits that leave selling-price overrides unchanged", () => {
		const spy = vi.spyOn(transferSuggestionsModule, "suggestTransfers");
		const { planner } = renderPlanner({
			squadOverrides: { 8: { price: 7.5, sell: null, points: 2.0 } },
			bank: 1.0,
			freeTransfers: 2,
		});

		fireEvent.click(planner.getByRole("button", { name: "Suggest Transfers" }));
		expect(spy).toHaveBeenCalledTimes(1);

		// Draft interactions without active selling-price overrides must not
		// trigger redundant suggestTransfers recomputations.
		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);
		fireEvent.click(planner.getByRole("button", { name: "Add Transfer" }));
		expect(spy).toHaveBeenCalledTimes(1);

		// Changing an active selling-price override must recompute suggestions.
		const sellInput = planner.getByLabelText(
			/Sell \u00a3 price for transfer 1/,
		);
		fireEvent.change(sellInput, { target: { value: "7.2" } });
		expect(spy).toHaveBeenCalledTimes(2);
	});

	test("keeps empty-state suggestion ranking label aligned with squadRows when a manual draft lacks multi-GW points", () => {
		const squadRows = POSITIONS.map((position, index) =>
			makeRow({
				element: index + 1,
				position,
				price: 7.5,
				sell: 7.5,
				points: 9.0,
				points3gw: 27.0,
				points5gw: 45.0,
			}),
		);
		const missingMultiGwTarget = makeRow({
			element: 30,
			webName: "NoMultiGwMid",
			position: "MID",
			team: "Leeds",
			price: 7.5,
			points: 4.0,
		});
		const market = [...squadRows, missingMultiGwTarget];

		render(
			<TransferPlanner
				squadRows={squadRows}
				currentPlayers={market.flatMap((row) =>
					row.current ? [row.current] : [],
				)}
				formPlayers={market.flatMap((row) => (row.form ? [row.form] : []))}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
			/>,
		);
		const planner = within(
			screen.getByRole("region", { name: "Transfer Planner" }),
		);

		fireEvent.click(
			within(planner.getByRole("group", { name: "Horizon" })).getByRole(
				"button",
				{ name: "3 GW" },
			),
		);
		// Draft an incoming player missing expected_points_3gw so the planner table
		// falls back to 1-GW while suggestTransfers evaluates squadRows over 3 GW.
		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^NoMultiGwMid /);
		expect(
			planner.getByText(
				"3-GW expected points are unavailable for this squad, so showing 1-GW xPts.",
			),
		).toBeInTheDocument();

		fireEvent.click(planner.getByRole("button", { name: "Suggest Transfers" }));
		expect(planner.getByText("Ranked by 3-GW Net xPts")).toBeInTheDocument();
		expect(
			planner.getByText(
				"No improving transfer found among the options checked for net xPts over this horizon.",
			),
		).toBeInTheDocument();
	});
});

describe("TransferPlanner xMins overrides", () => {
	test("starts collapsed, adds/edits/removes overrides, updates totals and badge, persists across remount, and resets on Clear Plan", () => {
		const key = "fpl:planner:xmins-team";
		const squadOverrides: Record<number, Partial<PlayerSpec>> = {
			8: {
				webName: "Saka",
				status: "d",
				chance: 50,
				points: 4,
				projectedMinutes: 80,
				sell: 7.5,
			},
			9: {
				webName: "Palmer",
				points: 6,
				projectedMinutes: 80,
				sell: 7.5,
			},
		};
		const { planner, unmount } = renderPlanner({
			squadOverrides,
			storageKey: key,
		});

		// Collapsed by default.
		const toggleBtn = planner.getByRole("button", { name: "xMins Overrides" });
		expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
		expect(
			planner.queryByLabelText("Player for xMins override"),
		).not.toBeInTheDocument();

		// Baseline roll: 9 x 3 + 4 (Saka) + 6 (Palmer) + 6 (Palmer cap) = 43.0.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["43.0", "-"]);

		// Expand and override doubtful Saka (40m eff.) to 80m -> doubles to 8.0 xPts (and captain).
		fireEvent.click(toggleBtn);
		expect(
			planner.getByRole("button", { name: "Hide xMins Overrides" }),
		).toHaveAttribute("aria-expanded", "true");

		const playerSelect = planner.getByLabelText("Player for xMins override");
		fireEvent.change(playerSelect, { target: { value: "8" } });
		const minutesInput = planner.getByLabelText("xMins");
		expect(minutesInput).toHaveValue(40);
		fireEvent.change(minutesInput, { target: { value: "80" } });
		fireEvent.click(planner.getByRole("button", { name: "Apply" }));

		// Heading and collapsed badge count reflect 1 active override.
		expect(
			planner.getByRole("heading", { name: "xMins Overrides (1)" }),
		).toBeInTheDocument();
		const activeList = planner.getByRole("list", {
			name: "Active xMins overrides",
		});
		expect(activeList).toHaveTextContent("Saka");
		expect(activeList).toHaveTextContent("40m eff. \u2192 80m");

		// Roll: 9 x 3 + 8 (Saka) + 6 (Palmer) + 8 (Saka cap) = 49.0.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["49.0", "-"]);
		expect(comparisonRow(planner, "Optimal Captain")).toEqual([
			"Saka (8.0)",
			"-",
		]);
		expect(loadTransferPlan(key)).toEqual({
			drafts: [{ outElement: null, inElement: null }],
			chip: "none",
			horizon: 1,
			minutesOverrides: { "8": 80 },
		});

		// Add a second override using quick preset 0m on Palmer (element 9).
		fireEvent.change(playerSelect, { target: { value: "9" } });
		fireEvent.click(planner.getByRole("button", { name: "0m" }));
		expect(
			planner.getByRole("heading", { name: "xMins Overrides (2)" }),
		).toBeInTheDocument();
		// Roll: 10 x 3 + 8 (Saka) + 8 (Saka cap) = 46.0 (Palmer benched at 0).
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["46.0", "-"]);

		// Inline-edit Saka down to 40m (back to 4.0 xPts).
		fireEvent.change(planner.getByLabelText("xMins for Saka"), {
			target: { value: "40" },
		});
		// Roll: 10 x 3 + 4 (Saka) + 4 (Saka cap) = 38.0.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["38.0", "-"]);

		// Remove Palmer's override.
		fireEvent.click(
			planner.getByRole("button", { name: "Remove xMins override for Palmer" }),
		);
		expect(
			planner.getByRole("heading", { name: "xMins Overrides (1)" }),
		).toBeInTheDocument();
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["43.0", "-"]);

		// Remount from storageKey and verify badge count and override persist.
		unmount();
		const remounted = renderPlanner({ squadOverrides, storageKey: key });
		expect(
			remounted.planner.getByRole("button", { name: "xMins Overrides (1)" }),
		).toHaveAttribute("aria-expanded", "false");
		expect(
			remounted.planner.getByRole("button", { name: "Clear Plan" }),
		).toBeInTheDocument();

		// Clear Plan resets minutesOverrides and clears localStorage.
		fireEvent.click(
			remounted.planner.getByRole("button", { name: "Clear Plan" }),
		);
		expect(
			remounted.planner.getByRole("button", { name: "xMins Overrides" }),
		).toBeInTheDocument();
		expect(loadTransferPlan(key)).toBeNull();
	});

	test("switches cleanly across storageKey without clobbering another team's minutesOverrides", () => {
		const keyA = "fpl:planner:xmins-team-a";
		const keyB = "fpl:planner:xmins-team-b";
		saveTransferPlan(keyA, {
			drafts: [],
			chip: "none",
			horizon: 1,
			minutesOverrides: { "8": 0 },
		});
		saveTransferPlan(keyB, {
			drafts: [],
			chip: "none",
			horizon: 1,
			minutesOverrides: { "9": 45, "13": 90 },
		});

		const { planner, fixtures, rerender } = renderPlanner({
			storageKey: keyA,
		});
		expect(
			planner.getByRole("button", { name: "xMins Overrides (1)" }),
		).toBeInTheDocument();

		rerender(
			<TransferPlanner
				{...fixtures}
				bank={0.5}
				freeTransfers={2}
				nextGw={NEXT_GW}
				storageKey={keyB}
			/>,
		);
		expect(
			planner.getByRole("button", { name: "xMins Overrides (2)" }),
		).toBeInTheDocument();
		expect(loadTransferPlan(keyA)?.minutesOverrides).toEqual({ "8": 0 });
		expect(loadTransferPlan(keyB)?.minutesOverrides).toEqual({
			"9": 45,
			"13": 90,
		});
	});

	test("updates Suggested Transfers when a minutesOverride changes without recomputing on unrelated draft edits", () => {
		const spy = vi.spyOn(transferSuggestionsModule, "suggestTransfers");
		const { planner } = renderPlanner({
			squadOverrides: {
				8: {
					webName: "BenchRisk",
					price: 7.5,
					sell: 7.5,
					points: 7.0,
					projectedMinutes: 80,
				},
			},
			bank: 0.5,
			freeTransfers: 1,
		});

		fireEvent.click(planner.getByRole("button", { name: "Suggest Transfers" }));
		expect(spy).toHaveBeenCalledTimes(1);

		// Unrelated draft edit leaves minutesOverrides stable -> no redundant call.
		choose(planner, "Out 1", /^Player 9 /);
		choose(planner, "In 1", /^Star /);
		expect(spy).toHaveBeenCalledTimes(1);

		// Draft incoming player (Star) also appears in the xMins override selector.
		fireEvent.click(planner.getByRole("button", { name: "xMins Overrides" }));
		const playerSelect = planner.getByLabelText("Player for xMins override");
		expect(
			within(playerSelect).getByRole("option", { name: /^Star / }),
		).toBeInTheDocument();

		// Overriding BenchRisk (element 8) to 0m triggers a fresh suggestion run
		// and makes selling BenchRisk for Star the #1 suggestion.
		fireEvent.change(playerSelect, { target: { value: "8" } });
		fireEvent.click(planner.getByRole("button", { name: "0m" }));
		expect(spy).toHaveBeenCalledTimes(2);
		expect(planner.getByText("Using 1 xMins override.")).toBeInTheDocument();

		const list = planner.getByRole("list", { name: "Suggested transfers" });
		const firstCard = within(list).getAllByRole("listitem")[0];
		expect(firstCard).toHaveTextContent("BenchRisk");
		expect(firstCard).toHaveTextContent("Star");
	});

	test("preserves undiscounted doubtful projections and shows 90m when isLiveAvailabilityDiscounted is false", () => {
		const squadOverrides: Record<
			number,
			Partial<PlayerSpec>
		> = Object.fromEntries(
			Array.from({ length: 15 }, (_, index) => [
				index + 1,
				{ points: 3, points3gw: 9, projectedMinutes: 90, sell: 7.5 },
			]),
		);
		squadOverrides[8] = {
			webName: "Saka",
			status: "d",
			chance: 50,
			points: 6,
			points3gw: 18,
			projectedMinutes: 90,
			sell: 7.5,
		};
		const { planner } = renderPlanner({
			squadOverrides,
			isLiveAvailabilityDiscounted: false,
		});

		// Baseline 1-GW roll: 10 x 3 + 6 (Saka) + 6 (Saka cap) = 42.0.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["42.0", "-"]);

		fireEvent.click(planner.getByRole("button", { name: "xMins Overrides" }));
		const playerSelect = planner.getByLabelText("Player for xMins override");
		expect(
			within(playerSelect).getByRole("option", { name: "Saka (MID, 90m)" }),
		).toBeInTheDocument();

		fireEvent.change(playerSelect, { target: { value: "8" } });
		const minutesInput = planner.getByLabelText("xMins");
		expect(minutesInput).toHaveValue(90);

		fireEvent.click(planner.getByRole("button", { name: "Apply" }));
		const activeList = planner.getByRole("list", {
			name: "Active xMins overrides",
		});
		expect(activeList).toHaveTextContent("90m \u2192 90m");
		expect(activeList).not.toHaveTextContent("eff.");
		// No 2x inflation on 1 GW (stays 42.0, not 54.0).
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["42.0", "-"]);

		// Switch to 3 GW: stays exact undiscounted total (10 x 9 + 18 + 18 = 126.0, not 138.0).
		fireEvent.click(
			within(planner.getByRole("group", { name: "Horizon" })).getByRole(
				"button",
				{ name: "3 GW" },
			),
		);
		expect(comparisonRow(planner, "Best XI xPts (3 GW)")).toEqual([
			"126.0",
			"-",
		]);
	});

	test("disables Apply and presets when a selected Draft Incoming player is removed or changed", () => {
		const { planner } = renderPlanner();

		choose(planner, "Out 1", /^Player 8 /);
		choose(planner, "In 1", /^Star /);

		fireEvent.click(planner.getByRole("button", { name: "xMins Overrides" }));
		const playerSelect = planner.getByLabelText("Player for xMins override");
		fireEvent.change(playerSelect, { target: { value: "20" } });
		expect(playerSelect).toHaveValue("20");

		const applyButton = planner.getByRole("button", { name: "Apply" });
		const preset0 = planner.getByRole("button", { name: "0m" });
		const preset60 = planner.getByRole("button", { name: "60m" });
		const preset90 = planner.getByRole("button", { name: "90m" });
		expect(applyButton).toBeEnabled();
		expect(preset0).toBeEnabled();
		expect(preset60).toBeEnabled();
		expect(preset90).toBeEnabled();

		// Removing the draft row removes Star from the dropdown and clears selection.
		fireEvent.click(planner.getByRole("button", { name: "Remove transfer 1" }));
		expect(playerSelect).toHaveValue("");
		expect(applyButton).toBeDisabled();
		expect(preset0).toBeDisabled();
		expect(preset60).toBeDisabled();
		expect(preset90).toBeDisabled();
		expect(
			planner.queryByRole("list", { name: "Active xMins overrides" }),
		).not.toBeInTheDocument();

		// Changing the draft incoming player away from Star also clears selection.
		choose(planner, "Out 1", /^Player 8 -/);
		choose(planner, "In 1", /^Star -/);
		fireEvent.change(playerSelect, { target: { value: "20" } });
		expect(applyButton).toBeEnabled();

		choose(planner, "In 1", /^Budget -/);
		expect(playerSelect).toHaveValue("");
		expect(applyButton).toBeDisabled();
		expect(preset0).toBeDisabled();
		expect(preset60).toBeDisabled();
		expect(preset90).toBeDisabled();
	});

	test("Reset Overrides restores projections and removes minutesOverrides while keeping drafts, chip, and horizon", () => {
		const key = "fpl:planner:xmins-reset";
		const { planner } = renderPlanner({
			squadOverrides: {
				8: {
					webName: "Palmer",
					points: 7,
					projectedMinutes: 80,
					sell: 7.5,
				},
			},
			storageKey: key,
		});

		choose(planner, "Out 1", /^Player 9 /);
		choose(planner, "In 1", /^Star /);
		fireEvent.click(planner.getByRole("button", { name: "Wildcard" }));
		fireEvent.click(
			within(planner.getByRole("group", { name: "Horizon" })).getByRole(
				"button",
				{ name: "3 GW" },
			),
		);

		// Baseline with Wildcard + 9 -> Star:
		// Roll = 10 x 3 + 7 + 7 = 44.0; Planned = 9 x 3 + 7 + 8 + 8 = 50.0.
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["44.0", "50.0"]);

		fireEvent.click(planner.getByRole("button", { name: "xMins Overrides" }));
		const playerSelect = planner.getByLabelText("Player for xMins override");
		fireEvent.change(playerSelect, { target: { value: "8" } });
		fireEvent.click(planner.getByRole("button", { name: "0m" }));

		expect(
			planner.getByRole("heading", { name: "xMins Overrides (1)" }),
		).toBeInTheDocument();
		// Palmer at 0m drops Roll to 36.0 (11 x 3 + 3) and Planned to 46.0 (10 x 3 + 8 + 8).
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["36.0", "46.0"]);
		expect(loadTransferPlan(key)).toEqual({
			drafts: [{ outElement: 9, inElement: 20 }],
			chip: "wildcard",
			horizon: 3,
			minutesOverrides: { "8": 0 },
		});

		fireEvent.click(planner.getByRole("button", { name: "Reset Overrides" }));
		expect(
			planner.getByRole("heading", { name: "xMins Overrides" }),
		).toBeInTheDocument();
		expect(
			planner.queryByRole("list", { name: "Active xMins overrides" }),
		).not.toBeInTheDocument();
		expect(comparisonRow(planner, "Best XI xPts")).toEqual(["44.0", "50.0"]);
		expect(loadTransferPlan(key)).toEqual({
			drafts: [{ outElement: 9, inElement: 20 }],
			chip: "wildcard",
			horizon: 3,
		});
	});

	test("normalises draft and inline xMins inputs on Apply, Enter, and blur", () => {
		const { planner } = renderPlanner({
			squadOverrides: {
				8: { webName: "Saka", points: 6, projectedMinutes: 80 },
			},
		});

		fireEvent.click(planner.getByRole("button", { name: "xMins Overrides" }));
		const playerSelect = planner.getByLabelText("Player for xMins override");
		const draftInput = planner.getByLabelText("xMins");
		const applyButton = planner.getByRole("button", { name: "Apply" });

		// No player selected: Apply and presets are disabled.
		expect(applyButton).toBeDisabled();
		expect(planner.getByRole("button", { name: "0m" })).toBeDisabled();

		fireEvent.change(playerSelect, { target: { value: "8" } });

		// Empty draft input disables Apply.
		fireEvent.change(draftInput, { target: { value: "" } });
		expect(applyButton).toBeDisabled();

		// Negative draft input clamps to 0 on Apply.
		fireEvent.change(draftInput, { target: { value: "-5" } });
		fireEvent.click(applyButton);
		expect(draftInput).toHaveValue(0);
		expect(planner.getByLabelText("xMins for Saka")).toHaveValue(0);

		// Draft input above 90 clamps to 90 on Apply.
		fireEvent.change(draftInput, { target: { value: "120" } });
		fireEvent.click(applyButton);
		expect(draftInput).toHaveValue(90);
		expect(planner.getByLabelText("xMins for Saka")).toHaveValue(90);

		// Decimal draft input rounds to integer and applies on Enter.
		fireEvent.change(draftInput, { target: { value: "67.6" } });
		fireEvent.keyDown(draftInput, { key: "Enter" });
		expect(draftInput).toHaveValue(68);
		expect(planner.getByLabelText("xMins for Saka")).toHaveValue(68);

		// Inline active-override row blur normalisation.
		const inlineInput = planner.getByLabelText("xMins for Saka");
		fireEvent.change(inlineInput, { target: { value: "42.6" } });
		fireEvent.blur(inlineInput);
		expect(inlineInput).toHaveValue(43);

		fireEvent.change(inlineInput, { target: { value: "-10" } });
		fireEvent.blur(inlineInput);
		expect(inlineInput).toHaveValue(0);

		fireEvent.change(inlineInput, { target: { value: "125" } });
		fireEvent.blur(inlineInput);
		expect(inlineInput).toHaveValue(90);

		// Clearing inline input to empty string and blurring restores the saved value.
		fireEvent.change(inlineInput, { target: { value: "" } });
		fireEvent.blur(inlineInput);
		expect(inlineInput).toHaveValue(90);

		// Arbitrary integer overrides such as 47 pass HTML5 constraint validation
		// on both draft and inline inputs (step=1) and apply cleanly.
		fireEvent.change(draftInput, { target: { value: "47" } });
		expect((draftInput as HTMLInputElement).checkValidity()).toBe(true);
		fireEvent.click(applyButton);
		expect(draftInput).toHaveValue(47);
		expect(inlineInput).toHaveValue(47);
		expect((inlineInput as HTMLInputElement).checkValidity()).toBe(true);
		expect(
			planner.getByRole("list", { name: "Active xMins overrides" }),
		).toHaveTextContent("80m \u2192 47m");
	});
});
