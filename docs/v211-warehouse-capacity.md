# V211 — Warehouse capacity and archive verification

## Scope

V211 adds a daily, read-only audit of the existing isolated D1 warehouse. It does not create a paid service, change production routing, copy records to external storage, or delete data.

- Inventory uses the existing verified D1 pagination adapter. Collection still stops at 400 MB pilot or 4 GB account storage. Audit-only calls can inspect the inventory at or above the stop threshold.
- Planning assumptions: 500 MB per database, 5 GB total on the Cloudflare Workers Free plan (see https://developers.cloudflare.com/d1/platform/limits/ and https://developers.cloudflare.com/d1/platform/pricing/). Actual account plan is not inferred.
- Warning at 70% and collection stop at 80% of the planning limits. Counts, actual allocated database bytes and JSON payload bytes are distinct measures.
- Scan up to 50,001 rows per supported table. An oversized table reports a lower bound and does not extrapolate from a truncated count. The read-only audit budget is 180,000 reported reads; the existing D1 adapter independently enforces its run budget. Account-wide quotas are shared and not certified by this audit.
- Download the existing licensed NFLverse schedule and weekly player sources; count eligible rows separately for 365 and 730 days. The projection uses whole-file allocated bytes divided by existing physical weekly player-game rows, multiplied by eligible NFL source rows. It is a blended planning estimate, not a marginal cost estimate or a prediction of total multisport capacity. No shrinkage from hypothetical deletion is assumed. Other sports, concurrent writes, future statistical fields and storage overhead can alter the estimate.
- A single verified game is reconstituted with the original canonical player rows and schedule snapshot hash; gzip compression, byte-for-byte restoration and repeated hash validation run in a temporary local directory. Only aggregate evidence and hashes are retained. This is not a durable archive, a whole-database restore test, or proof of recoverability from R2.
- Daily workflow at 13:10 UTC; first live audit after merge, plus manual dispatch. Uses existing pilot credentials and collection concurrency group. Reports retained for 30 days as GitHub Actions artifacts. Warnings and failed audits surface in GitHub Actions.
- Retention remains a 365/730-day collection window. Automated deletion is disabled, regardless of capacity status.

## Follow-up

External immutable archives require an approved destination, manifest, exact source attribution, independent remote readback, restore testing, and separately authorized retention policy. Add per-sport estimates once actual multisport records and a representative schema are available.
