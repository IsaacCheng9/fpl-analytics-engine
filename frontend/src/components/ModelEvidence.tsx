import {
	type KeyboardEvent,
	type ReactNode,
	useId,
	useRef,
	useState,
} from "react";
import type {
	ClubFormValidation,
	DefconProbabilityValidation,
	ExpectedPointsSignalValidation,
	ExpectedPointsValidation,
	FormValidation,
} from "../api";
import {
	DEFAULT_EXPECTED_POINTS_HORIZON,
	DEFAULT_FORM_HORIZON,
	DEFCON_EVIDENCE_START_SEASON,
	EVIDENCE_MIN_LIVE_GW,
	EXPECTED_POINTS_HORIZONS,
	FORM_EVIDENCE_START_SEASON,
	FORM_HORIZONS,
	seasonHasDefcon,
	seasonHasMatchContext,
} from "../lib/evidenceSeason";
import { fmtDelta, fmtNum } from "../lib/format";
import { fieldClass, labelClass } from "../styles";
import {
	CalibrationChart,
	isSmallBucket,
	MIN_BUCKET_PREDICTIONS,
} from "./CalibrationChart";
import { InfoTooltip } from "./InfoTooltip";

type Tone = "good" | "bad" | "neutral";
type EvidenceModelTab = "xpts" | "form" | "defcon" | "club";
type VerdictAccent = "positive" | "mixed" | "negative" | "muted";

const MODEL_TABS: ReadonlyArray<{ id: EvidenceModelTab; label: string }> = [
	{ id: "xpts", label: "Expected Points" },
	{ id: "form", label: "Form & Minutes" },
	{ id: "defcon", label: "DefCon Calibration" },
	{ id: "club", label: "Club Form" },
];

const VERDICT_ACCENT_STYLES: Record<
	VerdictAccent,
	{ border: string; badge: string }
> = {
	positive: {
		border: "border-t-2 border-t-emerald-500 dark:border-t-emerald-400",
		badge:
			"bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200/80 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70",
	},
	mixed: {
		border: "border-t-2 border-t-amber-500 dark:border-t-amber-400",
		badge:
			"bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70",
	},
	negative: {
		border: "border-t-2 border-t-rose-500 dark:border-t-rose-400",
		badge:
			"bg-rose-50 text-rose-800 ring-1 ring-rose-200/80 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70",
	},
	muted: {
		border: "border-t-2 border-t-zinc-300 dark:border-t-zinc-600",
		badge:
			"bg-zinc-100 text-zinc-600 ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700",
	},
};

export interface VerdictItem {
	tab: EvidenceModelTab;
	badge: string;
	headline: string;
	summary: string;
	accent: VerdictAccent;
}

export interface VerdictInput {
	season: string;
	hasDefcon: boolean;
	hasMatchContext: boolean;
	expectedPointsValidation: ExpectedPointsValidation | undefined;
	expectedPointsHorizon: number;
	formValidation: FormValidation | undefined;
	formHorizon: number;
	defconValidation: DefconProbabilityValidation | undefined;
	clubValidation: ClubFormValidation[];
}

// Persistence at or above 15% indicates meaningful carry-forward rather than
// pure mean reversion; ECE at or below 0.03 indicates tight calibration.
const PERSISTENCE_THRESHOLD = 0.15;
const DEFCON_WELL_CALIBRATED_ECE = 0.03;

function finiteOrNull(value: number | null | undefined): number | null {
	return value != null && Number.isFinite(value) ? value : null;
}

function buildExpectedPointsVerdict({
	season,
	hasMatchContext,
	expectedPointsValidation,
	expectedPointsHorizon,
}: Pick<
	VerdictInput,
	| "season"
	| "hasMatchContext"
	| "expectedPointsValidation"
	| "expectedPointsHorizon"
>): VerdictItem {
	if (!hasMatchContext) {
		return {
			tab: "xpts",
			badge: "Unavailable",
			headline: `Expected points unavailable for ${season}`,
			accent: "muted",
			summary: `N/A for ${season}; per-fixture match data starts in ${FORM_EVIDENCE_START_SEASON}.`,
		};
	}

	const horizonUsed =
		expectedPointsValidation?.horizon ?? expectedPointsHorizon;
	const signals = expectedPointsValidation?.signals ?? [];
	const xptsRow = signals.find((row) => row.signal === "expected_points");
	const xgiRow = signals.find((row) => row.signal === "projected_xgi");
	const xptsCorr = finiteOrNull(xptsRow?.rank_correlation);
	const xgiCorr = finiteOrNull(xgiRow?.rank_correlation);
	const pairAcc = finiteOrNull(xptsRow?.pair_accuracy);

	if (
		expectedPointsValidation == null ||
		expectedPointsValidation.n_gameweeks <= 0 ||
		xptsCorr == null
	) {
		return {
			tab: "xpts",
			badge: "Pending",
			headline: "Expected points backtest pending",
			accent: "muted",
			summary: `No scored gameweeks yet for the ${horizonUsed} GW horizon in ${season}.`,
		};
	}

	const comparisonPart =
		xgiCorr != null ? ` vs ${fmtNum(xgiCorr, 3)} for Projected xGI` : "";
	const pairPart =
		pairAcc != null
			? `, with ${fmtRate(pairAcc)} DEF-vs-Attacker pair accuracy`
			: "";
	const summary = `${fmtNum(xptsCorr, 3)} rank correlation${comparisonPart}${pairPart} (${horizonUsed} GW).`;

	if (xgiCorr != null) {
		if (xptsCorr > xgiCorr) {
			return {
				tab: "xpts",
				badge: "Works",
				headline: "Expected points beat projected xGI",
				accent: "positive",
				summary,
			};
		}
		if (xptsCorr < xgiCorr) {
			return {
				tab: "xpts",
				badge: "Mixed",
				headline: "Expected points trail projected xGI",
				accent: "mixed",
				summary,
			};
		}
		return {
			tab: "xpts",
			badge: "Mixed",
			headline: "Expected points match projected xGI",
			accent: "mixed",
			summary,
		};
	}

	return xptsCorr > 0
		? {
				tab: "xpts",
				badge: "Works",
				headline: "Expected points correlate with realised points",
				accent: "positive",
				summary,
			}
		: {
				tab: "xpts",
				badge: "Mixed",
				headline: "Expected points show no positive correlation",
				accent: "mixed",
				summary,
			};
}

