# V217 — Historical MLB inning-level source preview

The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.

Uses the 2025 season archive and the documented plays.csv fields (https://www.retrosheet.org/downloads/csvcontents.html). The reader streams the bounded uncompressed member; it does not persist raw plays or create database rows. Source URL, SHA-256, aggregate counts and quarantine diagnostics appear in the preview receipt.

- Individual innings 1–9, combined extra innings. Records are increments during observed plays, not time or innings played by an athlete. The same player can have separate batting and pitching metrics.
- Batting: plate appearances, at-bats, hits, doubles, triples, homers, walks, strikeouts, RBI and derived total bases. Pitching: batters faced, hits allowed, homers allowed, walks, strikeouts and hit batters. Runner scoring, stolen bases, pitcher runs/earned runs and pitching outs are deferred pending reliable attribution.
- Require an accepted V215 full-game snapshot; full PBP, matching game date/type/team and observed player identity, unique contiguous play sequence, consistent event indicators, and exact team final score reconstruction. Structurally invalid games are quarantined.
- A metric is emitted only with observed role evidence and exact sum equality to the corresponding accepted full-game statistic. Individual metric mismatches are excluded and counted, not converted to zero; other reconciled metrics remain descriptive. All-zero metric vectors with observed role evidence are recorded increments, not proof of exposure in every inning.
- Each normalized timeline references the canonical V215 full-game snapshot hash and hashes its ordered player rows. This is source consistency, not independent official verification. No persistence or model authorization yet.
- Credential-free CI validates regression fixtures and the actual season archive. Only aggregate receipts are uploaded. Current-season coverage, remote timeline persistence, complete role/participation evidence and calibration remain separate tasks.

No additional paid infrastructure, production predictions or deletion.
