export function PresentDayFilterNotice({
	labels,
	asOfGw,
}: {
	labels: string[];
	asOfGw: number;
}) {
	return (
		<p
			role="note"
			className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 text-sm dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
		>
			<strong className="font-semibold">{labels.join(", ")}</strong>{" "}
			{labels.length === 1 ? "uses" : "use"} present-day FPL data, not the state
			at GW {asOfGw}.
		</p>
	);
}
