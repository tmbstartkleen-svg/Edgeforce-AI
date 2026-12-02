# V208 — NFL player statistical distributions

V208 adds a read-only profile engine for the verified NFL warehouse. It produces descriptive distributions of full-game totals and separately verified game-clock intervals for passing, rushing and receiving yards, passing/rushing/receiving touchdowns, and receptions.

- Last 5, 10, 20, and all available recorded player games within the requested 365/730-day lookback.
- Means, medians, sample standard deviations, interpolated percentiles, ranges, explicit sample counts, and missing-game counts.
- Quarter, half, five-minute game-clock and overtime increments. Overtime is an increment across all reconciled games (not conditional on playing in overtime). Game clock is not individual playing time.
- Weekly and timed record hashes are checked. The timeline parent must be verified and match the latest verified weekly snapshot. A missing timeline does not become a zero; stale parent snapshots are excluded.
- Dates are strictly before the selected as-of date. Latest corrected snapshots are not point-in-time backtest evidence. Windows refer to recorded player games, not all team games; source/backfill coverage may be incomplete. Small samples below ten are labelled descriptive small samples; no minimum sample size establishes predictive validity.
- Full-game zero values are retained when explicitly supplied by the source. No role, injury, roster, participation or matchup adjustment is inferred.
- Research only; no model authorization, automated forecast, persistence, deletion, or new paid infrastructure.

Example (existing isolated D1 credentials required):

```sh
python scripts/nfl_player_profiles.py --player-id 00-0000001 --metric passing_yards --retention-days 730
```

The example player ID is a synthetic placeholder. The reader issues parameterized SELECT queries only, limits eligible history to 100 games without silent truncation, and emits a local JSON profile with read/write accounting. A missing warehouse or missing verified rows produces explicit empty-sample statuses.

Validation uses synthetic SQLite fixtures for exact row lineage, stale revisions, missing statistics, date scope and duplicate rejection. Live database population is a separate prerequisite.
