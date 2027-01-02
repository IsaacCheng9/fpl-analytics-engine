import {
	type ComponentType,
	memo,
	useCallback,
	useMemo,
	useState,
} from "react";
import {
	CartesianGrid,
	ReferenceLine,
	ResponsiveContainer,
	Scatter,
	ScatterChart,
	type ScatterPointItem,
	type ScatterShapeProps,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import type { FormPlayer } from "../api";
import { fmtNum, fmtPrice } from "../lib/format";
import { ErrorBoundary } from "./ErrorBoundary";

export type ScatterMode = "xpts" | "value" | "role" | "swing";
export type ScatterXptsHorizon = 1 | 3 | 5;
export type ScatterColourBy = "position" | "squad";

export interface ScatterPoint {
	element: number;
	name: string;
	team: string | null;
	position: string | null;
	price: number;
	projectedXgi: number | null;
	estXgi90: number | null;
	projectedMinutes: number;
	windowXgi90: number | null;
	seasonXgi90: number | null;
	expectedPoints: number | null;
	expectedPoints3gw: number | null;
	expectedPoints5gw: number | null;
	xptsPerMillion: number | null;
	isOwned: boolean;
	isShortlisted: boolean;
	x: number;
	y: number;
}

export interface ScatterSeries {
	key: string;
	label: string;
	colour: string;
	opacity: number;
	points: ScatterPoint[];
}

export interface ScatterReferenceLines {
	x?: number;
	y?: number;
	diagonalMax?: number;
}

export interface FormScatterPlotProps {
	mode: ScatterMode;
	xptsHorizon?: ScatterXptsHorizon;
	series: ScatterSeries[];
	xDomain: [number, number];
	yDomain: [number, number];
	xTicks?: number[];
	xAxisLabel: string;
	yAxisLabel: string;
	referenceLines: ScatterReferenceLines;
	highlightRing: boolean;
	onPlayerClick?: (element: number) => void;
}

export interface FormScatterExpandedProps {
	players: FormPlayer[];
	mode: ScatterMode;
	onModeChange: (mode: ScatterMode) => void;
	xptsHorizon: ScatterXptsHorizon;
	onXptsHorizonChange: (horizon: ScatterXptsHorizon) => void;
	onCollapse: () => void;
	onPlayerClick?: (element: number) => void;
	ownedElements: ReadonlySet<number>;
	shortlist: readonly number[];
	PlotComponent?: ComponentType<FormScatterPlotProps>;
}

const CHART_BODY_ID = "form-scatter-chart";
const XPTS_HORIZONS: readonly ScatterXptsHorizon[] = [1, 3, 5];

export const MODE_OPTIONS: Array<{
	value: ScatterMode;
	label: string;
	subtitle: string;
	xAxisLabel: string;
	yAxisLabel: string;
}> = [
	{
		value: "value",
		label: "Projected xGI vs Price",
		subtitle:
			"Top-left highlights cheaper players with higher projected threat.",
		xAxisLabel: "Price (\u00a3m)",
		yAxisLabel: "Projected xGI",
	},
	{
		value: "xpts",
		label: "xPts vs Price",
		subtitle:
			"Top-left highlights value picks across all positions, including clean sheets and DefCon.",
		xAxisLabel: "Price (\u00a3m)",
		yAxisLabel: "Expected Points (1 GW)",
	},
	{
		value: "role",
		label: "Est. xGI/90 vs Projected Minutes",
		subtitle:
			"Separates nailed starters (60+ mins) from high-rate rotation risks.",
		xAxisLabel: "Projected Minutes",
		yAxisLabel: "Est. xGI/90",
	},
	{
		value: "swing",
		label: "Recent vs Season xGI/90",
		subtitle:
			"Points above the diagonal are running hotter than their season baseline.",
		xAxisLabel: "Season xGI/90",
		yAxisLabel: "Window xGI/90",
	},
];

const POSITION_STYLES: Array<{ key: string; label: string; colour: string }> = [
	{ key: "GK", label: "GK", colour: "#d97706" },
	{ key: "DEF", label: "DEF", colour: "#0284c7" },
	{ key: "MID", label: "MID", colour: "#10b981" },
	{ key: "FWD", label: "FWD", colour: "#e11d48" },
];
const OTHER_POSITION_STYLE = {
	key: "OTHER",
	label: "Other",
	colour: "#71717a",
};

const SQUAD_STYLES = {
	other: { key: "other", label: "Other", colour: "#a1a1aa", opacity: 0.4 },
	owned: { key: "owned", label: "In Picks", colour: "#0284c7", opacity: 0.9 },
	shortlisted: {
		key: "shortlisted",
		label: "Shortlisted",
		colour: "#d97706",
		opacity: 0.9,
	},
	both: {
		key: "both",
		label: "Picks & Shortlisted",
		colour: "#0d9488",
		opacity: 0.95,
	},
} as const;

function computeMedian(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	if (sorted.length % 2 === 1) {
		return sorted[mid];
	}
	return (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeUpperDomain(values: number[]): number {
	const max = Math.max(...values);
	if (max <= 0) {
		return 0.2;
	}
	return Math.max(0.2, Math.ceil(max * 1.05 * 10) / 10);
}

function computeExpectedPointsUpperDomain(values: number[]): number {
	const max = Math.max(...values);
	if (max <= 0) {
		return 1;
	}
	return Math.max(1, Math.ceil(max * 1.05));
}

function getExpectedPointsForHorizon(
	player: FormPlayer,
	horizon: ScatterXptsHorizon,
): number | null {
	const raw =
		horizon === 1
			? player.expected_points
			: horizon === 3
				? player.expected_points_3gw
				: player.expected_points_5gw;
	return raw ?? null;
}

export function buildScatterPoints(
	players: FormPlayer[],
	mode: ScatterMode,
	xptsHorizon: ScatterXptsHorizon,
	ownedElements: ReadonlySet<number>,
	shortlistSet: ReadonlySet<number>,
): ScatterPoint[] {
	const points: ScatterPoint[] = [];
	for (const player of players) {
		let x: number | null = null;
		let y: number | null = null;
		if (mode === "xpts") {
			if (player.price < 0) {
				continue;
			}
			x = player.price;
			y = getExpectedPointsForHorizon(player, xptsHorizon);
		} else if (mode === "value") {
			if (player.price < 0) {
				continue;
			}
			x = player.price;
			y = player.projected_xgi;
		} else if (mode === "role") {
			x = player.projected_minutes;
			y = player.est_xgi90;
		} else {
			x = player.season_xgi90;
			y = player.window_xgi90;
		}
		if (
			x === null ||
			y === null ||
			!Number.isFinite(x) ||
			!Number.isFinite(y)
		) {
			continue;
		}
		const expectedPoints = player.expected_points ?? null;
		const expectedPoints3gw = player.expected_points_3gw ?? null;
		const expectedPoints5gw = player.expected_points_5gw ?? null;
		const activeExpectedPoints = getExpectedPointsForHorizon(
			player,
			xptsHorizon,
		);
		const explicitOneGwPerMillion =
			xptsHorizon === 1 &&
			typeof player.expected_points_per_million === "number" &&
			Number.isFinite(player.expected_points_per_million)
				? player.expected_points_per_million
				: null;
		const xptsPerMillion =
			explicitOneGwPerMillion ??
			(activeExpectedPoints !== null &&
			Number.isFinite(activeExpectedPoints) &&
			Number.isFinite(player.price) &&
			player.price > 0
				? activeExpectedPoints / player.price
				: null);
		points.push({
			element: player.element,
			name: player.web_name,
			team: player.team_name,
			position: player.position,
			price: player.price,
			projectedXgi: player.projected_xgi,
			estXgi90: player.est_xgi90,
			projectedMinutes: player.projected_minutes,
			windowXgi90: player.window_xgi90,
			seasonXgi90: player.season_xgi90,
			expectedPoints,
			expectedPoints3gw,
			expectedPoints5gw,
			xptsPerMillion,
			isOwned: ownedElements.has(player.element),
			isShortlisted: shortlistSet.has(player.element),
			x,
			y,
		});
	}
	return points;
}

export function buildSeries(
	points: ScatterPoint[],
	colourBy: ScatterColourBy,
): { series: ScatterSeries[]; legendItems: ScatterSeries[] } {
	if (colourBy === "squad") {
		const buckets: Record<keyof typeof SQUAD_STYLES, ScatterPoint[]> = {
			other: [],
			owned: [],
			shortlisted: [],
			both: [],
		};
		for (const point of points) {
			if (point.isOwned && point.isShortlisted) {
				buckets.both.push(point);
			} else if (point.isOwned) {
				buckets.owned.push(point);
			} else if (point.isShortlisted) {
				buckets.shortlisted.push(point);
			} else {
				buckets.other.push(point);
			}
		}
		// Render muted dots first so highlighted players paint on top.
		const paintOrder: Array<keyof typeof SQUAD_STYLES> = [
			"other",
			"owned",
			"shortlisted",
			"both",
		];
		const legendOrder: Array<keyof typeof SQUAD_STYLES> = [
			"owned",
			"shortlisted",
			"both",
			"other",
		];
		const toSeries = (order: Array<keyof typeof SQUAD_STYLES>) =>
			order
				.filter((key) => buckets[key].length > 0)
				.map((key) => ({
					...SQUAD_STYLES[key],
					points: buckets[key],
				}));
		return {
			series: toSeries(paintOrder),
			legendItems: toSeries(legendOrder),
		};
	}

	const knownKeys = new Set(POSITION_STYLES.map((style) => style.key));
	const buckets = new Map<string, ScatterPoint[]>();
	for (const point of points) {
		const key =
			point.position && knownKeys.has(point.position)
				? point.position
				: OTHER_POSITION_STYLE.key;
		const existing = buckets.get(key);
		if (existing) {
			existing.push(point);
		} else {
			buckets.set(key, [point]);
		}
	}

	const allStyles = [...POSITION_STYLES, OTHER_POSITION_STYLE];
	const series: ScatterSeries[] = [];
	for (const style of allStyles) {
		const groupPoints = buckets.get(style.key);
		if (!groupPoints || groupPoints.length === 0) {
			continue;
		}
		// Paint highlighted dots after regular dots within each position group.
		const ordered = [...groupPoints].sort(
			(a, b) =>
				Number(a.isOwned || a.isShortlisted) -
				Number(b.isOwned || b.isShortlisted),
		);
		series.push({
			key: style.key,
			label: style.label,
			colour: style.colour,
			opacity: 0.8,
			points: ordered,
		});
	}
	return { series, legendItems: series };
}

export function computePriceAxis(values: number[]): {
	xDomain: [number, number];
	xTicks: number[];
} {
	const rawMin = Math.min(...values);
	const rawMax = Math.max(...values);
	const span = rawMax - rawMin;
	const xMin =
		span === 0
			? Math.max(0, Math.floor((rawMin - 1) * 2) / 2)
			: Math.max(0, Math.floor(rawMin - 0.5));
	const xMax =
		span === 0 ? Math.ceil((rawMax + 1) * 2) / 2 : Math.ceil(rawMax + 0.5);
	const step = xMax - xMin > 8 ? 2 : xMax - xMin > 3 ? 1 : 0.5;
	const firstTick = Math.ceil(xMin / step) * step;
	const xTicks: number[] = [];
	for (let tick = firstTick; tick <= xMax + 1e-9; tick += step) {
		xTicks.push(Math.round(tick * 10) / 10);
	}
	return { xDomain: [xMin, xMax], xTicks };
}

export function computePlotGeometry(
	points: ScatterPoint[],
	mode: ScatterMode,
): {
	xDomain: [number, number];
	yDomain: [number, number];
	xTicks?: number[];
	referenceLines: ScatterReferenceLines;
	referenceLabel: string | null;
} {
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const hasMedian = points.length >= 2;

	if (mode === "xpts") {
		const { xDomain, xTicks } = computePriceAxis(xs);
		const minY = Math.min(...ys);
		const yMin = minY < 0 ? Math.floor(minY) : 0;
		const yMax = computeExpectedPointsUpperDomain(ys);
		if (!hasMedian) {
			return {
				xDomain,
				yDomain: [yMin, yMax],
				xTicks,
				referenceLines: {},
				referenceLabel: null,
			};
		}
		const medianX = computeMedian(xs);
		const medianY = computeMedian(ys);
		return {
			xDomain,
			yDomain: [yMin, yMax],
			xTicks,
			referenceLines: { x: medianX, y: medianY },
			referenceLabel: `Median (${fmtPrice(medianX)}, ${fmtNum(medianY, 1)} xPts)`,
		};
	}

	if (mode === "value") {
		const { xDomain, xTicks } = computePriceAxis(xs);
		const yMax = computeUpperDomain(ys);
		if (!hasMedian) {
			return {
				xDomain,
				yDomain: [0, yMax],
				xTicks,
				referenceLines: {},
				referenceLabel: null,
			};
		}
		const medianX = computeMedian(xs);
		const medianY = computeMedian(ys);
		return {
			xDomain,
			yDomain: [0, yMax],
			xTicks,
			referenceLines: { x: medianX, y: medianY },
			referenceLabel: `Median (${fmtPrice(medianX)}, ${fmtNum(medianY, 2)})`,
		};
	}

	if (mode === "role") {
		const maxMinutes = Math.max(...xs);
		const xMax = Math.max(90, Math.ceil(maxMinutes / 15) * 15);
		const xTicks = xMax === 90 ? [0, 15, 30, 45, 60, 75, 90] : undefined;
		const yMax = computeUpperDomain(ys);
		if (!hasMedian) {
			return {
				xDomain: [0, xMax],
				yDomain: [0, yMax],
				xTicks,
				referenceLines: { x: 60 },
				referenceLabel: "60 Mins",
			};
		}
		const medianY = computeMedian(ys);
		return {
			xDomain: [0, xMax],
			yDomain: [0, yMax],
			xTicks,
			referenceLines: { x: 60, y: medianY },
			referenceLabel: `60 Mins & Median (${fmtNum(medianY, 2)})`,
		};
	}

	const max = Math.max(...points.map((p) => Math.max(p.x, p.y)));
	const domainMax =
		max <= 0 ? 0.2 : Math.max(0.2, Math.ceil(max * 1.05 * 10) / 10);
	return {
		xDomain: [0, domainMax],
		yDomain: [0, domainMax],
		referenceLines: { diagonalMax: domainMax },
		referenceLabel: "Equal Rate (y = x)",
	};
}

function formatAxisTick(
	mode: ScatterMode,
	axis: "x" | "y",
	value: number,
): string {
	if (axis === "x" && (mode === "value" || mode === "xpts")) {
		const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
		return `\u00a3${rounded}m`;
	}
	if (axis === "x" && mode === "role") {
		return String(Math.round(value));
	}
	if (axis === "y" && mode === "xpts") {
		const rounded = Math.round(value * 100) / 100;
		const normalised = Object.is(rounded, -0) ? 0 : rounded;
		if (Number.isInteger(normalised)) {
			return String(normalised);
		}
		return Math.abs(normalised * 10 - Math.round(normalised * 10)) < 1e-9
			? normalised.toFixed(1)
			: normalised.toFixed(2);
	}
	return value.toFixed(2);
}

function activeHorizonExpectedPoints(
	point: ScatterPoint,
	xptsHorizon: ScatterXptsHorizon,
): number | null {
	if (xptsHorizon === 1) {
		return point.expectedPoints;
	}
	if (xptsHorizon === 3) {
		return point.expectedPoints3gw;
	}
	return point.expectedPoints5gw;
}

function tooltipMetrics(
	mode: ScatterMode,
	point: ScatterPoint,
	xptsHorizon: ScatterXptsHorizon,
): Array<{ label: string; value: string; primary?: boolean }> {
	const projectedXgi = fmtNum(point.projectedXgi, 2);
	const estXgi90 = fmtNum(point.estXgi90, 2);
	const projectedMins = `${Math.round(point.projectedMinutes)}`;
	const price = fmtPrice(point.price);

	if (mode === "xpts") {
		const rawActiveXpts = activeHorizonExpectedPoints(point, xptsHorizon);
		const activeXpts =
			rawActiveXpts !== null && Number.isFinite(rawActiveXpts)
				? rawActiveXpts
				: null;
		const hasPositivePrice = Number.isFinite(point.price) && point.price > 0;
		const cachedPerMillion =
			point.xptsPerMillion !== null && Number.isFinite(point.xptsPerMillion)
				? point.xptsPerMillion
				: null;
		const xptsPerMillion =
			activeXpts === null || !hasPositivePrice
				? null
				: activeXpts === point.y && cachedPerMillion !== null
					? cachedPerMillion
					: activeXpts / point.price;
		return [
			{
				label: `xPts (${xptsHorizon} GW)`,
				value: fmtNum(activeXpts, 1),
				primary: true,
			},
			{
				label: "xPts/\u00a3m",
				value: fmtNum(xptsPerMillion, 2),
				primary: true,
			},
			{ label: "Price", value: price, primary: true },
			{ label: "Projected Mins", value: projectedMins },
			{ label: "Est. xGI/90", value: estXgi90 },
		];
	}
	if (mode === "value") {
		return [
			{ label: "Projected xGI", value: projectedXgi, primary: true },
			{ label: "Price", value: price, primary: true },
			{ label: "Est. xGI/90", value: estXgi90 },
			{ label: "Projected Mins", value: projectedMins },
		];
	}
	if (mode === "role") {
		return [
			{ label: "Est. xGI/90", value: estXgi90, primary: true },
			{ label: "Projected Mins", value: projectedMins, primary: true },
			{ label: "Projected xGI", value: projectedXgi },
			{ label: "Price", value: price },
		];
	}
	return [
		{
			label: "Window xGI/90",
			value: fmtNum(point.windowXgi90, 2),
			primary: true,
		},
		{
			label: "Season xGI/90",
			value: fmtNum(point.seasonXgi90, 2),
			primary: true,
		},
		{ label: "Projected xGI", value: projectedXgi },
		{ label: "Est. xGI/90", value: estXgi90 },
		{ label: "Projected Mins", value: projectedMins },
		{ label: "Price", value: price },
	];
}

export function ScatterTooltip({
	active,
	payload,
	mode,
	xptsHorizon = 1,
	clickable = false,
}: {
	active?: boolean;
	payload?: Array<{ payload: ScatterPoint }>;
	mode: ScatterMode;
	xptsHorizon?: ScatterXptsHorizon;
	clickable?: boolean;
}) {
	if (!active || !payload || payload.length === 0) {
		return null;
	}
	const point = payload[0]?.payload;
	if (!point) {
		return null;
	}
	const subtitle = [point.team, point.position, fmtPrice(point.price)]
		.filter(Boolean)
		.join(" / ");
	const metrics = tooltipMetrics(mode, point, xptsHorizon);

	return (
		<div className="min-w-[180px] rounded-md border border-zinc-200 bg-white px-2.5 py-2 text-xs shadow-md dark:border-zinc-700 dark:bg-zinc-900">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-semibold text-zinc-900 dark:text-zinc-100">
					{point.name}
				</span>
				{point.isOwned ? (
					<span className="rounded bg-sky-100 px-1.5 py-0.5 font-medium text-[10px] text-sky-800 dark:bg-sky-950/80 dark:text-sky-200">
						In Picks
					</span>
				) : null}
				{point.isShortlisted ? (
					<span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-[10px] text-amber-800 dark:bg-amber-950/80 dark:text-amber-200">
						Shortlisted
					</span>
				) : null}
			</div>
			<div className="mt-0.5 text-zinc-500 dark:text-zinc-400">{subtitle}</div>
			<dl className="mt-1.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 border-zinc-100 border-t pt-1.5 dark:border-zinc-800">
				{metrics.map((metric) => (
					<div key={metric.label} className="contents">
						<dt
							className={
								metric.primary
									? "font-medium text-zinc-700 dark:text-zinc-200"
									: "text-zinc-500 dark:text-zinc-400"
							}
						>
							{metric.label}
						</dt>
						<dd
							className={`text-right tabular-nums ${
								metric.primary
									? "font-semibold text-zinc-900 dark:text-zinc-100"
									: "text-zinc-700 dark:text-zinc-300"
							}`}
						>
							{metric.value}
						</dd>
					</div>
				))}
			</dl>
			{clickable ? (
				<div className="mt-1.5 text-[11px] text-zinc-400 dark:text-zinc-500">
					Click dot to open player details
				</div>
			) : null}
		</div>
	);
}

function renderScatterDot(
	props: ScatterShapeProps & { fill?: string; fillOpacity?: number },
	highlightRing: boolean,
	isClickable: boolean,
) {
	const { cx, cy, fill, fillOpacity, payload } = props;
	if (
		typeof cx !== "number" ||
		typeof cy !== "number" ||
		!Number.isFinite(cx) ||
		!Number.isFinite(cy)
	) {
		return <g />;
	}
	const point = payload as ScatterPoint | undefined;
	const isHighlighted =
		highlightRing && Boolean(point?.isOwned || point?.isShortlisted);
	const radius = isHighlighted ? 6 : 5;
	const stroke = isHighlighted
		? "var(--chart-tooltip-text)"
		: "var(--chart-tooltip-bg)";
	const strokeWidth = isHighlighted ? 2 : 1;

	return (
		<circle
			cx={cx}
			cy={cy}
			r={radius}
			className="scatter-dot"
			fill={fill}
			fillOpacity={isHighlighted ? 0.95 : (fillOpacity ?? 0.8)}
			stroke={stroke}
			strokeWidth={strokeWidth}
			style={isClickable ? { cursor: "pointer" } : undefined}
		/>
	);
}

// Pre-build stable module-level shape renderers so hovering or re-rendering
// never allocates per-series closures or forces Recharts to remount dots.
function createScatterDotRenderer(
	highlightRing: boolean,
	isClickable: boolean,
) {
	return function ScatterDotShape(
		props: ScatterShapeProps & { fill?: string; fillOpacity?: number },
	) {
		return renderScatterDot(props, highlightRing, isClickable);
	};
}

const SCATTER_DOT_SHAPES = {
	plain: createScatterDotRenderer(false, false),
	clickable: createScatterDotRenderer(false, true),
	highlighted: createScatterDotRenderer(true, false),
	highlightedClickable: createScatterDotRenderer(true, true),
} as const;

function extractScatterPoint(item: ScatterPointItem): ScatterPoint | undefined {
	const point = (item?.payload ?? item) as ScatterPoint | undefined;
	return point && typeof point.element === "number" ? point : undefined;
}

export const FormScatterPlot = memo(function FormScatterPlot({
	mode,
	xptsHorizon = 1,
	series,
	xDomain,
	yDomain,
	xTicks,
	xAxisLabel,
	yAxisLabel,
	referenceLines,
	highlightRing,
	onPlayerClick,
}: FormScatterPlotProps) {
	const isClickable = Boolean(onPlayerClick);
	const dotShape = highlightRing
		? isClickable
			? SCATTER_DOT_SHAPES.highlightedClickable
			: SCATTER_DOT_SHAPES.highlighted
		: isClickable
			? SCATTER_DOT_SHAPES.clickable
			: SCATTER_DOT_SHAPES.plain;

	const handlePointClick = useCallback(
		(item: ScatterPointItem) => {
			if (!onPlayerClick) {
				return;
			}
			const point = extractScatterPoint(item);
			if (point) {
				onPlayerClick(point.element);
			}
		},
		[onPlayerClick],
	);

	return (
		<ResponsiveContainer width="100%" height={340} debounce={50}>
			<ScatterChart margin={{ top: 12, right: 20, bottom: 28, left: 16 }}>
				<CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
				<XAxis
					type="number"
					dataKey="x"
					domain={xDomain}
					ticks={xTicks}
					stroke="var(--chart-axis)"
					tick={{ fontSize: 11, fill: "var(--chart-axis)" }}
					tickFormatter={(value: number) => formatAxisTick(mode, "x", value)}
					label={{
						value: xAxisLabel,
						position: "insideBottom",
						offset: -16,
						style: {
							textAnchor: "middle",
							fontSize: 12,
							fill: "var(--chart-axis)",
						},
					}}
				/>
				<YAxis
					type="number"
					dataKey="y"
					domain={yDomain}
					width={52}
					stroke="var(--chart-axis)"
					tick={{ fontSize: 11, fill: "var(--chart-axis)" }}
					tickFormatter={(value: number) => formatAxisTick(mode, "y", value)}
					label={{
						value: yAxisLabel,
						angle: -90,
						position: "insideLeft",
						offset: -4,
						style: {
							textAnchor: "middle",
							fontSize: 12,
							fill: "var(--chart-axis)",
						},
					}}
				/>
				{referenceLines.diagonalMax !== undefined ? (
					<ReferenceLine
						segment={[
							{ x: 0, y: 0 },
							{ x: referenceLines.diagonalMax, y: referenceLines.diagonalMax },
						]}
						stroke="var(--chart-ref)"
						strokeDasharray="4 4"
					/>
				) : null}
				{referenceLines.x !== undefined ? (
					<ReferenceLine
						x={referenceLines.x}
						stroke="var(--chart-ref)"
						strokeDasharray="4 4"
					/>
				) : null}
				{referenceLines.y !== undefined ? (
					<ReferenceLine
						y={referenceLines.y}
						stroke="var(--chart-ref)"
						strokeDasharray="4 4"
					/>
				) : null}
				<Tooltip
					content={
						<ScatterTooltip
							mode={mode}
							xptsHorizon={xptsHorizon}
							clickable={isClickable}
						/>
					}
					cursor={{ stroke: "var(--chart-ref)", strokeDasharray: "3 3" }}
					wrapperStyle={{ pointerEvents: "none" }}
				/>
				{series.map((group) => (
					<Scatter
						key={group.key}
						name={group.label}
						data={group.points}
						fill={group.colour}
						fillOpacity={group.opacity}
						cursor={isClickable ? "pointer" : undefined}
						isAnimationActive={false}
						onClick={handlePointClick}
						shape={dotShape}
					/>
				))}
			</ScatterChart>
		</ResponsiveContainer>
	);
});

export const FormScatterExpanded = memo(function FormScatterExpanded({
	players,
	mode,
	onModeChange,
	xptsHorizon,
	onXptsHorizonChange,
	onCollapse,
	onPlayerClick,
	ownedElements,
	shortlist,
	PlotComponent = FormScatterPlot,
}: FormScatterExpandedProps) {
	const [colourBy, setColourBy] = useState<ScatterColourBy>("position");

	const shortlistSet = useMemo(() => new Set(shortlist), [shortlist]);
	const hasSquadContext = ownedElements.size > 0 || shortlist.length > 0;
	const effectiveColourBy: ScatterColourBy = hasSquadContext
		? colourBy
		: "position";

	const modeConfig =
		MODE_OPTIONS.find((option) => option.value === mode) ?? MODE_OPTIONS[0];
	const yAxisLabel =
		mode === "xpts"
			? `Expected Points (${xptsHorizon} GW)`
			: modeConfig.yAxisLabel;

	const points = useMemo(
		() =>
			buildScatterPoints(
				players,
				mode,
				xptsHorizon,
				ownedElements,
				shortlistSet,
			),
		[players, mode, xptsHorizon, ownedElements, shortlistSet],
	);

	const { series, legendItems } = useMemo(
		() => buildSeries(points, effectiveColourBy),
		[points, effectiveColourBy],
	);

	const hasHighlightedPlottedPoint = useMemo(
		() => points.some((point) => point.isOwned || point.isShortlisted),
		[points],
	);

	const geometry = useMemo(
		() => (points.length > 0 ? computePlotGeometry(points, mode) : null),
		[points, mode],
	);

	const header = (
		<div className="flex flex-wrap items-start justify-between gap-3">
			<div>
				<h2
					id="form-scatter-title"
					className="font-medium text-sm text-zinc-700 dark:text-zinc-200"
				>
					{modeConfig.label}
				</h2>
				<p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
					{onPlayerClick
						? `${modeConfig.subtitle} Click any dot for details.`
						: modeConfig.subtitle}
				</p>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<fieldset className="inline-flex min-w-0 flex-wrap rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
					<legend className="sr-only">Chart Mode</legend>
					{MODE_OPTIONS.map((option) => (
						<button
							key={option.value}
							type="button"
							aria-pressed={mode === option.value}
							className={`rounded px-2.5 py-1 font-medium text-xs ${
								mode === option.value
									? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
									: "text-zinc-600 hover:bg-white hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
							}`}
							onClick={() => onModeChange(option.value)}
						>
							{option.label}
						</button>
					))}
				</fieldset>
				{mode === "xpts" ? (
					<fieldset className="inline-flex min-w-0 items-center rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
						<legend className="sr-only">Horizon</legend>
						<span
							aria-hidden="true"
							className="px-1.5 font-medium text-xs text-zinc-500 dark:text-zinc-400"
						>
							Horizon
						</span>
						{XPTS_HORIZONS.map((option) => (
							<button
								key={option}
								type="button"
								aria-pressed={xptsHorizon === option}
								className={`rounded px-2 py-1 font-medium text-xs ${
									xptsHorizon === option
										? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
										: "text-zinc-600 hover:bg-white hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
								}`}
								onClick={() => onXptsHorizonChange(option)}
							>
								{option} GW
							</button>
						))}
					</fieldset>
				) : null}
				<button
					type="button"
					aria-controls={CHART_BODY_ID}
					aria-expanded={true}
					className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-medium text-xs text-zinc-700 hover:border-zinc-300 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
					onClick={onCollapse}
				>
					Hide Chart
				</button>
			</div>
		</div>
	);

	// Keep a stable footprint when empty rather than unmounting; collapsing is
	// the only intentional way to reclaim this vertical space.
	if (points.length === 0 || geometry === null) {
		const emptyMessage =
			mode === "xpts" && players.length > 0
				? `Expected points for ${xptsHorizon} GW are unavailable for the current filter.`
				: "No qualifying players for this mode and filter.";
		return (
			<section
				aria-labelledby="form-scatter-title"
				className="mb-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
			>
				{header}
				<section
					id={CHART_BODY_ID}
					aria-label="Attacking Form Scatter Chart"
					className="mt-3 flex h-[340px] items-center justify-center text-sm text-zinc-400 dark:text-zinc-500"
				>
					{emptyMessage}
				</section>
			</section>
		);
	}

	return (
		<section
			aria-labelledby="form-scatter-title"
			className="mb-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
		>
			{header}
			<section
				id={CHART_BODY_ID}
				aria-label="Attacking Form Scatter Chart"
				className="mt-3"
			>
				<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600 dark:text-zinc-300">
						{legendItems.map((item) => (
							<span key={item.key} className="flex items-center gap-1.5">
								<span
									aria-hidden="true"
									className="size-2.5 rounded-full"
									style={{
										backgroundColor: item.colour,
										opacity: item.opacity,
									}}
								/>
								{item.label}
							</span>
						))}
						{effectiveColourBy === "position" && hasHighlightedPlottedPoint ? (
							<span className="flex items-center gap-1.5">
								<span
									aria-hidden="true"
									className="size-2.5 rounded-full border-2 border-zinc-900 bg-white dark:border-zinc-100 dark:bg-zinc-900"
								/>
								In Squad / Shortlist
							</span>
						) : null}
						{geometry.referenceLabel ? (
							<span className="flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
								<span
									aria-hidden="true"
									className="w-4 border-zinc-400 border-t border-dashed dark:border-zinc-500"
								/>
								{geometry.referenceLabel}
							</span>
						) : null}
					</div>
					{hasSquadContext ? (
						<fieldset className="inline-flex min-w-0 items-center rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
							<legend className="sr-only">Colour By</legend>
							{(
								[
									["position", "Position"],
									["squad", "Squad / Shortlist"],
								] as const
							).map(([value, label]) => (
								<button
									key={value}
									type="button"
									aria-pressed={effectiveColourBy === value}
									className={`rounded px-2 py-0.5 font-medium text-xs ${
										effectiveColourBy === value
											? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
											: "text-zinc-600 hover:bg-white hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
									}`}
									onClick={() => setColourBy(value)}
								>
									{label}
								</button>
							))}
						</fieldset>
					) : null}
				</div>
				<ErrorBoundary
					resetKey={`${mode}-${xptsHorizon}`}
					title="Unable to load Attacking Form Chart"
				>
					<PlotComponent
						mode={mode}
						xptsHorizon={xptsHorizon}
						series={series}
						xDomain={geometry.xDomain}
						yDomain={geometry.yDomain}
						xTicks={geometry.xTicks}
						xAxisLabel={modeConfig.xAxisLabel}
						yAxisLabel={yAxisLabel}
						referenceLines={geometry.referenceLines}
						highlightRing={effectiveColourBy === "position" && hasSquadContext}
						onPlayerClick={onPlayerClick}
					/>
				</ErrorBoundary>
			</section>
		</section>
	);
});
