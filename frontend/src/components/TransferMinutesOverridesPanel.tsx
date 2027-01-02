import { ChevronDown, ChevronUp } from "lucide-react";
import { type Dispatch, type SetStateAction, useId, useState } from "react";
import type { CurrentPlayerContext, FormPlayer } from "../api";
import {
	type ProjectionRow,
	playerName,
	playerPosition,
	type SquadInsightRow,
} from "../lib/squadInsights";
import {
	getBaselineMinutesInfo,
	MAX_MINUTES_OVERRIDES,
	MINUTES_OVERRIDE_MAX,
	MINUTES_OVERRIDE_MIN,
	normaliseMinutesOverride,
	type TransferDraft,
} from "../lib/transferPlanner";

const MINUTES_PRESETS = [0, 60, 90] as const;

const smallButtonClass =
	"cursor-pointer rounded-md border border-zinc-300 bg-white px-2 py-1 font-medium text-[11px] text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

const toggleButtonClass =
	"inline-flex cursor-pointer items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 py-1 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

function formatBaselineMinutes(
	row: ProjectionRow | undefined,
	isLiveAvailabilityDiscounted = true,
): string {
	if (row === undefined) {
		return "-";
	}
	const info = getBaselineMinutesInfo(row, isLiveAvailabilityDiscounted);
	if (info.effectiveMinutes === null) {
		return "-";
	}
	const rounded = Math.round(info.effectiveMinutes);
	return info.isDoubtfulAdjusted ? `${rounded}m eff.` : `${rounded}m`;
}

