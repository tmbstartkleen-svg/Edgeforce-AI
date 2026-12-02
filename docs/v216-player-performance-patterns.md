# V216 — NFL historical performance patterns and bounded catch-up

The existing authenticated pilot history endpoint accepts pattern=1 (default 0). It joins the same verified weekly and current verified timeline snapshots, even when full_game is selected. One requested player, one metric, and a bounded 5/10/20/50 recorded-game window remain the scope.

- Twelve regulation checkpoints at 5 through 60 elapsed game-clock minutes. Each reports the cumulative observed value and the preceding five-minute increment: count, mean, interpolated 10th/25th/50th/75th/90th percentiles, minimum and maximum.
- Identical matched metric-timeline games at every checkpoint. A missing or stale timeline is omitted, not replaced by zero. True zeroes and negative yardage are retained; cumulative yards need not increase monotonically.
- Explicit paired full-game and regulation totals, overtime increment across all matched games (not conditional on overtime participation), matched sample dates, weekly sample counts, coverage and small/incomplete-sample warnings. Game clock is not individual playing time or participation.
- The existing pilot dashboard displays the descriptive checkpoint table only after authenticated history review. It resets the pattern on disconnect, search and player change. No demo fallback, external request, production forecast, model promotion, or live wagering action is introduced.
- The runtime still checks verified parent status, stored hash shape and exact selected metric bin totals. It does not independently recompute canonical Python hashes. Current corrected history is not a point-in-time pregame record. Descriptive ranges are not calibrated forecast intervals.

The observed live warehouse remained at 20 verified NFL games, 1,390 player-game records and 397 matched timelines. The existing NFL collection workflow now triggers a bounded catch-up when its workflow definition is merged to main, running one existing weekly collection batch followed by one existing timeline batch. The existing scheduled runs are unchanged. Collection uses the shared warehouse concurrency group, existing budgets and capacity guards; no automatic loop, deletion, new paid resource or larger per-run collection cap. Receipts record actual collection results; no counts are inferred from previews.

The catch-up may run on the same day as scheduled collections. Account-wide quotas are not independently certified by this workflow; do not increase cadence without reviewing measured usage.
