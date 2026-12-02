# V233 — Historical cricket player calibration

Replays the validated Cricsheet IPL and MLC historical source archives, not just the partial D1 backfill. Uses V230 exact snapshot reconstruction and source lineage validation. Cricsheet, Open Data Commons Attribution 1.0, normalized by EdgeForce. No database access or persistence.

## Prespecified initial protocol
- Rolling 730 UTC calendar days, with an evaluation holdout starting January 1, 2026. All history updates occur after a whole date is evaluated. No same-day leakage. Corrected snapshots do not establish point-in-time source availability.
- Separate exact player IDs and competition-specific histories; no cross-competition pooling. Last 20 earlier observed-role matches, minimum five observed target values and 80% phase coverage, and at least 100 earlier observed population targets per competition. Missing phases occupy a role-history slot but are not zero-valued outcomes.
- Ten fixed statistical targets: full-match batting runs, fours, sixes and bowler wickets; batting runs and bowler wickets for each of overs 1–6, 7–15 and 16–20. Thresholds are fixed research benchmarks, not sportsbook lines. Current observed role/phase is a retrospective cohort condition, not a pre-match participation prediction.
- Compare empirical, Laplace-smoothed, prior competition-frequency, ten-pseudocount population-shrunk, and neutral 0.5 estimates on the identical cases. Report binary Brier, clipped log loss, ten-bin calibration error, counts, coverage, mean absolute error and bias. No automatic model selection. At least 100 evaluated player-games and 20 distinct games for descriptive review; smaller samples retain explicit insufficient status, zero samples retain null scores.
- No roster/injury, actual starting lineup, opposition, venue, availability, price or profitability model. Role-conditioned historical accuracy does not establish prospective accuracy. No raw cases exported, live authorization, deletion or paid service.

CI runs deterministic source and temporal-isolation fixtures plus real archive replay. Aggregate receipts include per-league and combined results, source hashes and evaluation digest. Successful workflow validation and actual numeric findings are separate from model approval.
