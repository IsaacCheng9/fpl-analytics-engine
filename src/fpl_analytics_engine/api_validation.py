"""Point-in-time backtest and validation metric computations for API views."""

from collections.abc import Callable
from typing import Protocol

import polars as pl
from fastapi import HTTPException

from fpl_analytics_engine import club, data, defcon, expected_points, form
from fpl_analytics_engine.data_health import DEFCON_START_SEASON
from fpl_analytics_engine.schemas import (
    ClubFormValidation,
    DefconCalibrationBin,
    DefconProbabilityValidation,
    ExpectedPointsSignalValidation,
    ExpectedPointsValidation,
    FormValidation,
)

# Form, expected points, and club form backtests start in 2023-24, the first
# season with full expected stats and per-fixture match context. Only DefCon
# starts later, at DEFCON_START_SEASON (2025-26).
VALIDATION_START_SEASON = "2023-24"
CLUB_FORM_VALIDATION_COLUMNS = [
    "target",
    "n_predictions",
    "baseline_mae",
    "baseline_plus_form_mae",
    "mae_improvement",
    "mae_improvement_pct",
    "baseline_rmse",
    "baseline_plus_form_rmse",
    "rmse_improvement",
    "rmse_improvement_pct",
]
EXPECTED_POINTS_VALIDATION_SIGNALS = [
    "expected_points",
    "projected_xgi",
    "est_xgi90",
]
EXPECTED_POINTS_EP_NEXT_SIGNALS = [
    "available_expected_points",
    "expected_points",
    "ep_next",
    "projected_xgi",
]
DEFAULT_CALIBRATION_BINS = 10

PriorRatesResolver = Callable[[pl.DataFrame, str], pl.DataFrame | None]
SeasonSnapshotLoader = Callable[[str], pl.DataFrame]
RequireCurrentHistory = Callable[[pl.DataFrame], None]


class PriorDefconResolver(Protocol):
    """Callable signature matching ``api._resolve_prior_defcon``."""

    def __call__(
        self,
        all_seasons: pl.DataFrame,
        season: str,
        min_minutes: int,
        *,
        using_live_history: bool = True,
    ) -> pl.DataFrame | None:
        """Resolve prior-season DefCon counts for ``season``."""


def _validation_history(
    season: str | None,
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    start_season: str = VALIDATION_START_SEASON,
    *,
    require_current_history: RequireCurrentHistory,
) -> pl.DataFrame:
    """Return the history to backtest: the live season or an archived one.

    The live season keeps the preseason guard; an archived season is read from
    the cross-season snapshot so completed seasons can be validated in full.
    Seasons before ``start_season`` are rejected. By default that is
    ``VALIDATION_START_SEASON`` (2023-24), when full expected stats and
    per-fixture match context begin; DefCon validation passes
    ``DEFCON_START_SEASON`` (2025-26).
    """
    if season is None or season == current_season:
        require_current_history(history)
        return history
    if data.season_sort_key(season) < data.season_sort_key(start_season):
        raise HTTPException(
            status_code=422,
            detail=f"This backtest needs {start_season} or later archives.",
        )
    selected = (
        all_seasons.filter(pl.col("season") == season)
        if "season" in all_seasons.columns
        else pl.DataFrame()
    )
    if selected.is_empty():
        raise HTTPException(status_code=404, detail=f"Season {season} not found")
    return selected


def _brier_or_none(scored: pl.DataFrame, prob_col: str) -> float | None:
    """Return a Brier score when there are predictions to score."""
    if scored.is_empty():
        return None
    return defcon.brier_score(scored, prob_col)


def _relative_improvement(
    model_score: float | None, baseline_score: float | None
) -> float | None:
    """Return the relative error reduction of a model versus a baseline."""
    if model_score is None or baseline_score is None or baseline_score == 0:
        return None
    return (baseline_score - model_score) / baseline_score


def _calibration_bins(
    scored: pl.DataFrame, prob_col: str, bins: int
) -> tuple[list[DefconCalibrationBin], float | None]:
    """Build calibration buckets and their weighted absolute error."""
    if scored.is_empty():
        return [], None
    table = defcon.calibration_table(scored, prob_col=prob_col, bins=bins)
    ece = defcon.expected_calibration_error(table)
    table = table.with_columns(
        (pl.col("mean_predicted") - pl.col("observed_rate")).abs().alias("abs_error")
    )
    return [DefconCalibrationBin(**row) for row in table.to_dicts()], ece


