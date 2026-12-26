"""Run real-data smoke checks against local FPL data."""

from __future__ import annotations

import argparse
import math
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import polars as pl

from fpl_analytics_engine import data, data_health, defcon, player

DEFCON_DIAGNOSTIC_MIN_MINUTES = 60
DEFCON_DIAGNOSTIC_CALIBRATION_BINS = 10
DEFCON_SEVERE_MIN_PREDICTIONS = 500
DEFCON_SEVERE_BRIER_DETERIORATION = 0.02
DEFCON_SEVERE_MAX_ECE = 0.08


@dataclass(frozen=True)
class LiveDefconDiagnostic:
    """Hold live-season DefCon Brier and calibration summary metrics."""

    season: str
    prior_season: str
    max_round: int
    predictions: int
    prob_brier_prior: float
    prob_brier_base: float
    count_brier_prior: float
    count_brier_base: float
    ece_prior: float | None


def _single_code(current: pl.DataFrame) -> int | None:
    """Return the single non-null current-season code if every row agrees."""
    if current["code"].null_count() > 0:
        return None
    codes = current["code"].unique().to_list()
    if len(codes) != 1:
        return None
    return int(codes[0])


def _approx_equal(left: float | None, right: float) -> bool:
    """Return whether ``left`` approximately equals ``right``."""
    return left is not None and math.isclose(left, right, rel_tol=1e-9, abs_tol=1e-9)


@dataclass(frozen=True)
class SmokeResult:
    """Report the chosen player, any failures and the live diagnostic."""

    failures: list[str]
    player_name: str | None = None
    diagnostic: LiveDefconDiagnostic | None = None


def _select_player(
    history: pl.DataFrame, current_season: str, expected_seasons: set[str]
) -> str | None:
    """Pick an active player who exercises the partial-season coverage checks.

    Match seasons by stable code, but require an unambiguous current name
    so the same check can be repeated with an explicit player override.
    """
    partial = pl.col("season") == data_health.PARTIAL_EXPECTED_STAT_SEASON
    start = data_health.PARTIAL_EXPECTED_STAT_START_GW
    covered = partial & (pl.col("round") >= start)
    eligible = (
        history.filter(pl.col("season").is_in(expected_seasons))
        .group_by("code")
        .agg(
            seasons=pl.col("season").n_unique(),
            earlier_minutes=pl.col("minutes").filter(partial & ~covered).sum(),
            covered_minutes=pl.col("minutes").filter(covered).sum(),
            covered_xgi=pl.col("expected_goal_involvements").filter(covered).sum(),
        )
        .filter(
            pl.col("seasons") == len(expected_seasons),
            pl.col("covered_minutes") > 0,
        )
    )
    candidates = (
        history.filter(
            pl.col("season") == current_season, pl.col("web_name").is_not_null()
        )
        .group_by("web_name")
        .agg(
            code=pl.col("code").first(),
            codes=pl.col("code").n_unique(),
            minutes=pl.col("minutes").sum(),
        )
        .filter(pl.col("codes") == 1, pl.col("minutes") > 0)
        .join(eligible, on="code", how="inner")
        # Prefer players whose xGI/90 would change with the wrong denominator.
        .sort(
            (pl.col("earlier_minutes") > 0) & (pl.col("covered_xgi") > 0),
            "minutes",
            "code",
            "web_name",
            descending=[True, True, False, False],
        )
    )
    return None if candidates.is_empty() else candidates["web_name"][0]


def run_smoke(data_root: Path, player_name: str | None = None) -> SmokeResult:
    """Run the same publication checks for refresh and standalone smoke.

    Args:
        data_root: Root directory containing per-season snapshots.
        player_name: Optional current FPL name overriding automatic selection.

    Returns:
        Check results, including the live DefCon diagnostic when available.
    """
    failures = [
        f"{check.subject}: {check.message}"
        for check in data_health.validate_data_root(data_root)
        if not check.ok
    ]
    if failures:
        return SmokeResult(failures)

    all_seasons = data.load_all_seasons(data_root)
    current_season = data.latest_enriched_season(data_root)
    expected_seasons = set(data_health.expected_seasons(data_root))
    if player_name is None:
        player_name = _select_player(all_seasons, current_season, expected_seasons)
        if player_name is None:
            return SmokeResult(
                ["No active player covers all seasons with 2022-23 xGI minutes."]
            )

    failures = _player_failures(
        all_seasons, current_season, expected_seasons, player_name
    )
    if failures:
        return SmokeResult(failures, player_name)
    diagnostic = live_defcon_diagnostic(data_root)
    if diagnostic is not None:
        failures = defcon_diagnostic_failures(diagnostic)
    return SmokeResult(failures, player_name, diagnostic)


