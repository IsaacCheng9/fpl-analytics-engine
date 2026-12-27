import type { FplTeam, FplTeamPick } from "../api";
import { normaliseActiveChip } from "./fplChip";

export type PlanningSquad = {
	picks: FplTeamPick[];
	ownedElements: number[];
	picksGw: number | null;
	bank: number | null;
	autosubsReverted: number;
	// Set only when these are the permanent picks recovered after a Free Hit.
	freeHitGw: number | null;
};

// Choose the squad that the manager will own next gameweek. A Free Hit squad
// lasts one gameweek, so plan with the permanent one whenever FPL served it.
export function resolvePlanningSquad(team: FplTeam | undefined): PlanningSquad {
	if (
		team !== undefined &&
		normaliseActiveChip(team.active_chip) === "freehit" &&
		team.permanent_picks?.length
	) {
		return {
			picks: team.permanent_picks,
			ownedElements: team.permanent_picks.map((pick) => pick.element),
			picksGw: team.permanent_picks_gw ?? null,
			bank: team.permanent_bank ?? null,
			autosubsReverted: 0,
			freeHitGw: team.as_of_gw,
		};
	}
	return {
		picks: team?.picks ?? [],
		ownedElements: team?.owned_elements ?? [],
		picksGw: team?.as_of_gw ?? null,
		bank: team?.bank ?? null,
		autosubsReverted: team?.autosubs_reverted ?? 0,
		freeHitGw: null,
	};
}
