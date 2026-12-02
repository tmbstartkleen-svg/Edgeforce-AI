import sys
import unittest
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import nba_period_opening_audit as audit


class PeriodOpeningTests(unittest.TestCase):
    def test_open_batch_is_order_independent_and_unique(self):
        roster = set(range(1, 8))
        changes = [(6, 1), (7, 2)]
        expected = ({1, 2, 3, 4, 5}, "UNIQUE_LINEUP")
        self.assertEqual(audit.infer_opening(roster, [changes]), expected)
        self.assertEqual(audit.infer_opening(roster, [changes[::-1]]), expected)

    def test_ambiguous_missing_and_inconsistent_evidence_are_distinct(self):
        roster = set(range(1, 9))
        self.assertEqual(audit.infer_opening(roster, []), (None, "NO_SUBSTITUTION_EVIDENCE"))
        self.assertEqual(audit.infer_opening(roster, [[(6, 1)]]), (None, "MULTIPLE_FEASIBLE_LINEUPS"))
        self.assertEqual(
            audit.infer_opening(roster, [[(6, 1)], [(6, 2)]]), (None, "NO_FEASIBLE_LINEUP")
        )
        self.assertEqual(audit.infer_opening(roster, [[(6, 1), (6, 1)]]), (None, "REPEATED_PAIR"))
        self.assertEqual(audit.infer_opening(roster, [[(6, 1), (6, 2)]]), (None, "BRANCH_OR_JOIN"))

    def test_closed_loop_can_eliminate_an_opening_that_cannot_execute_it(self):
        roster = set(range(1, 8))
        batches = []
        for player in range(1, 5):
            batches.extend([[(7, player)], [(player, 7)]])
        self.assertEqual(audit.infer_opening(roster, batches), (None, "MULTIPLE_FEASIBLE_LINEUPS"))
        batches.append([(7, 5), (5, 7)])
        self.assertEqual(audit.infer_opening(roster, batches), ({1, 2, 3, 4, 5}, "UNIQUE_LINEUP"))
        with patch.object(audit, "MAX_OPENINGS", 1):
            # The first candidate works, but uniqueness has not been proved.
            self.assertEqual(audit.infer_opening(roster, batches), (None, "SEARCH_LIMIT"))

    def test_period_carry_and_held_out_checks_on_a_complete_game(self):
        players = {player: team for team in (1, 2) for player in range(team * 10, team * 10 + 6)}
        starts = {team: set(range(team * 10, team * 10 + 5)) for team in (1, 2)}
        events = {1: {Decimal(700): {"subs": [], "scoring": [(1, 10), (2, 20)]}}}
        boxes = {
            player: ((Decimal(2520 if player % 10 == 0 else 360 if player % 10 == 5 else 2880),
                      "TEST"), player in starts[team])
            for player, team in players.items()
        }
        for q in range(2, 5):
            events[q] = {
                Decimal(400): {"subs": [], "scoring": [(1, 10), (2, 20)]},
                Decimal(360): {"subs": [(1, 15, 10), (2, 25, 20)], "scoring": []},
                Decimal(240): {"subs": [(1, 10, 15), (2, 20, 25)], "scoring": []},
            }
        study = audit.PeriodOpeningAudit()
        study.observe(audit.FORWARD_START - timedelta(days=1), players, starts, events, range(1, 5), boxes)

        # These holdout values must have no effect on the inferred lineups.
        events[2][Decimal(400)]["scoring"] = [(1, 15), (2, 20)]
        bad_boxes = dict(boxes)
        bad_boxes[10] = ((Decimal(1), "TEST"), True)
        study.observe(audit.FORWARD_START, players, starts, events, range(1, 5), bad_boxes)
        report = study.report()["cohorts"]
        historical, forward = report["historical"], report["forward"]
        self.assertEqual(historical["carry_evidence"], {"CARRY_CONFIRMED": 6})
        self.assertEqual(historical["opening_evidence"], forward["opening_evidence"])
        self.assertEqual(historical["carry_evidence"], forward["carry_evidence"])
        self.assertEqual(historical["counts"]["full_games_box_within_60s"], 1)
        self.assertEqual(forward["counts"]["periods_scoring_consistent"], 2)
        self.assertEqual(forward["counts"]["full_games_scoring_consistent"], 0)
        self.assertEqual(forward["scoring_rejections"], {"SCORER_NOT_ACTIVE_OR_NO_CHECKS": 1})

    def test_substitutions_can_contradict_carry_even_when_opening_is_ambiguous(self):
        players = {player: team for team in (1, 2) for player in range(team * 10, team * 10 + 7)}
        starts = {team: set(range(team * 10, team * 10 + 5)) for team in (1, 2)}
        events = {2: {Decimal(700): {"subs": [(1, 10, 15), (2, 25, 20)], "scoring": []}}}
        study = audit.PeriodOpeningAudit()
        study.observe(audit.FORWARD_START, players, starts, events, [1, 2], None)
        report = study.report()["cohorts"]["forward"]
        self.assertEqual(report["opening_evidence"], {"MULTIPLE_FEASIBLE_LINEUPS": 2})
        self.assertEqual(report["carry_evidence"], {
            "CARRY_CONTRADICTED": 1, "CARRY_COMPATIBLE_BUT_UNCERTAIN": 1,
        })


if __name__ == "__main__":
    unittest.main()