def smoke_failures(data_root: Path, player_name: str | None = None) -> list[str]:
    """Return failure messages for the real-data smoke checks.

    Args:
        data_root: Root directory containing per-season snapshots.
        player_name: Optional current FPL name overriding automatic selection.

    Returns:
        Failure messages, or an empty list on success.
    """
    return run_smoke(data_root, player_name).failures


def _player_failures(
    all_seasons: pl.DataFrame,
    current_season: str,
    expected_seasons: set[str],
    player_name: str,
) -> list[str]:
    """Check cross-season player detail and the expected-stat boundary."""
    current = all_seasons.filter(
        (pl.col("season") == current_season) & (pl.col("web_name") == player_name)
    )
    if current.is_empty():
        return [f"{player_name} was not found in {current_season}."]

    code = _single_code(current)
    if code is None:
        return [f"{player_name} does not map to one stable current-season code."]

    history = all_seasons.filter(pl.col("code") == code)
    seasons = set(history["season"].unique().to_list())
    missing = sorted(
        expected_seasons - seasons,
        key=data.season_sort_key,
    )
    if missing:
        return [f"{player_name} is missing seasons: {', '.join(missing)}."]

    summaries = player.season_summaries(history)
    by_season = {row["season"]: row for row in summaries.to_dicts()}
    if set(by_season) != expected_seasons:
        return [f"{player_name} season summaries do not cover every expected season."]

    partial_season = data_health.PARTIAL_EXPECTED_STAT_SEASON
    partial_start = data_health.PARTIAL_EXPECTED_STAT_START_GW
    season_2022 = history.filter(pl.col("season") == partial_season)
    expected_rows = season_2022.filter(pl.col("round") >= partial_start)
    expected_minutes = float(expected_rows["minutes"].sum() or 0)
    if expected_minutes <= 0:
        return [
            f"{partial_season} has no expected-stat minutes from GW{partial_start}"
            " onward."
        ]

    expected_xgi = float(expected_rows["expected_goal_involvements"].sum() or 0)
    expected_xgi90 = expected_xgi / expected_minutes * 90
    actual_xgi90 = by_season[partial_season]["xgi90"]
    if not _approx_equal(actual_xgi90, expected_xgi90):
        return [
            f"{partial_season} xGI/90 is not scoped to GW{partial_start}+ "
            f"(expected {expected_xgi90:.4f}, got {actual_xgi90})."
        ]

    gameweeks_2022 = player.player_gameweeks(season_2022, window=5)
    pre_expected = gameweeks_2022.filter(pl.col("round") < partial_start)
    if pre_expected["expected_goal_involvements"].drop_nulls().len():
        return [
            f"{partial_season} pre-GW{partial_start} expected stats are not null in"
            " player detail."
        ]
    if pre_expected["rolling_xgi90"].drop_nulls().len():
        return [
            f"{partial_season} pre-GW{partial_start} rolling xGI/90 is not null in"
            " player detail."
        ]

    return []


def live_defcon_diagnostic(data_root: Path) -> LiveDefconDiagnostic | None:
    """Evaluate live-season DefCon Brier and calibration against its prior.

    Args:
        data_root: Root directory containing per-season enriched snapshots.

    Returns:
        Summary metrics for the latest enriched season when the latest earlier
        archived season has eligible DefCon history and the live season has at
        least two gameweeks of scored appearances, else ``None``.
    """
    seasons = sorted(
        (path.parent.name for path in data_root.glob("*/enriched.parquet")),
        key=data.season_sort_key,
    )
    if len(seasons) < 2:
        return None

    prior_season, current_season = seasons[-2], seasons[-1]
    prior_history = data.load_enriched(data_root / prior_season)
    prior = defcon.prior_season_defcon(
        prior_history, min_minutes=DEFCON_DIAGNOSTIC_MIN_MINUTES
    )
    if prior.is_empty():
        return None

    current_history = data.load_enriched(data_root / current_season)
    if current_history.is_empty() or "round" not in current_history.columns:
        return None
    max_round = current_history["round"].max()
    if not isinstance(max_round, int) or max_round < 2:
        return None

    base = defcon.backtest_defcon_count_probabilities(
        current_history, min_minutes=DEFCON_DIAGNOSTIC_MIN_MINUTES
    )
    with_prior = defcon.backtest_defcon_count_probabilities(
        current_history, min_minutes=DEFCON_DIAGNOSTIC_MIN_MINUTES, prior=prior
    )
    if base.is_empty() or with_prior.is_empty():
        return None

    ece_prior = defcon.expected_calibration_error(
        defcon.calibration_table(with_prior, "prob", DEFCON_DIAGNOSTIC_CALIBRATION_BINS)
    )
    return LiveDefconDiagnostic(
        season=current_season,
        prior_season=prior_season,
        max_round=max_round,
        predictions=with_prior.height,
        prob_brier_prior=defcon.brier_score(with_prior, "prob"),
        prob_brier_base=defcon.brier_score(base, "prob"),
        count_brier_prior=defcon.brier_score(with_prior, "count_prob"),
        count_brier_base=defcon.brier_score(base, "count_prob"),
        ece_prior=ece_prior,
    )


