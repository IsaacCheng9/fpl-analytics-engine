// Form, expected points, and club form backtests start in 2023-24, the first
// season with full expected stats and per-fixture match context.
export const FORM_EVIDENCE_START_SEASON = "2023-24";
// DefCon scoring rules only exist from 2025-26.
export const DEFCON_EVIDENCE_START_SEASON = "2025-26";
// Gameweeks ahead that the form backtest can score, shortest first.
export const FORM_HORIZONS = [1, 4] as const;
export const DEFAULT_FORM_HORIZON = 4;
// Gameweeks ahead that the expected points backtest can score.
export const EXPECTED_POINTS_HORIZONS = [1, 3, 5] as const;
export const DEFAULT_EXPECTED_POINTS_HORIZON = 1;
// Until the live season is halfway through, its backtests score too few
// predictions to judge the models, so the last complete season is shown.
export const EVIDENCE_MIN_LIVE_GW = 19;

function seasonStartYear(season: string): number {
	return Number(season.slice(0, 4));
}

function seasonLabel(startYear: number): string {
	return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

// Report whether a season has full expected stats and per-fixture match
// context for the form, expected points, and club backtests.
export function seasonHasMatchContext(season: string): boolean {
	return seasonStartYear(season) >= seasonStartYear(FORM_EVIDENCE_START_SEASON);
}

// Report whether a season has the data for the DefCon backtest.
export function seasonHasDefcon(season: string): boolean {
	return (
		seasonStartYear(season) >= seasonStartYear(DEFCON_EVIDENCE_START_SEASON)
	);
}

// List the seasons with model backtests, newest first.
export function evidenceSeasons(liveSeason: string): string[] {
	const seasons: string[] = [];
	const firstYear = seasonStartYear(FORM_EVIDENCE_START_SEASON);
	for (let year = seasonStartYear(liveSeason); year >= firstYear; year--) {
		seasons.push(seasonLabel(year));
	}
	return seasons.length > 0 ? seasons : [liveSeason];
}

// Prefer the last complete season while the live season's sample is small, as
// long as it can show every backtest.
export function defaultEvidenceSeason(
	liveSeason: string,
	latestGw: number,
): string {
	const [live, previous] = evidenceSeasons(liveSeason);
	return latestGw < EVIDENCE_MIN_LIVE_GW &&
		previous !== undefined &&
		seasonHasDefcon(previous)
		? previous
		: live;
}
