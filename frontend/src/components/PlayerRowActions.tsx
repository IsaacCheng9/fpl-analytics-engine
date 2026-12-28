import type { CurrentPlayerContext } from "../api";
import type { ShortlistablePlayer } from "../state";
import type { ReplacementRequest } from "./SquadInspection";

export function playerRowClassName(
	row: ShortlistablePlayer,
	shortlistSet: ReadonlySet<number>,
	ownedElements: ReadonlySet<number>,
): string {
	const isShortlisted = shortlistSet.has(row.element);
	const isOwned = ownedElements.has(row.element);
	if (isShortlisted && isOwned) {
		return "bg-teal-50/60 dark:bg-teal-950/40";
	}
	if (isShortlisted) {
		return "bg-amber-50/50 dark:bg-amber-950/35";
	}
	return isOwned ? "bg-sky-50/50 dark:bg-sky-950/35" : "";
}

export function playerStickyClassName(
	row: ShortlistablePlayer,
	shortlistSet: ReadonlySet<number>,
	ownedElements: ReadonlySet<number>,
): string {
	const isShortlisted = shortlistSet.has(row.element);
	const isOwned = ownedElements.has(row.element);
	if (isShortlisted && isOwned) {
		return "bg-teal-50 group-hover:bg-teal-100/70 dark:bg-teal-950 dark:group-hover:bg-teal-900";
	}
	if (isShortlisted) {
		return "bg-amber-50 group-hover:bg-amber-100/70 dark:bg-amber-950 dark:group-hover:bg-amber-900";
	}
	return isOwned
		? "bg-sky-100 group-hover:bg-sky-100 dark:bg-sky-950 dark:group-hover:bg-sky-900"
		: "bg-white group-hover:bg-zinc-50 dark:bg-zinc-900 dark:group-hover:bg-zinc-800";
}

export function PlayerRowActions({
	row,
	isShortlisted,
	showCompareFromReplace,
	replacingPlayer,
	seasonOver,
	currentCandidate,
	isOwned,
	onToggleShortlist,
	onCompare,
	onPlanTransfer,
}: {
	row: ShortlistablePlayer;
	isShortlisted: boolean;
	showCompareFromReplace: boolean;
	replacingPlayer: ReplacementRequest | null;
	seasonOver: boolean;
	currentCandidate: CurrentPlayerContext | undefined;
	isOwned: boolean;
	onToggleShortlist: (element: number) => void;
	onCompare: (left: number, right: number) => void;
	onPlanTransfer: (inElement: number) => void;
}) {
	const shortlistButton = (
		<button
			type="button"
			aria-pressed={isShortlisted}
			aria-label={
				isShortlisted
					? `Remove ${row.web_name} from shortlist`
					: `Add ${row.web_name} to shortlist`
			}
			title={isShortlisted ? "Remove from shortlist" : "Add to shortlist"}
			className={`flex h-7 w-7 items-center justify-center rounded-md border text-base leading-none ${
				isShortlisted
					? "border-amber-300 bg-amber-100 text-amber-700 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300"
					: "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
			}`}
			onClick={(event) => {
				event.stopPropagation();
				onToggleShortlist(row.element);
			}}
		>
			<span aria-hidden="true">{isShortlisted ? "\u2605" : "\u2606"}</span>
		</button>
	);

	if (
		!showCompareFromReplace ||
		replacingPlayer === null ||
		row.element === replacingPlayer.element
	) {
		return shortlistButton;
	}

	const canPlanCandidate =
		!seasonOver &&
		currentCandidate !== undefined &&
		currentCandidate.position === replacingPlayer.position &&
		!isOwned;

	return (
		<div className="flex items-center gap-1.5">
			{shortlistButton}
			<button
				type="button"
				aria-label={`Compare ${replacingPlayer.webName} with ${row.web_name}`}
				title={`Compare ${replacingPlayer.webName} vs ${row.web_name}`}
				className="cursor-pointer rounded-md border border-sky-300 bg-sky-50 px-2 py-1 font-medium text-xs text-sky-800 hover:bg-sky-100 focus-visible:outline-2 focus-visible:outline-sky-500 dark:border-sky-700 dark:bg-sky-950/60 dark:text-sky-200 dark:hover:bg-sky-950"
				onClick={(event) => {
					event.stopPropagation();
					onCompare(replacingPlayer.element, row.element);
				}}
			>
				Compare
			</button>
			{canPlanCandidate ? (
				<button
					type="button"
					aria-label={`Plan transfer: ${replacingPlayer.webName} to ${row.web_name}`}
					title={`Draft ${replacingPlayer.webName} -> ${row.web_name} in Transfer Planner`}
					className="cursor-pointer rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 font-medium text-xs text-emerald-800 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-emerald-500 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-200 dark:hover:bg-emerald-950"
					onClick={(event) => {
						event.stopPropagation();
						onPlanTransfer(row.element);
					}}
				>
					Plan
				</button>
			) : null}
		</div>
	);
}