def defcon_diagnostic_failures(diagnostic: LiveDefconDiagnostic) -> list[str]:
    """Return failure messages when live DefCon metrics severely degrade.

    Finiteness and non-negativity checks always run; Brier deterioration and
    10-bin ECE threshold checks activate once ``diagnostic.predictions``
    reaches ``DEFCON_SEVERE_MIN_PREDICTIONS`` to avoid small-sample noise in
    early gameweeks (for example GW2 after a season rollover).

    Args:
        diagnostic: Live-season DefCon summary from
            :func:`live_defcon_diagnostic`.

    Returns:
        Failure messages for non-finite scores or severe Brier/ECE
        degradation. An empty list means the diagnostic passed.
    """
    failures: list[str] = []
    prefix = f"{diagnostic.season} GW1-{diagnostic.max_round} DefCon"
    enforce_thresholds = diagnostic.predictions >= DEFCON_SEVERE_MIN_PREDICTIONS

    brier_values = (
        diagnostic.prob_brier_prior,
        diagnostic.prob_brier_base,
        diagnostic.count_brier_prior,
        diagnostic.count_brier_base,
    )
    if not all(math.isfinite(value) for value in brier_values):
        failures.append(f"{prefix} produced non-finite Brier scores.")
    elif enforce_thresholds:
        if (
            diagnostic.prob_brier_prior
            > diagnostic.prob_brier_base + DEFCON_SEVERE_BRIER_DETERIORATION
        ):
            failures.append(
                f"{prefix} prob Brier severely degraded "
                f"(prior={diagnostic.prob_brier_prior:.4f}, "
                f"base={diagnostic.prob_brier_base:.4f}, "
                f"tolerance=+{DEFCON_SEVERE_BRIER_DETERIORATION:.2f})."
            )
        if (
            diagnostic.count_brier_prior
            > diagnostic.count_brier_base + DEFCON_SEVERE_BRIER_DETERIORATION
        ):
            failures.append(
                f"{prefix} count_prob Brier severely degraded "
                f"(prior={diagnostic.count_brier_prior:.4f}, "
                f"base={diagnostic.count_brier_base:.4f}, "
                f"tolerance=+{DEFCON_SEVERE_BRIER_DETERIORATION:.2f})."
            )

    if (
        diagnostic.ece_prior is None
        or not math.isfinite(diagnostic.ece_prior)
        or diagnostic.ece_prior < 0.0
    ):
        failures.append(
            f"{prefix} produced invalid 10-bin ECE (ece={diagnostic.ece_prior})."
        )
    elif enforce_thresholds and diagnostic.ece_prior >= DEFCON_SEVERE_MAX_ECE:
        failures.append(
            f"{prefix} 10-bin ECE severely degraded "
            f"(ece={diagnostic.ece_prior:.4f}, limit<{DEFCON_SEVERE_MAX_ECE:.2f})."
        )

    return failures


def format_defcon_diagnostic(diagnostic: LiveDefconDiagnostic) -> str:
    """Format a one-line summary of live DefCon Brier and ECE metrics.

    Args:
        diagnostic: Live-season DefCon summary from
            :func:`live_defcon_diagnostic`.

    Returns:
        Human-readable single-line diagnostic string.
    """
    ece_text = (
        f"{diagnostic.ece_prior:.4f}" if diagnostic.ece_prior is not None else "None"
    )
    return (
        f"[INFO] Live DefCon ({diagnostic.season} GW1-{diagnostic.max_round}, "
        f"prior {diagnostic.prior_season}, n={diagnostic.predictions}): "
        f"prob Brier {diagnostic.prob_brier_prior:.4f} "
        f"(base {diagnostic.prob_brier_base:.4f}), "
        f"count Brier {diagnostic.count_brier_prior:.4f} "
        f"(base {diagnostic.count_brier_base:.4f}), "
        f"10-bin ECE {ece_text}."
    )


def main(argv: Sequence[str] | None = None) -> int:
    """Run the real-data smoke command."""
    parser = argparse.ArgumentParser(
        description="Run opt-in smoke checks against local FPL data.",
    )
    parser.add_argument(
        "--data-root",
        type=Path,
        default=Path("data"),
        help="Root directory containing per-season Parquet snapshots.",
    )
    parser.add_argument(
        "--player",
        help="Override the automatically selected player with an FPL web_name.",
    )
    args = parser.parse_args(argv)

    result = run_smoke(args.data_root, args.player)
    if result.failures:
        for failure in result.failures:
            print(f"[FAIL] {failure}")
        return 1
    if result.diagnostic is not None:
        print(format_defcon_diagnostic(result.diagnostic))
    print(f"[OK] Real-data smoke passed for {result.player_name}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
