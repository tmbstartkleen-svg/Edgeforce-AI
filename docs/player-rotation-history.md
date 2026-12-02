# Player rotation history and time-window distributions (V227)

The new player-rotation-history module consumes reviewed V225 timeline receipts and V226 game reconciliation evidence. It does not fetch historical feeds, write records, or produce calibrated forecasts.

## First supported game format

NBA, with exactly four 12-minute regulation quarters and explicit additional five-minute overtime periods, up to 20 observed periods. Other sports and competition formats are blocked rather than approximated as NBA games. Subsequent adapters must encode their actual period, substitution, shift, snap, possession, inning, or sequence rules.

A participation review is bound to the same source, upstream, permanent player profile, vendor player ID, competition and fixture. It references the game coverage review, is recorded before the evaluation cutoff, and lists every expected participation observation per period. Each period requires a start snapshot at elapsed clock zero with participating=0 or 1, unit boolean, semantics GAUGE. Only explicit ENTER and EXIT observations can change that state. Ambiguous sequences, clock regressions, duplicate transitions, inconsistent assertions, incomplete observation sets and missing starts block reconstruction. Intermediate snapshots are not treated as substitutes for transitions.

Require matching reported playing_time_ms metrics with integer milliseconds in both finalized period and game totals. This exact contract intentionally does not interpret rounded box-score minutes as exact playing time. No inference of participation from the absence of a substitution. Source and coverage reviews are assertions; the tape and reported minutes are not independently certified.

## Individual history

For each reconciled game, reconstruct playing and bench stints and one-minute and three-minute period windows, including shortened overtime windows. Actions at interior window boundaries belong to the following window; actions at the period end belong to its final window. Exact sequence resolves action versus substitution order at the same game-clock time. Metrics recorded outside participation remain separate rather than being silently treated as on-court production.

Only independently reconciled additive metric definitions enter the window calculations; non-additive, unreviewed or mismatched metrics remain in the underlying timeline. Each window retains actual playing time, bench time, remaining period/game playing time, production during and outside participation, cumulative stat before the window, and retrospective remaining game production. Remaining-game values are historical targets, not information available at the start of the original window. Never use both overlapping window resolutions as independent samples.

The bounded history summarizer revalidates each game at a fixed receipt cutoff; at most 30 distinct exact-source fixtures, 30,000 receipts and 32 MiB of payload text. Mixed profiles or duplicate fixtures block the batch. Rejected games are disclosed. Each window reports sample count, number of games with participation, mean, standard deviation, empirical order-statistic quantiles, and metric-specific exposure-based rates. Metric definitions and units remain separate. Overtime samples include only games with that observed overtime period; remaining-game targets for regulation windows include observed overtime and are not a prediction of future overtime.

## Dip research integration

Use these distributions as descriptive input to later role-conditioned Monte research, not a standalone market valuation. Future models must account for roster, injury, lineup, remaining participation, current stats, foul trouble, game state, competition format and role changes. Fit and grade chronologically with complete, independently reviewed evidence and explicit receipt timing. Historical imports do not certify original live availability. A normal historical rest window does not prove a player will return or justify buying a dip.

V228 will add reviewed context and lineup-change evidence. No data ingestion, live predictions, settlement probabilities, execution, or production deployment is activated by V227.
