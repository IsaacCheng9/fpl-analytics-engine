import { lazy, memo, Suspense, useCallback, useEffect, useState } from "react";
import type { FormPlayer } from "../api";
import { ErrorBoundary } from "./ErrorBoundary";
import type {
	FormScatterExpandedProps,
	ScatterColourBy,
	ScatterMode,
	ScatterXptsHorizon,
} from "./FormScatterPlot";

const LazyFormScatterContent = lazy(() =>
	import("./FormScatterPlot").then((module) => ({
		default: function LoadedFormScatter(
			props: Omit<FormScatterExpandedProps, "PlotComponent">,
		) {
			return (
				<module.FormScatterExpanded
					{...props}
					PlotComponent={module.FormScatterPlot}
				/>
			);
		},
	})),
);

const COLLAPSED_STORAGE_KEY = "fpl-form-scatter-collapsed";
const MODE_STORAGE_KEY = "fpl-form-scatter-mode";
const XPTS_HORIZON_STORAGE_KEY = "fpl-form-scatter-xpts-horizon";
const CHART_BODY_ID = "form-scatter-chart";
const EMPTY_OWNED_ELEMENTS: ReadonlySet<number> = new Set();
const EMPTY_SHORTLIST: readonly number[] = [];

const MODE_TITLES: Record<ScatterMode, string> = {
	value: "Projected xGI vs Price",
	xpts: "xPts vs Price",
	role: "Est. xGI/90 vs Projected Minutes",
	swing: "Recent vs Season xGI/90",
};

function isScatterMode(value: string | null): value is ScatterMode {
	return (
		value === "xpts" ||
		value === "value" ||
		value === "role" ||
		value === "swing"
	);
}

function parseXptsHorizon(value: string | null): ScatterXptsHorizon {
	if (value === "3") {
		return 3;
	}
	if (value === "5") {
		return 5;
	}
	return 1;
}

// Start collapsed so the table is visible on the first screen; only an explicit
// choice to show the chart keeps it open across visits.
export function readStoredScatterCollapsedPreference(): boolean {
	if (typeof window === "undefined") {
		return true;
	}
	try {
		return window.localStorage.getItem(COLLAPSED_STORAGE_KEY) !== "false";
	} catch {
		return true;
	}
}

export function writeStoredScatterCollapsedPreference(isCollapsed: boolean) {
	try {
		window.localStorage.setItem(COLLAPSED_STORAGE_KEY, String(isCollapsed));
	} catch {
		// Ignore blocked storage; the button should still work for this session.
	}
}

function readStoredModePreference(): ScatterMode {
	if (typeof window === "undefined") {
		return "value";
	}
	try {
		const stored = window.localStorage.getItem(MODE_STORAGE_KEY);
		return isScatterMode(stored) ? stored : "value";
	} catch {
		return "value";
	}
}

function writeStoredModePreference(mode: ScatterMode) {
	try {
		window.localStorage.setItem(MODE_STORAGE_KEY, mode);
	} catch {
		// Ignore blocked storage; mode switching should still work for this session.
	}
}

function readStoredXptsHorizon(): ScatterXptsHorizon {
	if (typeof window === "undefined") {
		return 1;
	}
	try {
		return parseXptsHorizon(
			window.localStorage.getItem(XPTS_HORIZON_STORAGE_KEY),
		);
	} catch {
		return 1;
	}
}

function writeStoredXptsHorizon(horizon: ScatterXptsHorizon) {
	try {
		window.localStorage.setItem(XPTS_HORIZON_STORAGE_KEY, String(horizon));
	} catch {
		// Ignore blocked storage; horizon switching should still work for this session.
	}
}

