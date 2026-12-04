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

## Isolated NBA market-data probe

Run `node scripts/nba-exchange-stream-local.mjs --check-runtime` after installing dependencies to verify the local Worker and its operator gate. This check uses a fixture market identifier and starts without exchange credentials.

To sample an Eastern NBA date, run `node scripts/nba-exchange-stream-local.mjs YYYY-MM-DD`. Supply `POLYMARKET_US_KEY_ID` and `POLYMARKET_US_SECRET_KEY`, or `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY`, through the process environment using your secret manager. Either complete pair enables its venue. The command selects a matched winner market and uses the same team's outcome at both venues.

The temporary Worker runs on localhost and uses only the market-data subscriptions. Its output lists observed lifetimes and source-to-receipt samples. An open ask at the end of the capture is an observation through that time. It supplies no evidence of a fill.

Add `--capture-quotes` to include the timestamps, best ask, visible size, and market state where the venue supplies it. The runner records the matching ESPN event ID and team selection. Each venue's capture identifies its own instrument and side.

`receivedAt` is the local receipt time. Kalshi deltas can supply `sourceUpdatedAt` separately from `sourceSentAt`. The initial Kalshi snapshot records only the send time when available. Polymarket US supplies the book transaction time as `sourceUpdatedAt`. Missing timestamps remain null. A Kalshi sequence gap ends the sample, and a Polymarket US suspension is recorded with zero available size.

Quote capture runs for the same bounded window as the probe. The samples retain each venue's own contract identity and provide inputs for paper testing after event status, settlement rules, and fees are established.