function buildFormVerdict({
	season,
	hasMatchContext,
	formValidation,
	formHorizon,
}: Pick<
	VerdictInput,
	"season" | "hasMatchContext" | "formValidation" | "formHorizon"
>): VerdictItem {
	if (!hasMatchContext) {
		return {
			tab: "form",
			badge: "Unavailable",
			headline: `Form and minutes unavailable for ${season}`,
			accent: "muted",
			summary: `N/A for ${season}; expected stats start in ${FORM_EVIDENCE_START_SEASON}.`,
		};
	}

	const horizonUsed = formValidation?.horizon ?? formHorizon;
	const minutesP = finiteOrNull(formValidation?.minutes_persistence);
	const swingP = finiteOrNull(formValidation?.swing_persistence);

	if (
		formValidation == null ||
		formValidation.n_gameweeks <= 0 ||
		(minutesP == null && swingP == null)
	) {
		return {
			tab: "form",
			badge: "Pending",
			headline: "Form and minutes backtest pending",
			accent: "muted",
			summary: `Not enough scored gameweeks yet in ${season} to measure swing persistence.`,
		};
	}

	if (minutesP != null && swingP != null) {
		const minutesPersists = minutesP >= PERSISTENCE_THRESHOLD;
		const xgiPersists = swingP >= PERSISTENCE_THRESHOLD;
		const summary = `${fmtSignedRate(minutesP)} of recent minutes swings carry forward, while ${fmtSignedRate(swingP)} of xGI/90 swings persist (${horizonUsed} GW).`;

		if (minutesPersists && !xgiPersists) {
			return {
				tab: "form",
				badge: "Mixed",
				headline: "Minutes persist, xGI swings revert",
				accent: "mixed",
				summary,
			};
		}
		if (minutesPersists && xgiPersists) {
			return {
				tab: "form",
				badge: "Works",
				headline: "Both minutes and xGI swings persist",
				accent: "positive",
				summary,
			};
		}
		if (!minutesPersists && xgiPersists) {
			return {
				tab: "form",
				badge: "Mixed",
				headline: "xGI swings persist, minutes revert",
				accent: "mixed",
				summary,
			};
		}
		return {
			tab: "form",
			badge: "Mixed",
			headline: "Neither minutes nor xGI swings persist",
			accent: "mixed",
			summary,
		};
	}

	if (minutesP != null) {
		const minutesPersists = minutesP >= PERSISTENCE_THRESHOLD;
		return {
			tab: "form",
			badge: "Mixed",
			headline: minutesPersists
				? "Recent minutes swings persist"
				: "Recent minutes swings revert",
			accent: "mixed",
			summary: `${fmtSignedRate(minutesP)} of recent minutes swings carry forward (${horizonUsed} GW); xGI/90 swing persistence has too few samples yet.`,
		};
	}

	const xgiPersists = (swingP as number) >= PERSISTENCE_THRESHOLD;
	return {
		tab: "form",
		badge: "Mixed",
		headline: xgiPersists
			? "Recent xGI swings persist"
			: "Recent xGI swings revert",
		accent: "mixed",
		summary: `${fmtSignedRate(swingP)} of recent xGI/90 swings persist (${horizonUsed} GW); minutes persistence has too few samples yet.`,
	};
}

function buildDefconVerdict({
	season,
	hasDefcon,
	defconValidation,
}: Pick<
	VerdictInput,
	"season" | "hasDefcon" | "defconValidation"
>): VerdictItem {
	if (!hasDefcon) {
		return {
			tab: "defcon",
			badge: "Unavailable",
			headline: `DefCon backtest unavailable for ${season}`,
			accent: "muted",
			summary: `N/A for ${season}; FPL introduced defensive contribution points in ${DEFCON_EVIDENCE_START_SEASON}.`,
		};
	}

	const brier = finiteOrNull(defconValidation?.model_brier);
	const ece = finiteOrNull(defconValidation?.model_ece);

	if (
		defconValidation == null ||
		defconValidation.n_predictions <= 0 ||
		(brier == null && ece == null)
	) {
		return {
			tab: "defcon",
			badge: "Pending",
			headline: "DefCon calibration pending",
			accent: "muted",
			summary: `No scored gameweeks yet in ${season}; calibration starts once GW2 is complete.`,
		};
	}

	const predictionsText = `${fmtNum(defconValidation.n_predictions, 0)} predictions`;
	const summary =
		brier != null && ece != null
			? `Calibrated Count Brier ${fmtNum(brier, 3)} with ${fmtNum(ece, 3)} calibration error (ECE) across ${predictionsText}.`
			: brier != null
				? `Calibrated Count Brier ${fmtNum(brier, 3)} across ${predictionsText}.`
				: `Calibration error (ECE) ${fmtNum(ece, 3)} across ${predictionsText}.`;

	if (ece != null && ece <= DEFCON_WELL_CALIBRATED_ECE) {
		return {
			tab: "defcon",
			badge: "Calibrated",
			headline: "DefCon is well-calibrated",
			accent: "positive",
			summary,
		};
	}
	if (ece != null) {
		return {
			tab: "defcon",
			badge: "Mixed",
			headline: "DefCon calibration error is elevated",
			accent: "mixed",
			summary,
		};
	}
	return {
		tab: "defcon",
		badge: "Mixed",
		headline: "DefCon calibration error unavailable",
		accent: "mixed",
		summary,
	};
}

