import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
} from "../api";
import { fmtDelta, fmtNum, fmtPrice } from "../lib/format";
import { formatChipLabel, normaliseActiveChip } from "../lib/fplChip";
import {
	playerName,
	playerPosition,
	playerTeam,
	type SquadInsightRow,
} from "../lib/squadInsights";
import {
	clearTransferPlan,
	compareTransferScenarios,
	DEFAULT_PLANNER_HORIZON,
	horizonProjection,
	isDefaultTransferPlan,
	loadTransferPlan,
	maxTransfersForChip,
	normaliseSellingPriceOverride,
	PLANNER_HORIZONS,
	type PlannerChip,
	type PlannerHorizon,
	resolveTransfers,
	saveTransferPlan,
	sellingPrice,
	setTransferSellingPriceOverride,
	type TransferDraft,
	type TransferScenario,
} from "../lib/transferPlanner";
import type { TransferSuggestion } from "../lib/transferSuggestions";
import { SELLING_PRICE_MAX, SELLING_PRICE_MIN } from "../state";
import { MAX_GAMEWEEK } from "./FixtureStrip";
import { PlayerCombobox, type PlayerOption } from "./PlayerCombobox";
import { TransferSuggestions } from "./TransferSuggestions";

// Give each draft a stable key, so removing one keeps the others' inputs.
// Keep raw sell-price text while typing so intermediate values do not jump.
type KeyedDraft = TransferDraft & {
	id: number;
	sellPriceInput: string | null;
};

export type PendingTransferRequest = {
	outElement: number;
	inElement: number | null;
	sellingPriceOverride?: number | null;
	nonce: number;
};

const CHIP_OPTIONS: readonly { code: PlannerChip; label: string }[] = [
	{ code: "none", label: "No Chip" },
	{ code: "wildcard", label: "Wildcard" },
	{ code: "freehit", label: "Free Hit" },
	{ code: "bboost", label: "Bench Boost" },
	{ code: "3xc", label: "Triple Captain" },
];

const buttonClass =
	"cursor-pointer rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

function emptyDraft(id: number): KeyedDraft {
	return { id, outElement: null, inElement: null, sellPriceInput: null };
}

function nextDraftId(drafts: readonly KeyedDraft[]): number {
	return drafts.reduce((max, draft) => Math.max(max, draft.id), -1) + 1;
}

function toKeyedDrafts(drafts: readonly TransferDraft[]): KeyedDraft[] {
	if (drafts.length === 0) {
		return [emptyDraft(0)];
	}
	return drafts.map((draft, index) => {
		const base: KeyedDraft = {
			id: index,
			outElement: draft.outElement,
			inElement: draft.inElement,
			sellPriceInput: null,
		};
		return setTransferSellingPriceOverride(base, draft.sellingPriceOverride);
	});
}

function loadInitialPlan(storageKey: string | null | undefined): {
	drafts: KeyedDraft[];
	chip: PlannerChip;
	horizon: PlannerHorizon;
} {
	if (!storageKey) {
		return {
			drafts: [emptyDraft(0)],
			chip: "none",
			horizon: DEFAULT_PLANNER_HORIZON,
		};
	}
	const loaded = loadTransferPlan(storageKey);
	if (loaded === null) {
		return {
			drafts: [emptyDraft(0)],
			chip: "none",
			horizon: DEFAULT_PLANNER_HORIZON,
		};
	}
	return {
		drafts: toKeyedDrafts(loaded.drafts),
		chip: loaded.chip,
		horizon: loaded.horizon,
	};
}

function scenarioLabel({
	transferCount,
	hitCost,
	chip,
}: TransferScenario): string {
	if (chip === "none") {
		return hitCost > 0
			? `${transferCount} Transfers (-${hitCost})`
			: `${transferCount} FT`;
	}
	const chipName = formatChipLabel(chip) ?? chip;
	if (transferCount === 0) {
		return chipName;
	}
	if (chip === "wildcard" || chip === "freehit") {
		return `${chipName} (${transferCount})`;
	}
	return hitCost > 0
		? `${chipName} (${transferCount}, -${hitCost})`
		: `${chipName} (${transferCount} FT)`;
}

