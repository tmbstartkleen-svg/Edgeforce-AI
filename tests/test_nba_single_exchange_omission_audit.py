import sys
import unittest
from copy import deepcopy
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from nba_single_exchange_omission_audit import SingleExchangeOmissionAudit, omit_one_exchange
from nba_substitution_direction import ExchangeFailure, run_hypothesis
from test_nba_unresolved_exchange_audit import fixture


def study(events, players=None, starters=None, boxes=None, periods=(1,)):
    original_players, original_starters, _, _ = fixture()
    audit = SingleExchangeOmissionAudit()
    audit.observe(None, players or original_players, starters or original_starters, events, periods, boxes)
    return audit.report()


def histogram(report, stage):
    return {row["passing_candidates"]: row["games"]
            for row in report["games_by_passing_candidate_count"][stage]}


class SingleOmissionTests(unittest.TestCase):
    def test_repeated_pair_is_one_hypothesis_and_source_is_unchanged(self):
        players, starters, events, boxes = fixture()
        events[1][Decimal(360)]["subs"] *= 2
        before = deepcopy(events)
        report = study(events, boxes=boxes)
        self.assertEqual(events, before)
        self.assertEqual(report["counts"]["candidate_hypotheses"], 1)
        for stage in ("legal_transition", "scoring_consistent", "box_within_60s"):
            self.assertEqual(histogram(report, stage), {1: 1})
        self.assertEqual(run_hypothesis(players, starters, events, [1], "ATHLETE_1_IN")[1],
                         "SIMULTANEOUS_EXCHANGES_AMBIGUOUS")

    def test_omits_only_one_occurrence_and_cannot_hide_a_second_failure(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]["subs"] *= 3
        report = study(events)
        self.assertEqual(report["counts"]["candidate_hypotheses"], 1)
        self.assertEqual(histogram(report, "legal_transition"), {0: 1})

    def test_branch_keeps_multiple_explanations_visible(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]["subs"].append((1, 15, 11))
        events[1][Decimal(300)]["scoring"] = [(1, 15)]
        report = study(events)
        self.assertEqual(report["counts"]["candidate_hypotheses"], 2)
        self.assertEqual(histogram(report, "legal_transition"), {2: 1})
        self.assertEqual(histogram(report, "scoring_consistent"), {2: 1})
        self.assertEqual(histogram(report, "box_within_60s"), {})
        self.assertEqual(report["counts"]["box_comparable_games"], 0)

    def test_scoring_and_box_checks_are_separate_from_transition_count(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(360)]["subs"].append((1, 15, 11))
        events[1][Decimal(300)]["scoring"] = [(1, 11)]
        report = study(events, boxes=boxes)
        self.assertEqual(histogram(report, "legal_transition"), {2: 1})
        self.assertEqual(histogram(report, "scoring_consistent"), {1: 1})
        self.assertEqual(histogram(report, "box_within_60s"), {1: 1})

    def test_box_mismatch_never_changes_scoring_count(self):
        _, _, events, boxes = fixture()
        events[1][Decimal(360)]["subs"] *= 2
        boxes[15] = ((Decimal(0), "TEST"), False)
        report = study(events, boxes=boxes)
        self.assertEqual(histogram(report, "scoring_consistent"), {1: 1})
        self.assertEqual(histogram(report, "box_within_60s"), {0: 1})

    def test_other_team_and_later_clocks_remain_in_replay(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]["subs"] += [(1, 15, 10), (2, 25, 20), (2, 25, 20)]
        before = deepcopy(events)
        failure = ExchangeFailure(1, Decimal(360), 1, "REPEATED_PAIR",
                                  frozenset(range(10, 15)), ((15, 10), (15, 10)))
        adjusted = omit_one_exchange(events, failure, (15, 10))
        self.assertEqual(adjusted[1][Decimal(360)]["subs"],
                         [(1, 15, 10), (2, 25, 20), (2, 25, 20)])
        self.assertEqual(events, before)
        self.assertEqual(histogram(study(events), "legal_transition"), {0: 1})

    def test_input_order_does_not_change_aggregate_report(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]["subs"].append((1, 15, 11))
        original = study(events)
        events[1][Decimal(360)]["subs"].reverse()
        self.assertEqual(study(events), original)

    def test_bounded_batch_is_excluded_without_partial_search(self):
        _, _, events, _ = fixture()
        events[1][Decimal(360)]["subs"] *= 9
        report = study(events)
        self.assertEqual(report["excluded_games"], {"BATCH_LIMIT": 1})
        self.assertEqual(report["counts"]["candidate_hypotheses"], 0)
        self.assertEqual(report["counts"]["attempted_games"], 0)

    def test_nonexchange_identity_and_scoring_failures_are_not_repaired(self):
        for invalid in ("identity", "scoring"):
            _, _, events, _ = fixture()
            if invalid == "identity":
                events[1][Decimal(360)]["subs"] = [(1, 25, 10)]
            else:
                events[1][Decimal(300)]["scoring"] = [(1, 10)]
            report = study(events)
            self.assertEqual(report["counts"]["attempted_games"], 0)
            self.assertEqual(sum(report["excluded_games"].values()), 1)

    def test_successful_baseline_needs_no_counterfactual(self):
        _, _, events, boxes = fixture()
        report = study(events, boxes=boxes)
        self.assertEqual(report["counts"]["baseline_scoring_consistent_games"], 1)
        self.assertEqual(report["counts"]["unresolved_games"], 0)
        self.assertFalse(report["source_corrections_authorized"])
        self.assertEqual(report["persisted_rows"], 0)

    def test_accounting_rejects_corrupted_histograms(self):
        audit = SingleExchangeOmissionAudit()
        audit.histograms["legal_transition"][1] = 1
        with self.assertRaisesRegex(ValueError, "SINGLE_OMISSION_ACCOUNTING"):
            audit.report()


if __name__ == "__main__":
    unittest.main()
