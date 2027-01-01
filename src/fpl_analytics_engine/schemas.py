"""Pydantic response models for the API endpoints."""

from pydantic import BaseModel, Field


class ApiMeta(BaseModel):
    """Describe the live season and current analytical readiness."""

    name: str
    season: str
    latest_gw: int
    data_status: str
    next_deadline: str | None
    next_gw: int | None = None


class UpcomingFixture(BaseModel):
    """Describe one upcoming fixture for a club or player."""

    gw: int
    opponent_name: str
    opponent_short_name: str
    was_home: bool
    fdr: int


class FixtureContext(BaseModel):
    """Fixture and live-snapshot context shared by every player view."""

    upcoming_fixtures: int | None
    avg_fdr: float | None
    next_fixture_gw: int | None = None
    next_opponent_name: str | None = None
    next_was_home: bool | None = None
    next_fdr: int | None = None
    next_fixtures: list[UpcomingFixture] = Field(default_factory=list)
    current_ownership: float | None = Field(
        description=(
            "Live ownership percentage. Always the present-day snapshot - it is "
            "not point-in-time and does not change with as_of_gw, because the FPL "
            "API exposes no historical per-gameweek ownership."
        ),
    )
    status: str | None = Field(
        default=None,
        description=(
            "Live availability status code ('a' available, 'd' doubtful, 'i' "
            "injured, 's' suspended, 'u' unavailable, 'n' ineligible/not in "
            "squad). Present-day live snapshot, not point-in-time."
        ),
    )
    chance_of_playing_next_round: int | None = Field(
        default=None,
        description=(
            "Live percentage chance of playing next round (0, 25, 50, 75, 100, "
            "or null). Present-day live snapshot, not point-in-time."
        ),
    )
    news: str | None = Field(
        default=None,
        description=(
            "Live injury or suspension news text, normalised to null when blank. "
            "Present-day live snapshot, not point-in-time."
        ),
    )
    yellow_cards: int | None = Field(
        default=None,
        description=(
            "Live season yellow-card count. Present-day live snapshot, not "
            "point-in-time."
        ),
    )
    club_matches_played: int | None = Field(
        default=None,
        description=(
            "Club's current completed Premier League matches from "
            "fixtures.parquet. Present-day live disciplinary context "
            "(independent of as_of_gw) used to evaluate yellow-card "
            "suspension cutoffs (5 yellows through club match 19; 10 yellows "
            "through club match 32)."
        ),
    )
    penalties_order: int | None = Field(
        default=None,
        description=(
            "Live club penalty-taking order (1 = primary taker). Present-day "
            "live snapshot, not point-in-time."
        ),
    )
    corners_order: int | None = Field(
        default=None,
        description=(
            "Live club corners and indirect free-kicks order (1 = primary "
            "taker). Present-day live snapshot, not point-in-time."
        ),
    )
    direct_freekicks_order: int | None = Field(
        default=None,
        description=(
            "Live club direct free-kicks order (1 = primary taker). Present-day "
            "live snapshot, not point-in-time."
        ),
    )


class CurrentPlayerContext(FixtureContext):
    """Describe current snapshot metadata and scheduled, unplayed fixtures."""

    element: int
    web_name: str | None
    position: str | None
    team_name: str | None
    price: float | None
    scheduled_fixture_gws: list[int] | None = Field(
        default=None,
        description=(
            "Gameweek of each scheduled, unplayed fixture in the planning "
            "window, in ascending order. A double gameweek appears twice. "
            "Includes fixtures omitted from next_fixtures because their FDR "
            "or opponent is unknown."
        ),
    )


class PlayerContext(FixtureContext):
    """Adds point-in-time value efficiency and playing time to the context."""

    window_xgi90_per_million: float | None
    season_points_per_million: float | None
    window_start_rate: float | None
    window_mins_per_appearance: float | None


class ExpectedPointsBreakdown(BaseModel):
    """Component breakdown of one gameweek's expected FPL points."""

    goals: float
    assists: float
    appearance: float
    clean_sheet: float
    conceded: float
    defcon: float
    bonus: float
    saves: float


