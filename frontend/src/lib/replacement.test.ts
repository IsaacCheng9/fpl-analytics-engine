// @vitest-environment node
import { expect, test } from "vitest";
import type { CurrentPlayerContext, FplTeamPick } from "../api";
import { defaultSellingPrice, resolveReplacement } from "./replacement";

const pick: FplTeamPick = {
	element: 1,
	web_name: "Saka",
	position: "MID",
	team_name: "Arsenal",
	squad_position: 1,
	multiplier: 1,
	is_captain: false,
	is_vice_captain: false,
	is_starting: true,
};
const current = {
	element: 1,
	web_name: "Saka",
	position: "MID",
	team_name: "Arsenal",
	price: 10.5,
} as CurrentPlayerContext;

test("budgets from the exact selling price ahead of the market price", () => {
	const request = resolveReplacement({
		pick: { ...pick, purchase_price: 10, selling_price: 10.2 },
		current,
		bank: 1.5,
		sellPrice: null,
	});

	expect(request.marketPrice).toBe(10.5);
	expect(request.purchasePrice).toBe(10);
	expect(request.sellingPrice).toBe(10.2);
	expect(request.maxPrice).toBe(11.7);
	expect(defaultSellingPrice(request)).toBe(10.2);
});

test("lets a manual price override the exact one without losing the default", () => {
	const request = resolveReplacement({
		pick: { ...pick, purchase_price: 10, selling_price: 10.2 },
		current,
		bank: 0,
		sellPrice: 10.5,
	});

	expect(request.sellingPrice).toBe(10.5);
	expect(request.maxPrice).toBe(10.5);
	expect(defaultSellingPrice(request)).toBe(10.2);
});

test("estimates from the market price when the purchase price is unknown", () => {
	const request = resolveReplacement({
		pick: { ...pick, purchase_price: null, selling_price: null },
		current,
		bank: 0.5,
		sellPrice: null,
	});

	expect(request.exactSellingPrice).toBeUndefined();
	expect(request.sellingPrice).toBe(10.5);
	expect(request.maxPrice).toBe(11);
});