function formatCaptainCell(
	scenario: TransferScenario,
	digits: number,
	effectiveHorizon: PlannerHorizon,
): string {
	if (scenario.remainingCaptain != null) {
		const gw1Part =
			scenario.captain === null
				? "-"
				: `${scenario.captain.webName} (${fmtNum(scenario.captain.projection, digits)}${scenario.chip === "3xc" ? " x3" : ""})`;
		const remPart = `${scenario.remainingCaptain.webName} (${fmtNum(scenario.remainingCaptain.projection, digits)})`;
		return `${gw1Part} / ${remPart}`;
	}
	if (scenario.captain === null) {
		return "-";
	}
	const projection = fmtNum(scenario.captain.projection, digits);
	const multiplierSuffix =
		scenario.chip === "3xc" && effectiveHorizon === 1 ? " x3" : "";
	return `${scenario.captain.webName} (${projection}${multiplierSuffix})`;
}

type ChipButtonState = {
	status: "available" | "used" | "deferred";
	badge: string | null;
	title: string | undefined;
};

function chipButtonState(
	code: PlannerChip,
	label: string,
	chipsRemaining: readonly FplChipAvailability[] | null | undefined,
	nextGw: number | null,
): ChipButtonState {
	if (code === "none" || chipsRemaining == null) {
		return { status: "available", badge: null, title: undefined };
	}
	const availability = chipsRemaining.find(
		(entry) => normaliseActiveChip(entry.name) === code,
	);
	if (!availability) {
		return {
			status: "used",
			badge: "Used",
			title: `${label} has already been used for this half of the season. Click to simulate anyway.`,
		};
	}
	if (
		availability.available_from_gw != null &&
		nextGw !== null &&
		nextGw < availability.available_from_gw
	) {
		return {
			status: "deferred",
			badge: `GW${availability.available_from_gw}`,
			title: `${label} is unavailable until GW${availability.available_from_gw}. Click to simulate anyway.`,
		};
	}
	return { status: "available", badge: null, title: undefined };
}

function chipButtonClass(
	isActive: boolean,
	status: ChipButtonState["status"],
): string {
	if (isActive) {
		return "cursor-pointer rounded-full border border-sky-600 bg-sky-600 px-2.5 py-0.5 font-medium text-white text-xs focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-500 dark:bg-sky-500 dark:text-zinc-950";
	}
	if (status !== "available") {
		return "cursor-pointer rounded-full border border-dashed border-zinc-300 bg-zinc-100 px-2.5 py-0.5 font-medium text-xs text-zinc-500 hover:bg-zinc-200/70 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800";
	}
	return "cursor-pointer rounded-full border border-zinc-300 bg-white px-2.5 py-0.5 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";
}

