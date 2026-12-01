# Provider connectivity evidence (V222)

The authenticated `GET /api/operations/provider-archive-review` route reads the existing odds source registry and the last 20 minutes of archive receipt records for registered odds source IDs. The Sportsbook Coverage workspace exposes the report on explicit refresh.

- Disabled and silent sources remain distinct from sources with accepted recent quote evidence.
- Source time, database receipt time, registry identity, payload checksum, exact fixture metadata and quote identity are checked separately. Late-arriving stale prices are not accepted as fresh.
- Duplicate observations are counted once; contradictory prices at the same source/book/contract/time are withheld.
- At most 200 registry entries and 1,000 receipt rows can be reported. Sentinel rows cause totals to be withheld. The query uses registered source prefixes of the existing source/ingestion index; actual query plans and D1 row-read costs still require staging evidence.
- No score feeds count toward sportsbook coverage. Multiple books or declared upstream labels are not proof of independent ownership.
- No credentials are returned, no network probes or paid odds calls occur, and no source is activated.

## Release evidence still required

Verify actual staging database bindings, current source-approved records, source and receipt clocks, licensed provider permissions, independently documented ownership, end-to-end fresh quote collection, and coverage of the target market catalog. A successful read-only archive audit does not certify current provider authentication, live prices, execution or profitable opportunities. Missing provider coverage must be reported explicitly, never synthesized. Review and approve any additional provider calls, paid subscriptions, or production changes separately.
