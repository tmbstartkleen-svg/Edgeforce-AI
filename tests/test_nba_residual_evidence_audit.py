import sys
import unittest
from collections import Counter
from copy import deepcopy
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from nba_residual_evidence_audit import ResidualEvidenceAudit, rejection_location
from nba_substitution_direction import ExchangeFailure
from test_nba_unresolved_exchange_audit import fixture


def observe(events, boxes=None):
    players, starters, _, _ = fixture()
    audit = ResidualEvidenceAudit()
    audit.observe(None, players, starters, events, (1,), boxes)
    return audit


class ResidualEvidenceTests(unittest.TestCase):
    def test_competing_explanations_can_change_exposure_and_source_is_preserved(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(360)]['subs'] += [(1, 15, 11), (1, 15, 12)]
        before = deepcopy(events)
        audit = observe(events, boxes)
        self.assertEqual(events, before)
        report = audit.report()
        self.assertEqual(report['games_by_candidate_and_exposure_count']['scoring_consistent'],
                         [{'passing_candidates': 3, 'distinct_exposure_outcomes': 3, 'games': 1}])
        self.assertEqual(report['games_by_candidate_and_exposure_count']['box_within_60s'],
                         [{'passing_candidates': 1, 'distinct_exposure_outcomes': 1, 'games': 1}])
        self.assertIsNone(audit._exposures)
        self.assertFalse(report['independent_source_validation'])
        self.assertEqual(report['persisted_rows'], 0)

    def test_identical_totals_across_distinct_trials_share_one_exposure_signature(self):
        audit = ResidualEvidenceAudit()
        audit._passing = Counter()
        audit._exposures = {'scoring_consistent': set(), 'box_within_60s': set()}
        failure = ExchangeFailure(1, Decimal(360), 1, 'BRANCH_OR_JOIN', frozenset(), ())
        for totals in ({10: Decimal(100), 11: Decimal(200)}, {11: Decimal(200), 10: Decimal(100)}):
            outcome = {'totals': totals, 'scoring_checked': 1, 'scoring_mismatches': 0}
            audit.observe_candidate(failure, outcome, None, None, None)
        self.assertEqual(audit._passing['scoring_consistent'], 2)
        self.assertEqual(len(audit._exposures['scoring_consistent']), 1)

    def test_rejection_locations_distinguish_before_same_other_team_and_after(self):
        first = ExchangeFailure(2, Decimal(360), 1, 'BRANCH_OR_JOIN', frozenset(), ())
        for retry, expected in (
            (None, 'NON_EXCHANGE_REJECTION'),
            (first._replace(period=1), 'BEFORE_ORIGINAL_CLOCK'),
            (first._replace(clock=Decimal(500)), 'BEFORE_ORIGINAL_CLOCK'),
            (first, 'ORIGINAL_TEAM_AND_CLOCK'),
            (first._replace(team=2), 'OTHER_TEAM_AT_ORIGINAL_CLOCK'),
            (first._replace(clock=Decimal(200)), 'AFTER_ORIGINAL_CLOCK'),
            (first._replace(period=3), 'AFTER_ORIGINAL_CLOCK'),
        ):
            self.assertEqual(rejection_location(first, retry), expected)

    def test_unexplained_game_keeps_its_later_rejection_and_missing_box_is_explicit(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]['subs'] *= 3
        events[1][Decimal(280)] = {'subs': [(2, 25, 20), (2, 25, 20)], 'scoring': []}
        report = observe(events).report()
        unexplained = report['games_without_scoring_explanation']
        self.assertEqual(unexplained['counts'], {'games': 1, 'candidate_hypotheses': 1})
        self.assertEqual(unexplained['rejection_locations'], {'AFTER_ORIGINAL_CLOCK': 1})
        self.assertEqual(report['games_by_candidate_and_exposure_count']['box_within_60s'], [])

    def test_aggregate_signatures_are_reset_between_games(self):
        players, starters, events, boxes = fixture()
        events[1][Decimal(360)]['subs'] *= 3
        audit = observe(events, boxes)
        audit.observe(None, players, starters, events, (1,), boxes)
        report = audit.report()
        self.assertEqual(report['games_by_candidate_and_exposure_count']['scoring_consistent'],
                         [{'passing_candidates': 1, 'distinct_exposure_outcomes': 1, 'games': 2}])
        self.assertIsNone(audit._game_causes)

    def test_corrupted_evidence_accounting_is_rejected(self):
        audit = ResidualEvidenceAudit()
        audit.rejection_locations['AFTER_ORIGINAL_CLOCK'] = 1
        with self.assertRaisesRegex(ValueError, 'RESIDUAL_EVIDENCE_ACCOUNTING'):
            audit.report()


if __name__ == '__main__':
    unittest.main()
