"""Bounded two-omission counterfactuals only after complete single-omission rejection."""
from collections import Counter
from itertools import combinations_with_replacement

from nba_prior_exchange_omission_audit import PriorExchangeOmissionAudit
from nba_single_exchange_omission_audit import SingleExchangeOmissionAudit, omit_one_exchange


class ResidualTwoExchangeAudit(SingleExchangeOmissionAudit):
    VERSION = 'nba-residual-two-exchange-audit-v1'
    SCOPE = 'TWO_OCCURRENCES_IN_FIRST_FAILED_TEAM_PERIOD_AT_OR_BEFORE_FAILURE'
    MAX_CANDIDATES = 256

    def __init__(self):
        super().__init__()
        self.selection = Counter(dict.fromkeys((
            'observed_games', 'baseline_scoring_consistent_games', 'screen_excluded_games',
            'single_omission_scoring_consistent_games', 'residual_games',
        ), 0))
        self.screen_exclusions = Counter()

    def observe(self, game_date, players, starters, events, periods, comparable_boxes):
        periods = tuple(periods)
        self.selection['observed_games'] += 1
        screen = PriorExchangeOmissionAudit()
        screen.observe(game_date, players, starters, events, periods, comparable_boxes)
        screen.report()
        if screen.counts['baseline_scoring_consistent_games']:
            self.selection['baseline_scoring_consistent_games'] += 1
            return
        if screen.exclusions:
            self.selection['screen_excluded_games'] += 1
            self.screen_exclusions.update(screen.exclusions)
            return
        passing = sum(k * v for k, v in screen.combined_histograms['scoring_consistent'].items())
        if passing:
            self.selection['single_omission_scoring_consistent_games'] += 1
            return
        self.selection['residual_games'] += 1
        super().observe(game_date, players, starters, events, periods, comparable_boxes)

    def omission_candidates(self, events, failure):
        targets = Counter(
            (clock, incoming, outgoing)
            for clock, group in events[failure.period].items() if clock >= failure.clock
            for team, incoming, outgoing in group['subs'] if team == failure.team
        )
        candidates = []
        # The deletion multiset identifies a distinct adjusted input. Equal
        # records may both be omitted only when two occurrences actually exist.
        for first, second in combinations_with_replacement(sorted(targets, reverse=True), 2):
            if first == second and targets[first] < 2:
                continue
            candidates.append((first, second))
            if len(candidates) > self.MAX_CANDIDATES:
                break  # The caller excludes the entire game before any trial.
        return candidates

    def adjusted_events(self, events, failure, candidate):
        adjusted = events
        for clock, incoming, outgoing in candidate:
            adjusted = omit_one_exchange(
                adjusted, failure._replace(clock=clock), (incoming, outgoing),
            )
        return adjusted

    def report(self):
        report = super().report()
        if (sum(v for k, v in self.selection.items() if k != 'observed_games')
                != self.selection['observed_games']
                or self.selection['residual_games'] != self.counts['observed_games']
                or sum(self.screen_exclusions.values()) != self.selection['screen_excluded_games']):
            raise ValueError('RESIDUAL_SELECTION_ACCOUNTING')
        report['cohort'] = 'NO_SCORING_CONSISTENT_SINGLE_OMISSION_IN_EITHER_COMPLETE_SCOPE'
        report['selection_counts'] = self.selection
        report['single_omission_screen_exclusions'] = self.screen_exclusions
        report['candidate_unit'] = 'DISTINCT_ADJUSTED_INPUT_AFTER_TWO_OMISSIONS_NOT_RECORD_IDENTITY'
        return report
