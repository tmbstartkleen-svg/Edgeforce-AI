# V205 source-backed fixture projection

Existing authorized ESPN D1 score collectors retain the source fields needed for exact fixture identity. Legacy observations without these fields remain usable as score observations but cannot be promoted to fixture evidence. The archive reader recomputes the actual stored payload SHA-256, requires a matching enabled source registration, rejects stale/future records, and re-derives the fixture from the retained source-field projection. Collection time remains distinct from upstream report time. No new source or polling service is introduced.

This proves integrity of the stored projection, not authenticity of ESPN or of the caller's registry snapshot. The reader is not yet invoked by a live matching endpoint. For V204 integration, use its fixture and hash only from a trusted archive reader; independent venue-specific rules review and contract ID mapping are still required. No automatic equivalence or executable signals are certified.
