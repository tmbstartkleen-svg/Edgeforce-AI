# V220 — College football and basketball historical source contracts

## Source and access

- CollegeFootballData: https://api.collegefootballdata.com/api/games and https://api.collegefootballdata.com/api/info.
- CollegeBasketballData: https://api.collegebasketballdata.com/api/games and https://api.collegebasketballdata.com/api/info.
- Shared terms: https://collegefootballdata.com/terms (reviewed December 2, 2026; effective August 12, 2026). Commercial analytics and private historical retention are allowed, subject to provider terms and quota. Standalone raw data redistribution and public database mirrors are prohibited. Product and third-party rights remain separate.
- Shared free quota advertised at 1,000 calls/month: https://www.collegebasketballdata.com/about. The probe checks actual authenticated remaining calls, shared-pool metadata and reset time rather than assuming the advertised tier. A 100-call reserve is an EdgeForce planning policy, not a provider quota rule.
- Existing credential audit confirmed a CFBD request in October 2026 but recorded that no production secret was installed. Do not assume the local credential is accessible to Actions. Configure existing key securely in repository Actions secret CFBD_API_KEY; optional CBBD_API_KEY for separately issued basketball access. If absent, receipt explicitly records CREDENTIAL_NOT_CONFIGURED. One existing key is tried on basketball only when a separate basketball key is not configured; authorization failure is reported, never circumvented.

## Scope

Manual main-only or first main release probe; no recurring collection. At most three HTTP requests per sport (account info, historical schedule, historical player boxes), no retries, fixed HTTPS hosts, redirects denied, bounded response sizes and counts, per-product quota check, credential-free tests on pull requests. A truncated or structurally invalid response cannot be certified.

Football uses the most recent completed regular/postseason week in the selected football season and checks final schedule identity, matching team sides and scores, unique provider player IDs and nine selected passing/rushing/receiving integer fields. This validates structure and game identity, not independent reconciliation of player yardage totals. Unknown categories are not inferred. Basketball uses the previous three completed Eastern dates and checks matching game/team/opponent identifiers, player shooting and rebound arithmetic when all required fields are present, and player points summed to each final team score. The conservative box response bound is below the documented maximum until real response behavior is certified.

The report contains aggregate accepted/quarantined counts, explicit metric observation counts, source-response checksums and request/remaining-quota estimates. It is not a raw dataset or proof of complete historical coverage. It does not include secrets, names, raw provider records or response bodies. No provider calls are made if keys are absent. A configured but failed probe fails the workflow. No database writes, public feed, model authorization, wagering action, new paid infrastructure, or deletion.

Next gate: obtain successful authenticated evidence for both products and inspect observed statistic coverage before implementing durable private historical ingestion. Live scores, injuries, lineups and current-period statistics are not certified by these historical samples.
