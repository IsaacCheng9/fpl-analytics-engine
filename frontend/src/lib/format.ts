// A missing metric (null from the API, or undefined if a field is absent)
// renders as a dash rather than throwing, so a partial payload never crashes
// the view.
type Maybe = number | null | undefined;

// Round before deciding the sign, so tiny values such as -0.004 show as 0.00
// rather than -0.00 or +0.00.
function fixed(value: number, digits: number): string {
	const text = value.toFixed(digits);
	return Number(text) === 0 ? (0).toFixed(digits) : text;
}

export function fmtNum(value: Maybe, digits = 2): string {
	return value == null ? "-" : fixed(value, digits);
}

export function fmtPrice(value: Maybe): string {
	if (value == null) {
		return "-";
	}
	const text = fixed(value, 1);
	// \u00a3 is the pound sign, escaped to keep the source ASCII.
	return text.startsWith("-") ? `-\u00a3${text.slice(1)}m` : `\u00a3${text}m`;
}

// Show what a manager paid and would receive, or null when either is unknown.
export function fmtTransferPrices(
	purchase: Maybe,
	selling: Maybe,
): string | null {
	return purchase == null || selling == null
		? null
		: `Purchase ${fmtPrice(purchase)} \u00b7 Sell ${fmtPrice(selling)}`;
}

export function fmtPct(value: Maybe): string {
	return value == null ? "-" : `${Math.round(value * 100)}%`;
}

// Format a value already expressed in percentage points (e.g. ownership 15.5).
export function fmtPctPoints(value: Maybe, digits = 1): string {
	return value == null ? "-" : `${fixed(value, digits)}%`;
}

// Format a signed delta with an explicit leading plus for positive values.
export function fmtDelta(value: Maybe, digits = 2): string {
	if (value == null) {
		return "-";
	}
	const text = fixed(value, digits);
	return Number(text) > 0 ? `+${text}` : text;
}
