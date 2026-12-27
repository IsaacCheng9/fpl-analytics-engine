import { fmtTransferPrices } from "../lib/format";
import { defaultSellingPrice } from "../lib/replacement";
import { SELLING_PRICE_MAX, SELLING_PRICE_MIN } from "../state";
import { fieldClass } from "../styles";
import type { ReplacementRequest } from "./SquadInspection";

export function ReplacementBanner({
	replacingPlayer,
	sellingPriceInput,
	activeMaxPrice,
	blockedClubs,
	enforceClubLimit,
	asOfGw,
	onSellingPriceChange,
	onSellingPriceBlur,
	onResetSellingPrice,
	onToggleClubLimit,
	onBackToSquad,
	onDismiss,
}: {
	replacingPlayer: ReplacementRequest;
	sellingPriceInput: string;
	activeMaxPrice: number | null;
	blockedClubs: string[];
	enforceClubLimit: boolean;
	asOfGw: number | null;
	onSellingPriceChange: (value: string) => void;
	onSellingPriceBlur: () => void;
	onResetSellingPrice: () => void;
	onToggleClubLimit: () => void;
	onBackToSquad: () => void;
	onDismiss: () => void;
}) {
	const computedMaxPrice = replacingPlayer.maxPrice;
	const { exactSellingPrice, marketPrice, purchasePrice, sellingPrice } =
		replacingPlayer;
	const defaultPrice = defaultSellingPrice(replacingPlayer);
	const isEstimated =
		exactSellingPrice === undefined &&
		marketPrice !== undefined &&
		sellingPrice === marketPrice;
	const transferPrices =
		sellingPrice === exactSellingPrice
			? fmtTransferPrices(purchasePrice, exactSellingPrice)
			: null;
	const marketSuffix =
		marketPrice !== undefined
			? ` (market \u00a3${marketPrice.toFixed(1)}m)`
			: "";
	const showResetSellingPrice =
		defaultPrice !== undefined && sellingPrice !== defaultPrice;
	const isMaxPriceOverridden =
		computedMaxPrice !== undefined
			? activeMaxPrice !== computedMaxPrice
			: activeMaxPrice !== null;

	let budgetSummary = "";
	if (computedMaxPrice !== undefined && !isMaxPriceOverridden) {
		budgetSummary = ` up to \u00a3${computedMaxPrice.toFixed(1)}m${isEstimated ? " (est.)" : ""}`;
	} else if (computedMaxPrice !== undefined && isMaxPriceOverridden) {
		const estSuffix = isEstimated ? " est." : "";
		budgetSummary =
			activeMaxPrice !== null
				? ` up to \u00a3${activeMaxPrice.toFixed(1)}m (Max Price filter override; budget \u00a3${computedMaxPrice.toFixed(1)}m${estSuffix})`
				: ` (price limit cleared; budget \u00a3${computedMaxPrice.toFixed(1)}m${estSuffix})`;
	} else if (activeMaxPrice !== null) {
		budgetSummary = ` up to \u00a3${activeMaxPrice.toFixed(1)}m`;
	}

	return (
		<div
			role="status"
			className="mb-3 space-y-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-900 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-200"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span>
					Finding replacements for{" "}
					<strong className="font-semibold">{replacingPlayer.webName}</strong>
					{budgetSummary}
				</span>
				<div className="flex items-center gap-2">
					<button
						type="button"
						className="cursor-pointer rounded-md border border-sky-300 bg-white px-2.5 py-1 font-medium text-xs text-sky-900 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-zinc-900 dark:text-sky-200 dark:hover:bg-sky-950"
						onClick={onBackToSquad}
					>
						Back to Squad
					</button>
					<button
						type="button"
						className="cursor-pointer rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
						onClick={onDismiss}
					>
						Dismiss
					</button>
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
				<div className="flex items-center gap-2">
					<label
						htmlFor="replacement-selling-price"
						className="font-medium text-sky-900 dark:text-sky-100"
					>
						Selling Price ({"\u00a3"}m)
					</label>
					<input
						id="replacement-selling-price"
						type="number"
						inputMode="decimal"
						step="0.1"
						min={SELLING_PRICE_MIN}
						max={SELLING_PRICE_MAX}
						placeholder={defaultPrice?.toFixed(1) ?? "Any"}
						className={`${fieldClass} w-20`}
						value={sellingPriceInput}
						onChange={(event) => onSellingPriceChange(event.target.value)}
						onBlur={onSellingPriceBlur}
					/>
					{showResetSellingPrice ? (
						<button
							type="button"
							title={`Reset selling price to ${exactSellingPrice === undefined ? "market price " : ""}\u00a3${defaultPrice.toFixed(1)}m`}
							className="cursor-pointer rounded-md border border-sky-300 bg-white px-2 py-1 font-medium text-xs text-sky-900 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-zinc-900 dark:text-sky-200 dark:hover:bg-sky-950"
							onClick={onResetSellingPrice}
						>
							Reset
						</button>
					) : null}
				</div>
				{defaultPrice !== undefined ? (
					<span className="text-sky-800 dark:text-sky-300">
						{isEstimated
							? `Estimated from market price (\u00a3${defaultPrice.toFixed(1)}m) + \u00a3${replacingPlayer.bank.toFixed(1)}m bank. You keep half of any price rise, rounded down to \u00a30.1m, so your actual selling price may be lower.`
							: `${transferPrices ?? `Selling \u00a3${(sellingPrice ?? defaultPrice).toFixed(1)}m`} + \u00a3${replacingPlayer.bank.toFixed(1)}m bank${marketSuffix}.`}
					</span>
				) : (
					<span className="text-sky-800 dark:text-sky-300">
						Current market price unavailable; enter a selling price to apply a
						budget ceiling (bank {"\u00a3"}
						{replacingPlayer.bank.toFixed(1)}m).
					</span>
				)}
			</div>

			{blockedClubs.length > 0 || asOfGw !== null ? (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-sky-800 dark:text-sky-300">
					{blockedClubs.length > 0 ? (
						<span className="inline-flex flex-wrap items-center gap-2">
							<span>
								3-club limit: {blockedClubs.join(", ")}{" "}
								{enforceClubLimit ? "excluded" : "included"}
							</span>
							<button
								type="button"
								className="cursor-pointer rounded border border-sky-300 bg-white px-2 py-0.5 font-medium text-xs text-sky-900 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-zinc-900 dark:text-sky-200 dark:hover:bg-sky-950"
								onClick={onToggleClubLimit}
							>
								{enforceClubLimit ? "Show anyway" : "Exclude"}
							</button>
						</span>
					) : null}
					{asOfGw !== null ? (
						<span>
							Budget and club filters use current prices and clubs; the Price
							column and metrics below are as of GW {asOfGw}.
						</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}
