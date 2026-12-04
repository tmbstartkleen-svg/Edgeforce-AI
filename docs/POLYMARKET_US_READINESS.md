# Polymarket US read-only readiness

EdgeForce treats Polymarket US as a separate venue from the international Gamma analytics feed.

This integration is intentionally **read-only**. It can:
- search public US events/markets;
- resolve exact event, market, outcome and side identity for a possible Combo;
- prepare the exact leg body for operator review without submitting it;
- perform an authenticated account-connectivity check that discards balances and returns no credential values.

It cannot create a Combo instrument, submit an order, accept a stake, mutate the account, or certify a quoted price as fair value.

## Routes

| Route | Method | Behavior |
| --- | --- | --- |
| `/api/polymarket-us/status` | GET | Configuration flags only. |
| `/api/polymarket-us/search?q=...` | GET | Public market search through the US gateway; operator authorization required at EdgeForce. |
| `/api/polymarket-us/connection` | GET | Signed read-only account connectivity check; balances are discarded. |
| `/api/polymarket-us/combos/prepare` | POST | Exact selection resolution and read-only Combo body preparation. |
| `/api/polymarket-us/combos/create` | any | Rejected. |
| `/api/polymarket-us/orders` | any | Rejected. |

Except for status, EdgeForce requires an existing server-side `CRON_SECRET` or `INGEST_SECRET` bearer of at least 32 characters.

## Account keys

If the owner chooses to verify connectivity, server-side `POLYMARKET_US_KEY_ID` and `POLYMARKET_US_SECRET_KEY` may be configured through protected deployment secrets. Never put those values in source files, URLs, browser storage, logs, artifacts, or chat.

The signing helper is deliberately limited to `GET /v1/account/balances`. It cannot sign POST order or Combo-creation requests.

## Evidence rules

Preparation rejects:
- mismatched event, market or outcome IDs;
- duplicate market legs;
- closed, halted, already-started or unknown-start-time markets;
- untradable sides;
- markets without explicit Combo support;
- ambiguous side identity.

Prepared quoted prices are observations only. They are not certified fair probabilities and not evidence of future execution price or fill.

Run `npm run test:polymarket-us-readiness` for the local regression suite. The optional public smoke command makes only a credential-free event read and performs zero writes.

## Public NBA order-book snapshots

Run `node scripts/nba-exchange-slate.mjs YYYY-MM-DD --books` for an Eastern-date slate of matched NBA winner markets. Each book reports its collector receipt time and the best observed bid, ask, and size where available. Kalshi asks are derived from the opposite side's best bid. The Polymarket US long side comes from the book and its short side uses the corresponding complementary prices.

Polymarket US book time and age are shown when the source timestamp is usable. Kalshi public snapshots record receipt time and leave source book time unset. Crossed books and contradictory top levels withhold the quote. The snapshot does not establish live stream timing, settlement equivalence, fees, or fills.

Use `--samples=3` to collect three snapshots with a ten-second pause between passes. The report preserves each snapshot and shows ask-price or size changes for matching outcomes in consecutive two-sided books. It skips comparisons across gaps, game-phase changes, and repeated or regressing source times. An upstream rate limit stops the series and retains the observations collected so far.

Use `--terms` to retain the Kalshi primary and secondary rules for each team and the Polymarket US market description and published terms reference. These fields come from the same catalog reads used to match the contracts. The fingerprint tracks changes to the captured text or reference. Each matched pair with captured terms is marked for settlement review.

The coordinated public capture and the `--terms --samples=3` slate report track settlement review by team selection across passes. Each row shows the sampled contract IDs and term fingerprints. It flags rule revisions, changed contract identities, and gaps in the captured evidence.

The coordinated public capture reports receipt gaps for the same book in consecutive rounds, along with quote age and repeated or regressing source timestamps where the source clock is available. The report breaks out pregame and live timings by venue. Receipt gaps measure the time between public snapshots, during which brief price moves can go unseen.

Use `--fees` to record the NBA series fee type and multiplier from Kalshi, any event-level overrides returned in its catalog, and the listed Polymarket US market coefficient. This adds one public series request per pass and is included in the coordinated public capture. Missing fields stay unset, and participant fee verification remains separate from these public records.
