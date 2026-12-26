"""Tests for the real-data smoke check module."""

from pathlib import Path

import polars as pl
import pytest

from fpl_analytics_engine import data_health, player, refresh, smoke


def _row(
    season: str,
    *,
    round_: int = 1,
    element: int = 7,
    code: int | None = 500,
    web_name: str = "Saka",
    minutes: int = 90,
    expected_goals: float | None = 0.2,
    expected_assists: float | None = 0.1,
    expected_goal_involvements: float | None = 0.3,
    defcon_hit: bool | None = None,
    defcon_threshold: int | None = None,
    defensive_contribution: int | None = None,
) -> dict:
    return {
        "element": element,
        "code": code,
        "round": round_,
        "kickoff_time": f"2025-08-{round_:02d}T15:00:00Z",
        "minutes": minutes,
        "total_points": 5,
        "value": 80,
        "web_name": web_name,
        "position": "MID",
        "team_name": "Arsenal",
        "season": season,
        "defcon_hit": defcon_hit,
        "defcon_threshold": defcon_threshold,
        "defensive_contribution": defensive_contribution,
        "expected_goals": expected_goals,
        "expected_assists": expected_assists,
        "expected_goal_involvements": expected_goal_involvements,
        "expected_goals_conceded": 1.0,
    }


def _write_enriched(data_root: Path, season: str, rows: list[dict]) -> None:
    # Fill unused historical rounds without changing the player under test.
    if season in data_health.BASE_EXPECTED_SEASONS:
        missing = set(range(1, 39)) - {row["round"] for row in rows}
        if season == "2022-23":
            missing.discard(7)
        rows = rows + [
            _row(
                season,
                round_=gw,
                element=99,
                code=909,
                web_name="Bench",
                minutes=0,
                defcon_hit=False if season == "2025-26" else None,
                defcon_threshold=12 if season == "2025-26" else None,
                defensive_contribution=0 if season == "2025-26" else None,
            )
            for gw in sorted(missing)
        ]
    season_dir = data_root / season
    season_dir.mkdir(parents=True, exist_ok=True)
    pl.DataFrame(
        rows,
        schema_overrides={
            "code": pl.Int64,
            "defcon_hit": pl.Boolean,
            "defcon_threshold": pl.Int64,
            "defensive_contribution": pl.Int64,
            "expected_goals": pl.Float64,
            "expected_assists": pl.Float64,
            "expected_goal_involvements": pl.Float64,
        },
    ).write_parquet(season_dir / "enriched.parquet")


def _write_valid_smoke_root(data_root: Path) -> None:
    """Create a minimal multi-season snapshot root that passes smoke checks."""
    _write_enriched(
        data_root,
        "2022-23",
        [
            _row(
                "2022-23",
                round_=1,
                expected_goals=None,
                expected_assists=None,
                expected_goal_involvements=None,
            ),
            _row(
                "2022-23",
                round_=16,
                expected_goals=0.4,
                expected_assists=0.2,
                expected_goal_involvements=0.6,
            ),
        ],
    )
    for season in ("2023-24", "2024-25"):
        _write_enriched(data_root, season, [_row(season)])
    _write_enriched(
        data_root,
        "2025-26",
        [
            _row(
                "2025-26",
                round_=1,
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=13,
            ),
            _row(
                "2025-26",
                round_=2,
                defcon_hit=False,
                defcon_threshold=12,
                defensive_contribution=8,
            ),
        ],
    )


def test_approx_equal_handles_none_and_tolerance_boundaries() -> None:
    assert not smoke._approx_equal(None, 0.6)
    assert smoke._approx_equal(0.6, 0.6 + 5e-10)
    assert not smoke._approx_equal(0.6, 0.6 + 1e-6)


def test_smoke_failures_passes_on_valid_multi_row_snapshot_root(
    tmp_path: Path,
) -> None:
    _write_valid_smoke_root(tmp_path)

    assert smoke.smoke_failures(tmp_path, "Saka") == []


def test_smoke_failures_short_circuits_on_data_health_errors(
    tmp_path: Path,
) -> None:
    failures = smoke.smoke_failures(tmp_path, "Saka")

    assert failures
    assert any("missing" in message.lower() for message in failures)


def test_smoke_failures_reports_missing_player_in_current_season(
    tmp_path: Path,
) -> None:
    _write_valid_smoke_root(tmp_path)

    assert smoke.smoke_failures(tmp_path, "Unknown") == [
        "Unknown was not found in 2025-26."
    ]


