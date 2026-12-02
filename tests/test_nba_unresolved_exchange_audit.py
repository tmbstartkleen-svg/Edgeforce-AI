import sys
import unittest
from copy import deepcopy
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from nba_substitution_direction import run_hypothesis
from nba_unresolved_exchange_audit import UnresolvedExchangeAudit, branch_conflict


def fixture():
    players = {p: team for team in (1, 2) for p in range(team * 10, team * 10 + 6)}
    starts = {team: set(range(team * 10, team * 10 + 5)) for team in (1, 2)}
    events = {1: {
        Decimal(700): {"subs": [], "scoring": [(1, 10), (2, 20)]},
        Decimal(360): {"subs": [(1, 15, 10)], "scoring": []},
        Decimal(300): {"subs": [], "scoring": [(1, 15)]},
    }}
    boxes = {
        player: ((Decimal(360 if player in {10, 15} else 0 if player == 25 else 720), "TEST"), player in starts[team])
        for player, team in players.items()
    }
    return players, starts, events, boxes


def report(players, starts, events, periods, boxes=None):
    study = UnresolvedExchangeAudit()
    study.observe(None, players, starts, events, periods, boxes)
    return study.report()


class UnresolvedExchangeTests(unittest.TestCase):
    def test_repeated_pair_study_preserves_the_strict_rejection_and_source_events(self):
        players, starts, events, boxes = fixture()
        events[1][Decimal(360)]["subs"].append((1, 15, 10))
        before = deepcopy(events)
        actual = report(players, starts, events, [1], boxes)
        self.assertEqual(events, before)
        outcome, reason = run_hypothesis(players, starts, events, [1], "ATHLETE_1_IN")
        self.assertIsNone(outcome)
        self.assertEqual(reason, "SIMULTANEOUS_EXCHANGES_AMBIGUOUS")
        self.assertEqual(actual["counts"]["unresolved_games"], 1)
        self.assertEqual(actual["collapse_repeats_study"]["counts"], {
            "attempted_games": 1, "scoring_consistent_games": 1,
            "scoring_consistent_box_comparable_games": 1, "scoring_and_box_within_60s_games": 1,
        })
        self.assertEqual(actual["first_exchange_failures"], [{
            "period": 1, "clock_window": "INTERIOR", "cause": "REPEATED_PAIR", "games": 1,
        }])

    def test_repeated_pair_study_does_not_change_the_other_team_at_the_same_clock(self):
        players, starts, events, _ = fixture()
        events[1][Decimal(360)]["subs"] += [(1, 15, 10), (2, 25, 20), (2, 25, 20)]
        actual = report(players, starts, events, [1])["collapse_repeats_study"]
        self.assertEqual(actual["counts"]["attempted_games"], 1)
        self.assertEqual(actual["counts"]["scoring_consistent_games"], 0)
        self.assertEqual(actual["rejections"], {"SIMULTANEOUS_EXCHANGES_AMBIGUOUS": 1})

    def test_branch_labels_distinguish_the_reused_role(self):
        for changes, label in (
            ([(15, 10), (16, 10)], "REUSED_OUTGOING"),
            ([(15, 10), (15, 11)], "REUSED_INCOMING"),
            ([(15, 10), (15, 11), (16, 10)], "REUSED_INCOMING_AND_OUTGOING"),
        ):
            self.assertEqual(branch_conflict(changes[::-1]), label)
        players, starts, events, _ = fixture()
        events[1][Decimal(360)]["subs"].append((1, 15, 11))
        actual = report(players, starts, events, [1])
        self.assertEqual(actual["branch_conflicts"], {"REUSED_INCOMING": 1})
        self.assertEqual(actual["collapse_repeats_study"]["counts"]["attempted_games"], 0)

    def test_membership_conflict_can_fit_an_independent_period_opening(self):
        players, starts, events, _ = fixture()
        events[2] = {Decimal(360): {"subs": [(1, 15, 10)], "scoring": []}}
        actual = report(players, starts, events, [1, 2])
        self.assertEqual(actual["membership_conflicts"], {"OUTGOING_OFF_COURT_AND_INCOMING_ACTIVE": 1})
        self.assertEqual(actual["opening_evidence_for_membership_conflicts"], {"UNIQUE_LINEUP": 1})
        self.assertEqual(actual["counts"]["unresolved_games"], 1)

    def test_prior_legal_loop_cannot_repair_a_membership_conflict_within_a_period(self):
        players, starts, events, _ = fixture()
        events[1][Decimal(330)] = {"subs": [(1, 10, 15), (1, 15, 10)], "scoring": []}
        events[1][Decimal(280)] = {"subs": [(1, 15, 10)], "scoring": []}
        actual = report(players, starts, events, [1])
        self.assertEqual(actual["counts"]["unresolved_after_legal_closed_loop_games"], 1)
        self.assertEqual(actual["opening_evidence_for_membership_conflicts"], {"NO_FEASIBLE_LINEUP": 1})
        self.assertEqual(actual["first_exchange_failures"][0]["cause"], "LINEUP_MEMBERSHIP_CONFLICT")

    def test_scorer_mismatch_is_a_distinct_non_exchange_failure(self):
        players, starts, events, _ = fixture()
        events[1][Decimal(300)]["scoring"] = [(1, 10)]
        actual = report(players, starts, events, [1])
        self.assertEqual(actual["counts"]["unresolved_games"], 1)
        self.assertEqual(actual["first_exchange_failures"], [])
        self.assertEqual(actual["non_exchange_failures"], {"SCORER_NOT_ACTIVE_OR_NO_CHECKS": 1})


if __name__ == "__main__":
    unittest.main()
