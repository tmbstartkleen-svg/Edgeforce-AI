# Workspace release readiness (V223)

This is a dashboard-specific **schema and configuration audit**, not production certification or a promotion authority.

## Read-only audit

Open Remote Operations → Release Readiness, enter the configured operator token, and select Run release audit. This panel remains available if the ordinary dashboard database read fails. The authenticated GET endpoint is /api/operations/workspace-release-review. It performs fixed zero-row SELECT probes across the sportsbook archive, model evidence, scoreboard archive, prediction watch ledger, isolated paper ledger, and existing PostgreSQL wager ledger. Missing bindings, unreadable columns, and a detected paper-binding object alias are distinct failure states. The response never returns credentials, mapping configuration contents, or wager records. Feature flags indicate configuration only. Even separate database binding objects do not prove physical isolation.

No production configuration changes, migrations, provider polling, writes, real orders, or paid odds calls are introduced by this audit. It always returns launchCertified=false and productionPromotionAuthorized=false. Do not use the report alone to authorize promotion.

## Acceptance evidence still required

1. Verify the exact candidate commit passes all required GitHub workflows. Review the canonical production deployment authority in docs/cloudflare-deployment-authority.md; merging main can trigger deployment, so obtain explicit approval before merging.
2. On an isolated authorized staging environment, run the release audit and confirm expected schemas and flags. Compare the reported deployment commit against the exact staged candidate; do not infer identity from a build number.
3. Inspect desktop and mobile rendered workspaces, including scanner filters, the side-mounted slip, odds matrix, in-game monitor, portfolio history, prediction markets, paper review, empty states, and failed-request/lock behavior. Record actual screenshots and test outcomes.
4. Run the provider archive review with real authorized stored evidence. Validate collection clocks, actual licensed coverage, independent upstream ownership, and cross-provider fixture identity. No fresh observations is not proof that no bets exist.
5. Confirm the isolated paper database identity, schema, funded-session initialization, concurrent revisions, restart recovery, fee assumptions, risk controls and confirmed paper-only halt. Preserve inventory on halt. Portfolio-wide risk and live ingestion require separate verification.
6. Verify exchange-specific fee and settlement terms, executable fill evidence, authorized sportsbook-native routing, and out-of-sample calibrated model performance separately. Do not enable real-money execution.

Keep the PR draft and production unchanged until the required approvals and acceptance evidence are available. The planned development roadmap ends with this audit; unresolved staging, provider and authorization requirements remain release blockers.
