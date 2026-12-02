# V215 — Retrosheet MLB historical warehouse

The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.

V215 promotes the previously reconciled 2025 Retrosheet source to a bounded isolated D1 import lane. This is a historical dataset, not live or current-season MLB coverage. It also recognizes the exact observed wildcard, divisionseries, lcs and worldseries game types; all-star, suspended and forfeited games remain excluded and existing team/player reconciliation is unchanged.

- Uses the existing isolated pilot database, existing credentials, source-scoped Retrosheet IDs and separate retrosheet_game_revisions, retrosheet_player_revisions and retrosheet_active_games tables.
- Versioned canonical game/player snapshot hashes, source asset SHA-256, original collection timestamp and required Retrosheet notice. Provider identities are not joined by name or guessed across sources.
- Immutable statistical payload revisions, resumable pending snapshots, exact row-by-row readback and canonical hash verification before publication. A compare-and-swap active pointer protects correction publication. Older and incomplete revisions are not deleted. A failed verification cannot publish the new revision.
- Up to 60 games per run, conservative 15,000 estimated row-write budget, existing D1 read/write and 400 MB pilot/4 GB account planning guardrails. Main-only collection and shared warehouse concurrency group. Actual counts and capacity are recorded before and after each run.
- Retention eligibility is 365 or 730 days, newest games first. Previously imported snapshots outside the window or no longer present in the accepted source set are counted separately and preserved. They are not certified as matching current source data. No retention deletion or model consumption is authorized.
- A main push on the new importer/workflow triggers the initial collection after regression and actual-source validation. Daily collection scheduled at 14:35 UTC; manual preview/collect available. Logs and aggregate receipts only; no raw archive uploaded to the public repo.
- Source currently fixed to the published 2025 archive. Adding fresh seasons requires an updated verified source contract. A source with no eligible games is reported explicitly. New player data does not automatically appear in the NFL-only dashboard or production forecasts.
- V211's blended NFL storage estimate includes the entire pilot file; after MLB ingestion it is no longer an NFL-specific estimate. A later capacity model must separate sport payloads and measured allocated growth before making further storage decisions.

No new paid resources, external archive configuration, production database change or automatic deletion.
