# V206 — NBA historical coverage diagnostics

The V205 source preview on December 1, 2026 produced 23 reconciled NBA games out of 303 eligible games (516 player-game scoring timelines). It quarantined 280 games. This is insufficient coverage for general player histories.

V206 preserves V205 acceptance rules. It adds per-game rejection reasons, exact accounting of quarantined games, reason combinations, row-level issue counts, and observed date-offset frequencies. It does not infer dates or impute missing player contributions. Examples include missing participation evidence, absent player box scores, source date mismatches, ambiguous play identity, team mismatches, invalid clocks, and unreconciled totals.

Reason counts can overlap; reason-combination counts partition quarantined games. The CI preview remains credential-free, does not persist player data, and does not authorize forecasts. The next change must address the observed dominant failure reasons and rerun the source preview before any eligibility rule is relaxed.

V202–V205 pilot activation and actual persisted row counts remain independent gates. No paid infrastructure or automatic deletion is introduced.
