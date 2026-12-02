# V219 — Multisport player intelligence

The existing authenticated pilot dashboard adds NFL and historical MLB source selection. It remains a read-only research interface, not a production predictor.

- NFL directory, interval history and empirical research remain unchanged.
- MLB directory counts active verified full-game revisions within the prior 365/730-day window. Search uses Retrosheet player ID prefixes and the last recorded team code. Verified player display names are not yet stored, so no guessed name mapping is presented.
- Sixteen batting/pitching statistics with recent 5/10/20/50 recorded game windows. Batting distributions require a recorded positive plate-appearance count; pitching requires a recorded batters-faced field. Role-ineligible games are counted separately.
- The MLB reader joins only verified inning revisions belonging to the current active verified full-game snapshot, with matching date/player identity. Ten bins reconcile to the selected full-game metric. It reports nine cumulative inning distributions on a fixed matched cohort and separate extra innings. Missing timelines are absent, not zeros. Recorded zero increments do not establish playing time. Full-game data remains accessible when inning tables are unavailable.
- Read-only bound SQL, capped scope of 100,001 rows (fail above 100,000), directory maximum 50, history maximum 50, existing operator token and same-origin requests. No browser storage or raw data in the public HTML shell. Switching sports aborts stale requests and clears the previous results.
- Source is the published 2025 Retrosheet archive; no current-season or live feed certification. Verified parent/revision status, hash shape and selected metric reconciliation are checked, not independent upstream truth or canonical row hash recomputation. MLB does not expose Monte or live probabilities.
- Existing pilot deployment checks include unauthorized denial and authenticated stored MLB coverage. Regression tests use SQLite and JavaScript syntax checks. No additional paid resource, automatic deletion or production model change.

The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.
