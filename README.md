# FPL Analytics Engine

[![Ruff](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/ruff/main/assets/badge/v2.json)](https://github.com/astral-sh/ruff)
[![Type Check](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/type-check.yml/badge.svg)](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/type-check.yml)
[![Test](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/test.yml/badge.svg)](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/test.yml)
[![Frontend](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/frontend.yml/badge.svg)](https://github.com/IsaacCheng9/fpl-analytics-engine/actions/workflows/frontend.yml)

**Live dashboard:** [fpl-analytics-engine.vercel.app](https://fpl-analytics-engine.vercel.app)

A Fantasy Premier League (FPL) analytics engine that projects expected points
(xPts) across one-, three-, and five-gameweek horizons, ranks players by
projected expected goal involvement (xGI), and estimates how likely each player
is to earn defensive contribution (DefCon) points.

Every metric is point-in-time: as of any gameweek, it uses only results from
that gameweek and earlier. Past rankings can therefore be replayed and scored
against what happened next, and the backtests below include ideas that failed.

## Key Features

- **Expected points (xPts)** – `1-GW`, `3-GW`, and `5-GW` projections across all
  scoring routes, with `xPts/£m`, per-component breakdowns, venue and opponent
  adjustments, and doubtful-player probability scaling
- **Projected xGI rankings** – estimated xGI per 90 times expected minutes
- **DefCon probabilities** – a calibrated model of clearing the defensive
  threshold, given 60+ minutes
- **Club form** – recent attacking and defensive expected output against each
  club's season baseline
- **Built-in backtests** – a Research view covering `Expected Points (xPts)
  Model` (`1/3/5 GW`), `Player Form Signals`, `DefCon Probability Model`, and
  `Recent Club Form`, with full three-season (`2023-24` to `2025-26`) coverage
  for form, `xPts`, and club form
- **Transfer screening** – filters, presets, a shortlist, an `xPts vs Price`
  value-frontier scatter plot (`1/3/5 GW` horizons) alongside `Projected xGI vs
  Price`, and five-gameweek fixture strips with fixture difficulty ratings (FDR)
- **Squad inspection** – captaincy ranked by `xPts` (with projected xGI
  fallback), start or sit swaps, risk flags, replacements with one-click `Plan`,
  and a transfer planner with optimal captaincy, chips (`Wildcard`, `Free Hit`,
  `Bench Boost`, `Triple Captain`), `1/3/5 GW` horizons, `localStorage` plan
  persistence, and automated 1- and 2-transfer suggestions
- **Player detail and comparison** – rolling trends, cross-season history, an
  `Expected Points` card with `1/3/5 GW` KPIs and visual per-component
  breakdown, and side-by-side comparison including `xPts`, `xPts/£m`, `3-GW`,
  and `5-GW` rows
- **Automated data pipeline** – validated snapshots, refreshed by pull request

## Screenshots

<img width="3840" height="3552" alt="Attacking Form table" src="https://github.com/user-attachments/assets/0b9cc474-5cce-4935-b1f2-c0da0d60f684" />

<details>
<summary>DefCon Form</summary>

<img width="3840" height="2160" alt="DefCon Form table" src="https://github.com/user-attachments/assets/2c0b7fa0-7094-49cb-b9aa-67c18742521a" />

</details>

<details>
<summary>DefCon Probability</summary>

<img width="3840" height="2160" alt="DefCon Probability table" src="https://github.com/user-attachments/assets/477bff6f-ed5c-47f1-b375-7d7de2a21774" />

</details>

<details>
<summary>Club Form</summary>

<img width="3840" height="2754" alt="Club Form table" src="https://github.com/user-attachments/assets/ffef5e2d-e980-4ac5-a583-de0791c6f3c0" />

</details>

<details>
<summary>Squad Inspection</summary>

<img width="3840" height="4862" alt="Squad Inspection view" src="https://github.com/user-attachments/assets/03576162-378a-4dc6-9b80-2830038a8cab" />

</details>

<details>
<summary>Research</summary>

<img width="3840" height="4530" alt="Research view" src="https://github.com/user-attachments/assets/0238f1f3-85e2-445d-bb26-40ee81faceba" />

</details>

<details>
<summary>Detailed Player View</summary>

<img width="3840" height="2680" alt="Detailed Player View panel" src="https://github.com/user-attachments/assets/9283e00c-7e42-40f0-8dad-d1095ddc49c2" />

</details>

<details>
<summary>Compare Players</summary>

<img width="3840" height="2680" alt="Compare Players panel" src="https://github.com/user-attachments/assets/e74cc673-a3b1-4e53-9b98-85476115b9c0" />

</details>

<details>
<summary>Dark Mode</summary>

<img width="3840" height="4344" alt="Attacking Form in dark mode with xPts vs Price scatter chart" src="https://github.com/user-attachments/assets/e5197b71-39d3-4ecf-8300-0c27d7a0af5d" />

</details>

## Quick Start

Data snapshots are committed, so the API and dashboard work after checkout.

1. **Install backend dependencies** from the project root:

   ```bash
   uv sync
   ```

2. **Run the API** at [localhost:8000](http://localhost:8000), with interactive
   docs at [localhost:8000/docs](http://localhost:8000/docs):

   ```bash
   uv run uvicorn fpl_analytics_engine.api:app --reload
   ```

3. **Run the dashboard** in a second terminal, then open
   [localhost:5173](http://localhost:5173):

   ```bash
   cd frontend
   bun install
   bun run dev
   ```

## Methodology

### Player Form

Players are ranked by `projected_xgi`, their expected xGI per match:

```text
projected_xgi = est_xgi90 * projected_minutes / 90
```

- `est_xgi90` – the season-to-date rate pulled towards last season's rate, which
  counts as 900 extra minutes. Players with fewer than 900 expected-stat minutes
  last season keep their season-to-date rate.
- `projected_minutes` – a season-anchored recency blend (`20%` last match, `55%`
  exponentially weighted moving average with `alpha = 0.30`, and `25%` season
  average) of minutes per club match, counted from when the player joined the
  game, so doubles and blanks do not distort it
- `delta_xgi90` – the recent rate minus the season rate, shown only as context
- **Goals vs xG / Assists vs xA** – optional columns (off by default) with the
  actual goal and assist counts, per-90 rates, and their surplus over xG and xA
  (totals and per 90) across the same observed matches, for spotting finishing
  over- and underperformance that tends to regress

Windows count gameweeks, so a five-gameweek window at GW30 covers GW26–30.
Double gameweeks include both fixtures, and blanks never pull in older matches.
The dashboard defaults to five gameweeks, or one fewer than the gameweeks played
early in the season, so that recent form still differs from the baseline.

#### Form Backtest Results

Each gameweek from GW6 to GW34 is replayed, and every signal is scored on the
same outfield players' xGI over the next four gameweeks. Players need 450+
season minutes and some minutes in the window. Persistence is the share of a
recent swing that carried forward, so 0% means players reverted to their season
rate. For xGI, it counts only players with 270+ window minutes and 180+ later
minutes. The Research view can also score a single gameweek ahead, which needs
45+ later minutes instead. The 95% intervals use a moving-block bootstrap with
four-gameweek blocks, because neighbouring outcomes overlap.

| Season | xGI90 Swing Persists (95% Interval) | Minutes Swing Persists | Rank Correlation – Projected / Season / Delta | Top 20 Next-4 Points – Projected / Season / Delta |
| --- | --- | --- | --- | --- |
| 2023-24 | 0.0% (-7.5% to +5.6%) | 50.1% | 0.592 / 0.505 / 0.026 | 17.3 / 15.2 / 9.8 |
| 2024-25 | -1.1% (-9.3% to +8.9%) | 52.1% | 0.637 / 0.556 / 0.030 | 17.6 / 15.5 / 11.5 |
| 2025-26 | +2.8% (-5.1% to +9.5%) | 42.0% | 0.592 / 0.489 / 0.032 | 15.4 / 13.0 / 10.6 |

- **Recent xGI swings do not persist** – ranking by them picks players who score
  far fewer points than ranking by season rate
- **Recent minutes changes partly persist** – 42–52% carries forward, so recent
  playing time earns its place in the projection
- **Minutes drive most of the gain** – using the season rate in place of the
  estimated rate lowers the projection's rank correlation by only 0.007–0.013,
  or 0.018–0.033 over GW6–12, when last season weighs most
- **The estimated rate improves overall ordering** – on its own, its top 20
  picks score slightly fewer points than the season rate's
- **Recent minutes add substantial lift** – the recency blend raises rank
  correlation by 0.032–0.044 over season-average minutes, and raises top 20
  picks' points in every season

The recency blend is also the most accurate minutes forecast, measured by mean
absolute error (MAE) in minutes per club match over the next four gameweeks:

| Season | Season Average Only | Recency Blend (Projected Mins) | Recent Window Only |
| --- | ---: | ---: | ---: |
| 2023-24 | 24.0 | 20.3 | 21.9 |
| 2024-25 | 21.6 | 18.6 | 20.0 |
| 2025-26 | 22.5 | 19.8 | 21.9 |

### Expected Points (xPts)

Projected xGI ignores clean sheets, DefCon, bonus, and saves, so it undervalues
defenders. Expected points add up every main scoring route for each of a
player's fixtures across `1-GW`, `3-GW`, and `5-GW` horizons, so doubles count
twice and blanks score zero. The API exposes `xPts/£m` and the eight-component
1-GW breakdown alongside the multi-gameweek totals:

- **Goals and assists** – estimated xG and xA over projected minutes, scaled by
  a venue factor and the opponent's defence, then by position points
- **Appearances** – the chances of playing and of reaching 60 minutes, using the
  same season-anchored recency blend as projected minutes
- **Clean sheets and goals conceded** – a Poisson model of the club's expected
  xGC, from its own defence, the opponent's attack, and the venue
- **DefCon** – 2 points times the DefCon probability at that venue
- **Bonus and saves** – season rates shrunk towards the position average

Venue and club factors compare past xG with the league mean and shrink towards
1.0 on small samples. Cards, own goals, and penalties saved or missed are left
out. The live view covers the next gameweek managers can still plan for,
excludes confirmed prior pre-deadline unavailable absences from playing-time
estimates, zeroes unavailable players across all horizons, and scales doubtful
players in the first gameweek of the horizon by `chance_of_playing_next_round`
(defaulting to 50% when null).

#### Expected Points Backtest Results

Each gameweek from GW6 is replayed for players with 450+ season minutes,
including goalkeepers, and scored on their realised points over the horizon.
Pair accuracy is how often a signal orders a defender and an attacker correctly.
Archived seasons without per-gameweek fixture snapshots (`2023-24` to `2025-26`)
reconstruct schedules from matches eventually played, so rare post-deadline
postponements or abandonments appear at their rescheduled gameweek, whereas
`2026-27` uses archived per-gameweek fixture snapshots. The table below covers the `1-GW`
(next-gameweek) horizon:

| Season | Signal | Rank Correlation | Top 11 Points | Defender-Attacker Pairs |
| --- | --- | ---: | ---: | ---: |
| 2023-24 | Est. xGI/90 | 0.168 | 3.85 | 63.5% |
| | Projected xGI | 0.368 | 5.11 | 71.7% |
| | **xPts** | **0.529** | **5.30** | **74.8%** |
| 2024-25 | Est. xGI/90 | 0.171 | 3.96 | 60.6% |
| | Projected xGI | 0.358 | 5.26 | 69.4% |
| | **xPts** | **0.509** | **5.60** | **73.0%** |
| 2025-26 | Est. xGI/90 | 0.082 | 3.32 | 54.9% |
| | Projected xGI | 0.303 | 4.49 | 65.6% |
| | **xPts** | **0.465** | **4.80** | **70.5%** |

The advantage holds across multi-gameweek horizons as well, with `xPts` beating
`projected_xgi` on rank correlation, top-11 points, and defender-attacker pair
accuracy across `1-GW`, `3-GW`, and `5-GW` horizons in all three complete
seasons:

| Season | Horizon | Rank Correlation – xPts / Projected xGI | Top 11 Points – xPts / Projected xGI | Defender-Attacker Pairs – xPts / Projected xGI |
| --- | --- | ---: | ---: | ---: |
| 2023-24 | 3-GW | 0.529 / 0.377 | 14.88 / 14.55 | 71.9% / 68.9% |
| | 5-GW | 0.522 / 0.385 | 23.60 / 22.64 | 71.0% / 68.8% |
| 2024-25 | 3-GW | 0.545 / 0.388 | 15.84 / 14.95 | 71.7% / 67.4% |
| | 5-GW | 0.558 / 0.413 | 25.80 / 23.73 | 71.9% / 68.2% |
| 2025-26 | 3-GW | 0.473 / 0.302 | 12.89 / 12.03 | 69.0% / 63.2% |
| | 5-GW | 0.459 / 0.302 | 20.45 / 18.82 | 68.4% / 62.6% |

The 2026-27 archive also holds FPL's own `ep_next` forecast. This comparison
covers as-of GW6–15, the gameweeks where it was captured before the deadline.
`ep_next` already reflects injury and availability news, so the fair rival is
xPts with confirmed prior pre-deadline unavailable absences filtered from
playing-time estimates, unavailable players zeroed, and doubtful players scaled
by their chance of playing from the same snapshot:

| Signal | Rank Correlation | Top 11 Points | Defender-Attacker Pairs |
| --- | ---: | ---: | ---: |
| Projected xGI | 0.125 | 4.34 | 57.8% |
| `ep_next` | 0.285 | 4.32 | 62.9% |
| xPts, without availability | 0.320 | 5.21 | 63.6% |
| **xPts, with availability** | **0.362** | **5.25** | **65.7%** |

- **xPts beats `ep_next` on this sample** – by 0.93 points per top 11 pick (95%
  interval +0.18 to +1.63), 0.077 in rank correlation (+0.046 to +0.112), and
  2.9 percentage points in defender-attacker pair accuracy (+1.6 to +4.2 pp,
  pooled across gameweeks), though ten gameweeks is a small sample
- **Availability and absence filtering matter** – even without live
  availability, the recency blend lifts raw xPts ahead of `ep_next` (0.320 vs
  0.285), while combining current availability scaling with pre-deadline
  unavailable-absence filtering on playing time lifts rank correlation further
  to 0.362 and pair accuracy to 65.7%
- **Venue and opponent add a little** – they raise projected xGI's rank
  correlation with next-gameweek xGI by 0.008–0.010 in all three complete
  seasons, and with next-four-gameweek xGI by 0.001–0.004

### Defensive Contribution (DefCon)

FPL awards 2 points for reaching a threshold of defensive actions in a match.
Defenders need 10+ clearances, blocks, interceptions, and tackles (CBIT), while
midfielders and forwards need 12+ of the same actions plus recoveries (CBIRT).

The model estimates `P(Hit | 60+ Mins)` in four steps:

1. A Gamma-Poisson model uses the size of each contribution count, so a player
   who often falls just short rates above one who never gets close
2. From 2026-27, last season's counts inform the estimate for players with 3+
   eligible appearances. They are capped at 10 games and fade as this season's
   appearances accumulate. Players whose threshold changed, such as a defender
   reclassified as a midfielder, use the positional prior instead.
3. A home or away multiplier per position scales the count for the player's next
   fixture. Defenders hit more often away than at home: 29.8% against 23.9% in
   2025-26, and 33.0% against 25.5% in 2026-27 to GW16. It starts at 1.0 and
   shrinks towards it by 300 appearances.
4. Calibration shrinks each probability towards the observed hit rate of similar
   earlier predictions

#### DefCon Backtest Results

The 2025-26 replay predicts each 60+ minute appearance in GW2–38 from the
gameweeks before it, giving 6,635 scored appearances and 1,350 hits. No earlier
DefCon season exists, so this run has no cross-season prior. Lower is better for
both metrics: Brier score measures probability error, and expected calibration
error (ECE) measures whether a predicted 40% happens around 40% of the time.

| Method | Brier | ECE | Verdict |
| --- | ---: | ---: | --- |
| Calibrated count model | 0.1381 | 0.0070 | Used in the dashboard – keeps the count signal with trustworthy probabilities |
| Raw count model | 0.1376 | 0.0328 | Sharpest Brier score, but overconfident |
| Binary empirical-Bayes model | 0.1400 | 0.0120 | Well calibrated, but ignores the size of each count |
| Raw player hit rate | 0.1505 | 0.0630 | Too noisy and overconfident on small samples |
| Constant base rate | 0.1625 | 0.0211 | All players share the hit rate from all eligible appearances before the target gameweek |

Cross-season priors helped early in 2026-27. Over GW1–10 (1,529 scored
appearances), they lowered the calibrated Brier score from 0.1301 to 0.1279
(-1.7%) and ECE from 0.0195 to 0.0189. That Brier score is 4.2% better than the
binary model's 0.1334.

The venue adjustment sharpens the raw count model in both seasons, but most of
the gain is lost in calibration, where the change is within noise:

| Replay | Raw Count Brier | Calibrated Brier | Calibrated ECE |
| --- | ---: | ---: | ---: |
| 2025-26, GW2–38 | 0.1380 → 0.1376 | 0.1382 → 0.1381 | 0.0075 → 0.0070 |
| 2025-26, GW2–16 | 0.1420 → 0.1419 | 0.1413 → 0.1419 (worse) | 0.0198 → 0.0194 |
| 2026-27, GW2–16 | 0.1307 → 0.1303 | 0.1309 → 0.1306 | 0.0184 → 0.0167 |

<details>
<summary>Reproduce the 2025-26 Metrics</summary>

This runs the validation endpoint in-process and leaves the data untouched:

```bash
uv run --frozen python - <<'PY'
import json
from fastapi.testclient import TestClient
from fpl_analytics_engine import api

with TestClient(api.app) as client:
    response = client.get(
        "/players/defcon-probability-validation"
        "?season=2025-26&min_minutes=60&bins=10"
    )
    response.raise_for_status()
    print(json.dumps(response.json(), indent=2))
PY
```

</details>

### Club Form

Club xG is the sum of its players' xG in each match, and xGC is the opponent's
summed xG. Players who move mid-season stay attributed to the club they played
for at the time. The view compares recent per-match xG, xGC, and their
difference (xGD) with the season to date, and can also show actual goals and
overperformance.

#### Club Backtest Results

The three-season backtest (`2023-24`, `2024-25`, and `2025-26`) asks whether
adding recent form to a season-to-date baseline improves forecasts over the next
five gameweeks. Each season scores 460 predictions per target, training only on
outcomes known at the time.

| Season | Recent Form Added | Target | Change in MAE | Change in RMSE |
| --- | --- | --- | ---: | ---: |
| 2023-24 | Attacking | Future xG | +3.3% (worse) | +3.4% (worse) |
| | Defensive | Future xGC | +2.2% (worse) | +2.9% (worse) |
| 2024-25 | Attacking | Future xG | +2.5% (worse) | +2.5% (worse) |
| | Defensive | Future xGC | +0.9% (worse) | +1.1% (worse) |
| 2025-26 | Attacking | Future xG | +2.8% (worse) | +5.5% (worse) |
| | Defensive | Future xGC | -0.1% (better) | +1.0% (worse) |

Recent club form fails to beat the season baseline across all three seasons, so
the dashboard shows it only as context. FDR is left out of these tests because
the historical archives hold only end-of-season fixture ratings.

## Using the Dashboard

### Transfer Screening

Player tables filter by price, FDR, minutes, starts, ownership, and attacking
threat. Live toggles hide unavailable players or keep only primary penalty
takers. Filters and the shortlist are stored in the URL, so views can be shared.

Badges show availability, set-piece duties, and players one yellow card from a
suspension. The card warning follows the Premier League cutoffs: five yellows
within a club's first 19 matches, or ten within its first 32.

Total minutes default to a floor that rises from zero at GW1 to 180 by GW5.
Searching for a player by name ignores it, so substitutes can still be found.

Green marks favourable values and red marks unfavourable ones, scaled across the
whole league so that position, club, price, and search filters never change a
colour. Player scales leave out those below the minutes floor. Context columns
and recent player xG, xA, and xGI swings stay unshaded.

### Squad Inspection

Enter a public FPL team ID to import its picks, bank balance, chips, and
estimated free transfers. The view flags risks for each player and suggests:

- **Captaincy** – the top three eligible outfield starters ranked by next-GW
  expected points across the Starting XI, falling back to projected xGI
- **Start or sit** – formation-legal bench swaps that replace unavailable or
  blanking starters first, then look for gains of at least 0.5 expected points
- **Replacements** – players in the same position within the outgoing player's
  selling price plus bank, with a direct comparison and one-click `Plan` into
  the transfer planner
- **Transfer planner** – compares planned moves against rolling across `1-GW`,
  `3-GW`, and `5-GW` horizons, including optimal captaincy, chips (`Wildcard`,
  `Free Hit`, `Bench Boost`, `Triple Captain`), `localStorage` plan persistence,
  automated 1- and 2-transfer suggestions, one-click `Plan` actions from Squad
  Overview and replacement mode, points hits, bank, free transfers left, and
  warnings for breaking the budget or three-per-club limit

When expected points do not cover the gameweek being planned – such as when
viewing an earlier `as_of_gw` – captaincy, starting XI totals, start or sit
swaps, and the transfer planner fall back to projected xGI, with a 0.10 swap
threshold.

## Data

### Sources

- **Current season** – `archive.py` snapshots the official FPL API, keeping only
  gameweeks marked both finished and data-checked
- **Per-gameweek context** – the first refresh for each completed gameweek
  records the schedule and FDR in `fixture_snapshots.parquet`, and prices,
  ownership, availability, expected points (tagged with `ep_next_gw`), and
  set-piece duties in `player_snapshots.parquet`
- **2022-23 to 2024-25** – `backfill.py` maps the community
  [vaastav archive](https://github.com/vaastav/Fantasy-Premier-League) into the
  same schema

Players are matched across seasons by their stable FPL `code`, because `element`
IDs are reassigned every season. The snapshots under `data/` come from public
sources and are committed for reproducible deployment and personal,
non-commercial use.

### Data Freshness and Caveats

| Data | Source | Follows `as_of_gw`? |
| --- | --- | --- |
| Form, DefCon, and club metrics | Archived, finalised gameweeks | Yes |
| FDR and fixture strips in analytical views | That gameweek's snapshot, or the latest fixtures for seasons without snapshots | Yes, gaps in a snapshot archive show no FDR or fixtures |
| Club and fixtures in player detail before a player's first archived gameweek | Live FPL data by default, or left blank when `as_of_gw` is set | Yes |
| Prices and value ratios in player tables | Live FPL data by default, or the archived price when `as_of_gw` is set | Yes |
| Expected points (`expected_points`, `expected_points_3gw`, `expected_points_5gw`, `expected_points_breakdown`) in player form and player detail | Archived stats for the next unlocked gameweek with live club and availability by default, or `as_of_gw + 1` from its fixture snapshot when set | Yes – live availability filters prior pre-deadline unavailable absences from playing-time estimates, zeroes unavailable players across all horizons, and scales doubtful players in the first gameweek of the horizon only when `as_of_gw` is omitted |
| Ownership, availability, news, yellow cards, and set-piece duties | Live FPL data | No – always present-day |
| Next gameweek and deadline | Live FPL data | No – always present-day |
| Squad Inspection fixtures and club match counts | Latest archived fixtures | No |
| Squad picks, bank, chips, and free transfers | FPL deadline snapshot for the live current gameweek, or the latest gameweek in the data until FPL publishes it | No |

- **Live data** – FPL's `bootstrap-static` response is cached for 15 minutes. If
  a request fails, the API serves the last good response, or the committed
  `players.parquet` and `events.parquet`. Either way, the API moves on to the
  next gameweek as soon as a deadline passes. The deployed app also caches
  player and metadata responses at the edge for 15 minutes, then may serve them
  stale for up to another hour while it refreshes them, so the dashboard can
  briefly show the previous gameweek. Fallback responses are cached at the edge
  for only a minute, so live data returns soon after FPL recovers.
- **Archived data** – updates only after a data refresh and redeployment
- **Squad picks** – transfers made since the deadline do not appear. Automatic
  substitutions are undone, so the starting XI matches the manager's selection
  at the deadline, and `autosubs_reverted` reports how many.
- **Free Hit** – the squad and bank last one gameweek, so the dashboard plans with
  the previous gameweek's squad (`permanent_picks`) instead. If FPL cannot serve
  it, the dashboard warns that the picks are temporary.
- **Selling prices** – FPL only shows managers their own, so they are rebuilt from
  public transfers (including Wildcard transfers, excluding reverted Free Hit
  transfers) and GW1 prices, keeping half of any rise rounded down to £0.1m. When
  public data cannot confirm a purchase price – such as for original players in a
  late-entry squad – the selling price stays null and the dashboard estimates it
  from the market price.
- **Chips and free transfers** – chips come in two sets, with the first expiring
  at the GW19 deadline. Free transfers are estimated from past transfers: up to
  five roll over, and a Wildcard or Free Hit gameweek leaves the count unchanged.
- **Expected stats** – available from GW16 of 2022-23. Rates exclude minutes
  without an observation, and stay null when there are none.
- **DefCon and match details** – per-fixture match details (opponent, venue,
  goals, assists, bonus, and saves) are available from 2023-24, while DefCon is
  available from 2025-26

## Architecture

```mermaid
flowchart TD
    fpl[FPL API<br/>bootstrap + fixtures + element-summary] -->|archive.py| snap[data/&lt;live season&gt;<br/>Parquet snapshots]
    vaastav[vaastav archive<br/>2022-25] -->|backfill.py| hist[data/&lt;season&gt;<br/>enriched.parquet]
    snap -->|data.py enrich| enriched[Enriched per-GW history<br/>xG/xA/xGI + DefCon hit]
    hist --> enriched
    enriched --> formmod[form.py<br/>point-in-time form + backtest]
    enriched --> defconmod[defcon.py<br/>calibrated count probability + backtest]
    enriched --> playermod[player.py<br/>player detail + season history]
    enriched --> clubmod[club.py<br/>club form + validation]
    snap --> fixmod[fixtures.py<br/>per-GW FDR + 5-GW fixture strips]
    enriched --> epmod[expected_points.py<br/>1/3/5-GW xPts + breakdown + backtest]
    fixmod --> epmod
    defconmod --> epmod
    formmod --> api[api.py<br/>FastAPI gateway]
    defconmod --> api
    playermod --> api
    clubmod --> api
    fixmod --> api
    epmod --> api
    live[FPL API<br/>live bootstrap] -->|15-min cache| api
    snap -.->|players + events fallback| api
    picks[FPL API<br/>public entry picks + transfers + history] -->|squad import| squadmod[squad.py<br/>selling prices + chips + free transfers]
    squadmod --> api
    api -->|JSON| ui[React dashboard<br/>tables, charts, squad, compare]
```

- **Backend** – Python 3.14, Polars, FastAPI, and Pydantic, with `uv`, Ruff,
  Pyrefly, and Pytest
- **Frontend** – React 19, TypeScript, Vite, TanStack Table and Query, Recharts,
  and Tailwind CSS, with Bun, Biome, Vitest, and Playwright

## API Endpoints

Vercel mounts these routes under `/api`, such as `/api/players/form`.

| Endpoint | Description | Parameters |
| --- | --- | --- |
| `GET /` | Live season, data status, live next deadline, and latest gameweek in the data | – |
| `GET /fpl-team/{entry_id}` | Deadline-snapshot squad picks with purchase and selling prices, bank balance, chips, estimated free transfers, and the permanent squad behind a Free Hit, for a public FPL entry, defaulting to the live current gameweek | Path: `entry_id`; query: `event` |
| `GET /players/current-context` | Present-day player metadata, price, availability, set-piece duties, and upcoming fixtures | – |
| `GET /players/form` | Players ranked by projected xGI per match, with recent-versus-season form and `1/3/5-GW` xPts and breakdown | `window`, `position`, `min_minutes`, `min_delta`, `top_k`, `as_of_gw`, `fdr_horizon` |
| `GET /players/form-validation` | Backtest of the form ranking signals (2023-24 onward) | `window`, `horizon`, `season` |
| `GET /players/expected-points-validation` | Backtest of expected points rankings (2023-24 onward) | `horizon`, `season` |
| `GET /players/defcon` | Players ranked by recent DefCon hit rate | `window`, `position`, `min_minutes`, `min_hit_rate`, `top_k`, `as_of_gw`, `fdr_horizon` |
| `GET /players/defcon-probability` | Players ranked by calibrated `P(Hit \| 60+ Mins)` | `position`, `min_games`, `min_minutes`, `top_k`, `as_of_gw`, `fdr_horizon` |
| `GET /players/defcon-probability-validation` | Backtest of the DefCon probability models (2025-26 onward) | `bins`, `min_minutes`, `season` |
| `GET /clubs/form` | Clubs ranked by recent-versus-season xG and xGC, with upcoming fixtures | `window`, `top_k`, `as_of_gw`, `fdr_horizon` |
| `GET /clubs/form-validation` | Backtest of club form against a season baseline (2023-24 onward) | `window`, `horizon`, `min_train_rows`, `season` |
| `GET /players/{element}` | Player gameweeks, cross-season summaries, `1/3/5-GW` xPts and breakdown, and live context | Path: `element`; query: `window`, `season`, `as_of_gw` |

- **Defaults** – `as_of_gw` defaults to the latest gameweek in the data, and
  `season` to the live season
- **Player detail** – `element` is always the current-season ID. Requests for an
  older `season` omit live status fields.
- **Current context** – combines live player data with archived fixtures. The
  fixture strip and average FDR cover five gameweeks from the next deadline,
  and the next fixture is the club's earliest match from that deadline onwards.
  Both are empty once the final deadline has passed.
- **Preseason** – current-season analytics and team imports return HTTP 409
  until GW1 is finalised, while `/players/current-context` keeps working

## Data Operations

### Refreshing Data

```bash
# Run the full refresh.
uv run python -m fpl_analytics_engine.refresh
# Or run one step: the current season, or the historical seasons.
uv run python -m fpl_analytics_engine.archive
uv run python -m fpl_analytics_engine.backfill
```

The full refresh archives the live season, backfills earlier ones, then runs the
data-health and smoke checks. It works on a temporary copy and replaces `data/`
only if every step passes. Run one refresh at a time.

The `Data Refresh` GitHub Actions workflow checks three times a day and does the
same for the live season when FPL finalises a new gameweek or launches a new
season. It then runs the tests and opens and merges a pull request. Use its
`force` input to refresh without a new gameweek.

### Validating Data

Refresh and smoke run the same live DefCon checks. Both automatically select
an active player with history in every archived season. To check a specific
player, pass their current FPL name with `--player` for smoke or
`--smoke-player` for refresh.

```bash
# Run the refresh checks against existing snapshots.
uv run python -m fpl_analytics_engine.refresh --skip-archive --skip-backfill
# Check that snapshots are present, complete, and internally consistent.
uv run python -m fpl_analytics_engine.data_health
# Check cross-season matching, 2022-23 coverage, and live DefCon accuracy.
uv run python -m fpl_analytics_engine.smoke
# Rerun the 2025-26 club backtest (pass --data-dir for another season).
uv run python scripts/club_form_validation.py
```

## Testing

```bash
# Backend, from the project root.
uv run pytest -v --cov=src/fpl_analytics_engine --cov-report=term-missing
uv run ruff check
uv run ruff format --check
uv run pyrefly check

# Frontend.
cd frontend
bun run lint
bun run build
bun run test
bun run test:e2e
```

GitHub Actions runs the backend checks, `data_health`, and `smoke` on pull
requests and pushes to `main`. The frontend workflow – including Biome, build,
Vitest, and the Playwright E2E smoke suite – runs when files under `frontend/`,
`src/fpl_analytics_engine/`, or `data/` change.
