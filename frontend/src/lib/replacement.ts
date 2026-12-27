import type { CurrentPlayerContext, FplTeamPick } from "../api";
import type { ReplacementRequest } from "../components/SquadInspection";
import { POSITIONS, roundTo1Decimal } from "../state";

// Budget from the exact selling price when it is known, or otherwise estimate it
// from the market price.
export function defaultSellingPrice(
	request: ReplacementRequest,
): number | undefined {
	return request.exactSellingPrice ?? request.marketPrice;
}

// Rebuild the replacement request from the squad, so the URL only needs the
// outgoing player and any selling price that differs from the default.
export function resolveReplacement({
	pick,
	current,
	bank,
	sellPrice,
}: {
	pick: FplTeamPick;
	current: CurrentPlayerContext | undefined;
	bank: number;
	sellPrice: number | null;
}): ReplacementRequest {
	const normalisedBank = roundTo1Decimal(bank);
	const price = current?.price;
	const marketPrice =
		typeof price === "number" && Number.isFinite(price) && price >= 0
			? roundTo1Decimal(price)
			: undefined;
	const exactSellingPrice = pick.selling_price ?? undefined;
	const sellingPrice = sellPrice ?? exactSellingPrice ?? marketPrice;
	return {
		element: pick.element,
		webName: (current ?? pick).web_name ?? `#${pick.element}`,
		position: (current ?? pick).position,
		teamName: (current ?? pick).team_name,
		bank: normalisedBank,
		marketPrice,
		purchasePrice: pick.purchase_price ?? undefined,
		exactSellingPrice,
		sellingPrice,
		maxPrice:
			sellingPrice === undefined
				? undefined
				: roundTo1Decimal(sellingPrice + normalisedBank),
	};
}

// Check that the position filter still targets the outgoing player. A pick
// without a filterable position, such as a manager, cannot conflict.
export function matchesReplacementPosition(
	request: ReplacementRequest,
	position: string,
): boolean {
	const expected = POSITIONS.find((value) => value === request.position);
	return expected === undefined || position === expected;
}
