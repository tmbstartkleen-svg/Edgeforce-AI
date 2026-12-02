"""Test earlier exchanges without changing the strict replay or source records."""
from nba_single_exchange_omission_audit import SingleExchangeOmissionAudit


class PriorExchangeOmissionAudit(SingleExchangeOmissionAudit):
    VERSION = "nba-prior-exchange-omission-audit-v1"
    SCOPE = "ONE_OCCURRENCE_FROM_EARLIER_CLOCKS_IN_FIRST_FAILED_TEAM_PERIOD_ONLY"
    MAX_CANDIDATES = 128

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
