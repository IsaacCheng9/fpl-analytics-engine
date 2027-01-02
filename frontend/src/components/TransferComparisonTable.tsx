import { fmtDelta, fmtNum, fmtPrice } from "../lib/format";
import { formatChipLabel } from "../lib/fplChip";
import type {
	PlannerChip,
	PlannerHorizon,
	TransferScenario,
} from "../lib/transferPlanner";

export function scenarioLabel({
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

export function formatCaptainCell(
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

export function TransferComparisonTable({
	roll,
	planned,
	metric,
	chip,
	effectiveHorizon,
	coveredGws,
}: {
	roll: TransferScenario;
	planned: TransferScenario | null;
	metric: "points" | "xgi";
	chip: PlannerChip;
	effectiveHorizon: PlannerHorizon;
	coveredGws: number;
}) {
	const digits = metric === "points" ? 1 : 2;
	const unit = metric === "points" ? "xPts" : "xGI";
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
	const displayedNotes = planned === null ? roll.notes : planned.notes;

	return (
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
					Pick a player to sell and a replacement, or select a chip, to compare
					with rolling.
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
				<p key={note} className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
					{note}
				</p>
			))}
		</div>
	);
}
