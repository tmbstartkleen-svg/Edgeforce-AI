# Market behavior research: evidence before signals

The objective is to study observable behavior, not reverse-engineer private trades or depend on one named trader.

## Evidence streams

- Direct trade prints with stable exchange identifiers, price, quantity, outcome, and transaction direction.
- Public trader cohort membership with an explicit public trade link and qualification evidence received before the trade. The cohort is a subset of the tape, never additional volume.
- Exact outcome order-book snapshots, preserving exchange observation time and collection receipt time separately.
- Approved, timestamped game events joined through reviewed fixture and settlement mapping.

The new `buildMarketBehaviorEvidence` helper builds descriptive features as of a supplied decision cutoff. Unmatched prints remain unattributed. Approval inputs must originate from reviewed collectors; the helper does not independently certify sources.

## Research design

Compare anonymous market-flow, public cohort, book-only, game-event-only, and combined feature sets using the same predeclared chronological training and disjoint holdout samples. Avoid selecting only successful trades or using leaderboard performance recorded after a decision. Measure sample coverage, entry and exit assumptions, fee-adjusted completed-scenario returns, losses, unresolved positions, and sensitivity to latency and costs. Do not infer queue position or fills from a print.

An observed rebound is not proof of causation or profit. Confirm source-specific fees, order-book depth, and fill assumptions before paper certification. Actual net realized returns require a reconciled fill ledger.

## Integration status

The evidence helper and regression fixtures are implemented. Live book/game-event capture, durable receipt-time history, cohort qualification history, and comparative empirical validation remain outstanding. Do not enable production, real orders, or automated alerts from this module. Continue the persistent paper session and dashboard roadmap separately.
