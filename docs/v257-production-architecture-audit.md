# V257 production architecture and dependency audit

Scope: Build 6 draft head f404f00514d9efc4f92b5523b433cd444a53f35d versus main 0bb6235d2ed94bb7d439a016729c9c18da8b5a40, 47 commits ahead / 0 behind, 185 changed files, +4725/-579. Build 6 final workflows succeeded; main workflow job 46371972351 was inspected step by step.

## Critical CI coverage gap
The package test:market-identity script includes the new independent research, chronological ledger, market replay and Gambly modules. Verify Edgeforce did not invoke it explicitly; neither did Verify Edgeforce Cloudflare. Existing green workflow results do not establish every new test passed. V257 adds explicit mandatory execution in Verify Edgeforce before build. The new run must finish successfully. Some overlapping tests were already invoked by other scripts; no assertion that all tests were absent. Cloudflare production's exact-main two-workflow gate will benefit after merge, but standalone manual deployment paths and their evidence still need review.

## Release identity and topology
The runtime manifest and release-audit script still pin V119 / app 119.0.0 / model edgeforce-v119 / migration 118. V202–V255 are development revisions, not new runtime identities. Do not relabel them as certified release without coordinated version/migration/artifact checks. Main production deployment can trigger automatically on successful main verification; do not merge as a staging experiment. No main merge or deployment was performed.

## Dependencies and outstanding activation
- Source-to-fixture/settlement authentication: actual matched source records and personnel mappings still required; code research lanes are not ingestion or validated models.
- Gambly: V256 live connector read/export reported zero records, no remote writer. Runtime has no connected Gambly source client or authenticated field mapping. The receipt migration under migrations/ is standalone and not selected by db/vN.sql migration runner. Need isolated database and role/constraint tests, no production migration.
- Dashboard: D1 sports-evidence is explicitly routed in Worker; Gambly evidence is a Next/Vinext handler with opt-in PostgreSQL and no D1 receipt implementation. Worker fallback scopes database access, but actual hosted route and permissions need testing. D1-only dashboard cannot be assumed to support receipt storage.
- Prospective scoring: local private filesystem spool, caller-declared odds/decisions, no runtime/scheduled bridge; actual prospective evidence and holdout remain absent.
- Notifications: manual local worker only, no background sender or subscription; verify static serving and installed iPhone behavior separately.
- Security: legacy alerts GET and acknowledgement POST do not show route-local authorization, proxy has rate limits and security headers but no explicit operator auth. Audit upstream routing/access before concluding externally exposed; isolate and protect these routes.
- Certification: existing deployment gates are release-specific, not proof of new feature readiness. Require exact-commit test execution, isolated schema, source-to-report integration, security, scheduling, load and rollback evidence. Feature gates remain off until their own evidence is available.

No paid requests, runtime configuration changes, database provisioning, migration, production writes or real-money execution. V258 should use the existing CI PostgreSQL fixture to validate the new receipt migration and privilege boundaries, rather than provision a paid database.
