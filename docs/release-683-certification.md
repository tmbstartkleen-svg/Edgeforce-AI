# Build 683 — release certification candidate

## Scope and evidence

This is a research-only release candidate, not a production certification. Builds 673–681 are merged; the market replay benchmark from build 672 is carried onto this branch with current test registration. Build 682 has separate validation and merge requirements. Every required check must pass on the integrated release commit.

## Required release gates

| Gate | Required evidence |
| --- | --- |
| Integrated source | All intended changes merged; full CI on integrated commit |
| Deployment | Successful production deployment tied to exact integrated SHA and independent smoke probes |
| Data | Fresh collection receipts by approved league, historical completeness, correct player identities, accepted provenance |
| Availability | Current roster, lineup, injury and schedule evidence, with unresolved fields explicitly unknown |
| Price evidence | Authorized independent sources, market identity and timestamp consistency, documented settlement compatibility |
| Forecasts | Frozen forward evaluation, paired baseline, sample size, coverage, Brier and log loss; no automatic promotion |
| Paper records | Durable reconciled receipt inventory, fees, settlement and daily reporting, independent verification |
| Capacity | Actual pilot and account storage and shared quota evidence; retention and runtime guardrails |
| UI | Visual and functional checks with real available data, no placeholder claims |

## Current restrictions

Missing or incomplete evidence must remain unavailable, not a fabricated zero or an estimated fill. Historical hit rates do not establish forecast probabilities. Price touches do not establish accepted transactions. No net profitability, actual fills, or live execution are certified. No new provider, paid service or automatic deletion is authorized by this release candidate.

The 20-build countdown was a planning estimate, not an acceptance test. Outstanding production evidence and defects must be resolved before claiming production readiness.
