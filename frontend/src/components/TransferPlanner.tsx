import { useId, useMemo, useState } from "react";
import type { CurrentPlayerContext, FormPlayer } from "../api";
import { fmtDelta, fmtNum, fmtPrice } from "../lib/format";
import {
	effectiveProjection,
	playerName,
	playerPosition,
	playerTeam,
	type SquadInsightRow,
	squadMetric,
} from "../lib/squadInsights";
import {
	compareTransferScenarios,
	MAX_PLANNED_TRANSFERS,
	resolveTransfers,
	sellingPrice,
	type TransferDraft,
	type TransferScenario,
} from "../lib/transferPlanner";
import { PlayerCombobox, type PlayerOption } from "./PlayerCombobox";

// Give each draft a stable key, so removing one keeps the others' inputs.
type KeyedDraft = TransferDraft & { id: number };

const buttonClass =
	"cursor-pointer rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-xs text-zinc-700 hover:bg-zinc-50 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800";

function emptyDraft(id: number): KeyedDraft {
	return { id, outElement: null, inElement: null };
}

function scenarioLabel({ transferCount, hitCost }: TransferScenario): string {
	return hitCost > 0
		? `${transferCount} Transfers (-${hitCost})`
		: `${transferCount} FT`;
}

export function TransferPlanner({
	squadRows,
	currentPlayers,
	formPlayers,
	bank,
	freeTransfers,
	nextGw,
}: {
	squadRows: SquadInsightRow[];
	currentPlayers: CurrentPlayerContext[];
	formPlayers: FormPlayer[];
	bank: number;
	freeTransfers: number | null;
	nextGw: number | null;
}) {
	const headingId = useId();
	const inputId = useId();
	const [drafts, setDrafts] = useState<KeyedDraft[]>([emptyDraft(0)]);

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
	// List every player by projection, so the best replacements come first.
	const incomingOptions = useMemo(() => {
		const metric = squadMetric(
			formPlayers.map((form) => ({ form })),
			nextGw,
		);
		return currentPlayers
			.map((current) => ({
				option: {
					element: current.element,
					web_name: current.web_name ?? `#${current.element}`,
					position: current.position,
					team_name: current.team_name,
				},
				projection:
					effectiveProjection(
						{ current, form: formByElement.get(current.element) },
						nextGw,
						metric,
					) ?? -1,
			}))
			.sort(
				(left, right) =>
					right.projection - left.projection ||
					left.option.web_name.localeCompare(right.option.web_name),
			)
			.map(({ option }) => option);
	}, [currentPlayers, formByElement, formPlayers, nextGw]);

	const { metric, roll, planned } = compareTransferScenarios({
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
	});
	const digits = metric === "points" ? 1 : 2;
	const unit = metric === "points" ? "xPts" : "xGI";
	const comparison: Array<[string, (scenario: TransferScenario) => string]> = [
		[`Best XI ${unit}`, (scenario) => fmtNum(scenario.projectedTotal, digits)],
		[
			`Gross ${unit} Change`,
			(scenario) => fmtDelta(scenario.grossDelta, digits),
		],
		[
			"Hit Cost",
			(scenario) => (scenario.hitCost > 0 ? `-${scenario.hitCost} pts` : "0"),
		],
		[`Net ${unit} Change`, (scenario) => fmtDelta(scenario.netDelta, digits)],
		["Bank", (scenario) => fmtPrice(scenario.bank)],
		[
			"Free Transfers Next GW",
			(scenario) => scenario.nextFreeTransfers?.toString() ?? "-",
		],
	];

	function updateDraft(id: number, changes: Partial<TransferDraft>) {
		setDrafts((current) =>
			current.map((draft) =>
				draft.id === id ? { ...draft, ...changes } : draft,
			),
		);
	}

	function changeOutgoing(draft: KeyedDraft, outElement: number | null) {
		const outgoing =
			outElement === null ? undefined : squadByElement.get(outElement);
		const incoming =
			draft.inElement === null
				? undefined
				: currentByElement.get(draft.inElement);
		const keepsIncoming =
			outgoing !== undefined && incoming?.position === playerPosition(outgoing);
		updateDraft(draft.id, {
			outElement,
			inElement: keepsIncoming ? draft.inElement : null,
		});
	}

	function removeDraft(id: number) {
		setDrafts((current) => {
			const remaining = current.filter((draft) => draft.id !== id);
			return remaining.length > 0 ? remaining : [emptyDraft(id + 1)];
		});
	}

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
					Next-GW Best XI Before Captaincy
				</span>
			</div>

			<div className="mt-2 grid gap-4 lg:grid-cols-2">
				<div className="space-y-3">
					{drafts.map((draft, index) => {
						const others = drafts.filter((other) => other.id !== draft.id);
						const outgoing =
							draft.outElement === null
								? undefined
								: squadByElement.get(draft.outElement);
						const incoming =
							draft.inElement === null
								? undefined
								: currentByElement.get(draft.inElement);
						const position =
							outgoing === undefined ? null : playerPosition(outgoing);
						const sell = outgoing === undefined ? null : sellingPrice(outgoing);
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
											options={incomingOptions.filter(
												(option) =>
													option.position === position &&
													!squadByElement.has(option.element) &&
													!others.some(
														(other) => other.inElement === option.element,
													),
											)}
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
									<p className="mt-1 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
										Sell {fmtPrice(sell)}
										{sell !== null && outgoing.pick.selling_price == null
											? " (est.)"
											: ""}
										{incoming !== undefined
											? ` \u00b7 Buy ${fmtPrice(incoming.price)}`
											: ""}
									</p>
								) : null}
							</fieldset>
						);
					})}
					{drafts.length < MAX_PLANNED_TRANSFERS ? (
						<button
							type="button"
							className={buttonClass}
							onClick={() =>
								setDrafts((current) => [
									...current,
									emptyDraft(Math.max(...current.map(({ id }) => id)) + 1),
								])
							}
						>
							Add Transfer
						</button>
					) : null}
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
							Pick a player to sell and a replacement to compare with rolling
							the transfer.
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
					{planned?.notes.map((note) => (
						<p
							key={note}
							className="mt-2 text-xs text-zinc-500 dark:text-zinc-400"
						>
							{note}
						</p>
					))}
				</div>
			</div>
		</section>
	);
}