function buildClubVerdict({
	season,
	hasMatchContext,
	clubValidation,
}: Pick<
	VerdictInput,
	"season" | "hasMatchContext" | "clubValidation"
>): VerdictItem {
	if (!hasMatchContext) {
		return {
			tab: "club",
			badge: "Unavailable",
			headline: `Club form unavailable for ${season}`,
			accent: "muted",
			summary: `N/A for ${season}; per-fixture club data starts in ${FORM_EVIDENCE_START_SEASON}.`,
		};
	}

	const xgClubRow = clubValidation.find(
		(row) => row.target === "future_xg_per_match",
	);
	const xgcClubRow = clubValidation.find(
		(row) => row.target === "future_xgc_per_match",
	);
	const xgMaePct =
		xgClubRow != null && xgClubRow.n_predictions > 0
			? finiteOrNull(xgClubRow.mae_improvement_pct)
			: null;
	const xgcMaePct =
		xgcClubRow != null && xgcClubRow.n_predictions > 0
			? finiteOrNull(xgcClubRow.mae_improvement_pct)
			: null;

	if (xgMaePct == null && xgcMaePct == null) {
		return {
			tab: "club",
			badge: "Pending",
			headline: "Club form backtest pending",
			accent: "muted",
			summary: `Not enough scored gameweeks yet in ${season} to test recent club form against the season baseline.`,
		};
	}

	if (xgMaePct != null) {
		if (xgMaePct <= 0) {
			const xgcPart =
				xgcMaePct != null ? ` (xGC ${fmtSignedRate(xgcMaePct)})` : "";
			return {
				tab: "club",
				badge: "Context only",
				headline: "Recent club form does not beat the season baseline",
				accent: "negative",
				summary: `Future Club xG MAE shifts by ${fmtSignedRate(xgMaePct)}${xgcPart}, so club form is kept for context rather than xPts weighting.`,
			};
		}
		if (xgcMaePct != null && xgcMaePct > 0) {
			return {
				tab: "club",
				badge: "Works",
				headline: "Recent club form beats the season baseline",
				accent: "positive",
				summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)} (xGC ${fmtSignedRate(xgcMaePct)}) versus the season-to-date baseline.`,
			};
		}
		if (xgcMaePct != null) {
			return {
				tab: "club",
				badge: "Mixed",
				headline: "Recent club form improves xG but not xGC",
				accent: "mixed",
				summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)}, while xGC MAE shifts by ${fmtSignedRate(xgcMaePct)} versus the season-to-date baseline.`,
			};
		}
		return {
			tab: "club",
			badge: "Works",
			headline: "Recent club form improves Future Club xG",
			accent: "positive",
			summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)} versus the season-to-date baseline.`,
		};
	}

	const onlyXgcMaePct = xgcMaePct as number;
	if (onlyXgcMaePct > 0) {
		return {
			tab: "club",
			badge: "Works",
			headline: "Recent club form improves Future Club xGC",
			accent: "positive",
			summary: `Future Club xGC MAE improves by ${fmtSignedRate(onlyXgcMaePct)} versus the season-to-date baseline.`,
		};
	}
	return {
		tab: "club",
		badge: "Context only",
		headline: "Recent club form does not beat the season baseline",
		accent: "negative",
		summary: `Future Club xGC MAE shifts by ${fmtSignedRate(onlyXgcMaePct)}, so club form is kept for context rather than xPts weighting.`,
	};
}

// Derive each Research verdict card's badge, accent, headline, and summary
// strictly from season coverage flags and loaded backtest metrics.
export function buildVerdictItems(input: VerdictInput): VerdictItem[] {
	return [
		buildExpectedPointsVerdict(input),
		buildFormVerdict(input),
		buildDefconVerdict(input),
		buildClubVerdict(input),
	];
}

function VerdictCard({
	item,
	isActive,
	onSelect,
}: {
	item: VerdictItem;
	isActive: boolean;
	onSelect: () => void;
}) {
	const accentStyle = VERDICT_ACCENT_STYLES[item.accent];
	return (
		<button
			type="button"
			aria-current={isActive ? "true" : undefined}
			onClick={onSelect}
			className={`flex h-full cursor-pointer flex-col rounded-md border p-3.5 text-left focus-visible:outline-2 focus-visible:outline-sky-500 ${accentStyle.border} ${
				isActive
					? "border-zinc-400 bg-zinc-50/80 ring-1 ring-zinc-300 dark:border-zinc-500 dark:bg-zinc-900 dark:ring-zinc-600"
					: "border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700 dark:hover:bg-zinc-800/40"
			}`}
		>
			<div>
				<div className="flex items-center justify-between gap-2">
					<span
						className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium text-[11px] ${accentStyle.badge}`}
					>
						{item.badge}
					</span>
					<span
						className={`font-medium text-[11px] ${
							isActive
								? "text-zinc-700 dark:text-zinc-200"
								: "text-zinc-500 dark:text-zinc-400"
						}`}
					>
						{isActive ? "Viewing" : "Inspect"}
					</span>
				</div>
				<div className="mt-2 font-semibold text-sm text-zinc-900 leading-snug dark:text-zinc-100">
					{item.headline}
				</div>
				<p className="mt-1.5 text-xs text-zinc-600 leading-relaxed dark:text-zinc-400">
					{item.summary}
				</p>
			</div>
		</button>
	);
}

function ModelTabPanel({
	baseId,
	tabId,
	isActive,
	children,
}: {
	baseId: string;
	tabId: EvidenceModelTab;
	isActive: boolean;
	children: ReactNode;
}) {
	return (
		<div
			id={`${baseId}-panel-${tabId}`}
			role="tabpanel"
			aria-labelledby={`${baseId}-tab-${tabId}`}
			// biome-ignore lint/a11y/noNoninteractiveTabindex: WAI-ARIA tabs pattern makes the active tabpanel focusable.
			tabIndex={0}
			hidden={!isActive}
		>
			{children}
		</div>
	);
}

function fmtRate(value: number | null | undefined): string {
	return value == null ? "-" : `${(value * 100).toFixed(1)}%`;
}

// Persistence sits near zero by design, so reuse fmtDelta to avoid "-0.0%".
function fmtSignedRate(value: number | null | undefined): string {
	return value == null ? "-" : `${fmtDelta(value * 100, 1)}%`;
}

function fmtSignedNum(value: number | null | undefined): string {
	if (value == null) {
		return "-";
	}
	const sign = value > 0 ? "+" : "";
	return `${sign}${value.toFixed(3)}`;
}

function toneFromValue(value: number | null | undefined): Tone {
	if (value == null || value === 0) {
		return "neutral";
	}
	return value > 0 ? "good" : "bad";
}

function toneClass(tone: Tone): string {
	if (tone === "good") {
		return "text-emerald-700 dark:text-emerald-400";
	}
	if (tone === "bad") {
		return "text-red-700 dark:text-red-400";
	}
	return "text-zinc-700 dark:text-zinc-200";
}

function targetLabel(target: string): string {
	if (target === "future_xg_per_match") {
		return "Future Club xG";
	}
	if (target === "future_xgc_per_match") {
		return "Future Club xGC";
	}
	return target;
}

// Identify the winning metric across at least two finite rows with a real
// spread, so a lone row or all-equal table is not labelled Best.
export function bestMetricValue(
	values: Array<number | null | undefined>,
	direction: "highest" | "lowest",
): number | null {
	const finite = values.filter(
		(value): value is number => value != null && Number.isFinite(value),
	);
	if (finite.length < 2) {
		return null;
	}
	const min = Math.min(...finite);
	const max = Math.max(...finite);
	if (min === max) {
		return null;
	}
	return direction === "highest" ? max : min;
}

const BEST_ROW_CLASS = "bg-emerald-50/70 dark:bg-emerald-950/30";

function BestPill() {
	return (
		<span className="inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-[11px] text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300">
			Best
		</span>
	);
}

const FORM_SIGNAL_LABELS: Record<string, string> = {
	projected_xgi: "Projected xGI (Default Sort)",
	projected_xgi_season_minutes: "Projected xGI (Ignoring Recent Minutes)",
	est_xgi90: "Est. xGI Per 90",
	season_xgi90: "Season xGI Per 90",
	window_xgi90: "Window xGI Per 90",
	delta_xgi90: "Delta xGI Per 90",
};

