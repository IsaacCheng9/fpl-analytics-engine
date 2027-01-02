import { useId, useState } from "react";
import type { CurrentPlayerContext } from "../api";
import { fmtPrice } from "../lib/format";
import { playerPosition, type SquadInsightRow } from "../lib/squadInsights";
import {
	normaliseSellingPriceOverride,
	sellingPrice,
	type TransferDraft,
} from "../lib/transferPlanner";
import { SELLING_PRICE_MAX, SELLING_PRICE_MIN } from "../state";
import { PlayerCombobox, type PlayerOption } from "./PlayerCombobox";

// Give each draft a stable key, so removing one keeps the others' inputs.
// Bump sellPriceResetNonce when an external update replaces a draft's override.
export type KeyedDraft = TransferDraft & {
	id: number;
	sellPriceResetNonce: number;
};

export const PLANNER_BUTTON_CLASS =
	"cursor-pointer rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

export function TransferDraftRow({
	draft,
	otherDrafts,
	index,
	canRemove,
	squadByElement,
	currentByElement,
	squadOptions,
	incomingOptions,
	onChangeOutgoing,
	onChangeIncoming,
	onSellPriceOverrideChange,
	onRemove,
}: {
	draft: KeyedDraft;
	otherDrafts: readonly KeyedDraft[];
	index: number;
	canRemove: boolean;
	squadByElement: ReadonlyMap<number, SquadInsightRow>;
	currentByElement: ReadonlyMap<number, CurrentPlayerContext>;
	squadOptions: readonly PlayerOption[];
	incomingOptions: readonly PlayerOption[];
	onChangeOutgoing: (element: number | null) => void;
	onChangeIncoming: (element: number | null) => void;
	onSellPriceOverrideChange: (override: number | null) => void;
	onRemove: () => void;
}) {
	const inputId = useId();
	// Keep raw sell-price text while typing so intermediate values do not jump.
	const [sellPriceInput, setSellPriceInput] = useState<string | null>(null);
	const syncKey = `${draft.outElement ?? ""}:${draft.sellPriceResetNonce}`;
	const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
	if (prevSyncKey !== syncKey) {
		setPrevSyncKey(syncKey);
		setSellPriceInput(null);
	}

	const outgoing =
		draft.outElement === null
			? undefined
			: squadByElement.get(draft.outElement);
	const position = outgoing === undefined ? null : playerPosition(outgoing);
	const outgoingOptions = squadOptions.filter(
		(option) =>
			!otherDrafts.some((other) => other.outElement === option.element),
	);
	const eligibleIncomingOptions =
		outgoing === undefined
			? []
			: incomingOptions.filter(
					(option) =>
						option.position === position &&
						!squadByElement.has(option.element) &&
						!otherDrafts.some((other) => other.inElement === option.element),
				);
	const incoming =
		draft.inElement !== null &&
		eligibleIncomingOptions.some((option) => option.element === draft.inElement)
			? currentByElement.get(draft.inElement)
			: undefined;

	const defaultSell = outgoing === undefined ? null : sellingPrice(outgoing);
	const activeOverride = normaliseSellingPriceOverride(
		draft.sellingPriceOverride,
	);
	const hasOverride = activeOverride !== null;
	const sell =
		outgoing === undefined ? null : sellingPrice(outgoing, activeOverride);
	const isEstimatedSell =
		outgoing !== undefined &&
		!hasOverride &&
		sell !== null &&
		outgoing.pick.selling_price == null;
	const sellInputId = `${inputId}-sell`;

	function handleSellPriceChange(rawValue: string) {
		setSellPriceInput(rawValue);
		const trimmed = rawValue.trim();
		if (trimmed === "") {
			return;
		}
		onSellPriceOverrideChange(Number(trimmed));
	}

	function normaliseSellPriceInput() {
		if (sellPriceInput !== null && sellPriceInput.trim() === "") {
			onSellPriceOverrideChange(null);
			setSellPriceInput(null);
			return;
		}
		setSellPriceInput(
			activeOverride !== null ? activeOverride.toFixed(1) : null,
		);
	}

	function resetSellPrice() {
		onSellPriceOverrideChange(null);
		setSellPriceInput(null);
	}

	return (
		<fieldset className="min-w-0">
			<legend className="sr-only">Transfer {index + 1}</legend>
			<div className="flex flex-wrap items-end gap-2">
				<PlayerCombobox
					id={`${inputId}-out`}
					label={`Out ${index + 1}`}
					options={outgoingOptions}
					value={draft.outElement}
					onChange={onChangeOutgoing}
				/>
				{outgoing !== undefined ? (
					<PlayerCombobox
						id={`${inputId}-in`}
						label={`In ${index + 1}`}
						options={eligibleIncomingOptions}
						value={draft.inElement}
						onChange={onChangeIncoming}
					/>
				) : null}
				{canRemove ? (
					<button
						type="button"
						aria-label={`Remove transfer ${index + 1}`}
						className={PLANNER_BUTTON_CLASS}
						onClick={onRemove}
					>
						Remove
					</button>
				) : null}
			</div>
			{outgoing !== undefined ? (
				<div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
					<p className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
						Sell {fmtPrice(sell)}
						{isEstimatedSell ? " (est.)" : ""}
						{incoming !== undefined
							? ` \u00b7 Buy ${fmtPrice(incoming.price)}`
							: ""}
					</p>
					<div className="flex items-center gap-1.5">
						<label
							htmlFor={sellInputId}
							className="font-medium text-[11px] text-zinc-600 dark:text-zinc-300"
						>
							Sell {"\u00a3"}
							<span className="sr-only">
								{" "}
								price for transfer {index + 1} ({"\u00a3"}m)
							</span>
						</label>
						<input
							id={sellInputId}
							type="number"
							inputMode="decimal"
							step="0.1"
							min={SELLING_PRICE_MIN}
							max={SELLING_PRICE_MAX}
							placeholder={defaultSell?.toFixed(1) ?? "-"}
							className="w-16 rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-xs text-zinc-900 tabular-nums placeholder:text-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500"
							value={
								sellPriceInput ??
								(activeOverride !== null
									? activeOverride.toFixed(1)
									: (defaultSell?.toFixed(1) ?? ""))
							}
							onChange={(event) => handleSellPriceChange(event.target.value)}
							onBlur={normaliseSellPriceInput}
						/>
						{hasOverride ? (
							<button
								type="button"
								aria-label={`Reset sell price for transfer ${index + 1}`}
								title={
									defaultSell !== null
										? `Reset sell price to ${fmtPrice(defaultSell)}`
										: "Clear manual sell price"
								}
								className="cursor-pointer rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 font-medium text-[11px] text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
								onClick={resetSellPrice}
							>
								Reset
							</button>
						) : null}
					</div>
				</div>
			) : null}
		</fieldset>
	);
}
