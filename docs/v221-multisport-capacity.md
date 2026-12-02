# V221 — Multisport warehouse capacity

Replaces the V211 daily audit entrypoint, not its archive verification helpers. The current pilot contains NFL and historical MLB records, so dividing the entire file size by NFL record counts is no longer a valid NFL-specific planning method.

## Daily measurement

- Inventory uses the existing paginated D1 account adapter and 350 MB pilot / 3.5 GB account warning, 400 MB / 4 GB collection stop. The 500 MB / 5 GB planning limits remain assumptions for a free-tier account.
- Measure physical JSON payload bytes and row counts separately for NFL full-game, NFL game-clock, MLB full-game revisions and MLB inning revisions. Includes pending/superseded/out-of-window payloads. Limit each query to 12,001 rows: exact within 12,000, measured lower bound above that, never extrapolate a truncated sample.
- Active verified parent-game counts and declared player-row totals are a separate metadata measure. The MLB joins exclude old revisions and the NFL timeline joins require the current verified weekly snapshot. These counts are verified-parent metadata, not a fresh audit of all child rows. The parent scan is bounded at 5,001 games.
- Allocated file sizes reported by the provider may lag. JSON byte totals exclude row headers, indexes, other tables, free pages and database metadata. A payload measurement is not a per-table allocated size. The audit retains the existing one-game local gzip/restore verification. No durable archive is implied.
- Existing D1 read guard, read-only queries, shared warehouse concurrency and no writes/deletion.

## Source scenarios

On release, Sunday 13:10 UTC, or a manual source-mode run, size the available normalized NFL weekly/clock and 2025 Retrosheet full-game/inning datasets using the existing reconciliation adapters. Each 365/730-day window reports source game counts, player-game row counts, exact serialized selected JSON payload bytes and asset SHA-256 evidence. Only accepted source records enter the calculation; missing data and quarantine diagnostics are explicit.

The six scenarios are current allocated pilot bytes plus all source JSON bytes multiplied by hypothetical 1x, 2x and 3x factors. No credit for already stored records, deletion, deduplication or hypothetical shrinkage. The same incremental size is added to account allocation. These are deliberately additive stress scenarios, not upper bounds or measured marginal overhead, and cannot guarantee capacity. They exclude unknown future sports/current-season sources and extra revisions. A zero MLB target in a recent one-year window reflects the stale 2025 source, not zero storage needs for future baseball.

Source sizing reuses the existing bounded download adapters and is weekly rather than daily to avoid unnecessary duplicate play-by-play downloads. Other six days use lightweight measurement. The previous V211 script remains available for legacy tests, but its blended NFL projection must not be interpreted as a multisport sizing estimate.

No deletion, billing changes, schema migrations, new service, archive provisioning, or production forecast changes.
