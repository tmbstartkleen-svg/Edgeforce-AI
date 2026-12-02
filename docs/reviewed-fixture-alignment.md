# Reviewed fixture alignment (V220)
 
The in-game evidence route can optionally read `FIXTURE_MAPPING_REVIEW_JSON` from server-side configuration. It is absent by default. No sample mapping is installed, no registry write endpoint exists, and no request parameter can supply approval.
 
## Manifest contract
Use a JSON object with `version: 1` and a `mappings` array of at most 100 entries, total encoded text at most 65,536 characters. Each entry requires:
 
- `id`: unique mapping ID; `approved: true`; `reviewer` and `evidenceRef`: opaque review identifiers, not credentials.
- `reviewedAt`, `recordedAt`, `expiresAt`: explicit-zone timestamps. Review must precede or equal recording; recording must precede the price interval. Expiration must be within 30 days of recording and after review time.
- `score`: `sourceId`, `upstreamId`, `eventId`, catalog `sport`, `startAt`, and exactly two distinct `teams` strings. The first scoreboard team must correspond to the odds home team and the second to the odds away team; these are explicit reviewed aliases, not inferred order.
- `odds`: `sourceId`, `upstreamId`, `eventId`, exact archive `sport`, `league`, `home`, `away`, and `startAt`. Both scheduled starts must represent the same instant. Actual archived identities, teams, and start must corroborate the mapping.
 
Duplicate IDs, duplicate odds namespaces, ambiguous reverse mappings within one odds source, invalid timestamps, and unrecognized scoreboard namespaces reject the entire manifest. Review the evidence independently before installing any entry. Server configuration is an operator assertion, not independent authentication or historical receipt-time proof.
 
## Alignment
For each exact archived market price series, compare distinct score observations collected at or before the first and last quote timestamps. Both must be within three minutes of the respective quote. Intermediate snapshots must be consistent, active or at a break, and no more than three minutes apart. Conflicts, score decreases, corrupt score payloads, inconsistent fixture metadata, or truncated archives prevent alignment. No fallback to earlier observations after a conflict. The result compares score changes and price changes only; it does not establish when a scoring play happened or whether it caused a price move. It cannot be used as a certified as-of feature for backtesting.
 
## Release boundary
No mapping is configured, no sources are polled, and no bets or orders are placed. Before a staging activation, review actual fixture records, install a bounded manifest, inspect source clock and collection lag, independently confirm source provenance, and verify the rendered dashboard. Persisted receipt-time evidence and event-level timestamps are prerequisites for causal or no-lookahead research.
