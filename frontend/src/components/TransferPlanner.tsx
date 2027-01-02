import { useEffect, useId, useMemo, useRef, useState } from "react";
import type {
	CurrentPlayerContext,
	FormPlayer,
	FplChipAvailability,
} from "../api";
import { normaliseActiveChip } from "../lib/fplChip";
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
	setTransferSellingPriceOverride,
	type TransferDraft,
} from "../lib/transferPlanner";
import type { TransferSuggestion } from "../lib/transferSuggestions";
import { MAX_GAMEWEEK } from "./FixtureStrip";
import type { PlayerOption } from "./PlayerCombobox";
import { TransferComparisonTable } from "./TransferComparisonTable";
import {
	type KeyedDraft,
	PLANNER_BUTTON_CLASS,
	TransferDraftRow,
} from "./TransferDraftRow";
import { TransferMinutesOverridesPanel } from "./TransferMinutesOverridesPanel";
import { TransferSuggestions } from "./TransferSuggestions";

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

function emptyDraft(id: number): KeyedDraft {
	return { id, outElement: null, inElement: null, sellPriceResetNonce: 0 };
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
			sellPriceResetNonce: 0,
		};
		return setTransferSellingPriceOverride(base, draft.sellingPriceOverride);
	});
}

function loadInitialPlan(storageKey: string | null | undefined): {
	drafts: KeyedDraft[];
	chip: PlannerChip;
	horizon: PlannerHorizon;
	minutesOverrides: Record<string, number>;
} {
	if (!storageKey) {
		return {
			drafts: [emptyDraft(0)],
			chip: "none",
			horizon: DEFAULT_PLANNER_HORIZON,
			minutesOverrides: {},
		};
	}
	const loaded = loadTransferPlan(storageKey);
	if (loaded === null) {
		return {
			drafts: [emptyDraft(0)],
			chip: "none",
			horizon: DEFAULT_PLANNER_HORIZON,
			minutesOverrides: {},
		};
	}
	return {
		drafts: toKeyedDrafts(loaded.drafts),
		chip: loaded.chip,
		horizon: loaded.horizon,
		minutesOverrides: loaded.minutesOverrides ?? {},
	};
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
	isLiveAvailabilityDiscounted = true,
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
	isLiveAvailabilityDiscounted?: boolean;
	onPendingTransferHandled?: () => void;
}) {
	const headingId = useId();
	const [initialPlan] = useState(() => loadInitialPlan(storageKey));
	const [drafts, setDrafts] = useState<KeyedDraft[]>(initialPlan.drafts);
	const [chip, setChip] = useState<PlannerChip>(initialPlan.chip);
	const [horizon, setHorizon] = useState<PlannerHorizon>(initialPlan.horizon);
	const [minutesOverridesRecord, setMinutesOverridesRecord] = useState<
		Record<string, number>
	>(initialPlan.minutesOverrides);
	const [planResetToken, setPlanResetToken] = useState(0);
	const [prevStorageKey, setPrevStorageKey] = useState(storageKey);

	// Reload persisted drafts when switching storageKey (e.g. changing team ID)
	// before effects run so the previous team's plan never overwrites the new key.
	if (prevStorageKey !== storageKey) {
		setPrevStorageKey(storageKey);
		const reloaded = loadInitialPlan(storageKey);
		setDrafts(reloaded.drafts);
		setChip(reloaded.chip);
		setHorizon(reloaded.horizon);
		setMinutesOverridesRecord(reloaded.minutesOverrides);
		setPlanResetToken((token) => token + 1);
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
		if (isDefaultTransferPlan(drafts, chip, horizon, minutesOverridesRecord)) {
			clearTransferPlan(storageKey);
		} else {
			saveTransferPlan(storageKey, {
				drafts,
				chip,
				horizon,
				minutesOverrides: minutesOverridesRecord,
			});
		}
	}, [storageKey, drafts, chip, horizon, minutesOverridesRecord]);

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
							sellPriceResetNonce: draft.sellPriceResetNonce + 1,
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
								sellPriceResetNonce: draft.sellPriceResetNonce + 1,
							}
						: clearDuplicateIncoming(draft),
				);
			}

			if (current.length < activeMaxTransfers) {
				const base: KeyedDraft = {
					id: nextDraftId(current),
					outElement: pendingTransfer.outElement,
					inElement: incoming,
					sellPriceResetNonce: 0,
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
							sellPriceResetNonce: draft.sellPriceResetNonce + 1,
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
	const minutesOverridesKey = Object.entries(minutesOverridesRecord)
		.map(([elementText, minutes]) => [Number(elementText), minutes] as const)
		.sort(([left], [right]) => left - right)
		.map(([element, minutes]) => `${element}:${minutes}`)
		.join(",");
	const minutesOverrides = useMemo(() => {
		const map = new Map<number, number>();
		if (minutesOverridesKey === "") {
			return map;
		}
		for (const entry of minutesOverridesKey.split(",")) {
			const [elementText, minutesText] = entry.split(":");
			map.set(Number(elementText), Number(minutesText));
		}
		return map;
	}, [minutesOverridesKey]);
	const activeMinutesOverrides =
		minutesOverrides.size > 0 ? minutesOverrides : undefined;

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
		minutesOverrides: activeMinutesOverrides,
		isLiveAvailabilityDiscounted,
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
						activeMinutesOverrides,
						isLiveAvailabilityDiscounted,
					) ?? -1,
			}))
			.sort(
				(left, right) =>
					right.projection - left.projection ||
					left.option.web_name.localeCompare(right.option.web_name),
			)
			.map(({ option }) => option);
	}, [
		activeMinutesOverrides,
		currentPlayers,
		effectiveHorizon,
		formByElement,
		isLiveAvailabilityDiscounted,
		metric,
		nextGw,
	]);

	const remainingGws =
		nextGw !== null ? Math.max(1, MAX_GAMEWEEK - nextGw + 1) : effectiveHorizon;
	const coveredGws = Math.min(effectiveHorizon, remainingGws);
	const hasActivePlan = !isDefaultTransferPlan(
		drafts,
		chip,
		horizon,
		minutesOverridesRecord,
	);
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
					sellPriceResetNonce: 0,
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
							sellPriceResetNonce: item.sellPriceResetNonce + 1,
						}
					: item,
			),
		);
	}

	function updateDraftSellPriceOverride(id: number, override: number | null) {
		setDrafts((current) =>
			current.map((draft) =>
				draft.id === id
					? setTransferSellingPriceOverride(draft, override)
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
		setMinutesOverridesRecord({});
		setPlanResetToken((token) => token + 1);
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
					{drafts.map((draft, index) => (
						<TransferDraftRow
							key={`${planResetToken}-${draft.id}`}
							draft={draft}
							otherDrafts={drafts.filter((other) => other.id !== draft.id)}
							index={index}
							canRemove={drafts.length > 1 || draft.outElement !== null}
							squadByElement={squadByElement}
							currentByElement={currentByElement}
							squadOptions={squadOptions}
							incomingOptions={incomingOptions}
							onChangeOutgoing={(element) => changeOutgoing(draft, element)}
							onChangeIncoming={(element) =>
								updateDraft(draft.id, { inElement: element })
							}
							onSellPriceOverrideChange={(override) =>
								updateDraftSellPriceOverride(draft.id, override)
							}
							onRemove={() => removeDraft(draft.id)}
						/>
					))}
					<div className="flex flex-wrap items-center gap-2">
						{drafts.length < activeMaxTransfers ? (
							<button
								type="button"
								className={PLANNER_BUTTON_CLASS}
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
							<button
								type="button"
								className={PLANNER_BUTTON_CLASS}
								onClick={clearPlan}
							>
								Clear Plan
							</button>
						) : null}
					</div>
				</div>

				<TransferComparisonTable
					roll={roll}
					planned={planned}
					metric={metric}
					chip={chip}
					effectiveHorizon={effectiveHorizon}
					coveredGws={coveredGws}
				/>
			</div>

			<TransferMinutesOverridesPanel
				squadRows={squadRows}
				drafts={drafts}
				squadByElement={squadByElement}
				currentByElement={currentByElement}
				formByElement={formByElement}
				minutesOverridesRecord={minutesOverridesRecord}
				minutesOverrides={minutesOverrides}
				isLiveAvailabilityDiscounted={isLiveAvailabilityDiscounted}
				resetToken={planResetToken}
				onMinutesOverridesChange={setMinutesOverridesRecord}
			/>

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
				minutesOverrides={minutesOverrides}
				isLiveAvailabilityDiscounted={isLiveAvailabilityDiscounted}
				onLoadSuggestion={loadSuggestion}
			/>
		</section>
	);
}
