import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { CurrentPlayerContext, FormPlayer, FplTeamPick } from "../api";
import type { SquadInsightRow } from "../lib/squadInsights";
import * as transferSuggestionsModule from "../lib/transferSuggestions";
import { TransferSuggestions } from "./TransferSuggestions";

const NEXT_GW = 18;

const POSITIONS = [
	...Array(2).fill("GK"),
	...Array(5).fill("DEF"),
	...Array(5).fill("MID"),
	...Array(3).fill("FWD"),
] as const;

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
	xgi?: number | null;
	projectedMinutes?: number;
};

function makeRow(spec: PlayerSpec): SquadInsightRow {
	const {
		element,
		webName = `Player ${element}`,
		position = "MID",
		team = `Club ${element}`,
		price = 7.5,
		sell = 7.5,
		points = 3.0,
		points3gw,
		points5gw,
		xgi = 0.3,
		projectedMinutes,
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
			...(projectedMinutes !== undefined
				? { projected_minutes: projectedMinutes }
				: {}),
			expected_points: points,
			expected_points_gw: points === null ? null : NEXT_GW,
			...(points3gw !== undefined ? { expected_points_3gw: points3gw } : {}),
			...(points5gw !== undefined ? { expected_points_5gw: points5gw } : {}),
			projected_xgi: xgi,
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
			points: 8.0,
			points3gw: 16.0,
			points5gw: 24.0,
		}),
		makeRow({
			element: 21,
			webName: "Striker",
			position: "FWD",
			team: "Brentford",
			price: 7.5,
			points: 7.5,
			points3gw: 22.0,
			points5gw: 36.0,
		}),
	];
	return {
		squadRows,
		currentPlayers: market.flatMap((row) => (row.current ? [row.current] : [])),
		formPlayers: market.flatMap((row) => (row.form ? [row.form] : [])),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("TransferSuggestions", () => {
	test("starts collapsed without running suggestTransfers until expanded", () => {
		const spy = vi.spyOn(transferSuggestionsModule, "suggestTransfers");
		const fixtures = buildFixtures();
		const onLoadSuggestion = vi.fn();

		render(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				onLoadSuggestion={onLoadSuggestion}
			/>,
		);

		const toggleButton = screen.getByRole("button", {
			name: "Suggest Transfers",
		});
		expect(toggleButton).toHaveAttribute("aria-expanded", "false");
		expect(spy).not.toHaveBeenCalled();

		fireEvent.click(toggleButton);

		expect(spy).toHaveBeenCalledTimes(1);
		expect(
			screen.getByRole("button", { name: "Hide Suggestions" }),
		).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Ranked by 1-GW Net xPts")).toBeInTheDocument();

		const list = screen.getByRole("list", { name: "Suggested transfers" });
		const firstItem = within(list).getAllByRole("listitem")[0];
		expect(firstItem).toHaveTextContent("Player 8");
		expect(firstItem).toHaveTextContent("Star");
		expect(firstItem).toHaveTextContent("+10.0 xPts");
		expect(firstItem).toHaveTextContent("Bank \u00a30.5m");

		fireEvent.click(within(firstItem).getByRole("button", { name: "Load" }));
		expect(onLoadSuggestion).toHaveBeenCalledTimes(1);
		expect(onLoadSuggestion.mock.calls[0][0].drafts).toEqual([
			{ outElement: 8, inElement: 20 },
		]);
	});

	test("toggles between 1 Transfer and 2 Transfers, showing -4 hit and estimated bank", () => {
		const fixtures = buildFixtures({
			8: { sell: null },
			13: { sell: null },
		});

		render(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));

		const oneBtn = screen.getByRole("button", { name: "1 Transfer" });
		const twoBtn = screen.getByRole("button", { name: "2 Transfers" });
		expect(oneBtn).toHaveAttribute("aria-pressed", "true");
		expect(twoBtn).toHaveAttribute("aria-pressed", "false");

		fireEvent.click(twoBtn);
		expect(oneBtn).toHaveAttribute("aria-pressed", "false");
		expect(twoBtn).toHaveAttribute("aria-pressed", "true");

		const list = screen.getByRole("list", { name: "Suggested transfers" });
		const firstItem = within(list).getAllByRole("listitem")[0];
		expect(firstItem).toHaveTextContent("Star");
		expect(firstItem).toHaveTextContent("Striker");
		expect(firstItem).toHaveTextContent("-4 hit");
		expect(firstItem).toHaveTextContent("Bank \u00a30.5m (est.)");
	});

	test("labels active horizon and chip and shows empty state when no move improves net xPts", () => {
		const squadRows = POSITIONS.map((position, index) =>
			makeRow({
				element: index + 1,
				position,
				points: 9.0,
				points3gw: 27.0,
			}),
		);

		render(
			<TransferSuggestions
				squadRows={squadRows}
				currentPlayers={squadRows.flatMap((row) =>
					row.current ? [row.current] : [],
				)}
				formPlayers={squadRows.flatMap((row) => (row.form ? [row.form] : []))}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="wildcard"
				horizon={3}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));

		expect(
			screen.getByText("Ranked by 3-GW Net xPts (Wildcard)"),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"No improving transfer found among the options checked for net xPts over this horizon.",
			),
		).toBeInTheDocument();
	});

	test("renders 2-decimal xGI badges and ranking label when expected points are unavailable", () => {
		const squadRows = POSITIONS.map((position, index) =>
			makeRow({
				element: index + 1,
				position,
				points: null,
				xgi: 0.25,
			}),
		);
		const market = [
			...squadRows,
			makeRow({
				element: 20,
				webName: "XgiStar",
				position: "MID",
				team: "Leeds",
				price: 7.5,
				points: null,
				xgi: 0.95,
			}),
		];

		render(
			<TransferSuggestions
				squadRows={squadRows}
				currentPlayers={market.flatMap((row) =>
					row.current ? [row.current] : [],
				)}
				formPlayers={market.flatMap((row) => (row.form ? [row.form] : []))}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));

		expect(screen.getByText("Ranked by 1-GW Net xGI")).toBeInTheDocument();
		const list = screen.getByRole("list", { name: "Suggested transfers" });
		const firstItem = within(list).getAllByRole("listitem")[0];
		expect(firstItem).toHaveTextContent("XgiStar");
		// Replacing a 0.25 xGI MID with 0.95 xGI XgiStar (who also becomes captain):
		// (0.95 - 0.25) + (0.95 - 0.25) = +1.40 xGI.
		expect(firstItem).toHaveTextContent("+1.40 xGI");

		// Switching to 2 Transfers on 1 FT filters hit-incurring xGI moves and shows
		// the xGI empty state.
		fireEvent.click(screen.getByRole("button", { name: "2 Transfers" }));
		expect(
			screen.getByText(
				"No improving 2-transfer move found among the options checked for net xGI over this horizon.",
			),
		).toBeInTheDocument();
	});

	test("derives empty-state horizon and metric labels from squadRows when multi-GW points are missing", () => {
		const squadRows = POSITIONS.map((position, index) =>
			makeRow({
				element: index + 1,
				position,
				points: 9.0,
			}),
		);

		render(
			<TransferSuggestions
				squadRows={squadRows}
				currentPlayers={squadRows.flatMap((row) =>
					row.current ? [row.current] : [],
				)}
				formPlayers={squadRows.flatMap((row) => (row.form ? [row.form] : []))}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={3}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));

		expect(screen.getByText("Ranked by 1-GW Net xPts")).toBeInTheDocument();
		expect(screen.queryByText(/3-GW/)).not.toBeInTheDocument();
		expect(
			screen.getByText(
				"No improving transfer found among the options checked for net xPts over this horizon.",
			),
		).toBeInTheDocument();
	});

	test("shows muted availability note for used or future-half chips while keeping what-if suggestions visible", () => {
		const fixtures = buildFixtures();

		const { rerender } = render(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="wildcard"
				chipsRemaining={[
					{
						name: "freehit",
						label: "Free Hit",
						available_from_gw: 20,
						expires_gw: null,
					},
				]}
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));

		expect(
			screen.getByText(
				"Wildcard has already been used for this half of the season; showing what-if suggestions.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("list", { name: "Suggested transfers" }),
		).toBeInTheDocument();

		rerender(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="freehit"
				chipsRemaining={[
					{
						name: "freehit",
						label: "Free Hit",
						available_from_gw: 20,
						expires_gw: null,
					},
				]}
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		expect(
			screen.getByText(
				"Free Hit is not yet available until GW20; showing what-if suggestions.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("list", { name: "Suggested transfers" }),
		).toBeInTheDocument();

		rerender(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={20}
				chip="freehit"
				chipsRemaining={[
					{
						name: "freehit",
						label: "Free Hit",
						available_from_gw: 20,
						expires_gw: null,
					},
				]}
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		expect(
			screen.queryByText(/showing what-if suggestions/),
		).not.toBeInTheDocument();
	});

	test("renders nothing for empty squad or post-season", () => {
		const fixtures = buildFixtures();

		const { container: emptyContainer } = render(
			<TransferSuggestions
				squadRows={[]}
				currentPlayers={fixtures.currentPlayers}
				formPlayers={fixtures.formPlayers}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);
		expect(emptyContainer).toBeEmptyDOMElement();

		const { container: postSeasonContainer } = render(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={39}
				chip="none"
				horizon={1}
				onLoadSuggestion={vi.fn()}
			/>,
		);
		expect(postSeasonContainer).toBeEmptyDOMElement();
	});

	test("applies minutesOverrides to suggestions and displays active override count", () => {
		const fixtures = buildFixtures({
			8: {
				webName: "RestedMid",
				points: 7.5,
				projectedMinutes: 80,
			},
		});

		const { rerender } = render(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				minutesOverrides={new Map()}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Suggest Transfers" }));
		expect(
			screen.queryByText(/Using .* xMins override/),
		).not.toBeInTheDocument();
		let firstItem = within(
			screen.getByRole("list", { name: "Suggested transfers" }),
		).getAllByRole("listitem")[0];
		// Without override, RestedMid (7.5) is kept and a 3.0 MID is upgraded to Star (8.0).
		expect(firstItem).not.toHaveTextContent("RestedMid");

		// Overriding RestedMid to 0m makes selling RestedMid -> Star the top move.
		rerender(
			<TransferSuggestions
				{...fixtures}
				bank={1.0}
				freeTransfers={1}
				nextGw={NEXT_GW}
				chip="none"
				horizon={1}
				minutesOverrides={new Map([[8, 0]])}
				onLoadSuggestion={vi.fn()}
			/>,
		);

		expect(screen.getByText("Using 1 xMins override.")).toBeInTheDocument();
		firstItem = within(
			screen.getByRole("list", { name: "Suggested transfers" }),
		).getAllByRole("listitem")[0];
		expect(firstItem).toHaveTextContent("RestedMid");
		expect(firstItem).toHaveTextContent("Star");
	});
});