class FormPlayer(PlayerContext):
    """A player's recent attacking form versus their season-to-date baseline."""

    element: int
    web_name: str
    position: str | None
    team_name: str | None
    price: float
    window_games: int
    window_minutes: int
    window_xg90: float | None
    window_xa90: float | None
    window_xgi90: float | None
    season_xg90: float | None
    season_xa90: float | None
    season_xgi90: float | None
    delta_xg90: float | None
    delta_xa90: float | None
    delta_xgi90: float | None
    window_goals: int | None = Field(
        default=None,
        description="Actual goals scored across the recent window",
    )
    window_assists: int | None = Field(
        default=None,
        description="Actual assists recorded across the recent window",
    )
    season_goals: int | None = Field(
        default=None,
        description="Actual goals scored season to date",
    )
    season_assists: int | None = Field(
        default=None,
        description="Actual assists recorded season to date",
    )
    window_goals_minus_xg: float | None = Field(
        default=None,
        description=(
            "Actual goals minus expected goals summed over the window's rows "
            "with observed xG; positive means finishing overperformance, "
            "which tends to regress. Null when no xG was observed."
        ),
    )
    season_goals_minus_xg: float | None = Field(
        default=None,
        description=(
            "Actual goals minus expected goals summed season to date over "
            "the rows with observed xG; positive means finishing "
            "overperformance, which tends to regress. Null when no xG was "
            "observed."
        ),
    )
    window_assists_minus_xa: float | None = Field(
        default=None,
        description=(
            "Actual assists minus expected assists summed over the window's "
            "rows with observed xA; positive means assist overperformance. "
            "Null when no xA was observed."
        ),
    )
    season_assists_minus_xa: float | None = Field(
        default=None,
        description=(
            "Actual assists minus expected assists summed season to date "
            "over the rows with observed xA; positive means assist "
            "overperformance. Null when no xA was observed."
        ),
    )
    window_goals90: float | None = Field(
        default=None,
        description=(
            "Actual goals per 90 minutes across the recent window; null when "
            "minutes are zero or goals are unavailable."
        ),
    )
    window_assists90: float | None = Field(
        default=None,
        description=(
            "Actual assists per 90 minutes across the recent window; null "
            "when minutes are zero or assists are unavailable."
        ),
    )
    season_goals90: float | None = Field(
        default=None,
        description=(
            "Actual goals per 90 minutes season to date; null when minutes "
            "are zero or goals are unavailable."
        ),
    )
    season_assists90: float | None = Field(
        default=None,
        description=(
            "Actual assists per 90 minutes season to date; null when minutes "
            "are zero or assists are unavailable."
        ),
    )
    window_goals_minus_xg90: float | None = Field(
        default=None,
        description=(
            "Actual goals per 90 minus expected goals per 90 over the "
            "window's rows with observed xG; null when observed xG minutes "
            "are zero."
        ),
    )
    season_goals_minus_xg90: float | None = Field(
        default=None,
        description=(
            "Actual goals per 90 minus expected goals per 90 season to date "
            "over rows with observed xG; null when observed xG minutes are "
            "zero."
        ),
    )
    window_assists_minus_xa90: float | None = Field(
        default=None,
        description=(
            "Actual assists per 90 minus expected assists per 90 over the "
            "window's rows with observed xA; null when observed xA minutes "
            "are zero."
        ),
    )
    season_assists_minus_xa90: float | None = Field(
        default=None,
        description=(
            "Actual assists per 90 minus expected assists per 90 season to "
            "date over rows with observed xA; null when observed xA minutes "
            "are zero."
        ),
    )
    est_xg90: float | None
    est_xa90: float | None
    est_xgi90: float | None
    projected_minutes: float
    projected_xgi: float | None
    expected_points: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over the player's fixtures in "
            "expected_points_gw, or 0 for a blank. Unless as_of_gw is set, "
            "playing-time estimates exclude prior pre-deadline unavailable "
            "absences, players ruled out by live availability score 0, and "
            "doubtful players ('d') are scaled by "
            "chance_of_playing_next_round / 100 (defaulting to 50% when null)."
        ),
    )
    expected_points_gw: int | None = Field(
        default=None,
        description=(
            "Gameweek that expected_points covers, or null when its fixtures "
            "are unknown."
        ),
    )
    expected_points_breakdown: ExpectedPointsBreakdown | None = Field(
        default=None,
        description=(
            "Per-component breakdown of expected_points for "
            "expected_points_gw, summing to expected_points (scaled by live "
            "availability unless as_of_gw is set)."
        ),
    )
    expected_points_per_million: float | None = Field(
        default=None,
        description=(
            "expected_points divided by price when expected_points is known "
            "and price is positive, else null."
        ),
    )
    expected_points_3gw: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over fixtures in the next three "
            "gameweeks starting at the next planning gameweek (or "
            "as_of_gw + 1), or null when no fixtures exist in that window. "
            "Unless as_of_gw is set, ruled-out players score 0 and doubtful "
            "players discount only the first gameweek."
        ),
    )
    expected_points_5gw: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over fixtures in the next five "
            "gameweeks starting at the next planning gameweek (or "
            "as_of_gw + 1), or null when no fixtures exist in that window. "
            "Unless as_of_gw is set, ruled-out players score 0 and doubtful "
            "players discount only the first gameweek."
        ),
    )
    window_xg90_per_million: float | None
    window_xa90_per_million: float | None
    as_of_gw: int