// Explain the two projections, which differ only in how minutes are expected.
const FORM_SIGNAL_TOOLTIPS: Record<string, string> = {
	projected_xgi:
		"Estimated xGI per 90 times projected minutes, which use a season-anchored recency blend of last match, EWMA, and season-average minutes per match",
	projected_xgi_season_minutes:
		"The same projection with expected minutes taken from the season average alone, ignoring recent playing time. The gap to the default sort shows what recent minutes add",
};

const MINUTES_FORECAST_LABELS: Record<string, string> = {
	season_mpg: "Season Average Only",
	projected_minutes: "Recency Blend (Projected Mins)",
	window_mpg: "Recent Window Only",
};

const EXPECTED_POINTS_SIGNAL_LABELS: Record<string, string> = {
	available_expected_points: "Expected Points (With Availability)",
	expected_points: "Expected Points (xPts)",
	ep_next: "FPL ep_next",
	projected_xgi: "Projected xGI",
	est_xgi90: "Est. xGI Per 90",
};

function MetricCard({
	label,
	value,
	detail,
	tone = "neutral",
}: {
	label: string;
	value: string;
	detail?: string;
	tone?: Tone;
}) {
	return (
		<div className="rounded-md border border-zinc-200 bg-white px-3 py-3 dark:border-zinc-800 dark:bg-zinc-950/60">
			<div className="font-medium text-xs text-zinc-500 dark:text-zinc-400">
				{label}
			</div>
			<div className={`mt-1 font-semibold text-2xl ${toneClass(tone)}`}>
				{value}
			</div>
			{detail ? (
				<div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
					{detail}
				</div>
			) : null}
		</div>
	);
}

// Explain an empty backtest table rather than leaving bare headers.
function EmptyTableRow({
	columns,
	message,
}: {
	columns: number;
	message: string;
}) {
	return (
		<tr className="border-zinc-100 border-t dark:border-zinc-800">
			<td
				colSpan={columns}
				className="px-3 py-6 text-center text-zinc-500 dark:text-zinc-400"
			>
				{message}
			</td>
		</tr>
	);
}

// Explain why a season has no backtest for a section.
function UnavailableSeasonNote({
	season,
	reason,
	startSeason = DEFCON_EVIDENCE_START_SEASON,
}: {
	season: string;
	reason: string;
	startSeason?: string;
}) {
	return (
		<p className="rounded-md border border-zinc-300 border-dashed px-3 py-6 text-center text-sm text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
			Not available for {season}. {reason} Choose {startSeason} or later to see
			this backtest.
		</p>
	);
}