@pytest.mark.parametrize(
    "codes",
    [
        [500, 501],
        [None, None],
        [500, None],
    ],
)
def test_smoke_failures_reports_unstable_or_null_current_season_code(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    codes: list[int | None],
) -> None:
    _write_valid_smoke_root(tmp_path)
    _write_enriched(
        tmp_path,
        "2025-26",
        [
            _row(
                "2025-26",
                round_=index + 1,
                element=7 + index,
                code=code,
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=13,
            )
            for index, code in enumerate(codes)
        ],
    )
    # Bypass data_health so smoke's own code-stability guard is exercised even
    # when current-season rows contain null codes.
    monkeypatch.setattr(data_health, "validate_data_root", lambda _: [])

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "Saka does not map to one stable current-season code."
    ]


def test_smoke_failures_reports_missing_player_seasons_sorted(
    tmp_path: Path,
) -> None:
    _write_valid_smoke_root(tmp_path)
    _write_enriched(
        tmp_path,
        "2022-23",
        [
            _row(
                "2022-23",
                round_=1,
                code=999,
                web_name="Other",
                expected_goals=None,
                expected_assists=None,
                expected_goal_involvements=None,
            ),
            _row("2022-23", round_=16, code=999, web_name="Other"),
        ],
    )
    _write_enriched(tmp_path, "2024-25", [_row("2024-25", code=999, web_name="Other")])

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "Saka is missing seasons: 2022-23, 2024-25."
    ]


def test_smoke_failures_reports_incomplete_season_summaries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_valid_smoke_root(tmp_path)
    original = player.season_summaries

    def drop_one_season(history: pl.DataFrame) -> pl.DataFrame:
        return original(history).filter(pl.col("season") != "2024-25")

    monkeypatch.setattr(player, "season_summaries", drop_one_season)

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "Saka season summaries do not cover every expected season."
    ]


def test_smoke_failures_reports_zero_expected_stat_minutes_in_2022_23(
    tmp_path: Path,
) -> None:
    _write_valid_smoke_root(tmp_path)
    _write_enriched(
        tmp_path,
        "2022-23",
        [
            _row(
                "2022-23",
                round_=1,
                expected_goals=None,
                expected_assists=None,
                expected_goal_involvements=None,
            ),
            _row(
                "2022-23",
                round_=16,
                minutes=0,
                expected_goals=0.0,
                expected_assists=0.0,
                expected_goal_involvements=0.0,
            ),
        ],
    )

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "2022-23 has no expected-stat minutes from GW16 onward."
    ]


@pytest.mark.parametrize(
    ("bad_xgi90", "expected_text"),
    [
        (9.99, "2022-23 xGI/90 is not scoped to GW16+ (expected 0.6000, got 9.99)."),
        (None, "2022-23 xGI/90 is not scoped to GW16+ (expected 0.6000, got None)."),
    ],
)
def test_smoke_failures_reports_misaligned_2022_23_xgi90(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    bad_xgi90: float | None,
    expected_text: str,
) -> None:
    _write_valid_smoke_root(tmp_path)
    original = player.season_summaries

    def skew_partial_season(history: pl.DataFrame) -> pl.DataFrame:
        return original(history).with_columns(
            pl.when(pl.col("season") == data_health.PARTIAL_EXPECTED_STAT_SEASON)
            .then(pl.lit(bad_xgi90, dtype=pl.Float64))
            .otherwise(pl.col("xgi90"))
            .alias("xgi90")
        )

    monkeypatch.setattr(player, "season_summaries", skew_partial_season)

    assert smoke.smoke_failures(tmp_path, "Saka") == [expected_text]


def test_smoke_failures_reports_non_null_pre_gw16_expected_stats(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_valid_smoke_root(tmp_path)
    original = player.player_gameweeks

    def leak_raw_xgi(frame: pl.DataFrame, *, window: int) -> pl.DataFrame:
        return original(frame, window=window).with_columns(
            pl.when(pl.col("round") < data_health.PARTIAL_EXPECTED_STAT_START_GW)
            .then(0.25)
            .otherwise(pl.col("expected_goal_involvements"))
            .alias("expected_goal_involvements")
        )

    monkeypatch.setattr(player, "player_gameweeks", leak_raw_xgi)

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "2022-23 pre-GW16 expected stats are not null in player detail."
    ]


