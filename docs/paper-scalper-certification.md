# Paper scalper certification checklist

This checklist is for simulated single-market trading only. No parlays, exchange credentials, or real order endpoints.

## Storage acceptance
- Apply the isolated paper ledger schema to a disposable database.
- Verify initialization does not overwrite existing state.
- Race two writes with the same expected revision; exactly one must succeed.
- Restart the process and recover the same inventory, fills and revision.
- Reject mismatched SQL and JSON revisions and malformed snapshots.
- Simulate a database outage; no simulated order may be reported as durably saved.

## Market data acceptance
- Verify actual public response schemas against recorded, timestamped fixtures.
- Distinguish exchange timestamps from local receipt times.
- Reject stale, crossed, incomplete or unreviewed books.
- Bind inventory to venue, market and outcome independently.

## Simulation acceptance
- Require confirmed simulated fills before creating exits.
- Model queue position, fees, partial fills and adverse price movements.
- Report realized and unrealized results separately; quoted spreads are not realized profit.
- Verify kill switch and exposure limits.
- Run a restart and replay test with no duplicate orders.

## Release gates
All checks require recorded evidence. Passing unit tests alone is not certification.
No production deployment or live order execution is authorized by this checklist.

## Remote paper-session review (V215)
The remote operations workspace has a dedicated Paper Scalping tab. The worker route is `/api/operations/paper-scalp-review`. It requires the existing operator bearer token and exact venue, market and outcome IDs.

- `PAPER_SCALP_DB`: dedicated, isolated D1 database binding. Never reuse the production intelligence database. Apply the reviewed `PAPER_SCALP_LEDGER_SQL` schema explicitly to a disposable staging database before enabling review.
- `PAPER_SCALP_REVIEW_ENABLED`: absent/false by default; required for authenticated GET requests.
- `PAPER_SCALP_HALT_ENABLED`: absent/false by default; required for an explicitly confirmed POST halt. A halt cancels resting paper orders but does not liquidate inventory.
- The panel displays persisted capital, assumed fees, inventory, order/fill history, risk limits, and processing timestamps. Missing/invalid sessions are errors, not zero-valued evidence.
- Session creation and observation ingestion are not exposed by this route. No cron, exchange polling, actual order endpoints, paid provider requests or live-trading permissions are introduced.

Before release: certify the isolated binding, initialize a funded test session through the reviewed internal initializer, replay recorded exchange observations, verify restart and concurrent-write behavior against actual staging D1, inspect the rendered remote panel, and confirm the halt survives reload. Verify market behavior data collection and portfolio-level risk independently. Unit-test coverage does not prove deployed readiness.