function FormSignalSection({
	validation,
	className,
	isLoading,
	selectedHorizon,
	onHorizonChange,
}: {
	validation: FormValidation | undefined;
	className: string;
	isLoading: boolean;
	selectedHorizon: number;
	onHorizonChange: (horizon: number) => void;
}) {
	const formWindow = validation?.window ?? 5;
	const horizon = validation?.horizon ?? DEFAULT_FORM_HORIZON;
	const isSingleGw = horizon === 1;
	const nextGameweeks = isSingleGw
		? "next gameweek"
		: `next ${horizon} gameweeks`;
	const followingGameweeks = isSingleGw
		? "following gameweek"
		: `following ${horizon} gameweeks`;
	const topPrefix = isSingleGw ? "Next-GW" : `Next-${horizon}`;
	// Mirror the backend's minimum later minutes, which shrink with the horizon.
	const minFutureMinutes = Math.min(180, 45 * horizon);
	const topK = validation?.top_k ?? 20;
	const signals = validation?.signals ?? [];
	const forecasts = validation?.minutes_forecast ?? [];
	const bestSignalCorrelation = bestMetricValue(
		signals.map((row) => row.mean_rank_correlation),
		"highest",
	);
	const bestForecastMae = bestMetricValue(
		forecasts.map((row) => row.mean_absolute_error),
		"lowest",
	);
	// The first as-of gameweek scored is the one after the window first fits,
	// and it needs the following horizon of results.
	const firstCompleteGw = formWindow + 1 + horizon;
	const swingInterval =
		validation?.swing_persistence == null
			? "Not enough scored gameweeks yet"
			: validation.swing_persistence_low == null ||
					validation.swing_persistence_high == null
				? "Too few gameweeks for an interval"
				: `95% interval ${fmtSignedRate(validation.swing_persistence_low)} to ${fmtSignedRate(validation.swing_persistence_high)}`;
	const topTooltip = (stat: string) =>
		`Mean ${stat} per player over the ${nextGameweeks} among each signal's top ${topK} picks, averaged across as-of gameweeks.`;
	return (
		<section aria-busy={isLoading} className={className}>
			<div className="mb-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h3 className="font-semibold text-base">Player Form Signals</h3>
					<fieldset className="flex items-center gap-1">
						<legend className="sr-only">Form Backtest Horizon</legend>
						<span
							aria-hidden="true"
							className="mr-1 font-medium text-xs text-zinc-500 dark:text-zinc-400"
						>
							Horizon
						</span>
						{FORM_HORIZONS.map((option) => (
							<button
								key={option}
								type="button"
								aria-pressed={option === selectedHorizon}
								title={`Score each signal over the next ${option === 1 ? "gameweek" : `${option} gameweeks`}`}
								className={`cursor-pointer rounded-md px-2.5 py-1 font-medium text-xs focus-visible:outline-2 focus-visible:outline-sky-500 ${
									option === selectedHorizon
										? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
										: "text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
								}`}
								onClick={() => onHorizonChange(option)}
							>
								{option} GW
							</button>
						))}
					</fieldset>
				</div>
				<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
					After each as-of gameweek, every signal ranks the same outfield
					players – those with 450+ season minutes and some minutes in the
					window – then is scored on their xGI over the {nextGameweeks}.
					Persistence is the share of a recent swing above or below the season
					rate that carried forward: 100% means it fully persisted, 0% means
					players reverted. The xGI swing counts only players with 270+ window
					minutes and {minFutureMinutes}+ later minutes, so both sides are real
					rates. The minutes forecasts compare three ways to expect a player's
					minutes per match: the season average, the recent window, and the
					season-anchored recency blend that Projected Mins uses.
				</p>
			</div>
			<div className="grid gap-3 sm:grid-cols-3">
				<MetricCard
					label="Recent xGI Per 90 Swing That Persists"
					value={fmtSignedRate(validation?.swing_persistence)}
					detail={swingInterval}
				/>
				<MetricCard
					label="Recent Minutes Swing That Persists"
					value={fmtSignedRate(validation?.minutes_persistence)}
					detail="Minutes per match, window versus season"
				/>
				<MetricCard
					label="Predictions"
					value={fmtNum(validation?.n_predictions, 0)}
					detail={`${fmtNum(validation?.n_gameweeks, 0)} as-of gameweeks`}
				/>
			</div>
			<div className="mt-4 overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
				<table className="w-full min-w-[40rem] border-collapse text-sm">
					<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
						<tr>
							<th className="px-3 py-2 font-medium">Signal</th>
							<th className="px-3 py-2 font-medium">
								<span className="flex items-center gap-1">
									Rank Correlation
									<InfoTooltip
										text={`Mean Spearman correlation between the signal and each player's total xGI over the ${nextGameweeks}, computed per as-of gameweek. Higher means the signal orders players better.`}
									/>
								</span>
							</th>
							<th className="px-3 py-2 font-medium">
								<span className="flex items-center gap-1">
									Top {topK} {topPrefix} xGI
									<InfoTooltip text={topTooltip("xGI")} />
								</span>
							</th>
							<th className="px-3 py-2 font-medium">
								<span className="flex items-center gap-1">
									Top {topK} {topPrefix} Points
									<InfoTooltip text={topTooltip("points")} />
								</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{signals.length === 0 ? (
							<EmptyTableRow
								columns={4}
								message={`No gameweeks can be scored yet. Each needs the ${followingGameweeks} of results, so results start once GW${firstCompleteGw} is complete.`}
							/>
						) : null}
						{signals.map((row) => {
							const isBest =
								bestSignalCorrelation !== null &&
								row.mean_rank_correlation === bestSignalCorrelation;
							return (
								<tr
									key={row.signal}
									className={`border-zinc-100 border-t dark:border-zinc-800 ${
										isBest ? BEST_ROW_CLASS : ""
									}`}
								>
									<th className="px-3 py-2 text-left font-medium text-zinc-700 dark:text-zinc-200">
										<span className="flex items-center gap-1.5">
											<span>
												{FORM_SIGNAL_LABELS[row.signal] ?? row.signal}
											</span>
											{FORM_SIGNAL_TOOLTIPS[row.signal] ? (
												<InfoTooltip text={FORM_SIGNAL_TOOLTIPS[row.signal]} />
											) : null}
											{isBest ? <BestPill /> : null}
										</span>
									</th>
									<td className="px-3 py-2">
										{fmtNum(row.mean_rank_correlation, 3)}
									</td>
									<td className="px-3 py-2">{fmtNum(row.top_future_xgi, 2)}</td>
									<td className="px-3 py-2">
										{fmtNum(row.top_future_points, 1)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<div className="mt-4 overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
				<table className="w-full min-w-[32rem] border-collapse text-sm">
					<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
						<tr>
							<th className="px-3 py-2 font-medium">Minutes Forecast</th>
							<th className="px-3 py-2 font-medium">
								<span className="flex items-center gap-1">
									Mean Absolute Error (Mins Per Match)
									<InfoTooltip
										text={`Average gap between each forecast and a player's actual minutes per club match over the ${nextGameweeks}, across every scored player whose club plays then, including those who dropped out of the side. Lower is better.`}
									/>
								</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{forecasts.length === 0 ? (
							<EmptyTableRow
								columns={2}
								message="No gameweeks can be scored yet."
							/>
						) : null}
						{forecasts.map((row) => {
							const isBest =
								bestForecastMae !== null &&
								row.mean_absolute_error === bestForecastMae;
							return (
								<tr
									key={row.forecast}
									className={`border-zinc-100 border-t dark:border-zinc-800 ${
										isBest ? BEST_ROW_CLASS : ""
									}`}
								>
									<th className="px-3 py-2 text-left font-medium text-zinc-700 dark:text-zinc-200">
										<span className="flex items-center gap-1.5">
											<span>
												{MINUTES_FORECAST_LABELS[row.forecast] ?? row.forecast}
											</span>
											{isBest ? <BestPill /> : null}
										</span>
									</th>
									<td className="px-3 py-2">
										{fmtNum(row.mean_absolute_error, 1)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
		</section>
	);
}

function ExpectedPointsSignalTable({
	rows,
	topK,
	topPrefix,
	nextGameweeks,
	emptyMessage,
}: {
	rows: ExpectedPointsSignalValidation[];
	topK: number;
	topPrefix: string;
	nextGameweeks: string;
	emptyMessage: string;
}) {
	const bestRankCorrelation = bestMetricValue(
		rows.map((row) => row.rank_correlation),
		"highest",
	);
	return (
		<div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
			<table className="w-full min-w-[42rem] border-collapse text-sm">
				<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
					<tr>
						<th className="px-3 py-2 font-medium">Signal</th>
						<th className="px-3 py-2 font-medium">
							<span className="flex items-center gap-1">
								Rank Correlation
								<InfoTooltip
									text={`Mean Spearman correlation between the signal and each player's realised FPL points over the ${nextGameweeks}, computed per as-of gameweek. Higher means the signal orders players better.`}
								/>
							</span>
						</th>
						<th className="px-3 py-2 font-medium">
							<span className="flex items-center gap-1">
								Top {topK} {topPrefix} Points
								<InfoTooltip
									text={`Mean realised FPL points per player over the ${nextGameweeks} among each signal's top ${topK} picks, averaged across as-of gameweeks.`}
								/>
							</span>
						</th>
						<th className="px-3 py-2 font-medium">
							<span className="flex items-center gap-1">
								DEF vs Attacker Pair Accuracy
								<InfoTooltip
									text={`Share of defender-versus-attacker pairs ordered correctly by realised FPL points over the ${nextGameweeks}. 50% is random; higher means the model balances defensive and attacking scoring better.`}
								/>
							</span>
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.length === 0 ? (
						<EmptyTableRow columns={4} message={emptyMessage} />
					) : null}
					{rows.map((row) => {
						const isBest =
							bestRankCorrelation !== null &&
							row.rank_correlation === bestRankCorrelation;
						return (
							<tr
								key={row.signal}
								className={`border-zinc-100 border-t dark:border-zinc-800 ${
									isBest ? BEST_ROW_CLASS : ""
								}`}
							>
								<th className="px-3 py-2 text-left font-medium text-zinc-700 dark:text-zinc-200">
									<span className="flex items-center gap-1.5">
										<span>
											{EXPECTED_POINTS_SIGNAL_LABELS[row.signal] ?? row.signal}
										</span>
										{isBest ? <BestPill /> : null}
									</span>
								</th>
								<td className="px-3 py-2">{fmtNum(row.rank_correlation, 3)}</td>
								<td className="px-3 py-2">{fmtNum(row.top_points, 1)}</td>
								<td className="px-3 py-2">{fmtRate(row.pair_accuracy)}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

function ExpectedPointsSection({
	validation,
	season,
	hasMatchContext,
	hasDefcon,
	className,
	isLoading,
	selectedHorizon,
	onHorizonChange,
}: {
	validation: ExpectedPointsValidation | undefined;
	season: string;
	hasMatchContext: boolean;
	hasDefcon: boolean;
	className: string;
	isLoading: boolean;
	selectedHorizon: number;
	onHorizonChange: (horizon: number) => void;
}) {
	const horizon = validation?.horizon ?? DEFAULT_EXPECTED_POINTS_HORIZON;
	const isSingleGw = horizon === 1;
	const nextGameweeks = isSingleGw
		? "next gameweek"
		: `next ${horizon} gameweeks`;
	const followingGameweeks = isSingleGw
		? "following gameweek"
		: `following ${horizon} gameweeks`;
	const topPrefix = isSingleGw ? "Next-GW" : `Next-${horizon}`;
	const topK = validation?.top_k ?? 11;
	const signals = validation?.signals ?? [];
	const epNextSignals = validation?.ep_next_signals ?? [];
	const xptsRow = signals.find((row) => row.signal === "expected_points");
	const xgiRow = signals.find((row) => row.signal === "projected_xgi");
	const firstCompleteGw = 6 + horizon;

	return (
		<section aria-busy={isLoading} className={className}>
			<div className="mb-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h3 className="font-semibold text-base">
						Expected Points (xPts) Model
					</h3>
					{hasMatchContext ? (
						<fieldset className="flex items-center gap-1">
							<legend className="sr-only">
								Expected Points Backtest Horizon
							</legend>
							<span
								aria-hidden="true"
								className="mr-1 font-medium text-xs text-zinc-500 dark:text-zinc-400"
							>
								Horizon
							</span>
							{EXPECTED_POINTS_HORIZONS.map((option) => (
								<button
									key={option}
									type="button"
									aria-pressed={option === selectedHorizon}
									title={`Score expected points over the next ${option === 1 ? "gameweek" : `${option} gameweeks`}`}
									className={`cursor-pointer rounded-md px-2.5 py-1 font-medium text-xs focus-visible:outline-2 focus-visible:outline-sky-500 ${
										option === selectedHorizon
											? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
											: "text-zinc-700 ring-1 ring-zinc-300 hover:bg-zinc-50 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
									}`}
									onClick={() => onHorizonChange(option)}
								>
									{option} GW
								</button>
							))}
						</fieldset>
					) : null}
				</div>
				<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
					{hasDefcon
						? `After each as-of gameweek from GW6, every player with 450+ season minutes is projected across the ${nextGameweeks} from point-in-time attacking rates, club xG/xGC, playing-time odds, and calibrated DefCon probabilities, then scored against realised FPL points.`
						: `After each as-of gameweek from GW6, every player with 450+ season minutes is projected across the ${nextGameweeks} from point-in-time attacking rates, club xG/xGC, and playing-time odds, then scored against realised FPL points. DefCon points are excluded because FPL introduced defensive contribution scoring in ${DEFCON_EVIDENCE_START_SEASON}.`}
				</p>
			</div>
			{hasMatchContext ? (
				<>
					<div className="grid gap-3 sm:grid-cols-3">
						<MetricCard
							label="xPts Rank Correlation"
							value={fmtNum(xptsRow?.rank_correlation, 3)}
							detail={
								xgiRow?.rank_correlation != null
									? `vs ${fmtNum(xgiRow.rank_correlation, 3)} Projected xGI`
									: undefined
							}
						/>
						<MetricCard
							label={`Top ${topK} ${topPrefix} Points`}
							value={fmtNum(xptsRow?.top_points, 1)}
							detail={
								xgiRow?.top_points != null
									? `vs ${fmtNum(xgiRow.top_points, 1)} Projected xGI`
									: undefined
							}
						/>
						<MetricCard
							label="Predictions"
							value={fmtNum(validation?.n_predictions, 0)}
							detail={`${fmtNum(validation?.n_gameweeks, 0)} as-of gameweeks`}
						/>
					</div>
					<div className="mt-4">
						<ExpectedPointsSignalTable
							rows={signals}
							topK={topK}
							topPrefix={topPrefix}
							nextGameweeks={nextGameweeks}
							emptyMessage={`No gameweeks can be scored yet. Each needs the ${followingGameweeks} of results, so results start once GW${firstCompleteGw} is complete.`}
						/>
					</div>
					{epNextSignals.length > 0 ? (
						<div className="mt-4">
							<div className="mb-2">
								<h4 className="font-semibold text-sm">
									Vs FPL ep_next (Snapshot-Matched Subset)
								</h4>
								<p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
									{fmtNum(validation?.ep_next_n_predictions, 0)} predictions
									across {fmtNum(validation?.ep_next_n_gameweeks, 0)} as-of
									gameweeks with pre-deadline FPL snapshots. Every signal is
									evaluated on the exact same player rows.
								</p>
							</div>
							<ExpectedPointsSignalTable
								rows={epNextSignals}
								topK={topK}
								topPrefix="Next-GW"
								nextGameweeks="next gameweek"
								emptyMessage="No pre-deadline snapshot comparisons available."
							/>
						</div>
					) : null}
				</>
			) : (
				<UnavailableSeasonNote
					season={season}
					reason={`Per-fixture match and club data start in ${FORM_EVIDENCE_START_SEASON}.`}
					startSeason={FORM_EVIDENCE_START_SEASON}
				/>
			)}
		</section>
	);
}

export function ModelEvidence({
	formValidation,
	expectedPointsValidation,
	defconValidation,
	clubValidation,
	season,
	seasons,
	liveSeason,
	isLoadingSeason = false,
	onSeasonChange,
	formHorizon,
	onFormHorizonChange,
	expectedPointsHorizon,
	onExpectedPointsHorizonChange,
}: {
	formValidation: FormValidation | undefined;
	expectedPointsValidation: ExpectedPointsValidation | undefined;
	defconValidation: DefconProbabilityValidation | undefined;
	clubValidation: ClubFormValidation[];
	season: string;
	seasons: string[];
	liveSeason: string;
	isLoadingSeason?: boolean;
	onSeasonChange: (season: string) => void;
	formHorizon: number;
	onFormHorizonChange: (horizon: number) => void;
	expectedPointsHorizon: number;
	onExpectedPointsHorizonChange: (horizon: number) => void;
}) {
	const [activeTab, setActiveTab] = useState<EvidenceModelTab>("xpts");
	const baseId = useId();
	const tabRefs = useRef<Partial<Record<EvidenceModelTab, HTMLButtonElement>>>(
		{},
	);
	const hasDefcon = seasonHasDefcon(season);
	const hasMatchContext = seasonHasMatchContext(season);
	const clubRows = [...clubValidation].sort((left, right) =>
		targetLabel(left.target).localeCompare(targetLabel(right.target)),
	);
	const calibration = defconValidation?.calibration ?? [];
	const hasSmallBuckets = calibration.some(isSmallBucket);
	// Dim the previous season's results while a newly selected season loads.
	const resultSectionClass = `rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 ${
		isLoadingSeason ? "opacity-60" : ""
	}`;

	const verdicts = buildVerdictItems({
		season,
		hasDefcon,
		hasMatchContext,
		expectedPointsValidation,
		expectedPointsHorizon,
		formValidation,
		formHorizon,
		defconValidation,
		clubValidation,
	});

	function handleTabKeyDown(
		event: KeyboardEvent<HTMLButtonElement>,
		index: number,
	) {
		let nextIndex: number | null = null;
		if (event.key === "ArrowRight") {
			nextIndex = (index + 1) % MODEL_TABS.length;
		} else if (event.key === "ArrowLeft") {
			nextIndex = (index - 1 + MODEL_TABS.length) % MODEL_TABS.length;
		} else if (event.key === "Home") {
			nextIndex = 0;
		} else if (event.key === "End") {
			nextIndex = MODEL_TABS.length - 1;
		}
		if (nextIndex === null) {
			return;
		}
		event.preventDefault();
		const nextTab = MODEL_TABS[nextIndex].id;
		setActiveTab(nextTab);
		tabRefs.current[nextTab]?.focus();
	}

	return (
		<div className="space-y-4">
			<section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 flex-1">
						<h2 className="font-semibold text-lg">Backtested Evidence</h2>
						<p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
							Historic as-of gameweeks are replayed with no look-ahead and
							scored against realised outcomes.
						</p>
						<details className="mt-1.5 max-w-3xl text-xs text-zinc-500 dark:text-zinc-400">
							<summary className="cursor-pointer select-none font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100">
								Season coverage and default rules
							</summary>
							<p className="mt-1 leading-relaxed">
								Defaults to the last complete season until the live season
								reaches GW{EVIDENCE_MIN_LIVE_GW} (halfway), because earlier
								samples are too small to judge the models. Expected points,
								player form, and club evidence start in{" "}
								{FORM_EVIDENCE_START_SEASON}, while DefCon evidence starts in{" "}
								{DEFCON_EVIDENCE_START_SEASON}.
							</p>
						</details>
					</div>
					<label className={`${labelClass} w-40 shrink-0`}>
						Season
						<select
							className={`mt-1 ${fieldClass}`}
							value={season}
							onChange={(event) => onSeasonChange(event.target.value)}
						>
							{seasons.map((option) => (
								<option key={option} value={option}>
									{option === liveSeason ? `${option} (Live)` : option}
								</option>
							))}
						</select>
					</label>
				</div>
			</section>

			<section
				aria-label="What works and what doesn't"
				aria-busy={isLoadingSeason}
				className={resultSectionClass}
			>
				<div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
					<h3 className="font-semibold text-base">
						What works and what doesn't
					</h3>
					<span className="text-xs text-zinc-500 dark:text-zinc-400">
						Select a card to inspect its backtest
					</span>
				</div>
				<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
					{verdicts.map((item) => (
						<VerdictCard
							key={item.tab}
							item={item}
							isActive={activeTab === item.tab}
							onSelect={() => setActiveTab(item.tab)}
						/>
					))}
				</div>
			</section>

			<div className="space-y-3">
				<div
					role="tablist"
					aria-label="Research Models"
					className="flex gap-1 overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-800 dark:bg-zinc-900/80"
				>
					{MODEL_TABS.map((tab, index) => {
						const isActive = activeTab === tab.id;
						return (
							<button
								key={tab.id}
								ref={(node) => {
									tabRefs.current[tab.id] = node ?? undefined;
								}}
								id={`${baseId}-tab-${tab.id}`}
								type="button"
								role="tab"
								aria-selected={isActive}
								aria-controls={`${baseId}-panel-${tab.id}`}
								tabIndex={isActive ? 0 : -1}
								onClick={() => setActiveTab(tab.id)}
								onKeyDown={(event) => handleTabKeyDown(event, index)}
								className={`shrink-0 cursor-pointer whitespace-nowrap rounded-md px-3 py-1.5 font-medium text-sm focus-visible:outline-2 focus-visible:outline-sky-500 ${
									isActive
										? "bg-white text-zinc-950 shadow-xs ring-1 ring-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-50 dark:ring-zinc-700"
										: "text-zinc-600 hover:bg-white/60 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100"
								}`}
							>
								{tab.label}
							</button>
						);
					})}
				</div>

				{/* Inactive panels use native hidden so only the active model is
				    exposed visually and in the accessibility tree. */}
				<ModelTabPanel
					baseId={baseId}
					tabId="xpts"
					isActive={activeTab === "xpts"}
				>
					<ExpectedPointsSection
						validation={expectedPointsValidation}
						season={season}
						hasMatchContext={hasMatchContext}
						hasDefcon={hasDefcon}
						className={resultSectionClass}
						isLoading={isLoadingSeason}
						selectedHorizon={expectedPointsHorizon}
						onHorizonChange={onExpectedPointsHorizonChange}
					/>
				</ModelTabPanel>

				<ModelTabPanel
					baseId={baseId}
					tabId="form"
					isActive={activeTab === "form"}
				>
					<FormSignalSection
						validation={formValidation}
						className={resultSectionClass}
						isLoading={isLoadingSeason}
						selectedHorizon={formHorizon}
						onHorizonChange={onFormHorizonChange}
					/>
				</ModelTabPanel>

				<ModelTabPanel
					baseId={baseId}
					tabId="defcon"
					isActive={activeTab === "defcon"}
				>
					<section aria-busy={isLoadingSeason} className={resultSectionClass}>
						<div className="mb-3">
							<h3 className="font-semibold text-base">
								DefCon Probability Model
							</h3>
							<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
								Calibrated contribution-count predictions (incorporating
								prior-season counts when available), scored against the
								following gameweek among appearances of at least 60 minutes.
							</p>
						</div>
						{hasDefcon ? (
							<>
								<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
									<MetricCard
										label="Calibrated Count Brier"
										value={fmtNum(defconValidation?.model_brier, 3)}
										detail={`${fmtSignedRate(defconValidation?.model_improvement_vs_binary)} vs binary`}
										tone={toneFromValue(
											defconValidation?.model_improvement_vs_binary,
										)}
									/>
									<MetricCard
										label="Binary Brier"
										value={fmtNum(defconValidation?.binary_model_brier, 3)}
										detail="Previous surfaced model"
									/>
									<MetricCard
										label="Calibration Error"
										value={fmtNum(defconValidation?.model_ece, 3)}
										detail={`Raw count ${fmtNum(defconValidation?.count_model_ece, 3)}`}
									/>
									<MetricCard
										label="Predictions"
										value={fmtNum(defconValidation?.n_predictions, 0)}
										detail={`${fmtSignedRate(defconValidation?.model_improvement_vs_constant)} vs constant`}
										tone={toneFromValue(
											defconValidation?.model_improvement_vs_constant,
										)}
									/>
								</div>

								<div
									className={`mt-4 grid items-start gap-4 ${
										calibration.length > 0 ? "xl:grid-cols-2" : ""
									}`}
								>
									{activeTab === "defcon" && calibration.length > 0 ? (
										<CalibrationChart buckets={calibration} />
									) : null}
									<div>
										<div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
											<table className="w-full min-w-[36rem] border-collapse text-sm">
												<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
													<tr>
														<th className="px-3 py-2 font-medium">
															<span className="flex items-center gap-1">
																Bucket
																<InfoTooltip
																	text={`Buckets group predicted probabilities into 10 percentage point bands: 0 = 0% to under 10%, 1 = 10% to under 20%, etc. Mean Predicted is compared with Observed Rate. Buckets with fewer than ${MIN_BUCKET_PREDICTIONS} predictions are greyed out because their observed rate is too noisy to read as calibration error.`}
																/>
															</span>
														</th>
														<th className="px-3 py-2 font-medium">
															Predictions
														</th>
														<th className="px-3 py-2 font-medium">
															Mean Predicted
														</th>
														<th className="px-3 py-2 font-medium">
															Observed Rate
														</th>
														<th className="px-3 py-2 font-medium">Abs Error</th>
													</tr>
												</thead>
												<tbody>
													{defconValidation?.calibration.length === 0 ? (
														<EmptyTableRow
															columns={5}
															message="No predictions can be scored yet. Each needs the following gameweek's results, so the first appear once GW2 is complete."
														/>
													) : null}
													{calibration.map((row) => {
														const isSmall = isSmallBucket(row);
														return (
															<tr
																key={row.bin}
																className={`border-zinc-100 border-t dark:border-zinc-800 ${
																	isSmall
																		? "text-zinc-400 dark:text-zinc-500"
																		: ""
																}`}
															>
																<td className="px-3 py-2">{row.bin}</td>
																<td className="px-3 py-2">
																	{fmtNum(row.n, 0)}
																	{isSmall ? " (small sample)" : null}
																</td>
																<td className="px-3 py-2">
																	{fmtRate(row.mean_predicted)}
																</td>
																<td className="px-3 py-2">
																	{fmtRate(row.observed_rate)}
																</td>
																<td className="px-3 py-2">
																	{fmtRate(row.abs_error)}
																</td>
															</tr>
														);
													})}
												</tbody>
											</table>
										</div>
										{hasSmallBuckets ? (
											<p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
												Greyed buckets have fewer than {MIN_BUCKET_PREDICTIONS}{" "}
												predictions, so their error is mostly noise rather than
												miscalibration.
											</p>
										) : null}
									</div>
								</div>
							</>
						) : (
							<UnavailableSeasonNote
								season={season}
								reason="FPL introduced defensive contribution points in 2025-26."
							/>
						)}
					</section>
				</ModelTabPanel>

				<ModelTabPanel
					baseId={baseId}
					tabId="club"
					isActive={activeTab === "club"}
				>
					<section aria-busy={isLoadingSeason} className={resultSectionClass}>
						<div className="mb-3">
							<h3 className="font-semibold text-base">Recent Club Form</h3>
							<p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
								Season-to-date baselines compared with those baselines plus
								recent club-form context. Historical FDR is excluded because
								point-in-time rating snapshots are unavailable.
							</p>
						</div>
						{hasMatchContext ? (
							<div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
								<table className="w-full min-w-[46rem] border-collapse text-sm">
									<thead className="bg-zinc-100 text-left text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
										<tr>
											<th className="px-3 py-2 font-medium">Target</th>
											<th className="px-3 py-2 font-medium">Predictions</th>
											<th className="px-3 py-2 font-medium">Baseline MAE</th>
											<th className="px-3 py-2 font-medium">
												Baseline Plus Form MAE
											</th>
											<th className="px-3 py-2 font-medium">MAE Improvement</th>
											<th className="px-3 py-2 font-medium">
												RMSE Improvement
											</th>
										</tr>
									</thead>
									<tbody>
										{clubRows.length === 0 ? (
											// With the default 5-gameweek window and horizon and 40 training
											// rows, GW11 is the first scorable gameweek, needing results to GW16.
											<EmptyTableRow
												columns={6}
												message="No gameweeks can be scored yet. Each needs the following five gameweeks of results and enough earlier club rows to train on, so results start once GW16 is complete."
											/>
										) : null}
										{clubRows.map((row) => (
											<tr
												key={row.target}
												className="border-zinc-100 border-t dark:border-zinc-800"
											>
												<th className="px-3 py-2 text-left font-medium text-zinc-700 dark:text-zinc-200">
													{targetLabel(row.target)}
												</th>
												<td className="px-3 py-2">
													{fmtNum(row.n_predictions, 0)}
												</td>
												<td className="px-3 py-2">
													{fmtNum(row.baseline_mae, 3)}
												</td>
												<td className="px-3 py-2">
													{fmtNum(row.baseline_plus_form_mae, 3)}
												</td>
												<td
													className={`px-3 py-2 font-semibold ${toneClass(
														toneFromValue(row.mae_improvement),
													)}`}
												>
													{fmtSignedNum(row.mae_improvement)} (
													{fmtSignedRate(row.mae_improvement_pct)})
												</td>
												<td
													className={`px-3 py-2 font-semibold ${toneClass(
														toneFromValue(row.rmse_improvement),
													)}`}
												>
													{fmtSignedNum(row.rmse_improvement)} (
													{fmtSignedRate(row.rmse_improvement_pct)})
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						) : (
							<UnavailableSeasonNote
								season={season}
								reason="Earlier archives have no per-fixture club data."
								startSeason={FORM_EVIDENCE_START_SEASON}
							/>
						)}
					</section>
				</ModelTabPanel>
			</div>
		</div>
	);
}
