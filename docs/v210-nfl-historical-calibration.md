# V210 — Historical NFL statistical reliability

This is a research-only walk-forward evaluation of the NFLverse current corrected weekly source snapshots. It does not call the live Monte route, use market quotes, or certify a model for deployment.

Method:
- Evaluate seven NFL metrics on observed player-game rows, sorted by game date. All games on a date are evaluated before any rows from that date enter history.
- Select roles using the latest earlier recorded position, use a fixed last-20-recorded-games training window, require at least ten observed metric values and 80% metric coverage, and preserve zero versus missing values.
- For each observed target game, compare the prior arithmetic mean with the last observed statistic using MAE and mean bias. Report empirical 10th–90th percentile interval coverage and width.
- Compare the prior empirical exceedance frequency and fixed Laplace-smoothed frequency against 0.5 using Brier, clipped log loss and ten reliability bins. The threshold is floor(prior median)+0.5; it is a statistical benchmark, not a sportsbook line.
- Record distinct games, players, sample counts, exclusions, source hashes, and evaluation digest. A 200-observation/50-game threshold marks descriptive review eligibility only, not predictive validation. Correlated games and athletes preclude interpreting counts as independent samples.
- Current corrected snapshots can contain revisions unavailable at the historical prediction time. The report is explicitly not point-in-time evidence. No injury, roster, participation, matchup or price model is assumed. Evaluation is conditional on recorded target rows and is not a complete population forecast.
- The source workflow performs no D1 writes and requires no credentials. Reports are retained in GitHub Actions artifacts for 30 days. Daily execution is configured at 12:20 UTC after merge. Long-term immutable prediction/settlement receipts are separate future work.

Run locally: `python -m unittest discover -s tests -p test_nfl_historical_calibration.py -v` and `python scripts/nfl_historical_calibration.py`.

No automatic parameter selection, trading action, data deletion, or new paid service.