export function TransferMinutesOverridesPanel({
	squadRows,
	drafts,
	squadByElement,
	currentByElement,
	formByElement,
	minutesOverridesRecord,
	minutesOverrides,
	isLiveAvailabilityDiscounted,
	resetToken,
	onMinutesOverridesChange,
}: {
	squadRows: readonly SquadInsightRow[];
	drafts: readonly TransferDraft[];
	squadByElement: ReadonlyMap<number, SquadInsightRow>;
	currentByElement: ReadonlyMap<number, CurrentPlayerContext>;
	formByElement: ReadonlyMap<number, FormPlayer>;
	minutesOverridesRecord: Record<string, number>;
	minutesOverrides: ReadonlyMap<number, number>;
	isLiveAvailabilityDiscounted: boolean;
	resetToken: number;
	onMinutesOverridesChange: Dispatch<SetStateAction<Record<string, number>>>;
}) {
	const inputId = useId();
	const overridesPanelId = useId();
	const [isOverridesOpen, setIsOverridesOpen] = useState(false);
	const [overrideDraftElement, setOverrideDraftElement] = useState<
		number | null
	>(null);
	const [overrideDraftInput, setOverrideDraftInput] = useState("90");
	const [overrideRowInputs, setOverrideRowInputs] = useState<
		Record<string, string>
	>({});
	const [prevResetToken, setPrevResetToken] = useState(resetToken);

	if (prevResetToken !== resetToken) {
		setPrevResetToken(resetToken);
		setOverrideDraftElement(null);
		setOverrideDraftInput("90");
		setOverrideRowInputs({});
	}

	const draftIncomingRows: {
		element: number;
		name: string;
		position: string | null;
		projectionRow: ProjectionRow;
	}[] = [];
	const seenDraftIncoming = new Set<number>();
	for (const draft of drafts) {
		if (
			draft.inElement === null ||
			squadByElement.has(draft.inElement) ||
			seenDraftIncoming.has(draft.inElement)
		) {
			continue;
		}
		const current = currentByElement.get(draft.inElement);
		if (current === undefined) {
			continue;
		}
		seenDraftIncoming.add(draft.inElement);
		draftIncomingRows.push({
			element: current.element,
			name: current.web_name ?? `#${current.element}`,
			position: current.position,
			projectionRow: { current, form: formByElement.get(current.element) },
		});
	}

	function lookupProjectionRow(element: number): ProjectionRow | undefined {
		const squadRow = squadByElement.get(element);
		if (squadRow !== undefined) {
			return squadRow;
		}
		const current = currentByElement.get(element);
		const form = formByElement.get(element);
		if (current !== undefined || form !== undefined) {
			return { current, form };
		}
		return undefined;
	}

	function lookupPlayerMeta(element: number): {
		name: string;
		position: string | null;
	} {
		const squadRow = squadByElement.get(element);
		if (squadRow !== undefined) {
			return {
				name: playerName(squadRow),
				position: playerPosition(squadRow),
			};
		}
		const current = currentByElement.get(element);
		if (current !== undefined) {
			return {
				name: current.web_name ?? `#${element}`,
				position: current.position,
			};
		}
		const form = formByElement.get(element);
		if (form !== undefined) {
			return {
				name: form.web_name,
				position: form.position,
			};
		}
		return { name: `#${element}`, position: null };
	}

	function setPlayerMinutesOverride(element: number, minutes: number) {
		const normalised = normaliseMinutesOverride(minutes);
		if (normalised === null) {
			return;
		}
		const key = String(element);
		onMinutesOverridesChange((current) => {
			if (
				!(key in current) &&
				Object.keys(current).length >= MAX_MINUTES_OVERRIDES
			) {
				return current;
			}
			return { ...current, [key]: normalised };
		});
		setOverrideRowInputs((current) => {
			if (!(key in current)) {
				return current;
			}
			const { [key]: _, ...rest } = current;
			return rest;
		});
	}

	function removePlayerMinutesOverride(element: number) {
		const key = String(element);
		onMinutesOverridesChange((current) => {
			if (!(key in current)) {
				return current;
			}
			const { [key]: _, ...rest } = current;
			return rest;
		});
		setOverrideRowInputs((current) => {
			if (!(key in current)) {
				return current;
			}
			const { [key]: _, ...rest } = current;
			return rest;
		});
	}

	const selectedOverrideElement =
		overrideDraftElement !== null &&
		(squadByElement.has(overrideDraftElement) ||
			seenDraftIncoming.has(overrideDraftElement))
			? overrideDraftElement
			: null;

	function handleOverridePlayerSelect(rawValue: string) {
		if (rawValue === "") {
			setOverrideDraftElement(null);
			return;
		}
		const element = Number(rawValue);
		if (!Number.isInteger(element) || element <= 0) {
			return;
		}
		setOverrideDraftElement(element);
		const existing = minutesOverridesRecord[String(element)];
		if (existing !== undefined) {
			setOverrideDraftInput(String(existing));
			return;
		}
		const row = lookupProjectionRow(element);
		const baseline = row
			? getBaselineMinutesInfo(row, isLiveAvailabilityDiscounted)
			: null;
		setOverrideDraftInput(
			baseline?.effectiveMinutes !== null &&
				baseline?.effectiveMinutes !== undefined
				? String(Math.round(baseline.effectiveMinutes))
				: "90",
		);
	}

	function applyDraftOverride() {
		if (selectedOverrideElement === null) {
			return;
		}
		const trimmed = overrideDraftInput.trim();
		if (trimmed === "") {
			return;
		}
		const parsed = normaliseMinutesOverride(Number(trimmed));
		if (parsed === null) {
			return;
		}
		setPlayerMinutesOverride(selectedOverrideElement, parsed);
		setOverrideDraftInput(String(parsed));
	}

	function handlePresetClick(preset: number) {
		setOverrideDraftInput(String(preset));
		if (selectedOverrideElement !== null) {
			setPlayerMinutesOverride(selectedOverrideElement, preset);
		}
	}

	function handleRowOverrideChange(element: number, rawValue: string) {
		const key = String(element);
		setOverrideRowInputs((current) => ({ ...current, [key]: rawValue }));
		const trimmed = rawValue.trim();
		if (trimmed === "") {
			return;
		}
		const normalised = normaliseMinutesOverride(Number(trimmed));
		if (normalised !== null) {
			onMinutesOverridesChange((current) => ({
				...current,
				[key]: normalised,
			}));
		}
	}

	function normaliseRowOverrideInput(element: number) {
		const key = String(element);
		setOverrideRowInputs((current) => {
			const { [key]: _, ...rest } = current;
			return rest;
		});
	}

	const activeOverrideEntries = Array.from(minutesOverrides.entries());
	const overrideCount = activeOverrideEntries.length;
	const isOverrideCapReached =
		overrideCount >= MAX_MINUTES_OVERRIDES &&
		(selectedOverrideElement === null ||
			!minutesOverrides.has(selectedOverrideElement));
	const canApplyDraftOverride =
		selectedOverrideElement !== null &&
		!isOverrideCapReached &&
		overrideDraftInput.trim() !== "" &&
		normaliseMinutesOverride(Number(overrideDraftInput.trim())) !== null;

	return (
		<div className="mt-3 border-zinc-200 border-t pt-2.5 dark:border-zinc-800">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4 className="font-semibold text-xs text-zinc-700 uppercase tracking-wide dark:text-zinc-200">
					xMins Overrides{overrideCount > 0 ? ` (${overrideCount})` : ""}
				</h4>
				<button
					type="button"
					aria-expanded={isOverridesOpen}
					aria-controls={overridesPanelId}
					className={toggleButtonClass}
					onClick={() => setIsOverridesOpen((open) => !open)}
				>
					{isOverridesOpen
						? "Hide xMins Overrides"
						: overrideCount > 0
							? `xMins Overrides (${overrideCount})`
							: "xMins Overrides"}
					{isOverridesOpen ? (
						<ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
					) : (
						<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
					)}
				</button>
			</div>

			{isOverridesOpen ? (
				<div id={overridesPanelId} className="mt-2.5 space-y-2.5">
					<p className="text-[11px] text-zinc-500 dark:text-zinc-400">
						Overrides scale xPts (and xGI) in Roll, Planned, and Suggested
						Transfers. Blanking or ruled-out players with 0.0 xPts remain 0.0.
					</p>

					<div className="flex flex-wrap items-end gap-2">
						<div className="flex min-w-48 flex-1 flex-col gap-1">
							<label
								htmlFor={`${inputId}-xmins-player`}
								className="font-medium text-[11px] text-zinc-600 dark:text-zinc-300"
							>
								Player
							</label>
							<select
								id={`${inputId}-xmins-player`}
								aria-label="Player for xMins override"
								className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
								value={
									selectedOverrideElement !== null
										? String(selectedOverrideElement)
										: ""
								}
								onChange={(event) =>
									handleOverridePlayerSelect(event.target.value)
								}
							>
								<option value="">Select squad or draft player...</option>
								<optgroup label="Current Squad">
									{squadRows.map((row) => (
										<option key={row.pick.element} value={row.pick.element}>
											{playerName(row)} ({playerPosition(row) ?? "-"},{" "}
											{formatBaselineMinutes(row, isLiveAvailabilityDiscounted)}
											)
										</option>
									))}
								</optgroup>
								{draftIncomingRows.length > 0 ? (
									<optgroup label="Draft Incoming">
										{draftIncomingRows.map((item) => (
											<option key={item.element} value={item.element}>
												{item.name} ({item.position ?? "-"},{" "}
												{formatBaselineMinutes(
													item.projectionRow,
													isLiveAvailabilityDiscounted,
												)}
												)
											</option>
										))}
									</optgroup>
								) : null}
							</select>
						</div>

						<div className="flex flex-col gap-1">
							<label
								htmlFor={`${inputId}-xmins-value`}
								className="font-medium text-[11px] text-zinc-600 dark:text-zinc-300"
							>
								xMins
							</label>
							<input
								id={`${inputId}-xmins-value`}
								type="number"
								inputMode="numeric"
								min={MINUTES_OVERRIDE_MIN}
								max={MINUTES_OVERRIDE_MAX}
								step={1}
								className="w-16 rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 tabular-nums dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
								value={overrideDraftInput}
								onChange={(event) => setOverrideDraftInput(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter" && canApplyDraftOverride) {
										event.preventDefault();
										applyDraftOverride();
									}
								}}
							/>
						</div>

						<div className="flex flex-wrap items-center gap-1">
							{MINUTES_PRESETS.map((preset) => (
								<button
									key={preset}
									type="button"
									disabled={
										selectedOverrideElement === null || isOverrideCapReached
									}
									className={smallButtonClass}
									onClick={() => handlePresetClick(preset)}
								>
									{preset}m
								</button>
							))}
							<button
								type="button"
								disabled={!canApplyDraftOverride}
								className="cursor-pointer rounded-md border border-sky-600 bg-sky-600 px-2.5 py-1 font-medium text-white text-xs hover:bg-sky-700 focus-visible:outline-2 focus-visible:outline-sky-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-sky-500 dark:bg-sky-500 dark:text-zinc-950 dark:hover:bg-sky-400"
								onClick={applyDraftOverride}
							>
								Apply
							</button>
						</div>
					</div>

					{activeOverrideEntries.length > 0 ? (
						<div className="space-y-1.5">
							<ul aria-label="Active xMins overrides" className="space-y-1.5">
								{activeOverrideEntries.map(([element, minutes]) => {
									const key = String(element);
									const meta = lookupPlayerMeta(element);
									const baselineLabel = formatBaselineMinutes(
										lookupProjectionRow(element),
										isLiveAvailabilityDiscounted,
									);
									return (
										<li
											key={element}
											className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/70"
										>
											<div className="flex flex-wrap items-center gap-1.5">
												{meta.position ? (
													<span className="rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
														{meta.position}
													</span>
												) : null}
												<span className="font-medium text-zinc-900 dark:text-zinc-100">
													{meta.name}
												</span>
												<span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
													{baselineLabel} {"\u2192"} {minutes}m
												</span>
											</div>
											<div className="flex items-center gap-1.5">
												<input
													type="number"
													inputMode="numeric"
													min={MINUTES_OVERRIDE_MIN}
													max={MINUTES_OVERRIDE_MAX}
													step={1}
													aria-label={`xMins for ${meta.name}`}
													className="w-16 rounded-md border border-zinc-300 bg-white px-1.5 py-0.5 text-xs text-zinc-900 tabular-nums dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
													value={overrideRowInputs[key] ?? String(minutes)}
													onChange={(event) =>
														handleRowOverrideChange(element, event.target.value)
													}
													onBlur={() => normaliseRowOverrideInput(element)}
												/>
												<button
													type="button"
													aria-label={`Remove xMins override for ${meta.name}`}
													className={smallButtonClass}
													onClick={() => removePlayerMinutesOverride(element)}
												>
													Remove
												</button>
											</div>
										</li>
									);
								})}
							</ul>
							<div className="flex justify-end">
								<button
									type="button"
									className={smallButtonClass}
									onClick={() => {
										onMinutesOverridesChange({});
										setOverrideRowInputs({});
									}}
								>
									Reset Overrides
								</button>
							</div>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}