class ClubForm(BaseModel):
    """A club's recent attacking and defensive form versus its baseline."""

    team: int
    team_name: str
    window_matches: int
    season_matches: int
    window_xg_per_match: float | None
    season_xg_per_match: float | None
    delta_xg_per_match: float | None
    window_goals_for_per_match: float | None
    season_goals_for_per_match: float | None
    delta_goals_for_per_match: float | None
    window_xgc_per_match: float | None
    season_xgc_per_match: float | None
    delta_xgc_per_match: float | None
    window_xgd_per_match: float | None
    season_xgd_per_match: float | None
    window_goals_against_per_match: float | None
    season_goals_against_per_match: float | None
    delta_goals_against_per_match: float | None
    window_finishing_delta: float | None
    season_finishing_delta: float | None
    window_concession_delta: float | None
    season_concession_delta: float | None
    window_finishing_delta_total: float | None
    season_finishing_delta_total: float | None
    window_concession_delta_total: float | None
    season_concession_delta_total: float | None
    window_goal_difference_delta: float | None
    season_goal_difference_delta: float | None
    window_goal_difference_delta_total: float | None
    season_goal_difference_delta_total: float | None
    attack_form: float | None
    defence_form: float | None
    upcoming_fixtures: int | None
    avg_fdr: float | None
    next_fixtures: list[UpcomingFixture] = Field(default_factory=list)
    as_of_gw: int


class ClubFormValidation(BaseModel):
    """Validation metrics for season-baseline versus baseline-plus-form models."""

    target: str
    n_predictions: int
    baseline_mae: float | None
    baseline_plus_form_mae: float | None
    mae_improvement: float | None
    mae_improvement_pct: float | None
    baseline_rmse: float | None
    baseline_plus_form_rmse: float | None
    rmse_improvement: float | None
    rmse_improvement_pct: float | None


class FormSignalValidation(BaseModel):
    """How well one form-table ranking signal picked future xGI and points."""

    signal: str
    mean_rank_correlation: float | None
    top_future_xgi: float | None
    top_future_points: float | None


class MinutesForecastValidation(BaseModel):
    """How far one minutes-per-match forecast missed the next gameweeks."""

    forecast: str
    mean_absolute_error: float | None


class FormValidation(BaseModel):
    """Point-in-time backtest of the player form signals for one season."""

    window: int
    horizon: int
    top_k: int
    n_predictions: int
    n_gameweeks: int
    swing_persistence: float | None
    swing_persistence_low: float | None
    swing_persistence_high: float | None
    minutes_persistence: float | None
    minutes_forecast: list[MinutesForecastValidation]
    signals: list[FormSignalValidation]


class ExpectedPointsSignalValidation(BaseModel):
    """How well one signal ranked players by future FPL points."""

    signal: str
    rank_correlation: float | None
    top_points: float | None
    pair_accuracy: float | None


class ExpectedPointsValidation(BaseModel):
    """Point-in-time backtest of expected FPL points over one horizon."""

    horizon: int
    top_k: int
    n_predictions: int
    n_gameweeks: int
    signals: list[ExpectedPointsSignalValidation]
    ep_next_n_predictions: int
    ep_next_n_gameweeks: int
    ep_next_signals: list[ExpectedPointsSignalValidation]


class DefconCalibrationBin(BaseModel):
    """One probability bucket from the DefCon calibration backtest."""

    bin: int
    n: int
    mean_predicted: float
    observed_rate: float
    abs_error: float


class DefconProbabilityValidation(BaseModel):
    """Backtest summary for the DefCon probability model."""

    n_predictions: int
    model_brier: float | None
    binary_model_brier: float | None
    count_model_brier: float | None
    raw_rate_brier: float | None
    constant_brier: float | None
    model_ece: float | None
    binary_model_ece: float | None
    count_model_ece: float | None
    raw_rate_ece: float | None
    model_improvement_vs_raw: float | None
    model_improvement_vs_binary: float | None
    model_improvement_vs_count: float | None
    model_improvement_vs_constant: float | None
    calibration: list[DefconCalibrationBin]


class DefconPlayer(PlayerContext):
    """A player's recent defensive-contribution form."""

    element: int
    web_name: str
    position: str | None
    team_name: str | None
    price: float
    window_games: int
    window_minutes: int
    window_defcon_hits: int | None
    window_defcon_games: int | None
    window_defcon_hit_rate: float | None
    window_defcon: float | None
    as_of_gw: int


