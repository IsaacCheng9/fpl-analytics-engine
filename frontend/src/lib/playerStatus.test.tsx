import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { PlayerStatusBadges } from "../components/PlayerStatusBadges";
import {
	availabilityBadge,
	cardRiskBadge,
	formatAvailabilitySummary,
	formatSetPiecesSummary,
	isCardRisk,
	isUnavailableStatus,
	setPieceDuties,
} from "./playerStatus";

describe("playerStatus helpers", () => {
	test("identifies unavailable statuses and card-risk thresholds", () => {
		expect(isUnavailableStatus("i")).toBe(true);
		expect(isUnavailableStatus("s")).toBe(true);
		expect(isUnavailableStatus("u")).toBe(true);
		expect(isUnavailableStatus("n")).toBe(true);
		expect(isUnavailableStatus("d")).toBe(false);
		expect(isUnavailableStatus("a")).toBe(false);
		expect(isUnavailableStatus("x")).toBe(false);
		expect(isUnavailableStatus(null)).toBe(false);

		expect(isCardRisk(4)).toBe(true);
		expect(isCardRisk(9)).toBe(true);
		expect(isCardRisk(4, null)).toBe(true);
		expect(isCardRisk(4, undefined)).toBe(true);
		expect(isCardRisk(9, null)).toBe(true);
		expect(isCardRisk(9, undefined)).toBe(true);
		expect(isCardRisk(3)).toBe(false);
		expect(isCardRisk(5)).toBe(false);
		expect(isCardRisk(10)).toBe(false);
		expect(isCardRisk(null)).toBe(false);
	});

	test("enforces Premier League club-match suspension cutoffs", () => {
		// 5-yellow-card ban applies through club match 19 (at risk on 0..18 played).
		expect(isCardRisk(4, 0)).toBe(true);
		expect(isCardRisk(4, 18)).toBe(true);
		expect(isCardRisk(4, 19)).toBe(false);
		expect(isCardRisk(4, 30)).toBe(false);

		// 10-yellow-card ban applies through club match 32 (at risk on 0..31 played).
		expect(isCardRisk(9, 0)).toBe(true);
		expect(isCardRisk(9, 19)).toBe(true);
		expect(isCardRisk(9, 31)).toBe(true);
		expect(isCardRisk(9, 32)).toBe(false);
		expect(isCardRisk(9, 38)).toBe(false);

		// Postponement / DGW: Club A at 19 matches is safe while Club B at 18 is at risk.
		const clubAPlayer = { yellow_cards: 4, club_matches_played: 19 };
		const clubBPlayer = { yellow_cards: 4, club_matches_played: 18 };
		expect(cardRiskBadge(clubAPlayer)).toBeNull();
		expect(cardRiskBadge(clubBPlayer)).toEqual({
			label: "4 YC",
			tone: "watch",
			tooltip:
				"4 yellow cards - 1 away from suspension (through club match 19)",
		});
		expect(cardRiskBadge({ yellow_cards: 9, club_matches_played: 31 })).toEqual(
			{
				label: "9 YC",
				tone: "watch",
				tooltip:
					"9 yellow cards - 1 away from suspension (through club match 32)",
			},
		);
		expect(
			cardRiskBadge({ yellow_cards: 9, club_matches_played: 32 }),
		).toBeNull();
		expect(
			formatAvailabilitySummary({
				status: "a",
				yellow_cards: 4,
				club_matches_played: 19,
			}),
		).toBe("Available");
		expect(
			formatAvailabilitySummary({
				status: "a",
				yellow_cards: 4,
				club_matches_played: 18,
			}),
		).toBe("Available (4 YC - suspension watch)");
	});

	test("builds availability badges with chance and news tooltips", () => {
		expect(
			availabilityBadge({
				status: "i",
				chance_of_playing_next_round: 0,
				news: "Hamstring injury",
			}),
		).toEqual({
			label: "Inj",
			tone: "risk",
			tooltip: "Injured - 0% chance: Hamstring injury",
		});
		expect(
			availabilityBadge({
				status: "n",
				chance_of_playing_next_round: 0,
				news: "Not registered in squad",
			}),
		).toEqual({
			label: "Out",
			tone: "risk",
			tooltip: "Unavailable - 0% chance: Not registered in squad",
		});
		expect(
			availabilityBadge({
				status: "d",
				chance_of_playing_next_round: 75,
				news: "Knock",
			}),
		).toEqual({
			label: "75%",
			tone: "watch",
			tooltip: "Doubtful - 75% chance: Knock",
		});
		expect(
			availabilityBadge({
				status: "d",
				chance_of_playing_next_round: null,
				news: null,
			}),
		).toEqual({
			label: "Doubt",
			tone: "watch",
			tooltip: "Doubtful",
		});
		expect(availabilityBadge({ status: "a" })).toBeNull();
		expect(availabilityBadge({ status: "x" })).toBeNull();
	});

	test("formats card risk, set-piece duties, and compare summaries", () => {
		expect(cardRiskBadge({ yellow_cards: 4 })).toEqual({
			label: "4 YC",
			tone: "watch",
			tooltip:
				"4 yellow cards - 1 away from suspension (through club match 19)",
		});
		expect(cardRiskBadge({ yellow_cards: 2 })).toBeNull();
		expect(cardRiskBadge(null)).toBeNull();

		expect(
			setPieceDuties({
				penalties_order: 1,
				corners_order: 2,
				direct_freekicks_order: 1,
			}).map((duty) => duty.code),
		).toEqual(["P", "FK"]);

		expect(
			formatAvailabilitySummary({
				status: "a",
				yellow_cards: 9,
			}),
		).toBe("Available (9 YC - suspension watch)");
		expect(
			formatAvailabilitySummary({
				status: "d",
				chance_of_playing_next_round: 50,
				news: "Groin injury",
			}),
		).toBe("Doubtful (50%) - Groin injury");
		expect(formatAvailabilitySummary({})).toBe("-");

		expect(
			formatSetPiecesSummary({
				status: "a",
				penalties_order: 1,
				corners_order: 1,
				direct_freekicks_order: 1,
			}),
		).toBe("Penalties, Corners, Free Kicks");
		expect(formatSetPiecesSummary({ status: "a" })).toBe("None");
		expect(formatSetPiecesSummary({})).toBe("-");
	});
});