export const FormScatter = memo(function FormScatter({
	players,
	onPlayerClick,
	ownedElements = EMPTY_OWNED_ELEMENTS,
	shortlist = EMPTY_SHORTLIST,
	open,
	onOpenChange,
	hideCollapsedCard = false,
	hideInlineCollapseButton = false,
}: {
	players: FormPlayer[];
	onPlayerClick?: (element: number) => void;
	ownedElements?: ReadonlySet<number>;
	shortlist?: readonly number[];
	open?: boolean;
	onOpenChange?: (nextOpen: boolean) => void;
	hideCollapsedCard?: boolean;
	hideInlineCollapseButton?: boolean;
}) {
	const [localCollapsed, setLocalCollapsed] = useState(
		readStoredScatterCollapsedPreference,
	);
	const isControlled = open !== undefined;
	const isCollapsed = isControlled ? !open : localCollapsed;
	const [mode, setMode] = useState<ScatterMode>(readStoredModePreference);
	const [xptsHorizon, setXptsHorizon] = useState<ScatterXptsHorizon>(
		readStoredXptsHorizon,
	);
	const [colourBy, setColourBy] = useState<ScatterColourBy>("position");
	const handleCollapse = useCallback(() => {
		if (isControlled) {
			onOpenChange?.(false);
		} else {
			setLocalCollapsed(true);
		}
	}, [isControlled, onOpenChange]);

	useEffect(() => {
		if (!isControlled) {
			writeStoredScatterCollapsedPreference(localCollapsed);
		}
	}, [isControlled, localCollapsed]);

	useEffect(() => {
		writeStoredModePreference(mode);
	}, [mode]);

	useEffect(() => {
		writeStoredXptsHorizon(xptsHorizon);
	}, [xptsHorizon]);

	const title = MODE_TITLES[mode];

	if (isCollapsed) {
		if (hideCollapsedCard) {
			return null;
		}
		return (
			<section
				aria-labelledby="form-scatter-title"
				className="mb-4 rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900"
			>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<h2
							id="form-scatter-title"
							className="font-medium text-sm text-zinc-700 dark:text-zinc-200"
						>
							{title}
						</h2>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							aria-controls={CHART_BODY_ID}
							aria-expanded={false}
							className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-medium text-xs text-zinc-700 hover:border-zinc-300 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
							onClick={() => {
								if (isControlled) {
									onOpenChange?.(true);
								} else {
									setLocalCollapsed(false);
								}
							}}
						>
							Show Chart
						</button>
					</div>
				</div>
			</section>
		);
	}

	return (
		<ErrorBoundary title="Unable to load Attacking Form Chart">
			<Suspense
				fallback={
					<section
						aria-labelledby="form-scatter-title"
						className="mb-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
					>
						<div className="flex flex-wrap items-start justify-between gap-3">
							<h2
								id="form-scatter-title"
								className="font-medium text-sm text-zinc-700 dark:text-zinc-200"
							>
								{title}
							</h2>
							{!hideInlineCollapseButton ? (
								<button
									type="button"
									aria-controls={CHART_BODY_ID}
									aria-expanded={true}
									className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-medium text-xs text-zinc-700 hover:border-zinc-300 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
									onClick={handleCollapse}
								>
									Hide Chart
								</button>
							) : null}
						</div>
						<section
							id={CHART_BODY_ID}
							aria-label="Attacking Form Scatter Chart"
							className="mt-3 flex h-[340px] items-center justify-center text-sm text-zinc-400 dark:text-zinc-500"
						>
							Loading chart...
						</section>
					</section>
				}
			>
				<LazyFormScatterContent
					players={players}
					mode={mode}
					onModeChange={setMode}
					xptsHorizon={xptsHorizon}
					onXptsHorizonChange={setXptsHorizon}
					colourBy={colourBy}
					onColourByChange={setColourBy}
					onCollapse={handleCollapse}
					showCollapseButton={!hideInlineCollapseButton}
					onPlayerClick={onPlayerClick}
					ownedElements={ownedElements}
					shortlist={shortlist}
				/>
			</Suspense>
		</ErrorBoundary>
	);
});