class PlayerGameweek(BaseModel):
    """One gameweek of a player's selected season, with rolling form."""

    round: int
    kickoff_time: str | None
    opponent_name: str | None = None
    opponent_short_name: str | None = None
    was_home: bool | None = None
    minutes: int
    total_points: int
    goals_scored: int | None = None
    assists: int | None = None
    bonus: int | None = None
    price: float | None
    expected_goals: float | None
    expected_assists: float | None
    expected_goal_involvements: float | None
    defensive_contribution: int | None
    defcon_hit: bool | None
    rolling_xg90: float | None
    rolling_xa90: float | None
    rolling_xgi90: float | None
    rolling_defcon: float | None


class PlayerSeasonSummary(BaseModel):
    """A player's aggregate output for one season.

    ``games`` counts every club fixture row, including unused ones, while
    ``appearances`` counts only fixtures where the player got minutes.
    ``defcon_hit_rate`` is null where DefCon data does not exist (before
    2025-26); 2022-23 expected-stat rates are scoped to GW16-38 because the
    archive has no expected stats before then.
    """

    season: str
    games: int
    appearances: int
    minutes: int
    points: int
    xg90: float | None
    xa90: float | None
    xgi90: float | None
    points_per_million: float | None
    defcon_hit_rate: float | None


class PlayerDetail(BaseModel):
    """A single player's per-gameweek form and cross-season history."""

    element: int
    code: int | None
    as_of_gw: int
    web_name: str
    position: str | None
    team_name: str | None
    rolling_window: int
    selected_season: str
    available_seasons: list[str]
    next_fixtures: list[UpcomingFixture] = Field(default_factory=list)
    gameweeks: list[PlayerGameweek]
    seasons: list[PlayerSeasonSummary]
    status: str | None = Field(
        default=None,
        description=(
            "Live availability status code ('a', 'd', 'i', 's', 'u', 'n'). "
            "Present-day live snapshot for the current season; null for "
            "historical seasons."
        ),
    )
    chance_of_playing_next_round: int | None = Field(
        default=None,
        description=(
            "Live percentage chance of playing next round. Present-day live "
            "snapshot for the current season; null for historical seasons."
        ),
    )
    news: str | None = Field(
        default=None,
        description=(
            "Live injury or suspension news text, normalised to null when blank. "
            "Present-day live snapshot for the current season; null for "
            "historical seasons."
        ),
    )
    yellow_cards: int | None = Field(
        default=None,
        description=(
            "Live season yellow-card count. Present-day live snapshot for the "
            "current season; null for historical seasons."
        ),
    )
    club_matches_played: int | None = Field(
        default=None,
        description=(
            "Club's current completed Premier League matches from "
            "fixtures.parquet. Present-day live disciplinary context for the "
            "current season (independent of as_of_gw); null for historical "
            "seasons."
        ),
    )
    penalties_order: int | None = Field(
        default=None,
        description=(
            "Live club penalty-taking order (1 = primary taker). Present-day "
            "live snapshot for the current season; null for historical seasons."
        ),
    )
    corners_order: int | None = Field(
        default=None,
        description=(
            "Live club corners and indirect free-kicks order (1 = primary "
            "taker). Present-day live snapshot for the current season; null for "
            "historical seasons."
        ),
    )
    direct_freekicks_order: int | None = Field(
        default=None,
        description=(
            "Live club direct free-kicks order (1 = primary taker). Present-day "
            "live snapshot for the current season; null for historical seasons."
        ),
    )
    expected_points: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over the player's fixtures in "
            "expected_points_gw for the live season, or null for historical "
            "seasons, unknown fixtures, or players without history by "
            "as_of_gw. Unless as_of_gw is set, playing-time estimates exclude "
            "prior pre-deadline unavailable absences, ruled-out players score "
            "0, and doubtful players ('d') are scaled by "
            "chance_of_playing_next_round / 100 (defaulting to 50% when null)."
        ),
    )
    expected_points_gw: int | None = Field(
        default=None,
        description=(
            "Gameweek that expected_points covers for the live season, or null "
            "for historical seasons, unknown fixtures, or players without "
            "history by as_of_gw."
        ),
    )
    expected_points_3gw: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over fixtures in the next three "
            "gameweeks for the live season, or null for historical seasons, "
            "unknown fixtures, or players without history by as_of_gw. Unless "
            "as_of_gw is set, ruled-out players score 0 and doubtful players "
            "discount only the first gameweek."
        ),
    )
    expected_points_5gw: float | None = Field(
        default=None,
        description=(
            "Expected FPL points summed over fixtures in the next five "
            "gameweeks for the live season, or null for historical seasons, "
            "unknown fixtures, or players without history by as_of_gw. Unless "
            "as_of_gw is set, ruled-out players score 0 and doubtful players "
            "discount only the first gameweek."
        ),
    )
    expected_points_breakdown: ExpectedPointsBreakdown | None = Field(
        default=None,
        description=(
            "Per-component breakdown of expected_points for "
            "expected_points_gw on the live season, summing to "
            "expected_points (scaled by live availability unless as_of_gw is "
            "set)."
        ),
    )


