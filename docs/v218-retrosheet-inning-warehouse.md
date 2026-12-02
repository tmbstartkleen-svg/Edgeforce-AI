# V218 — Verified MLB inning warehouse

The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.

V218 promotes V217's historical inning preview into a bounded persistence lane using the existing isolated D1 database. The 2025 source preview reconciled 2,450 games, 70,261 player-game timelines, and 619,138 metric timelines. These are source counts, not persisted counts.

- Require an active verified V215 full-game parent with an identical canonical snapshot hash. Only its matching inning revisions may become active.
- Retain separate provider-scoped player and game IDs, parent and timeline hashes, source checksum and attribution, and immutable payload revisions. Ten bins represent innings 1–9 plus combined extra innings.
- Independently validate each emitted metric against the parent statistic, role-specific metric whitelist, bin shape, row hash and timeline hash. Verify all rows from actual database readback before publication.
- Pending revisions remain nonpublished; retries verify existing bytes instead of overwriting them. A changed parent makes the previous timeline invisible to current-parent consumers but does not delete any records. Compare-and-swap publication prevents replacing an unexpectedly changed timeline pointer.
- At most 30 games and 10,000 conservatively estimated row writes per run, existing D1 read budget and storage guardrails, and shared collection concurrency. Schedule 16:10 UTC, after the MLB full-game importer; a main merge triggers first collection. Actual account-wide usage is not independently certified. Do not increase cadence without measured usage review.
- 365/730-day source window. Historical 2025 archive only, not a live MLB feed. No additional metrics are inferred from missing role evidence or participation.
- CI tests exact SQLite round-trip, stale-parent filtering, pending recovery, invalid metrics, and budget/configuration gates. A live source preview runs without credentials. Raw archives are not uploaded as artifacts.
- No automatic deletion, production forecasts, model authorization, paid infrastructure or archive provisioning.

The current public-facing player intelligence dashboard remains NFL-only. A future authenticated MLB reader must join active full-game pointers to verified matching inning revisions, and report observed sample counts and missing metric coverage rather than treating all games as complete player exposure.
