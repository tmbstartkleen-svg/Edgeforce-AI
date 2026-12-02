# V222 — Retrospective MLB calibration

This research lane complements the V210 NFL evaluation. It replays the verified available 2025 Retrosheet archive, not the incomplete live warehouse. The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.

## Evaluation design

- Prespecified holdout begins July 1, 2025. Train on strictly earlier calendar dates, update only after the entire evaluated date is finished; doubleheaders share earlier-day history. No current-game result enters an estimate. Uses latest corrected historical snapshots, not point-in-time data.
- The cohort is conditional on observed participation: positive recorded plate appearances for batting or positive batters faced for pitching. Target availability is also required. Neither participation nor current roster status is predicted. Missing observations remain missing.
- Ten fixed statistical benchmarks, not sportsbook lines: full-game hits, homers, total bases, batter strikeouts, pitcher strikeouts, pitcher hits allowed, pitcher walks; first-three-inning hits and pitcher strikeouts, first-six-inning total bases.
- Inning counts must reconcile with the verified full-game parent. They describe pregame predictions of recorded increments through a specified inning, not live predictions conditioned on the current game state. Shortened games and participation durations are not separately modeled.
- Use up to 20 preceding role-eligible recorded games per player/target, at least 10 observed samples and 80% coverage; require at least 200 earlier population observations. The baseline pools previous role-eligible observed outcomes for the same fixed benchmark, not future games. Personal empirical, Laplace-smoothed, historical population, and population-shrunk estimates share the exact same holdout cases, alongside neutral 0.5. Shrinkage strength of 10 is prespecified, not tuned on holdout results.
- Report Brier score, clipped log loss, ten-bin calibration and ECE, Brier skill versus population, historical mean/last-observation MAE, bias and empirical 10th–90th percentile coverage. Explicit denominators, skipped reasons and case digest. At least 200 evaluations across 50 games for a descriptive review. Scores are correlated retrospective observations, not significance tests or guaranteed future accuracy.
- No claims of profit, prices, betting performance, model promotion, or live predictions. No automated model selection. No new service or persistence. The workflow downloads the historical archive only on relevant changes or manual request rather than repeatedly re-evaluating a static season every day. Reports contain aggregate evidence only.

The source archive is currently limited to 2025. A 365-day window may be empty, and the fixed evaluation cohort will age out of a rolling 730-day window unless a new source contract and prospective research protocol are approved.
