"""Test earlier exchanges without changing the strict replay or source records."""
from collections import Counter

from nba_single_exchange_omission_audit import STAGES, SingleExchangeOmissionAudit


class PriorExchangeOmissionAudit(SingleExchangeOmissionAudit):
    VERSION = "nba-prior-exchange-omission-audit-v1"
    SCOPE = "ONE_OCCURRENCE_FROM_EARLIER_CLOCKS_IN_FIRST_FAILED_TEAM_PERIOD_ONLY"
    MAX_CANDIDATES = 128

    def __init__(self):
        super().__init__()
        self.scope_comparison = {stage: Counter() for stage in STAGES}
        self.combined_histograms = {stage: Counter() for stage in STAGES}

    def observe(self, game_date, players, starters, events, periods, comparable_boxes):
        periods = tuple(periods)
        before = {stage: Counter(histogram) for stage, histogram in self.histograms.items()}
        attempted = self.counts["attempted_games"]
        super().observe(game_date, players, starters, events, periods, comparable_boxes)
        if self.counts["attempted_games"] == attempted:
            return
        first_batch = SingleExchangeOmissionAudit()
        first_batch.observe(game_date, players, starters, events, periods, comparable_boxes)
        if first_batch.counts["attempted_games"] != 1:
            raise ValueError("OMISSION_SCOPE_ACCOUNTING")
        for stage in STAGES:
            if stage == "box_within_60s" and comparable_boxes is None:
                continue
            prior_passing = sum(k * v for k, v in (self.histograms[stage] - before[stage]).items())
            first_passing = sum(k * v for k, v in first_batch.histograms[stage].items())
            label = ("BOTH_SCOPES" if prior_passing and first_passing else
                     "EARLIER_CLOCK_ONLY" if prior_passing else
                     "FAILING_CLOCK_ONLY" if first_passing else "NEITHER_SCOPE")
            self.scope_comparison[stage][label] += 1
            self.combined_histograms[stage][prior_passing + first_passing] += 1

    def report(self):
        report = super().report()
        for stage in STAGES:
            expected = (self.counts["box_comparable_games"] if stage == "box_within_60s"
                        else self.counts["attempted_games"])
            if (sum(self.scope_comparison[stage].values()) != expected
                    or sum(self.combined_histograms[stage].values()) != expected):
                raise ValueError("OMISSION_SCOPE_ACCOUNTING")
        report["comparison_with_first_failing_clock"] = {
            "cohort": "GAMES_WITH_COMPLETE_SEARCH_IN_BOTH_SCOPES",
            "games_by_scope_with_passing_candidates": self.scope_comparison,
            "games_by_combined_passing_candidate_count": {
                stage: [{"passing_candidates": k, "games": v} for k, v in sorted(histogram.items())]
                for stage, histogram in self.combined_histograms.items()
            },
        }
        return report

    def omission_candidates(self, events, failure):
        candidates = []
        # A higher countdown clock is earlier. Do not alter the failing
        # batch, the other team, a prior period, or any later exchange.
        for clock, group in sorted(events[failure.period].items(), reverse=True):
            if clock <= failure.clock:
                continue
            pairs = sorted({(incoming, outgoing) for team, incoming, outgoing in group["subs"]
                            if team == failure.team})
            candidates.extend((clock, pair) for pair in pairs)
            if len(candidates) > self.MAX_CANDIDATES:
                # Return only a limit sentinel; the caller performs no trials
                # and excludes the game rather than claiming partial uniqueness.
                return candidates[:self.MAX_CANDIDATES + 1]
        return candidates