class FplTeamPick(BaseModel):
    """One player from a public FPL entry's squad as selected at the deadline."""

    element: int
    web_name: str | None
    position: str | None
    team_name: str | None
    squad_position: int
    multiplier: int
    is_captain: bool
    is_vice_captain: bool
    is_starting: bool
    purchase_price: float | None = Field(
        default=None,
        description=(
            "Price paid in millions, or null when public data cannot confirm "
            "it, such as for original players in a late-entry squad or "
            "temporary Free Hit picks."
        ),
    )
    selling_price: float | None = Field(
        default=None,
        description=(
            "Exact selling price in millions from the present-day price, "
            "keeping half of any rise rounded down to 0.1. Null whenever "
            "purchase_price is null."
        ),
    )


class FplChipUsage(BaseModel):
    """One chip an FPL entry has played."""

    name: str
    event: int


class FplChipAvailability(BaseModel):
    """One chip an FPL entry still holds for the current half of the season."""

    name: str
    label: str
    expires_gw: int | None = Field(
        default=None,
        description=(
            "Last gameweek the chip can be played: 19 for the first set, or "
            "null for the second set, which lasts until the season ends."
        ),
    )
    available_from_gw: int | None = Field(
        default=None,
        description=(
            "First gameweek the chip can be played when blocked in the next "
            "gameweek (for example GW21 after a GW19 Free Hit), or null when "
            "playable immediately."
        ),
    )


class FplTeam(BaseModel):
    """A public FPL entry's imported squad for one visible gameweek."""

    entry_id: int
    as_of_gw: int
    bank: float | None = None
    active_chip: str | None = Field(
        default=None,
        description=(
            "Normalised lowercase FPL chip code active in as_of_gw (for "
            "example 'freehit', 'wildcard', 'bboost', '3xc', or 'manager'), "
            "or null when no chip was active."
        ),
    )
    autosubs_reverted: int = Field(
        default=0,
        description=(
            "Number of FPL automatic substitutions undone so that picks show "
            "the starting XI selected at the deadline."
        ),
    )
    owned_elements: list[int]
    picks: list[FplTeamPick]
    permanent_picks: list[FplTeamPick] | None = Field(
        default=None,
        description=(
            "Squad that returns after a Free Hit in as_of_gw, taken from the "
            "previous gameweek. Null without a Free Hit, or when FPL could not "
            "serve it. picks and owned_elements keep the Free Hit squad."
        ),
    )
    permanent_picks_gw: int | None = Field(
        default=None, description="Gameweek that permanent_picks come from."
    )
    permanent_bank: float | None = Field(
        default=None,
        description="Money in the bank in millions alongside permanent_picks.",
    )
    chips_used: list[FplChipUsage] | None = Field(
        default=None,
        description="Chips played up to as_of_gw, or null when unavailable.",
    )
    chips_remaining: list[FplChipAvailability] | None = Field(
        default=None,
        description=(
            "Chips playable in the next actionable gameweek, or null when "
            "unavailable. Empty when every chip in the current half is used."
        ),
    )
    free_transfers: int | None = Field(
        default=None,
        description=(
            "Estimated free transfers for the next actionable gameweek, "
            "before any transfers already made for it. Null when the history "
            "is unavailable or the season is over."
        ),
    )


class DefconProbabilityPlayer(PlayerContext):
    """A player's DefCon hit probability conditional on the minutes threshold.

    Carries the same value and playing-time context as the DefCon form view, so
    the two tables present a consistent set of columns. The endpoint defaults
    to appearances of at least 60 minutes.
    """

    element: int
    web_name: str
    position: str | None
    team_name: str | None
    price: float | None
    window_minutes: int | None
    window_defcon: float | None
    games: int
    hits: int
    raw_rate: float | None
    prob: float | None = Field(
        description=(
            "DefCon hit probability conditional on meeting the endpoint's "
            "minimum-minutes threshold (60 by default)."
        )
    )
    as_of_gw: int