def _compute_form_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    window: int,
    horizon: int,
    season: str | None,
    *,
    resolve_prior_rates: PriorRatesResolver,
    require_current_history: RequireCurrentHistory,
) -> FormValidation:
    """Run the player form-signal backtest for one season."""
    selected = _validation_history(
        season,
        history,
        all_seasons,
        current_season,
        require_current_history=require_current_history,
    )
    prior = resolve_prior_rates(all_seasons, season or current_season)
    scored = form.backtest_form_signals(selected, prior, window, horizon)
    return FormValidation(
        window=window,
        horizon=horizon,
        top_k=form.VALIDATION_TOP_K,
        **form.summarise_form_validation(scored, block_size=horizon, horizon=horizon),
    )


def _compute_defcon_probability_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    bins: int,
    min_minutes: int,
    season: str | None,
    *,
    resolve_prior_defcon: PriorDefconResolver,
    require_current_history: RequireCurrentHistory,
) -> DefconProbabilityValidation:
    """Backtest the live model defaults and use bins only for calibration."""
    selected = _validation_history(
        season,
        history,
        all_seasons,
        current_season,
        DEFCON_START_SEASON,
        require_current_history=require_current_history,
    )
    prior = resolve_prior_defcon(
        all_seasons,
        season or current_season,
        min_minutes,
        using_live_history=(season is None or season == current_season),
    )
    scored = defcon.backtest_defcon_count_probabilities(
        selected,
        min_minutes=min_minutes,
        prior=prior,
    )
    if scored.is_empty():
        return DefconProbabilityValidation(
            n_predictions=0,
            model_brier=None,
            binary_model_brier=None,
            count_model_brier=None,
            raw_rate_brier=None,
            constant_brier=None,
            model_ece=None,
            binary_model_ece=None,
            count_model_ece=None,
            raw_rate_ece=None,
            model_improvement_vs_raw=None,
            model_improvement_vs_binary=None,
            model_improvement_vs_count=None,
            model_improvement_vs_constant=None,
            calibration=[],
        )

    # Carry the last available rate across gameweeks with no eligible games.
    scored = scored.sort("as_of_gw").join_asof(
        defcon.expanding_hit_rate(selected, min_minutes),
        on="as_of_gw",
        strategy="backward",
    )
    model_brier = _brier_or_none(scored, "prob")
    binary_model_brier = _brier_or_none(scored, "binary_prob")
    count_model_brier = _brier_or_none(scored, "count_prob")
    raw_rate_brier = _brier_or_none(scored, "raw_rate")
    constant_brier = _brier_or_none(scored, "constant_prob")
    calibration, model_ece = _calibration_bins(scored, "prob", bins)
    _, binary_model_ece = _calibration_bins(scored, "binary_prob", bins)
    _, count_model_ece = _calibration_bins(scored, "count_prob", bins)
    _, raw_rate_ece = _calibration_bins(scored, "raw_rate", bins)

    return DefconProbabilityValidation(
        n_predictions=scored.height,
        model_brier=model_brier,
        binary_model_brier=binary_model_brier,
        count_model_brier=count_model_brier,
        raw_rate_brier=raw_rate_brier,
        constant_brier=constant_brier,
        model_ece=model_ece,
        binary_model_ece=binary_model_ece,
        count_model_ece=count_model_ece,
        raw_rate_ece=raw_rate_ece,
        model_improvement_vs_raw=_relative_improvement(model_brier, raw_rate_brier),
        model_improvement_vs_binary=_relative_improvement(
            model_brier, binary_model_brier
        ),
        model_improvement_vs_count=_relative_improvement(
            model_brier, count_model_brier
        ),
        model_improvement_vs_constant=_relative_improvement(
            model_brier, constant_brier
        ),
        calibration=calibration,
    )


