import {
	roundTo1Decimal,
	SELLING_PRICE_MAX,
	SELLING_PRICE_MIN,
} from "../state";
import {
	DEFAULT_PLANNER_HORIZON,
	isPlannerHorizon,
	MINUTES_OVERRIDE_MAX,
	MINUTES_OVERRIDE_MIN,
	type PlannerHorizon,
} from "./transferPlannerLineup";

export const MAX_CHIP_TRANSFERS = 15;
export const MAX_MINUTES_OVERRIDES = 30;

export type PlannerChip = "none" | "wildcard" | "freehit" | "bboost" | "3xc";

const PLANNER_CHIPS: readonly PlannerChip[] = [
	"none",
	"wildcard",
	"freehit",
	"bboost",
	"3xc",
];

// One row of the planner form, which may be only partly filled in.
export type TransferDraft = {
	outElement: number | null;
	inElement: number | null;
	sellingPriceOverride?: number | null;
};

export type PersistedTransferPlan = {
	drafts: TransferDraft[];
	chip: PlannerChip;
	horizon?: PlannerHorizon;
	minutesOverrides?: Record<string, number>;
};

export type LoadedTransferPlan = {
	drafts: TransferDraft[];
	chip: PlannerChip;
	horizon: PlannerHorizon;
	minutesOverrides?: Record<string, number>;
};

export function isPlannerChip(value: unknown): value is PlannerChip {
	return (
		typeof value === "string" && PLANNER_CHIPS.includes(value as PlannerChip)
	);
}

export function normaliseSellingPriceOverride(
	value: number | null | undefined,
): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return null;
	}
	const clamped = Math.min(
		Math.max(value, SELLING_PRICE_MIN),
		SELLING_PRICE_MAX,
	);
	const rounded = roundTo1Decimal(clamped);
	return rounded === 0 ? 0 : rounded;
}

export function setTransferSellingPriceOverride<
	T extends { sellingPriceOverride?: number | null },
>(transfer: T, override: number | null | undefined): T {
	const normalised = normaliseSellingPriceOverride(override);
	if (normalised === null) {
		const { sellingPriceOverride: _, ...rest } = transfer;
		return rest as T;
	}
	return { ...transfer, sellingPriceOverride: normalised };
}

const POSITIVE_INT_KEY_PATTERN = /^[1-9]\d*$/;

export function normaliseMinutesOverride(
	value: number | null | undefined,
): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return null;
	}
	const clamped = Math.min(
		Math.max(Math.round(value), MINUTES_OVERRIDE_MIN),
		MINUTES_OVERRIDE_MAX,
	);
	return clamped === 0 ? 0 : clamped;
}

function isValidStoredMinutesOverride(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= MINUTES_OVERRIDE_MIN &&
		value <= MINUTES_OVERRIDE_MAX
	);
}

export function sanitiseMinutesOverrides(
	value: unknown,
): Record<string, number> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return {};
	}
	const clean: Record<string, number> = {};
	let count = 0;
	for (const [key, rawMinutes] of Object.entries(
		value as Record<string, unknown>,
	)) {
		if (count >= MAX_MINUTES_OVERRIDES) {
			break;
		}
		if (!POSITIVE_INT_KEY_PATTERN.test(key)) {
			continue;
		}
		const element = Number(key);
		if (!Number.isSafeInteger(element) || element <= 0) {
			continue;
		}
		if (!isValidStoredMinutesOverride(rawMinutes)) {
			continue;
		}
		clean[key] = rawMinutes === 0 ? 0 : rawMinutes;
		count += 1;
	}
	return clean;
}

function sanitiseElementId(value: unknown): number | null {
	return typeof value === "number" && Number.isInteger(value) && value > 0
		? value
		: null;
}

function sanitiseDraft(value: unknown): TransferDraft | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const candidate = value as Record<string, unknown>;
	const outElement = sanitiseElementId(candidate.outElement);
	const inElement = sanitiseElementId(candidate.inElement);
	const override = normaliseSellingPriceOverride(
		typeof candidate.sellingPriceOverride === "number"
			? candidate.sellingPriceOverride
			: null,
	);
	return override !== null
		? { outElement, inElement, sellingPriceOverride: override }
		: { outElement, inElement };
}

export function isDefaultTransferPlan(
	drafts: readonly TransferDraft[],
	chip: PlannerChip,
	horizon: PlannerHorizon = DEFAULT_PLANNER_HORIZON,
	minutesOverrides?:
		| ReadonlyMap<number, number>
		| Readonly<Record<string, number>>,
): boolean {
	if (chip !== "none" || horizon !== DEFAULT_PLANNER_HORIZON) {
		return false;
	}
	if (minutesOverrides !== undefined) {
		const hasOverrides =
			minutesOverrides instanceof Map
				? minutesOverrides.size > 0
				: Object.keys(sanitiseMinutesOverrides(minutesOverrides)).length > 0;
		if (hasOverrides) {
			return false;
		}
	}
	if (drafts.length === 0) {
		return true;
	}
	if (drafts.length > 1) {
		return false;
	}
	const only = drafts[0];
	return (
		only.outElement === null &&
		only.inElement === null &&
		normaliseSellingPriceOverride(only.sellingPriceOverride) === null
	);
}

export function loadTransferPlan(
	storageKey: string,
): LoadedTransferPlan | null {
	if (typeof window === "undefined") {
		return null;
	}
	let raw: string | null;
	try {
		raw = window.localStorage.getItem(storageKey);
	} catch {
		return null;
	}
	if (raw === null) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}
	const record = parsed as Record<string, unknown>;
	if (!Array.isArray(record.drafts)) {
		return null;
	}
	const chip = isPlannerChip(record.chip) ? record.chip : "none";
	const horizon = isPlannerHorizon(record.horizon)
		? record.horizon
		: DEFAULT_PLANNER_HORIZON;
	const drafts: TransferDraft[] = [];
	for (const entry of record.drafts) {
		if (drafts.length >= MAX_CHIP_TRANSFERS) {
			break;
		}
		const clean = sanitiseDraft(entry);
		if (clean !== null) {
			drafts.push(clean);
		}
	}
	const minutesOverrides = sanitiseMinutesOverrides(record.minutesOverrides);
	return Object.keys(minutesOverrides).length > 0
		? { drafts, chip, horizon, minutesOverrides }
		: { drafts, chip, horizon };
}

export function saveTransferPlan(
	storageKey: string,
	plan: PersistedTransferPlan,
): void {
	if (typeof window === "undefined") {
		return;
	}
	const chip: PlannerChip = isPlannerChip(plan.chip) ? plan.chip : "none";
	const horizon: PlannerHorizon = isPlannerHorizon(plan.horizon)
		? plan.horizon
		: DEFAULT_PLANNER_HORIZON;
	const drafts: TransferDraft[] = [];
	for (const entry of plan.drafts) {
		if (drafts.length >= MAX_CHIP_TRANSFERS) {
			break;
		}
		const clean = sanitiseDraft(entry);
		if (clean !== null) {
			drafts.push(clean);
		}
	}
	const minutesOverrides = sanitiseMinutesOverrides(plan.minutesOverrides);
	const payload: PersistedTransferPlan =
		Object.keys(minutesOverrides).length > 0
			? { drafts, chip, horizon, minutesOverrides }
			: { drafts, chip, horizon };
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(payload));
	} catch {
		// Ignore storage quota or security errors.
	}
}

export function clearTransferPlan(storageKey: string): void {
	if (typeof window === "undefined") {
		return;
	}
	try {
		window.localStorage.removeItem(storageKey);
	} catch {
		// Ignore storage security errors.
	}
}
