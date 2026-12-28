import { lazy, Suspense } from "react";
import type { useCompareFlow } from "../hooks/useCompareFlow";
import type { useDashboardQueries } from "../hooks/useDashboardQueries";
import type { UrlState, UrlStateSetters } from "../urlState";
import { ErrorBoundary } from "./ErrorBoundary";

type DashboardQueries = ReturnType<typeof useDashboardQueries>;
type CompareFlow = ReturnType<typeof useCompareFlow>;

const PlayerPanel = lazy(() =>
	import("./PlayerPanel").then((m) => ({ default: m.PlayerPanel })),
);
const PlayerComparePanel = lazy(() =>
	import("./PlayerComparePanel").then((m) => ({
		default: m.PlayerComparePanel,
	})),
);

function PanelFallback() {
	return (
		<div className="fixed inset-0 z-40 overflow-y-auto p-4">
			<div className="fixed inset-0 bg-black/40 dark:bg-black/70" />
			<div className="relative mx-auto mt-8 w-full max-w-4xl rounded-lg bg-white p-5 shadow-xl dark:border dark:border-zinc-800 dark:bg-zinc-900">
				<p className="text-sm text-zinc-500 dark:text-zinc-400">Loading...</p>
			</div>
		</div>
	);
}

export function DashboardModals({
	urlState,
	setUrlState,
	queries,
	compare,
	onClosePlayerDetail,
}: {
	urlState: UrlState;
	setUrlState: UrlStateSetters;
	queries: Pick<
		DashboardQueries,
		| "effectiveCompareWindow"
		| "latestGw"
		| "liveSeason"
		| "compareFormQuery"
		| "compareDefconQuery"
		| "compareDefconProbabilityQuery"
		| "compareClubQuery"
	>;
	compare: Pick<
		CompareFlow,
		| "effectiveComparePlayerOptions"
		| "updateCompareLeft"
		| "updateCompareRight"
		| "clearInvalidComparePlayer"
		| "swapComparePlayers"
		| "openPlayerFromCompare"
	>;
	onClosePlayerDetail: () => void;
}) {
	const {
		asOfGw,
		selectedElement,
		playerWindow,
		playerSeason,
		playerAsOfGw,
		compareOpen,
		compareLeftElement,
		compareRightElement,
		compareAsOfGw,
	} = urlState;
	const {
		effectiveCompareWindow,
		latestGw,
		liveSeason,
		compareFormQuery,
		compareDefconQuery,
		compareDefconProbabilityQuery,
		compareClubQuery,
	} = queries;
	const detailAsOfGw =
		playerAsOfGw === "latest" ? null : (playerAsOfGw ?? asOfGw);

	return (
		<>
			{selectedElement !== null ? (
				<ErrorBoundary
					variant="modal"
					resetKey={`player-${selectedElement}-${playerSeason ?? "live"}-${detailAsOfGw ?? "latest"}`}
					title="Unable to load Player Detail"
					onClose={onClosePlayerDetail}
				>
					<Suspense fallback={<PanelFallback />}>
						<PlayerPanel
							key={selectedElement}
							element={selectedElement}
							window={playerWindow}
							season={playerSeason}
							asOfGw={detailAsOfGw}
							onWindowChange={setUrlState.playerWindow}
							onSeasonChange={setUrlState.playerSeason}
							onClose={onClosePlayerDetail}
						/>
					</Suspense>
				</ErrorBoundary>
			) : null}

			{compareOpen ? (
				<ErrorBoundary
					variant="modal"
					resetKey={`compare-${compareLeftElement ?? "none"}-${compareRightElement ?? "none"}-${compareAsOfGw ?? "latest"}`}
					title="Unable to load Compare Players"
					onClose={() => setUrlState.compareOpen(false)}
				>
					<Suspense fallback={<PanelFallback />}>
						<PlayerComparePanel
							playerOptions={compare.effectiveComparePlayerOptions}
							formPlayers={compareFormQuery.data ?? []}
							defconPlayers={compareDefconQuery.data ?? []}
							defconProbabilityPlayers={
								compareDefconProbabilityQuery.data ?? []
							}
							clubForms={compareClubQuery.data ?? []}
							contextLoading={
								compareFormQuery.isPending ||
								compareDefconQuery.isPending ||
								compareDefconProbabilityQuery.isPending ||
								compareClubQuery.isPending
							}
							contextError={
								(compareFormQuery.isError &&
									compareFormQuery.data === undefined) ||
								(compareDefconQuery.isError &&
									compareDefconQuery.data === undefined) ||
								(compareDefconProbabilityQuery.isError &&
									compareDefconProbabilityQuery.data === undefined) ||
								(compareClubQuery.isError &&
									compareClubQuery.data === undefined)
							}
							leftElement={compareLeftElement}
							rightElement={compareRightElement}
							window={effectiveCompareWindow}
							asOfGw={compareAsOfGw}
							latestGw={latestGw}
							liveSeason={liveSeason}
							onWindowChange={setUrlState.compareWindow}
							onAsOfGwChange={setUrlState.compareAsOfGw}
							onLeftChange={compare.updateCompareLeft}
							onRightChange={compare.updateCompareRight}
							onInvalidElement={compare.clearInvalidComparePlayer}
							onSwap={compare.swapComparePlayers}
							onOpenPlayer={compare.openPlayerFromCompare}
							onRetryContext={() => {
								if (compareFormQuery.isError) {
									void compareFormQuery.refetch();
								}
								if (compareDefconQuery.isError) {
									void compareDefconQuery.refetch();
								}
								if (compareDefconProbabilityQuery.isError) {
									void compareDefconProbabilityQuery.refetch();
								}
								if (compareClubQuery.isError) {
									void compareClubQuery.refetch();
								}
							}}
							onClose={() => setUrlState.compareOpen(false)}
						/>
					</Suspense>
				</ErrorBoundary>
			) : null}
		</>
	);
}
