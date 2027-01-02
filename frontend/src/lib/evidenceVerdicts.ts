import type {
	ClubFormValidation,
	DefconProbabilityValidation,
	ExpectedPointsValidation,
	FormValidation,
} from "../api";
import {
	DEFCON_EVIDENCE_START_SEASON,
	FORM_EVIDENCE_START_SEASON,
} from "./evidenceSeason";
import { fmtDelta, fmtNum } from "./format";

export type EvidenceModelTab = "xpts" | "form" | "defcon" | "club";
export type VerdictAccent = "positive" | "mixed" | "negative" | "muted";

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
// pure mean reversion; ECE at or below 0.03 indicates tight calibration; club
// MAE improvements above 0.5% separate real signal from tiny noise.
const PERSISTENCE_THRESHOLD = 0.15;
const DEFCON_WELL_CALIBRATED_ECE = 0.03;
const CLUB_IMPROVEMENT_THRESHOLD = 0.005;

export function fmtRate(value: number | null | undefined): string {
	return value == null ? "-" : `${(value * 100).toFixed(1)}%`;
}

// Persistence sits near zero by design, so reuse fmtDelta to avoid "-0.0%".
export function fmtSignedRate(value: number | null | undefined): string {
	return value == null ? "-" : `${fmtDelta(value * 100, 1)}%`;
}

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

	const xgImproves = xgMaePct != null && xgMaePct > CLUB_IMPROVEMENT_THRESHOLD;
	const xgcImproves =
		xgcMaePct != null && xgcMaePct > CLUB_IMPROVEMENT_THRESHOLD;

	if (xgMaePct != null && xgcMaePct != null) {
		if (xgImproves && xgcImproves) {
			return {
				tab: "club",
				badge: "Works",
				headline: "Recent club form beats the season baseline",
				accent: "positive",
				summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)} (xGC ${fmtSignedRate(xgcMaePct)}) versus the season-to-date baseline.`,
			};
		}
		if (xgImproves) {
			return {
				tab: "club",
				badge: "Mixed",
				headline: "Recent club form improves xG but not xGC",
				accent: "mixed",
				summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)}, while xGC MAE shifts by ${fmtSignedRate(xgcMaePct)} versus the season-to-date baseline.`,
			};
		}
		if (xgcImproves) {
			return {
				tab: "club",
				badge: "Mixed",
				headline: "Recent club form improves xGC but not xG",
				accent: "mixed",
				summary: `Future Club xGC MAE improves by ${fmtSignedRate(xgcMaePct)}, while xG MAE shifts by ${fmtSignedRate(xgMaePct)} versus the season-to-date baseline.`,
			};
		}
		return {
			tab: "club",
			badge: "Context only",
			headline: "Recent club form does not beat the season baseline",
			accent: "negative",
			summary: `Future Club xG MAE shifts by ${fmtSignedRate(xgMaePct)} (xGC ${fmtSignedRate(xgcMaePct)}), so club form is kept for context rather than xPts weighting.`,
		};
	}

	if (xgMaePct != null) {
		if (xgImproves) {
			return {
				tab: "club",
				badge: "Works",
				headline: "Recent club form improves Future Club xG",
				accent: "positive",
				summary: `Future Club xG MAE improves by ${fmtSignedRate(xgMaePct)} versus the season-to-date baseline.`,
			};
		}
		return {
			tab: "club",
			badge: "Context only",
			headline: "Recent club form does not beat the season baseline",
			accent: "negative",
			summary: `Future Club xG MAE shifts by ${fmtSignedRate(xgMaePct)}, so club form is kept for context rather than xPts weighting.`,
		};
	}

	const onlyXgcMaePct = xgcMaePct as number;
	if (xgcImproves) {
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