def _compute_expected_points_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    fixture_snapshots: pl.DataFrame,
    player_snapshots: pl.DataFrame,
    horizon: int,
    season: str | None,
    *,
    resolve_prior_rates: PriorRatesResolver,
    resolve_prior_defcon: PriorDefconResolver,
    load_season_fixture_snapshots: SeasonSnapshotLoader | None,
    load_season_player_snapshots: SeasonSnapshotLoader | None,
    require_current_history: RequireCurrentHistory,
) -> ExpectedPointsValidation:
    """Run the point-in-time expected points backtest for one season."""
    selected = _validation_history(
        season,
        history,
        all_seasons,
        current_season,
        require_current_history=require_current_history,
    )
    target_season = season or current_season
    using_live_history = season is None or season == current_season
    prior = resolve_prior_rates(all_seasons, target_season)
    defcon_prior = resolve_prior_defcon(
        all_seasons,
        target_season,
        expected_points.FULL_APPEARANCE_MINUTES,
        using_live_history=using_live_history,
    )
    if using_live_history:
        season_fixtures = fixture_snapshots
        season_players = player_snapshots
    elif (
        load_season_fixture_snapshots is not None
        and load_season_player_snapshots is not None
    ):
        season_fixtures = load_season_fixture_snapshots(target_season)
        season_players = load_season_player_snapshots(target_season)
    else:
        season_fixtures = pl.DataFrame(schema=data.FIXTURE_SNAPSHOT_SCHEMA)
        season_players = pl.DataFrame(schema=data.PLAYER_SNAPSHOT_SCHEMA)

    scored = expected_points.backtest_expected_points(
        selected,
        horizon=horizon,
        prior=prior,
        defcon_prior=defcon_prior,
        fixture_snapshots=None if season_fixtures.is_empty() else season_fixtures,
        player_snapshots=None if season_players.is_empty() else season_players,
    )
    if scored.is_empty():
        return ExpectedPointsValidation(
            horizon=horizon,
            top_k=expected_points.BACKTEST_TOP_K,
            n_predictions=0,
            n_gameweeks=0,
            signals=[],
            ep_next_n_predictions=0,
            ep_next_n_gameweeks=0,
            ep_next_signals=[],
        )

    full = scored.drop_nulls(EXPECTED_POINTS_VALIDATION_SIGNALS)
    if full.is_empty():
        n_predictions = 0
        n_gameweeks = 0
        signals: list[ExpectedPointsSignalValidation] = []
    else:
        n_predictions = full.height
        n_gameweeks = full["as_of_gw"].n_unique()
        signals = [
            ExpectedPointsSignalValidation(**row)
            for row in expected_points.summarise_backtest(
                full, EXPECTED_POINTS_VALIDATION_SIGNALS
            ).to_dicts()
        ]

    if horizon == 1 and not full.is_empty():
        ep_next_scored = full.drop_nulls(EXPECTED_POINTS_EP_NEXT_SIGNALS)
    else:
        ep_next_scored = pl.DataFrame()

    if ep_next_scored.is_empty():
        ep_next_n_predictions = 0
        ep_next_n_gameweeks = 0
        ep_next_signals: list[ExpectedPointsSignalValidation] = []
    else:
        ep_next_n_predictions = ep_next_scored.height
        ep_next_n_gameweeks = ep_next_scored["as_of_gw"].n_unique()
        ep_next_signals = [
            ExpectedPointsSignalValidation(**row)
            for row in expected_points.summarise_backtest(
                ep_next_scored, EXPECTED_POINTS_EP_NEXT_SIGNALS
            ).to_dicts()
        ]

    return ExpectedPointsValidation(
        horizon=horizon,
        top_k=expected_points.BACKTEST_TOP_K,
        n_predictions=n_predictions,
        n_gameweeks=n_gameweeks,
        signals=signals,
        ep_next_n_predictions=ep_next_n_predictions,
        ep_next_n_gameweeks=ep_next_n_gameweeks,
        ep_next_signals=ep_next_signals,
    )


def _compute_club_form_validation(
    history: pl.DataFrame,
    all_seasons: pl.DataFrame,
    current_season: str,
    window: int,
    horizon: int,
    min_train_rows: int,
    season: str | None,
    *,
    require_current_history: RequireCurrentHistory,
) -> list[ClubFormValidation]:
    """Run the club-form validation backtest for one season."""
    selected = _validation_history(
        season,
        history,
        all_seasons,
        current_season,
        require_current_history=require_current_history,
    )
    scored = club.backtest_club_form_signals(
        selected,
        window=window,
        horizon=horizon,
        min_train_rows=min_train_rows,
    )
    summary = club.summarise_club_form_validation(scored)
    return [
        ClubFormValidation(**row)
        for row in summary.select(CLUB_FORM_VALIDATION_COLUMNS).to_dicts()
    ]
