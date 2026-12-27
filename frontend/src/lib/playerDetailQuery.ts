import { queryOptions } from "@tanstack/react-query";
import { fetchPlayerDetail } from "../api";
import { SNAPSHOT_QUERY_OPTIONS } from "../queryClient";

// Build the player-detail query shared by Player Detail and Compare, so either
// panel reuses the other's cached response for the same request.
//
// Include snapshot identity on live-season detail queries so an open tab never
// serves mixed gameweek details after a deployment advances latest_gw.
// Archived seasons omit live bootstrap overlays and stay immutable per deploy,
// so they need only the live season, since the API resolves element IDs through
// it and a rollover can reassign them.
export function playerDetailQuery({
	element,
	window,
	season,
	asOfGw,
	liveSeason,
	latestGw,
}: {
	element: number;
	window: number;
	season: string | null;
	asOfGw: number | null;
	liveSeason: string | null;
	latestGw: number | null;
}) {
	const requestSeason =
		season !== null && liveSeason !== null && season === liveSeason
			? null
			: season;
	const isArchivedSeason = requestSeason !== null && liveSeason !== null;
	const requestKey = [
		"player",
		element,
		window,
		requestSeason,
		asOfGw,
		liveSeason,
	] as const;
	return queryOptions({
		queryKey: isArchivedSeason ? requestKey : [...requestKey, latestGw],
		queryFn: ({ signal }) =>
			fetchPlayerDetail(element, window, requestSeason, asOfGw, signal),
		...(isArchivedSeason ? SNAPSHOT_QUERY_OPTIONS : undefined),
	});
}
