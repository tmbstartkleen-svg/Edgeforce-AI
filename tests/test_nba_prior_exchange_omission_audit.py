import sys
import unittest
from copy import deepcopy
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from nba_prior_exchange_omission_audit import PriorExchangeOmissionAudit
from nba_single_exchange_omission_audit import SingleExchangeOmissionAudit
from test_nba_unresolved_exchange_audit import fixture


def observe(events, boxes=None, periods=(1,), audit=None):
    players, starters, _, _ = fixture()
    audit = audit or PriorExchangeOmissionAudit()
    audit.observe(None, players, starters, events, periods, boxes)
    return audit.report()


def histogram(report, stage):
    return {row['passing_candidates']: row['games']
            for row in report['games_by_passing_candidate_count'][stage]}


class PriorExchangeOmissionTests(unittest.TestCase):
    def test_earlier_exchange_can_explain_later_membership_conflict_without_mutation(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(500)] = {'subs': [(1, 15, 10)], 'scoring': []}
        before = deepcopy(events)
        report = observe(events, boxes)
        self.assertEqual(events, before)
        self.assertEqual(report['counts']['candidate_hypotheses'], 1)
        for stage in ('legal_transition', 'scoring_consistent', 'box_within_60s'):
            self.assertEqual(histogram(report, stage), {1: 1})
        # Omitting the later exchange changes the exposure and fails the box check.
        current = observe(events, boxes, audit=SingleExchangeOmissionAudit())
        self.assertEqual(histogram(current, 'scoring_consistent'), {1: 1})
        self.assertEqual(histogram(current, 'box_within_60s'), {0: 1})
        comparison = report['comparison_with_first_failing_clock']
        self.assertEqual(comparison['games_by_scope_with_passing_candidates']['scoring_consistent'],
                         {'BOTH_SCOPES': 1})
        self.assertEqual(comparison['games_by_combined_passing_candidate_count']['scoring_consistent'],
                         [{'passing_candidates': 2, 'games': 1}])
        self.assertEqual(comparison['games_by_scope_with_passing_candidates']['box_within_60s'],
                         {'EARLIER_CLOCK_ONLY': 1})
        self.assertFalse(report['source_corrections_authorized'])
        self.assertEqual(report['persisted_rows'], 0)

    def test_no_earlier_candidates_never_falls_back_to_failing_clock(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]['subs'] *= 2
        report = observe(events)
        self.assertEqual(report['counts']['attempted_games'], 1)
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)
        self.assertEqual(histogram(report, 'legal_transition'), {0: 1})

    def test_other_team_and_later_clocks_are_not_candidates(self):
        _, _, events, _ = fixture()
        events[1][Decimal(500)] = {'subs': [(2, 25, 20)], 'scoring': []}
        events[1][Decimal(360)]['subs'] *= 2
        events[1][Decimal(280)] = {'subs': [(1, 10, 15)], 'scoring': []}
        report = observe(events)
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)
        self.assertEqual(histogram(report, 'scoring_consistent'), {0: 1})

    def test_other_period_is_excluded(self):
        _, _, events, _ = fixture()
        events[2] = {Decimal(360): {'subs': [(1, 15, 10)], 'scoring': []}}
        report = observe(events, periods=(1, 2))
        self.assertEqual(report['baseline_failure_causes'], {'LINEUP_MEMBERSHIP_CONFLICT': 1})
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)

    def test_limit_excludes_whole_game_without_partial_trials(self):
        _, _, events, _ = fixture()
        for i in range(129):
            sub = (1, 15, 10) if i % 2 == 0 else (1, 10, 15)
            events[1][Decimal(700 - i)] = {'subs': [sub], 'scoring': [(2, 20)]}
        report = observe(events)
        self.assertEqual(report['excluded_games'], {'CANDIDATE_LIMIT': 1})
        self.assertEqual(report['counts']['attempted_games'], 0)
        self.assertEqual(report['counts']['candidate_hypotheses'], 0)
        self.assertEqual(histogram(report, 'legal_transition'), {})

    def test_exact_limit_is_searched(self):
        _, _, events, _ = fixture()
        for i in range(128):
            sub = (1, 15, 10) if i % 2 == 0 else (1, 10, 15)
            events[1][Decimal(700 - i)] = {'subs': [sub], 'scoring': [(2, 20)]}
        events[1][Decimal(360)]['subs'] = [(1, 10, 15)]
        events[1][Decimal(300)]['scoring'] = [(1, 10)]
        report = observe(events)
        self.assertEqual(report['counts']['candidate_hypotheses'], 128)
        self.assertEqual(report['excluded_games'], {})
        self.assertEqual(sum(histogram(report, 'legal_transition').values()), 1)

    def test_still_replays_later_failures(self):
        _, _, events, _ = fixture()
        events[1][Decimal(500)] = {'subs': [(1, 15, 10)], 'scoring': []}
        events[1][Decimal(280)] = {'subs': [(1, 15, 10)], 'scoring': []}
        report = observe(events)
        self.assertEqual(report['counts']['candidate_hypotheses'], 1)
        self.assertEqual(histogram(report, 'legal_transition'), {0: 1})

    def test_scoring_can_reject_a_legal_earlier_omission(self):
        _, _, events, _ = fixture()
        events[1][Decimal(500)] = {'subs': [(1, 15, 10)], 'scoring': []}
        events[1][Decimal(450)] = {'subs': [], 'scoring': [(1, 15)]}
        report = observe(events)
        self.assertEqual(histogram(report, 'legal_transition'), {1: 1})
        self.assertEqual(histogram(report, 'scoring_consistent'), {0: 1})

    def test_order_of_clock_dictionary_does_not_select_a_hypothesis(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(500)] = {'subs': [(1, 15, 10)], 'scoring': []}
        original = observe(events, boxes)
        events[1] = dict(reversed(list(events[1].items())))
        self.assertEqual(observe(events, boxes), original)


if __name__ == '__main__':
    unittest.main()
