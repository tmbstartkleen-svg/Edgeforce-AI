# V203 — NFL player history

V203 adds a source-separated NFL importer using nflverse weekly player stats and schedules (Lee Sharpe/nfldata). It is a research warehouse, not a production model input.

## Source contract

- https://github.com/nflverse/nflverse-data/releases/tag/stats_player
- https://github.com/nflverse/nflverse-data/releases/tag/schedules
- https://nflreadr.nflverse.com/reference/load_player_stats.html
- https://nflreadr.nflverse.com/reference/load_schedules.html
- https://github.com/nflverse (data licensing and attribution)

Data attribution: nflverse; NFL schedule data maintained by Lee Sharpe/nfldata; normalized by EdgeForce. Source licensing: CC BY 4.0 as published by nflverse for these release datasets; https://creativecommons.org/licenses/by/4.0/. This importer does not acquire FTN data, which is separately licensed. Commercial deployments must maintain attribution and observe applicable upstream rights.

## Operations

- Daily preview and collection at 10:35 UTC, after source updates, subject to workflow and credential readiness.
- Default 730-day eligibility window (365 also supported); maximum 10 changed recent games and 10 older games per run.
- No automatic deletion. Previously stored records are not purged when the window changes.
- Dedicated pilot tables avoid double-counting ESPN games or merging player identities without evidence.
- Exact game IDs and player IDs, schedule scores and team/opponent agreement are mandatory. Missing numbers are omitted, never replaced by zero.
- Per-game transactional upsert, exact player-row readback, and verification state. Provider corrections update changed rows. Removed source rows are not deleted automatically; a mismatch blocks verification.
- Capacity stops at 400 MB for the pilot or 4 GB account-wide; per-run reads/writes are monitored. These are conservative free-tier assumptions, not a guarantee of remaining account quota.
- The current source provides game totals, not time-sliced player statistics. Quarter/time-frame extraction from separately verified play-by-play and canonical cross-provider identities are subsequent work.

## Certification

PR validation runs SQLite tests and downloads real source assets in preview without secrets or writes. Scheduled collection runs on main only after validation. No production promotion, source write, first ingestion, or historical completeness is claimed until verified by a successful remote run. 