describe("PlayerStatusBadges", () => {
	test("renders compact badges in table mode and full set-piece pills in full mode", () => {
		const player = {
			status: "i",
			chance_of_playing_next_round: 0,
			news: "Knee injury",
			yellow_cards: 4,
			penalties_order: 1,
			corners_order: 1,
			direct_freekicks_order: 1,
		};

		const { rerender } = render(
			<PlayerStatusBadges player={player} mode="compact" />,
		);
		expect(screen.getByText("Inj")).toHaveAttribute("aria-hidden", "true");
		expect(
			screen.getByTitle("Injured - 0% chance: Knee injury"),
		).toHaveTextContent("InjInjured - 0% chance: Knee injury");
		expect(screen.getByText("4 YC")).toHaveAttribute("aria-hidden", "true");
		expect(
			screen.getByTitle(
				"4 yellow cards - 1 away from suspension (through club match 19)",
			),
		).toHaveTextContent(
			"4 YC4 yellow cards - 1 away from suspension (through club match 19)",
		);
		expect(screen.getByText("P")).toHaveAttribute("aria-hidden", "true");
		expect(screen.getByTitle("Primary penalty taker")).toHaveTextContent(
			"PPrimary penalty taker",
		);
		expect(screen.queryByText("C")).not.toBeInTheDocument();
		expect(screen.queryByText("FK")).not.toBeInTheDocument();

		rerender(<PlayerStatusBadges player={player} mode="full" />);
		expect(screen.getByText("P")).toBeInTheDocument();
		expect(screen.getByText("C")).toHaveAttribute("aria-hidden", "true");
		expect(
			screen.getByTitle("Primary corner and indirect free-kick taker"),
		).toHaveTextContent("CPrimary corner and indirect free-kick taker");
		expect(screen.getByText("FK")).toHaveAttribute("aria-hidden", "true");
		expect(
			screen.getByTitle("Primary direct free-kick taker"),
		).toHaveTextContent("FKPrimary direct free-kick taker");

		rerender(
			<PlayerStatusBadges
				player={{ ...player, club_matches_played: 19 }}
				mode="compact"
			/>,
		);
		expect(screen.queryByText("4 YC")).not.toBeInTheDocument();
	});
});
