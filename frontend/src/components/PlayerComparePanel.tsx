import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight } from "lucide-react";
import { Fragment, useEffect, useMemo } from "react";
import {
	ApiError,
	type ClubForm,
	type DefconPlayer,
	type DefconProbabilityPlayer,
	type FormPlayer,
} from "../api";
import { useModalDialog } from "../hooks/useModalDialog";
import {
	buildCompareRows,
	type CompareRow,
	type CompareSide,
	winningSide,
} from "../lib/compareRows";
import { playerDetailQuery } from "../lib/playerDetailQuery";
import { clampWindowSize, maxWindowSize, WINDOW_MIN } from "../state";
import {
	COMPARE_LEFT_COLOR,
	COMPARE_RIGHT_COLOR,
	CompareTrendCharts,
} from "./CompareTrendCharts";
import { FixtureStrip } from "./FixtureStrip";
import { PlayerCombobox, type PlayerOption } from "./PlayerCombobox";
import { PlayerStatusBadges } from "./PlayerStatusBadges";

function isNotFoundError(error: unknown): boolean {
	return error instanceof ApiError && error.status === 404;
}

function valueCellClass(row: CompareRow, side: "left" | "right"): string {
	return winningSide(row) === side
		? "bg-emerald-50 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
		: "text-zinc-900 dark:text-zinc-100";
}

