import sys
import unittest
from copy import deepcopy
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from nba_residual_two_exchange_audit import ResidualTwoExchangeAudit
from nba_substitution_direction import ExchangeFailure, run_hypothesis
from test_nba_unresolved_exchange_audit import fixture


def observe(events, boxes=None, audit=None):
    players, starters, _, _ = fixture()
    audit = audit or ResidualTwoExchangeAudit()
    audit.observe(None, players, starters, events, (1,), boxes)
    return audit.report()


def histogram(report, stage):
    return {row['passing_candidates']: row['games']
            for row in report['games_by_passing_candidate_count'][stage]}


class ResidualTwoExchangeTests(unittest.TestCase):
    def test_two_equal_occurrences_are_one_adjusted_input_and_do_not_mutate_source(self):
        players, starters, events, boxes = fixture()
        events[1][Decimal(360)]['subs'] *= 3
        before = deepcopy(events)
        report = observe(events, boxes)
        self.assertEqual(events, before)
        self.assertEqual(report['selection_counts']['residual_games'], 1)
        self.assertEqual(report['counts']['candidate_hypotheses'], 1)
        for stage in ('legal_transition', 'scoring_consistent', 'box_within_60s'):
            self.assertEqual(histogram(report, stage), {1: 1})
        self.assertEqual(run_hypothesis(players, starters, events, [1], 'ATHLETE_1_IN')[1],
                         'SIMULTANEOUS_EXCHANGES_AMBIGUOUS')
        self.assertFalse(report['source_corrections_authorized'])
        self.assertEqual(report['persisted_rows'], 0)

    def test_competing_branch_explanations_remain_visible(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(360)]['subs'] += [(1, 15, 11), (1, 15, 12)]
        report = observe(events, boxes)
        self.assertEqual(report['counts']['candidate_hypotheses'], 3)
        self.assertEqual(histogram(report, 'scoring_consistent'), {3: 1})
        self.assertEqual(histogram(report, 'box_within_60s'), {1: 1})
        events[1][Decimal(360)]['subs'].reverse()
        self.assertEqual(observe(events, boxes), report)

    def test_games_with_single_omission_explanations_are_not_expanded(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]['subs'] *= 2
        report = observe(events)
        self.assertEqual(report['selection_counts']['single_omission_scoring_consistent_games'], 1)
        self.assertEqual(report['selection_counts']['residual_games'], 0)
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)

    def test_successful_baseline_and_invalid_identity_are_not_repaired(self):
        _, _, events, _ = fixture()
        self.assertEqual(observe(events)['selection_counts']['baseline_scoring_consistent_games'], 1)
        events[1][Decimal(360)]['subs'] = [(1, 25, 10)]
        report = observe(events)
        self.assertEqual(report['single_omission_screen_exclusions'], {'SUBSTITUTION_IDENTITY_INVALID': 1})
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)

    def test_search_limit_excludes_the_whole_game_before_trials(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]['subs'] += [(1, 15, 11), (1, 15, 12)]
        audit = ResidualTwoExchangeAudit()
        audit.MAX_CANDIDATES = 2
        report = observe(events, audit=audit)
        self.assertEqual(report['excluded_games'], {'CANDIDATE_LIMIT': 1})
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)
        self.assertEqual(report['counts']['attempted_games'], 0)
        self.assertEqual(histogram(report, 'scoring_consistent'), {})
        audit = ResidualTwoExchangeAudit()
        audit.MAX_CANDIDATES = 3
        self.assertEqual(observe(events, audit=audit)['counts']['candidate_hypotheses'], 3)

    def test_candidates_stay_within_the_first_failed_team_period_and_time_scope(self):
        _, _, events, _ = fixture()
        events[1][Decimal(500)] = {'subs': [(1, 10, 15), (2, 25, 20)], 'scoring': []}
        events[1][Decimal(300)]['subs'] = [(1, 10, 15)]
        events[2] = {Decimal(600): {'subs': [(1, 10, 15)], 'scoring': []}}
        failure = ExchangeFailure(1, Decimal(360), 1, 'BRANCH_OR_JOIN',
                                  frozenset(range(10, 15)), ((15, 10),))
        candidates = ResidualTwoExchangeAudit().omission_candidates(events, failure)
        self.assertEqual(candidates, [((Decimal(500), 10, 15), (Decimal(360), 15, 10))])

    def test_later_errors_are_still_replayed_and_box_unavailable_is_not_failure(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]['subs'] *= 3
        report = observe(events)
        self.assertEqual(histogram(report, 'scoring_consistent'), {1: 1})
        self.assertEqual(histogram(report, 'box_within_60s'), {})
        events[1][Decimal(280)] = {'subs': [(2, 25, 20), (2, 25, 20)], 'scoring': []}
        report = observe(events)
        self.assertEqual(histogram(report, 'legal_transition'), {0: 1})

    def test_corrupted_selection_accounting_is_rejected(self):
        audit = ResidualTwoExchangeAudit()
        audit.selection['residual_games'] = 1
        with self.assertRaisesRegex(ValueError, 'RESIDUAL_SELECTION_ACCOUNTING'):
            audit.report()


if __name__ == '__main__':
    unittest.main()
