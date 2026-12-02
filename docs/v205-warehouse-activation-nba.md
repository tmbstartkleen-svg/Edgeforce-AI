# V205 — First-run warehouse activation and NBA source preview

The daily warehouse is configured on main, but source preview counts are not persisted counts. This release adds a one-time main-branch bootstrap workflow to populate the isolated pilot and read back verified row counts and database size. It invokes the existing V203 and V204 collectors, then the approved V202 NBA scoreboard lane. Each lane runs only if its corresponding verified coverage count is zero. It uses the existing D1 credentials and shared collection concurrency group; no new paid infrastructure, production bindings, or deletion.

The activation receipt records verified NFL games, player-game rows, timelines joined to their current verified parent snapshots, NBA scoreboard games, and observed storage growth before/after. Missing coverage fails the receipt. A successful run still does not certify the full two-year historical backfill or authorize model consumption.

The NBA preview uses documented SportsDataverse/hoopR release assets (ESPN upstream), Parquet projection and exact integer identifiers. The publisher's repository license is CC BY 4.0, but this does not independently establish all upstream or commercial-use rights. The preview runs credential-free, discards downloaded assets, and reports aggregate quality counts only. It does not enable NBA player-stat persistence. Source approval and rights verification must precede production use.

- Sources: https://github.com/sportsdataverse/hoopR-nba-data/blob/main/LICENSE.md and https://hoopr.sportsdataverse.org/reference/load_nba_pbp.html.
- Initially covers the current NBA season only, with an upper date cutoff and a 730-day eligibility window.
- Four three-minute bins per NBA quarter, plus a combined overtime bin. Points, made threes, and made free throws are reconciled for each player against box scores and team score totals; conflicting events, unknown player identities, incomplete games, and mismatches quarantine the game.
- Other player stats and individual time on court require separately certified event semantics and lineup/substitution data.
- No raw play data is stored in D1 and no forecast authorization is issued.