export function PlayerComparePanel({
	playerOptions,
	formPlayers,
	defconPlayers,
	defconProbabilityPlayers,
	clubForms,
	contextLoading,
	contextError,
	leftElement,
	rightElement,
	window,
	asOfGw,
	latestGw,
	liveSeason,
	onWindowChange,
	onAsOfGwChange,
	onLeftChange,
	onRightChange,
	onInvalidElement,
	onSwap,
	onOpenPlayer,
	onRetryContext,
	onClose,
}: {
	playerOptions: PlayerOption[];
	formPlayers: FormPlayer[];
	defconPlayers: DefconPlayer[];
	defconProbabilityPlayers: DefconProbabilityPlayer[];
	clubForms: ClubForm[];
	contextLoading: boolean;
	contextError: boolean;
	leftElement: number | null;
	rightElement: number | null;
	window: number;
	asOfGw: number | null;
	latestGw: number;
	liveSeason?: string;
	onWindowChange: (window: number) => void;
	onAsOfGwChange: (gameweek: number | null) => void;
	onLeftChange: (element: number | null) => void;
	onRightChange: (element: number | null) => void;
	onInvalidElement?: (side: "left" | "right") => void;
	onSwap: () => void;
	onOpenPlayer: (element: number) => void;
	onRetryContext?: () => void;
	onClose: () => void;
}) {
	const comparisonGw = asOfGw ?? latestGw;
	const maxWindow = maxWindowSize(comparisonGw);
	const effectiveWindow = clampWindowSize(window, maxWindow);
	const windowOptions = useMemo(
		() =>
			Array.from(
				{ length: maxWindow - WINDOW_MIN + 1 },
				(_, index) => index + WINDOW_MIN,
			),
		[maxWindow],
	);
	const detailRequest = {
		window: effectiveWindow,
		season: null,
		asOfGw,
		liveSeason: liveSeason ?? null,
		latestGw,
	};
	const leftQuery = useQuery({
		...playerDetailQuery({ ...detailRequest, element: leftElement as number }),
		enabled: leftElement !== null,
	});
	const rightQuery = useQuery({
		...playerDetailQuery({ ...detailRequest, element: rightElement as number }),
		enabled: rightElement !== null,
	});
	const leftNotFound = leftQuery.isError && isNotFoundError(leftQuery.error);
	const rightNotFound = rightQuery.isError && isNotFoundError(rightQuery.error);
	const leftFatalError = leftQuery.isError && !leftNotFound;
	const rightFatalError = rightQuery.isError && !rightNotFound;
	const leftDetail = leftQuery.isError ? undefined : leftQuery.data;
	const rightDetail = rightQuery.isError ? undefined : rightQuery.data;

	const left = useMemo<CompareSide>(() => {
		const option = playerOptions.find(
			(player) => player.element === leftElement,
		);
		const form = formPlayers.find((player) => player.element === leftElement);
		// Trust a loaded detail's null club: it is unknown as of this gameweek,
		// so the present-day option must not fill it in.
		const teamName =
			form?.team_name ??
			(leftDetail ? leftDetail.team_name : option?.team_name);
		return {
			option,
			form,
			defcon: defconPlayers.find((player) => player.element === leftElement),
			defconProb: defconProbabilityPlayers.find(
				(player) => player.element === leftElement,
			),
			club: clubForms.find((club) => club.team_name === teamName),
			detail: leftDetail,
		};
	}, [
		playerOptions,
		formPlayers,
		defconPlayers,
		defconProbabilityPlayers,
		clubForms,
		leftElement,
		leftDetail,
	]);
	const right = useMemo<CompareSide>(() => {
		const option = playerOptions.find(
			(player) => player.element === rightElement,
		);
		const form = formPlayers.find((player) => player.element === rightElement);
		// Trust a loaded detail's null club: it is unknown as of this gameweek,
		// so the present-day option must not fill it in.
		const teamName =
			form?.team_name ??
			(rightDetail ? rightDetail.team_name : option?.team_name);
		return {
			option,
			form,
			defcon: defconPlayers.find((player) => player.element === rightElement),
			defconProb: defconProbabilityPlayers.find(
				(player) => player.element === rightElement,
			),
			club: clubForms.find((club) => club.team_name === teamName),
			detail: rightDetail,
		};
	}, [
		playerOptions,
		formPlayers,
		defconPlayers,
		defconProbabilityPlayers,
		clubForms,
		rightElement,
		rightDetail,
	]);
	const rows = useMemo(
		() => buildCompareRows(left, right, effectiveWindow, asOfGw, latestGw),
		[left, right, effectiveWindow, asOfGw, latestGw],
	);
	// Label a selected player with no appearances by the cutoff from their detail,
	// because the point-in-time options omit them.
	const selectorOptions = useMemo(() => {
		const known = new Set(playerOptions.map((player) => player.element));
		const missing: PlayerOption[] = [];
		for (const detail of [leftDetail, rightDetail]) {
			if (detail === undefined || known.has(detail.element)) {
				continue;
			}
			known.add(detail.element);
			missing.push({
				element: detail.element,
				web_name: detail.web_name,
				position: detail.position,
				team_name: detail.team_name,
			});
		}
		return missing.length === 0
			? playerOptions
			: [...playerOptions, ...missing].sort((first, second) => {
					const name = first.web_name.localeCompare(second.web_name);
					return name !== 0
						? name
						: (first.team_name ?? "").localeCompare(second.team_name ?? "");
				});
	}, [playerOptions, leftDetail, rightDetail]);
	// Clear stale or nonexistent URL IDs once the detail returns 404 and the
	// loaded context options do not recognise them.
	useEffect(() => {
		if (contextLoading || contextError) {
			return;
		}
		if (leftElement !== null && leftNotFound && left.option === undefined) {
			if (onInvalidElement) {
				onInvalidElement("left");
			} else {
				onLeftChange(null);
			}
		}
		if (rightElement !== null && rightNotFound && right.option === undefined) {
			if (onInvalidElement) {
				onInvalidElement("right");
			} else {
				onRightChange(null);
			}
		}
	}, [
		contextLoading,
		contextError,
		leftElement,
		leftNotFound,
		left.option,
		rightElement,
		rightNotFound,
		right.option,
		onInvalidElement,
		onLeftChange,
		onRightChange,
	]);
	const canCompare = leftElement !== null && rightElement !== null;
	const leftName = left.detail?.web_name ?? left.option?.web_name ?? "Player 1";
	const rightName =
		right.detail?.web_name ?? right.option?.web_name ?? "Player 2";
	const leftHasNoHistory =
		left.form?.as_of_gw !== comparisonGw &&
		(leftNotFound ||
			(leftDetail !== undefined && leftDetail.gameweeks.length === 0));
	const rightHasNoHistory =
		right.form?.as_of_gw !== comparisonGw &&
		(rightNotFound ||
			(rightDetail !== undefined && rightDetail.gameweeks.length === 0));
	const isLoading =
		canCompare &&
		(contextLoading || leftQuery.isPending || rightQuery.isPending);
	const isError =
		contextError ||
		(leftFatalError && leftQuery.data === undefined) ||
		(rightFatalError && rightQuery.data === undefined);
	const dialogRef = useModalDialog(onClose);

	return (
		<div className="fixed inset-0 z-40 overflow-y-auto p-4">
			<button
				type="button"
				aria-label="Close player compare"
				className="fixed inset-0 cursor-default bg-black/40 dark:bg-black/70"
				onClick={onClose}
			/>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="player-compare-title"
				tabIndex={-1}
				className="relative mx-auto mt-6 w-full max-w-6xl rounded-lg bg-white p-5 shadow-xl outline-none dark:border dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
			>
				<div className="mb-4 flex items-start justify-between gap-4">
					<div>
						<h2 id="player-compare-title" className="font-semibold text-xl">
							Compare Players
						</h2>
						<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
							As Of GW {asOfGw ?? latestGw}, Window {effectiveWindow} Gameweeks
						</p>
					</div>
					<button
						type="button"
						onClick={onClose}
						className="rounded-md px-2 py-1 text-sm text-zinc-500 ring-1 ring-zinc-200 hover:bg-zinc-50 dark:text-zinc-400 dark:ring-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
					>
						Close
					</button>
				</div>

				<div className="mb-4 grid gap-3 md:grid-cols-[1fr_auto_1fr_auto_auto] md:items-end">
					<PlayerCombobox
						id="compare-left-player"
						label="First Player"
						options={selectorOptions}
						value={leftElement}
						onChange={onLeftChange}
					/>
					<button
						type="button"
						onClick={onSwap}
						disabled={!canCompare}
						title="Swap first and second players"
						className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 py-1.5 font-medium text-sm text-zinc-700 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
					>
						<ArrowLeftRight aria-hidden="true" className="h-3.5 w-3.5" />
						<span>Swap</span>
					</button>
					<PlayerCombobox
						id="compare-right-player"
						label="Second Player"
						options={selectorOptions}
						value={rightElement}
						onChange={onRightChange}
					/>
					<label className="flex min-w-28 flex-col text-xs font-medium text-zinc-600 dark:text-zinc-300">
						Window (Gameweeks)
						<select
							className="mt-1 rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
							value={effectiveWindow}
							onChange={(event) => onWindowChange(Number(event.target.value))}
						>
							{windowOptions.map((value) => (
								<option key={value} value={value}>
									{value}
								</option>
							))}
						</select>
					</label>
					<label className="flex min-w-28 flex-col text-xs font-medium text-zinc-600 dark:text-zinc-300">
						As Of GW
						<select
							className="mt-1 rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
							value={asOfGw ?? ""}
							onChange={(event) =>
								onAsOfGwChange(
									event.target.value === "" ? null : Number(event.target.value),
								)
							}
						>
							<option value="">Latest ({latestGw})</option>
							{Array.from(
								{ length: latestGw },
								(_, index) => latestGw - index,
							).map((gameweek) => (
								<option key={gameweek} value={gameweek}>
									{gameweek}
								</option>
							))}
						</select>
					</label>
				</div>

				{leftElement === null || rightElement === null ? (
					<p className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-400">
						Select two players to compare.
					</p>
				) : isLoading ? (
					<p className="rounded-md border border-zinc-200 bg-zinc-50 px-3 py-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-400">
						Loading comparison...
					</p>
				) : isError ? (
					<div className="flex flex-col items-center gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-6 text-center dark:border-red-800/70 dark:bg-red-950/60">
						<p className="text-red-700 text-sm dark:text-red-300">
							Failed to load player comparison.
						</p>
						<button
							type="button"
							className="rounded-md bg-white px-2.5 py-1 text-sm text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:bg-zinc-900 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
							onClick={() => {
								if (contextError) {
									onRetryContext?.();
								}
								if (leftFatalError) {
									void leftQuery.refetch();
								}
								if (rightFatalError) {
									void rightQuery.refetch();
								}
							}}
						>
							Retry
						</button>
					</div>
				) : (
					<>
						<CompareTrendCharts
							leftName={leftName}
							rightName={rightName}
							leftGameweeks={left.detail?.gameweeks ?? []}
							rightGameweeks={right.detail?.gameweeks ?? []}
						/>
						<div className="max-h-[70vh] overflow-auto rounded-md border border-zinc-200 dark:border-zinc-800">
							<table className="w-full min-w-[44rem] border-collapse text-sm">
								<thead className="sticky top-0 z-20 bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
									<tr>
										<th className="w-1/3 px-3 py-2 font-medium">Stat</th>
										<th className="w-1/3 px-3 py-2 font-medium">
											<span className="inline-flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													title="Open player detail"
													onClick={() => onOpenPlayer(leftElement)}
													className="inline-flex items-center gap-1.5 rounded text-left font-medium text-zinc-900 underline decoration-zinc-300 underline-offset-2 hover:text-blue-700 hover:decoration-blue-500 dark:text-zinc-100 dark:decoration-zinc-600 dark:hover:text-blue-400 dark:hover:decoration-blue-400"
												>
													<span
														aria-hidden="true"
														className="inline-block size-2 shrink-0 rounded-full"
														style={{ backgroundColor: COMPARE_LEFT_COLOR }}
													/>
													<span>{leftName}</span>
												</button>
												<PlayerStatusBadges
													player={left.detail ?? left.form}
													mode="full"
												/>
											</span>
											{leftHasNoHistory ? (
												<p className="mt-1 font-normal text-amber-700 text-xs dark:text-amber-300">
													No gameweek data by GW {comparisonGw}
												</p>
											) : null}
										</th>
										<th className="w-1/3 px-3 py-2 font-medium">
											<span className="inline-flex flex-wrap items-center gap-1.5">
												<button
													type="button"
													title="Open player detail"
													onClick={() => onOpenPlayer(rightElement)}
													className="inline-flex items-center gap-1.5 rounded text-left font-medium text-zinc-900 underline decoration-zinc-300 underline-offset-2 hover:text-orange-700 hover:decoration-orange-500 dark:text-zinc-100 dark:decoration-zinc-600 dark:hover:text-orange-400 dark:hover:decoration-orange-400"
												>
													<span
														aria-hidden="true"
														className="inline-block size-2 shrink-0 rounded-full"
														style={{ backgroundColor: COMPARE_RIGHT_COLOR }}
													/>
													<span>{rightName}</span>
												</button>
												<PlayerStatusBadges
													player={right.detail ?? right.form}
													mode="full"
												/>
											</span>
											{rightHasNoHistory ? (
												<p className="mt-1 font-normal text-amber-700 text-xs dark:text-amber-300">
													No gameweek data by GW {comparisonGw}
												</p>
											) : null}
										</th>
									</tr>
								</thead>
								<tbody>
									{rows.map((row, index) => {
										const showSection =
											index === 0 || rows[index - 1]?.section !== row.section;
										return (
											<Fragment key={`${row.section}-${row.label}`}>
												{showSection ? (
													<tr>
														<th
															colSpan={3}
															className="border-zinc-200 border-t bg-zinc-50 px-3 py-2 text-left font-semibold text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-200"
														>
															{row.section}
														</th>
													</tr>
												) : null}
												<tr className="border-zinc-100 border-t dark:border-zinc-800">
													<th
														title={row.tooltip}
														className="px-3 py-2 text-left font-medium text-zinc-600 dark:text-zinc-400"
													>
														{row.label}
													</th>
													<td
														title={row.leftTitle}
														className={`px-3 py-2 ${valueCellClass(row, "left")}`}
													>
														{row.leftFixtures !== undefined ? (
															<FixtureStrip
																fixtures={row.leftFixtures}
																startGw={row.fixtureStartGw}
															/>
														) : (
															row.left
														)}
													</td>
													<td
														title={row.rightTitle}
														className={`px-3 py-2 ${valueCellClass(row, "right")}`}
													>
														{row.rightFixtures !== undefined ? (
															<FixtureStrip
																fixtures={row.rightFixtures}
																startGw={row.fixtureStartGw}
															/>
														) : (
															row.right
														)}
													</td>
												</tr>
											</Fragment>
										);
									})}
								</tbody>
							</table>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