export function TransferPlanner({
	squadRows,
	currentPlayers,
	formPlayers,
	bank,
	freeTransfers,
	nextGw,
	chipsRemaining = null,
	storageKey = null,
	pendingTransfer = null,
	onPendingTransferHandled,
}: {
	squadRows: SquadInsightRow[];
	currentPlayers: CurrentPlayerContext[];
	formPlayers: FormPlayer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
	chipsRemaining?: readonly FplChipAvailability[] | null;
	storageKey?: string | null;
	pendingTransfer?: PendingTransferRequest | null;
	onPendingTransferHandled?: () => void;
}) {
	const headingId = useId();
	const inputId = useId();
	const [initialPlan] = useState(() => loadInitialPlan(storageKey));
	const [drafts, setDrafts] = useState<KeyedDraft[]>(initialPlan.drafts);
	const [chip, setChip] = useState<PlannerChip>(initialPlan.chip);
	const [horizon, setHorizon] = useState<PlannerHorizon>(initialPlan.horizon);
	const [prevStorageKey, setPrevStorageKey] = useState(storageKey);

	// Reload persisted drafts when switching storageKey (e.g. changing team ID)
	// before effects run so the previous team's plan never overwrites the new key.
	if (prevStorageKey !== storageKey) {
		setPrevStorageKey(storageKey);
		const reloaded = loadInitialPlan(storageKey);
		setDrafts(reloaded.drafts);
		setChip(reloaded.chip);
		setHorizon(reloaded.horizon);
	}

	const hasMountedRef = useRef(false);
	const syncedKeyRef = useRef<string | null | undefined>(storageKey);
	useEffect(() => {
		if (!hasMountedRef.current) {
			hasMountedRef.current = true;
			syncedKeyRef.current = storageKey;
			return;
		}
		if (syncedKeyRef.current !== storageKey) {
			syncedKeyRef.current = storageKey;
			return;
		}
		if (!storageKey) {
			return;
		}
		if (isDefaultTransferPlan(drafts, chip, horizon)) {
			clearTransferPlan(storageKey);
		} else {
			saveTransferPlan(storageKey, { drafts, chip, horizon });
		}
	}, [storageKey, drafts, chip, horizon]);

	const activeMaxTransfers = maxTransfersForChip(chip);
	const lastHandledNonceRef = useRef<number | null>(null);
	useEffect(() => {
		if (
			pendingTransfer === null ||
			lastHandledNonceRef.current === pendingTransfer.nonce
		) {
			return;
		}
		lastHandledNonceRef.current = pendingTransfer.nonce;
		setDrafts((current) => {
			const incoming = pendingTransfer.inElement;
			const clearDuplicateIncoming = (draft: KeyedDraft): KeyedDraft =>
				incoming !== null && draft.inElement === incoming
					? { ...draft, inElement: null }
					: draft;

			const existingIndex = current.findIndex(
				(draft) => draft.outElement === pendingTransfer.outElement,
			);
			if (existingIndex !== -1) {
				return current.map((draft, index) => {
					if (index !== existingIndex) {
						return clearDuplicateIncoming(draft);
					}
					const nextInElement = incoming !== null ? incoming : draft.inElement;
					const base = { ...draft, inElement: nextInElement };
					if (pendingTransfer.sellingPriceOverride !== undefined) {
						return {
							...setTransferSellingPriceOverride(
								base,
								pendingTransfer.sellingPriceOverride,
							),
							sellPriceInput: null,
						};
					}
					return base;
				});
			}

			const emptyIndex = current.findIndex(
				(draft) => draft.outElement === null && draft.inElement === null,
			);
			if (emptyIndex !== -1) {
				return current.map((draft, index) =>
					index === emptyIndex
						? {
								...setTransferSellingPriceOverride(
									{
										...draft,
										outElement: pendingTransfer.outElement,
										inElement: incoming,
									},
									pendingTransfer.sellingPriceOverride,
								),
								sellPriceInput: null,
							}
						: clearDuplicateIncoming(draft),
				);
			}

			if (current.length < activeMaxTransfers) {
				const base: KeyedDraft = {
					id: nextDraftId(current),
					outElement: pendingTransfer.outElement,
					inElement: incoming,
					sellPriceInput: null,
				};
				return [
					...current.map(clearDuplicateIncoming),
					setTransferSellingPriceOverride(
						base,
						pendingTransfer.sellingPriceOverride,
					),
				];
			}

			const lastIndex = current.length - 1;
			return current.map((draft, index) =>
				index === lastIndex
					? {
							...setTransferSellingPriceOverride(
								{
									...draft,
									outElement: pendingTransfer.outElement,
									inElement: incoming,
								},
								pendingTransfer.sellingPriceOverride,
							),
							sellPriceInput: null,
						}
					: clearDuplicateIncoming(draft),
			);
		});
		onPendingTransferHandled?.();
	}, [pendingTransfer, activeMaxTransfers, onPendingTransferHandled]);

	const formByElement = useMemo(
		() => new Map(formPlayers.map((player) => [player.element, player])),
		[formPlayers],
	);
	const currentByElement = useMemo(
		() => new Map(currentPlayers.map((player) => [player.element, player])),
		[currentPlayers],
	);
	const squadByElement = new Map(
		squadRows.map((row) => [row.pick.element, row]),
	);
	const squadOptions: PlayerOption[] = squadRows.map((row) => ({
		element: row.pick.element,
		web_name: playerName(row),
		position: playerPosition(row),
		team_name: playerTeam(row),
	}));
	const { metric, effectiveHorizon, roll, planned } = compareTransferScenarios({
		squadRows,
		transfers: resolveTransfers(
			drafts,
			squadRows,
			currentByElement,
			formByElement,
		),
		bank,
		freeTransfers,
		nextGw,
		chip,
		chipsRemaining,
		horizon,
	});
	// List every player by active horizon projection, so the best replacements come first.
	const incomingOptions = useMemo(() => {
		return currentPlayers
			.map((current) => ({
				option: {
					element: current.element,
					web_name: current.web_name ?? `#${current.element}`,
					position: current.position,
					team_name: current.team_name,
				},
				projection:
					horizonProjection(
						{ current, form: formByElement.get(current.element) },
						nextGw,
						metric,
						effectiveHorizon,
					) ?? -1,
			}))
			.sort(
				(left, right) =>
					right.projection - left.projection ||
					left.option.web_name.localeCompare(right.option.web_name),
			)
			.map(({ option }) => option);
	}, [currentPlayers, effectiveHorizon, formByElement, metric, nextGw]);

	const digits = metric === "points" ? 1 : 2;
	const unit = metric === "points" ? "xPts" : "xGI";
	const remainingGws =
		nextGw !== null ? Math.max(1, MAX_GAMEWEEK - nextGw + 1) : effectiveHorizon;
	const coveredGws = Math.min(effectiveHorizon, remainingGws);
	const horizonSuffix = coveredGws > 1 ? ` (${coveredGws} GW)` : "";
	const totalRowLabel =
		chip === "bboost"
			? `Projected ${unit}${horizonSuffix}`
			: `Best XI ${unit}${horizonSuffix}`;
	const comparison: Array<[string, (scenario: TransferScenario) => string]> = [
		[totalRowLabel, (scenario) => fmtNum(scenario.projectedTotal, digits)],
		[
			"Optimal Captain",
			(scenario) => formatCaptainCell(scenario, digits, effectiveHorizon),
		],
		[
			`Gross ${unit} Change`,
			(scenario) => fmtDelta(scenario.grossDelta, digits),
		],
		[
			"Hit Cost",
			(scenario) => (scenario.hitCost > 0 ? `-${scenario.hitCost} pts` : "0"),
		],
		[`Net ${unit} Change`, (scenario) => fmtDelta(scenario.netDelta, digits)],
		[
			"Bank",
			(scenario) =>
				scenario.bank === null
					? "-"
					: `${fmtPrice(scenario.bank)}${scenario.estimatedBudget ? " (est.)" : ""}`,
		],
		[
			"Free Transfers Next GW",
			(scenario) => scenario.nextFreeTransfers?.toString() ?? "-",
		],
	];

	const hasActivePlan = !isDefaultTransferPlan(drafts, chip, horizon);
	const displayedNotes = planned === null ? roll.notes : planned.notes;
	const activeOverridesByElement = new Map<number, number>();
	for (const draft of drafts) {
		const override = normaliseSellingPriceOverride(draft.sellingPriceOverride);
		if (draft.outElement !== null && override !== null) {
			activeOverridesByElement.set(draft.outElement, override);
		}
	}
	const sellingPriceOverridesKey = Array.from(activeOverridesByElement)
		.sort(([left], [right]) => left - right)
		.map(([element, override]) => `${element}:${override}`)
		.join(",");
	const sellingPriceOverrides = useMemo(() => {
		const map = new Map<number, number>();
		if (sellingPriceOverridesKey === "") {
			return map;
		}
		for (const entry of sellingPriceOverridesKey.split(",")) {
			const [elementText, overrideText] = entry.split(":");
			map.set(Number(elementText), Number(overrideText));
		}
		return map;
	}, [sellingPriceOverridesKey]);

	function loadSuggestion(suggestion: TransferSuggestion) {
		setDrafts((current) => {
			const existingOverrides = new Map<number, number>();
			for (const draft of current) {
				const override = normaliseSellingPriceOverride(
					draft.sellingPriceOverride,
				);
				if (draft.outElement !== null && override !== null) {
					existingOverrides.set(draft.outElement, override);
				}
			}
			const startId = nextDraftId(current);
			return suggestion.drafts.map((draft, index) => {
				const override =
					normaliseSellingPriceOverride(draft.sellingPriceOverride) ??
					(draft.outElement !== null
						? (existingOverrides.get(draft.outElement) ?? null)
						: null);
				const base: KeyedDraft = {
					id: startId + index,
					outElement: draft.outElement,
					inElement: draft.inElement,
					sellPriceInput: null,
				};
				return setTransferSellingPriceOverride(base, override);
			});
		});
	}

	function updateDraft(id: number, changes: Partial<TransferDraft>) {
		setDrafts((current) =>
			current.map((draft) =>
				draft.id === id ? { ...draft, ...changes } : draft,
			),
		);
	}

	function changeOutgoing(draft: KeyedDraft, outElement: number | null) {
		if (draft.outElement === outElement) {
			return;
		}
		const outgoing =
			outElement === null ? undefined : squadByElement.get(outElement);
		const incoming =
			draft.inElement === null
				? undefined
				: currentByElement.get(draft.inElement);
		const keepsIncoming =
			outgoing !== undefined && incoming?.position === playerPosition(outgoing);
		setDrafts((current) =>
			current.map((item) =>
				item.id === draft.id
					? {
							...setTransferSellingPriceOverride(item, null),
							outElement,
							inElement: keepsIncoming ? item.inElement : null,
							sellPriceInput: null,
						}
					: item,
			),
		);
	}

	function handleSellPriceChange(id: number, rawValue: string) {
		const trimmed = rawValue.trim();
		setDrafts((current) =>
			current.map((draft) => {
				if (draft.id !== id) {
					return draft;
				}
				if (trimmed === "") {
					return { ...draft, sellPriceInput: rawValue };
				}
				return {
					...setTransferSellingPriceOverride(draft, Number(trimmed)),
					sellPriceInput: rawValue,
				};
			}),
		);
	}

	function normaliseSellPriceInput(id: number) {
		setDrafts((current) =>
			current.map((draft) => {
				if (draft.id !== id) {
					return draft;
				}
				if (
					draft.sellPriceInput !== null &&
					draft.sellPriceInput.trim() === ""
				) {
					return {
						...setTransferSellingPriceOverride(draft, null),
						sellPriceInput: null,
					};
				}
				return {
					...draft,
					sellPriceInput:
						draft.sellingPriceOverride != null
							? draft.sellingPriceOverride.toFixed(1)
							: null,
				};
			}),
		);
	}

	function resetSellPrice(id: number) {
		setDrafts((current) =>
			current.map((draft) =>
				draft.id === id
					? {
							...setTransferSellingPriceOverride(draft, null),
							sellPriceInput: null,
						}
					: draft,
			),
		);
	}

	function removeDraft(id: number) {
		setDrafts((current) => {
			const remaining = current.filter((draft) => draft.id !== id);
			return remaining.length > 0 ? remaining : [emptyDraft(id + 1)];
		});
	}

	function clearPlan() {
		setDrafts((current) => [emptyDraft(nextDraftId(current))]);
		setChip("none");
		setHorizon(DEFAULT_PLANNER_HORIZON);
	}

	const headerSubtitle =
		coveredGws > 1
			? `Next ${coveredGws} GWs Best XI + Captain`
			: chip === "bboost"
				? "Next-GW All 15 + Captain (Bench Boost)"
				: "Next-GW Best XI + Captain";

	return (
		<section
			aria-labelledby={headingId}
			className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-950/60"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h3
					id={headingId}
					className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200"
				>
					Transfer Planner
				</h3>
				<span className="text-[11px] text-zinc-500 dark:text-zinc-400">
					{headerSubtitle}
				</span>
			</div>

			<div className="mt-2 flex flex-wrap items-center justify-between gap-2">
				<fieldset className="flex flex-wrap items-center gap-1.5">
					<legend className="sr-only">Chip Simulation</legend>
					{CHIP_OPTIONS.map(({ code, label }) => {
						const isActive = chip === code;
						const state = chipButtonState(code, label, chipsRemaining, nextGw);
						return (
							<button
								key={code}
								type="button"
								aria-pressed={isActive}
								title={state.title}
								className={chipButtonClass(isActive, state.status)}
								onClick={() => setChip(code)}
							>
								{label}
								{state.badge ? (
									<>
										{" "}
										<span className="text-[10px] opacity-80">
											({state.badge})
										</span>
									</>
								) : null}
							</button>
						);
					})}
				</fieldset>

				<fieldset className="flex items-center gap-1">
					<legend className="sr-only">Horizon</legend>
					<span
						aria-hidden="true"
						className="mr-0.5 font-medium text-[11px] text-zinc-500 dark:text-zinc-400"
					>
						Horizon
					</span>
					{PLANNER_HORIZONS.map((value) => {
						const isActive = horizon === value;
						return (
							<button
								key={value}
								type="button"
								aria-pressed={isActive}
								className={chipButtonClass(isActive, "available")}
								onClick={() => setHorizon(value)}
							>
								{value} GW
							</button>
						);
					})}
				</fieldset>
			</div>

			<div className="mt-2.5 grid gap-4 lg:grid-cols-2">
				<div className="space-y-3">
					{drafts.map((draft, index) => {
						const others = drafts.filter((other) => other.id !== draft.id);
						const outgoing =
							draft.outElement === null
								? undefined
								: squadByElement.get(draft.outElement);
						const position =
							outgoing === undefined ? null : playerPosition(outgoing);
						const eligibleIncomingOptions =
							outgoing === undefined
								? []
								: incomingOptions.filter(
										(option) =>
											option.position === position &&
											!squadByElement.has(option.element) &&
											!others.some(
												(other) => other.inElement === option.element,
											),
									);
						const incoming =
							draft.inElement !== null &&
							eligibleIncomingOptions.some(
								(option) => option.element === draft.inElement,
							)
								? currentByElement.get(draft.inElement)
								: undefined;
						const defaultSell =
							outgoing === undefined ? null : sellingPrice(outgoing);
						const activeOverride = normaliseSellingPriceOverride(
							draft.sellingPriceOverride,
						);
						const hasOverride = activeOverride !== null;
						const sell =
							outgoing === undefined
								? null
								: sellingPrice(outgoing, activeOverride);
						const isEstimatedSell =
							outgoing !== undefined &&
							!hasOverride &&
							sell !== null &&
							outgoing.pick.selling_price == null;
						const sellInputId = `${inputId}-sell-${draft.id}`;
						return (
							<fieldset key={draft.id} className="min-w-0">
								<legend className="sr-only">Transfer {index + 1}</legend>
								<div className="flex flex-wrap items-end gap-2">
									<PlayerCombobox
										id={`${inputId}-out-${draft.id}`}
										label={`Out ${index + 1}`}
										options={squadOptions.filter(
											(option) =>
												!others.some(
													(other) => other.outElement === option.element,
												),
										)}
										value={draft.outElement}
										onChange={(element) => changeOutgoing(draft, element)}
									/>
									{outgoing !== undefined ? (
										<PlayerCombobox
											id={`${inputId}-in-${draft.id}`}
											label={`In ${index + 1}`}
											options={eligibleIncomingOptions}
											value={draft.inElement}
											onChange={(element) =>
												updateDraft(draft.id, { inElement: element })
											}
										/>
									) : null}
									{drafts.length > 1 || draft.outElement !== null ? (
										<button
											type="button"
											aria-label={`Remove transfer ${index + 1}`}
											className={buttonClass}
											onClick={() => removeDraft(draft.id)}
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
													draft.sellPriceInput ??
													(activeOverride !== null
														? activeOverride.toFixed(1)
														: (defaultSell?.toFixed(1) ?? ""))
												}
												onChange={(event) =>
													handleSellPriceChange(draft.id, event.target.value)
												}
												onBlur={() => normaliseSellPriceInput(draft.id)}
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
													onClick={() => resetSellPrice(draft.id)}
												>
													Reset
												</button>
											) : null}
										</div>
									</div>
								) : null}
							</fieldset>
						);
					})}
					<div className="flex flex-wrap items-center gap-2">
						{drafts.length < activeMaxTransfers ? (
							<button
								type="button"
								className={buttonClass}
								onClick={() =>
									setDrafts((current) => [
										...current,
										emptyDraft(nextDraftId(current)),
									])
								}
							>
								Add Transfer
							</button>
						) : null}
						{hasActivePlan ? (
							<button type="button" className={buttonClass} onClick={clearPlan}>
								Clear Plan
							</button>
						) : null}
					</div>
				</div>

				<div>
					<table
						aria-label="Transfer Scenario Comparison"
						className="w-full text-xs tabular-nums"
					>
						<thead className="text-zinc-500 dark:text-zinc-400">
							<tr>
								<th scope="col" className="py-1 text-left font-medium">
									Scenario
								</th>
								<th scope="col" className="py-1 text-right font-medium">
									Roll
								</th>
								<th scope="col" className="py-1 text-right font-medium">
									{planned === null ? "Planned" : scenarioLabel(planned)}
								</th>
							</tr>
						</thead>
						<tbody className="text-zinc-900 dark:text-zinc-100">
							{comparison.map(([label, format]) => (
								<tr
									key={label}
									className="border-zinc-200 border-t dark:border-zinc-800"
								>
									<th
										scope="row"
										className="py-1 text-left font-normal text-zinc-600 dark:text-zinc-300"
									>
										{label}
									</th>
									<td className="py-1 text-right">{format(roll)}</td>
									<td className="py-1 text-right font-semibold">
										{planned === null ? "-" : format(planned)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
					{planned === null ? (
						<p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
							Pick a player to sell and a replacement, or select a chip, to
							compare with rolling.
						</p>
					) : null}
					{planned?.warnings.map((warning) => (
						<p
							key={warning}
							className="mt-2 font-medium text-red-700 text-xs dark:text-red-400"
						>
							{warning}
						</p>
					))}
					{displayedNotes.map((note) => (
						<p
							key={note}
							className="mt-2 text-xs text-zinc-500 dark:text-zinc-400"
						>
							{note}
						</p>
					))}
				</div>
			</div>

			<TransferSuggestions
				squadRows={squadRows}
				currentPlayers={currentPlayers}
				formPlayers={formPlayers}
				bank={bank}
				freeTransfers={freeTransfers}
				nextGw={nextGw}
				chip={chip}
				chipsRemaining={chipsRemaining}
				horizon={horizon}
				sellingPriceOverrides={sellingPriceOverrides}
				onLoadSuggestion={loadSuggestion}
			/>
		</section>
	);
}