def test_smoke_failures_reports_non_null_pre_gw16_rolling_xgi90(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_valid_smoke_root(tmp_path)
    original = player.player_gameweeks

    def leak_rolling_xgi(frame: pl.DataFrame, *, window: int) -> pl.DataFrame:
        return original(frame, window=window).with_columns(
            pl.when(pl.col("round") < data_health.PARTIAL_EXPECTED_STAT_START_GW)
            .then(0.25)
            .otherwise(pl.col("rolling_xgi90"))
            .alias("rolling_xgi90")
        )

    monkeypatch.setattr(player, "player_gameweeks", leak_rolling_xgi)

    assert smoke.smoke_failures(tmp_path, "Saka") == [
        "2022-23 pre-GW16 rolling xGI/90 is not null in player detail."
    ]


def test_smoke_selects_active_player_by_code_across_name_changes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _write_valid_smoke_root(tmp_path)
    path = tmp_path / "2025-26" / "enriched.parquet"
    pl.read_parquet(path).with_columns(
        pl.when(pl.col("code") == 500)
        .then(pl.lit("New name"))
        .otherwise(pl.col("web_name"))
        .alias("web_name")
    ).write_parquet(path)
    assert smoke.main(["--data-root", str(tmp_path)]) == 0
    assert "passed for New name." in capsys.readouterr().out
    assert smoke.smoke_failures(tmp_path, "Saka") == ["Saka was not found in 2025-26."]


def test_smoke_fails_if_no_active_cross_season_player(tmp_path: Path) -> None:
    _write_valid_smoke_root(tmp_path)
    path = tmp_path / "2025-26" / "enriched.parquet"
    pl.read_parquet(path).with_columns(pl.lit(0).alias("minutes")).write_parquet(path)
    assert "No active player" in smoke.smoke_failures(tmp_path)[0]


def test_main_prints_ok_and_fail_statuses(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _write_valid_smoke_root(tmp_path)

    exit_ok = smoke.main(["--data-root", str(tmp_path), "--player", "Saka"])
    assert exit_ok == 0
    assert capsys.readouterr().out.strip() == "[OK] Real-data smoke passed for Saka."

    exit_fail = smoke.main(["--data-root", str(tmp_path), "--player", "Missing"])
    assert exit_fail == 1
    assert capsys.readouterr().out.strip() == "[FAIL] Missing was not found in 2025-26."


def test_main_uses_default_arguments_and_prints_multiple_failures(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    seen: list[tuple[Path, str | None]] = []

    def fake_smoke(data_root: Path, player_name: str | None) -> smoke.SmokeResult:
        seen.append((data_root, player_name))
        return smoke.SmokeResult(["First failure.", "Second failure."])

    monkeypatch.setattr(smoke, "run_smoke", fake_smoke)

    exit_code = smoke.main([])
    assert exit_code == 1
    assert seen == [(Path("data"), None)]
    assert capsys.readouterr().out.splitlines() == [
        "[FAIL] First failure.",
        "[FAIL] Second failure.",
    ]


def test_live_defcon_diagnostic_returns_none_without_prior_defcon(
    tmp_path: Path,
) -> None:
    _write_valid_smoke_root(tmp_path)

    assert smoke.live_defcon_diagnostic(tmp_path) is None


def test_live_defcon_diagnostic_and_guardrails(tmp_path: Path) -> None:
    _write_valid_smoke_root(tmp_path)
    _write_enriched(
        tmp_path,
        "2025-26",
        [
            _row(
                "2025-26",
                round_=r,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=(r % 2 == 0),
                defcon_threshold=12,
                defensive_contribution=13 if r % 2 == 0 else 8,
            )
            for r in range(1, 5)
        ]
        + [
            _row(
                "2025-26",
                round_=r,
                element=8,
                code=501,
                web_name="Rice",
                defcon_hit=(r % 2 == 1),
                defcon_threshold=12,
                defensive_contribution=14 if r % 2 == 1 else 7,
            )
            for r in range(1, 5)
        ],
    )
    _write_enriched(
        tmp_path,
        "2026-27",
        [
            _row(
                "2026-27",
                round_=r,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=(r % 2 == 0),
                defcon_threshold=12,
                defensive_contribution=13 if r % 2 == 0 else 8,
            )
            for r in range(1, 4)
        ]
        + [
            _row(
                "2026-27",
                round_=r,
                element=8,
                code=501,
                web_name="Rice",
                defcon_hit=(r % 2 == 1),
                defcon_threshold=12,
                defensive_contribution=14 if r % 2 == 1 else 7,
            )
            for r in range(1, 4)
        ],
    )

    diagnostic = smoke.live_defcon_diagnostic(tmp_path)
    assert diagnostic is not None
    assert diagnostic.season == "2026-27"
    assert diagnostic.prior_season == "2025-26"
    assert diagnostic.max_round == 3
    assert diagnostic.predictions > 0

    # Verify formatting and guardrail evaluation directly against known healthy
    # and degraded diagnostics (tiny synthetic fixtures have noisy ECE).
    healthy = smoke.LiveDefconDiagnostic(
        season="2026-27",
        prior_season="2025-26",
        max_round=3,
        predictions=4,
        prob_brier_prior=0.1305,
        prob_brier_base=0.1324,
        count_brier_prior=0.1301,
        count_brier_base=0.1322,
        ece_prior=0.0188,
    )
    assert smoke.defcon_diagnostic_failures(healthy) == []
    line = smoke.format_defcon_diagnostic(healthy)
    assert "[INFO] Live DefCon (2026-27 GW1-3, prior 2025-26, n=4):" in line
    assert "prob Brier 0.1305 (base 0.1324)" in line
    assert "count Brier 0.1301 (base 0.1322)" in line
    assert "10-bin ECE 0.0188." in line

    degraded = smoke.LiveDefconDiagnostic(
        season="2026-27",
        prior_season="2025-26",
        max_round=5,
        predictions=smoke.DEFCON_SEVERE_MIN_PREDICTIONS,
        prob_brier_prior=0.1650,
        prob_brier_base=0.1324,
        count_brier_prior=0.1600,
        count_brier_base=0.1322,
        ece_prior=0.0910,
    )
    failures = smoke.defcon_diagnostic_failures(degraded)
    assert len(failures) == 3
    assert any("prob Brier severely degraded" in msg for msg in failures)
    assert any("count_prob Brier severely degraded" in msg for msg in failures)
    assert any(
        "10-bin ECE severely degraded (ece=0.0910, limit<0.08)." in msg
        for msg in failures
    )

    # Below the minimum prediction count, threshold gates stay quiet to avoid
    # small-sample GW2 noise while finiteness/validity checks still enforce.
    small_sample_noisy = smoke.LiveDefconDiagnostic(
        season="2027-28",
        prior_season="2026-27",
        max_round=2,
        predictions=smoke.DEFCON_SEVERE_MIN_PREDICTIONS - 1,
        prob_brier_prior=0.1650,
        prob_brier_base=0.1324,
        count_brier_prior=0.1600,
        count_brier_base=0.1322,
        ece_prior=0.0910,
    )
    assert smoke.defcon_diagnostic_failures(small_sample_noisy) == []


def test_live_defcon_diagnostic_edge_cases_and_rollover(tmp_path: Path) -> None:
    # Single season -> None.
    _write_enriched(
        tmp_path,
        "2025-26",
        [
            _row(
                "2025-26",
                round_=1,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=13,
            )
        ],
    )
    assert smoke.live_defcon_diagnostic(tmp_path) is None

    # Empty preseason archive -> None.
    empty_df = pl.read_parquet(tmp_path / "2025-26" / "enriched.parquet").clear()
    empty_dir = tmp_path / "2026-27"
    empty_dir.mkdir(parents=True, exist_ok=True)
    empty_df.write_parquet(empty_dir / "enriched.parquet")
    assert smoke.live_defcon_diagnostic(tmp_path) is None

    # GW1-only archive -> None.
    _write_enriched(
        tmp_path,
        "2026-27",
        [
            _row(
                "2026-27",
                round_=1,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=13,
            )
        ],
    )
    assert smoke.live_defcon_diagnostic(tmp_path) is None

    # max_round >= 2 with no 60-minute appearances -> empty backtest -> None.
    _write_enriched(
        tmp_path,
        "2026-27",
        [
            _row(
                "2026-27",
                round_=r,
                element=7,
                code=500,
                web_name="Saka",
                minutes=30,
                defcon_hit=True,
                defcon_threshold=12,
                defensive_contribution=13,
            )
            for r in range(1, 4)
        ],
    )
    assert smoke.live_defcon_diagnostic(tmp_path) is None

    # Season rollover selects 2026-27 as prior for 2027-28 rather than 2025-26.
    _write_enriched(
        tmp_path,
        "2026-27",
        [
            _row(
                "2026-27",
                round_=r,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=(r % 2 == 0),
                defcon_threshold=12,
                defensive_contribution=13 if r % 2 == 0 else 8,
            )
            for r in range(1, 4)
        ],
    )
    _write_enriched(
        tmp_path,
        "2027-28",
        [
            _row(
                "2027-28",
                round_=r,
                element=7,
                code=500,
                web_name="Saka",
                defcon_hit=(r % 2 == 1),
                defcon_threshold=12,
                defensive_contribution=14 if r % 2 == 1 else 7,
            )
            for r in range(1, 4)
        ],
    )
    rollover = smoke.live_defcon_diagnostic(tmp_path)
    assert rollover is not None
    assert rollover.season == "2027-28"
    assert rollover.prior_season == "2026-27"
    assert rollover.max_round == 3


@pytest.mark.parametrize(
    ("ece_prior", "prob_brier_prior", "expected_fragments"),
    [
        (None, 0.13, ["invalid 10-bin ECE (ece=None)"]),
        (float("nan"), 0.13, ["invalid 10-bin ECE"]),
        (-0.01, 0.13, ["invalid 10-bin ECE (ece=-0.01)"]),
        (float("inf"), 0.13, ["invalid 10-bin ECE"]),
        (0.02, float("inf"), ["non-finite Brier scores"]),
    ],
)
def test_defcon_diagnostic_failures_reject_invalid_values_even_on_small_samples(
    ece_prior: float | None,
    prob_brier_prior: float,
    expected_fragments: list[str],
) -> None:
    diagnostic = smoke.LiveDefconDiagnostic(
        season="2027-28",
        prior_season="2026-27",
        max_round=2,
        predictions=150,
        prob_brier_prior=prob_brier_prior,
        prob_brier_base=0.13,
        count_brier_prior=0.13,
        count_brier_base=0.13,
        ece_prior=ece_prior,
    )
    failures = smoke.defcon_diagnostic_failures(diagnostic)
    for fragment in expected_fragments:
        assert any(fragment in msg for msg in failures)

    if ece_prior is None:
        assert "10-bin ECE None." in smoke.format_defcon_diagnostic(diagnostic)


def test_main_prints_defcon_diagnostic_and_blocks_severe_degradation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    _write_valid_smoke_root(tmp_path)
    healthy = smoke.LiveDefconDiagnostic(
        season="2026-27",
        prior_season="2025-26",
        max_round=15,
        predictions=2425,
        prob_brier_prior=0.1305,
        prob_brier_base=0.1324,
        count_brier_prior=0.1301,
        count_brier_base=0.1322,
        ece_prior=0.0188,
    )
    monkeypatch.setattr(smoke, "live_defcon_diagnostic", lambda _root: healthy)

    exit_ok = smoke.main(["--data-root", str(tmp_path), "--player", "Saka"])
    assert exit_ok == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines == [
        smoke.format_defcon_diagnostic(healthy),
        "[OK] Real-data smoke passed for Saka.",
    ]

    degraded = smoke.LiveDefconDiagnostic(
        season="2026-27",
        prior_season="2025-26",
        max_round=15,
        predictions=2425,
        prob_brier_prior=float("nan"),
        prob_brier_base=0.1324,
        count_brier_prior=0.1301,
        count_brier_base=0.1322,
        ece_prior=0.09,
    )
    monkeypatch.setattr(smoke, "live_defcon_diagnostic", lambda _root: degraded)

    exit_fail = smoke.main(["--data-root", str(tmp_path), "--player", "Saka"])
    assert exit_fail == 1
    fail_lines = capsys.readouterr().out.splitlines()
    assert len(fail_lines) == 2
    assert all(line.startswith("[FAIL] ") for line in fail_lines)


def test_refresh_blocks_publication_on_severe_defcon_degradation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write_valid_smoke_root(tmp_path)

    def stage_backfill(data_root: Path, current_season: str | None) -> dict:
        (data_root / "staged.txt").write_text("unpublished")
        return {}

    degraded = smoke.LiveDefconDiagnostic(
        season="2026-27",
        prior_season="2025-26",
        max_round=15,
        predictions=2000,
        prob_brier_prior=0.13,
        prob_brier_base=0.13,
        count_brier_prior=0.13,
        count_brier_base=0.13,
        ece_prior=0.1,
    )
    monkeypatch.setattr(refresh.backfill, "backfill", stage_backfill)
    monkeypatch.setattr(smoke, "live_defcon_diagnostic", lambda _root: degraded)
    results = refresh.run_refresh(
        refresh.RefreshOptions(data_root=tmp_path, skip_archive=True)
    )
    assert not results[-1].ok
    assert "10-bin ECE severely degraded" in results[-1].message
    assert not (tmp_path / "staged.txt").exists()
