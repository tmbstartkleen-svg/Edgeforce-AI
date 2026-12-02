# Historical player timeline reconciliation (V226)

V226 is an offline, source-scoped import preparation and reference reconciliation library. It is not an activated collector, historical dataset, production migration, or model-training job.

## Import contract

Use prepareHistoricalPlayerImport in src/lib/intelligence-core/player-history-reconciliation.mjs with a reviewed permanent player scope, enabled source registry, versioned identity reviews, an array of exact V225 normalized envelope JSON strings, and the trusted import clock. The caller, not the vendor payload, assigns receivedAt. Historical source publication times must be explicitly supplied by the source; missing times are not invented. Original historical live receipt timing cannot be reconstructed merely by downloading a historical file.

The entire batch is withheld for malformed envelopes, unsupported identities, conflicts, corrupt content, more than 5,000 rows, or more than 8 MiB of normalized text. Individual envelopes are capped at 64 KiB. Exact duplicate text is deduplicated within the batch; distinct revisions retain their original payload and checksum. The output contains prepared receipts for the staged V225 schema, not a claim that records were written. Source-specific parsing, licensing, raw-vendor payload preservation, cross-batch append-only persistence, real identity review, and operational storage must be implemented and approved before ingestion is activated.

## Reference reconciliation

reconcileHistoricalPlayerGame revalidates receipts at the requested cutoff. A reviewed completed-game coverage manifest must match the exact player, provider, competition and source event scope. It lists period types, ordinals, clock bases/durations and every expected action ID in each period. It also specifies additive metric keys, units, decimal precision, explicit sparse-zero semantics and definition evidence references. The reviewed completion, review and recorded timestamps must be ordered and available at the cutoff. A later receipt cannot be silently incorporated into an earlier coverage review.

For every defined additive metric, compare the reconstructed deltas against explicit finalized period and game totals. Final period totals must have been published after the asserted game completion; adapters must obtain these rather than substituting intermediate scores. Missing or null values are not zero. A missing metric on an action counts as zero only where the reviewed definition explicitly authorizes sparse-zero encoding. Negative deltas and fixed-precision values are supported; unsafe arithmetic, incompatible units, duplicate totals, missing expected actions and conflicting revisions are withheld. Unknown, cumulative, rate and gauge metrics remain available in the original receipt records; the report lists their types but does not add them to deltas.

A matched reference total demonstrates internal agreement with the supplied manifest and recorded totals only. It does not independently establish that the source tape is complete, that the game was official/final, that the box score is independently corroborated, or that historical data was available in real time. Real game format validation (including overtime and sport-specific clock/sequence rules), completeness evidence, and independently sourced box scores are separate acceptance tasks. Do not feed a partial or unreviewed timeline into player-conditioned dip forecasts.

## Next phase

V227: derive per-player rotation stints, actual participation, time-window statistical distributions, and distinguish zero production from missing coverage. Require explicit participation transitions and independently reviewed game completion/format evidence. Compare reconstructed minutes against observed playing-time totals. Do not infer that a player was on the court merely because no substitution was reported. V228 onward adds lineup and context, conditional Monte, profile views, chronological evaluation and paper dip research.

No external API call, storage mutation, real order, production promotion, or empirical forecast is performed by this library.
