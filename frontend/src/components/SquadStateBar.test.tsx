import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { FplChipAvailability } from "../api";
import { SquadStateBar } from "./SquadStateBar";

describe("SquadStateBar", () => {
	test("renders nothing when free transfers and chips are both unavailable", () => {
		const { container } = render(
			<SquadStateBar freeTransfers={null} chipsRemaining={null} />,
		);

		expect(container).toBeEmptyDOMElement();
	});

	test("renders active chips and first-half expiry badge", () => {
		const chips: FplChipAvailability[] = [
			{
				name: "wildcard",
				label: "Wildcard",
				expires_gw: 19,
				available_from_gw: null,
			},
			{ name: "bboost", label: "Bench Boost", expires_gw: 19 },
		];

		render(<SquadStateBar freeTransfers={2} chipsRemaining={chips} />);

		expect(screen.getByText("2 FT")).toBeInTheDocument();
		expect(screen.getByText("Wildcard")).not.toHaveAttribute("title");
		expect(screen.getByText("Bench Boost")).not.toHaveAttribute("title");
		expect(screen.getByText("Expires GW19")).toBeInTheDocument();
	});

	test("renders deferred chips as muted pills with a consecutive-GW tooltip", () => {
		const chips: FplChipAvailability[] = [
			{
				name: "wildcard",
				label: "Wildcard",
				expires_gw: null,
				available_from_gw: null,
			},
			{
				name: "freehit",
				label: "Free Hit",
				expires_gw: null,
				available_from_gw: 21,
			},
		];

		render(<SquadStateBar freeTransfers={1} chipsRemaining={chips} />);

		const deferred = screen.getByText("Free Hit (from GW21)");
		expect(deferred).toHaveAttribute(
			"title",
			"Free Hit cannot be played in consecutive gameweeks. Available again from GW21",
		);
		expect(deferred.className).toContain("border-dashed");
		expect(screen.getByText("Wildcard")).toBeInTheDocument();
		expect(screen.queryByText(/Expires GW/)).not.toBeInTheDocument();
	});

	test("renders None when all chips in the half have been used", () => {
		render(<SquadStateBar freeTransfers={null} chipsRemaining={[]} />);

		expect(screen.getByText("None")).toBeInTheDocument();
		expect(screen.queryByText(/Free Transfers/)).not.toBeInTheDocument();
	});
});
