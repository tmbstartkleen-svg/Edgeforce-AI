import datetime as dt
import sys
import unittest
from decimal import Decimal
from itertools import permutations
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nba_timeline_preview as n
import nba_substitution_direction as s

D=dt.date(2026,12,1)
def fixture(reverse=False):
    rows=[];boxes=[];plays=[]
    for team in (1,2):
        for i in range(6):
            p=team*100+i
            minutes=6 if i==0 else 42 if i==5 else 48
            rows.append({"game_id":1,"player_id":p,"team_id":team,"game_date":D.isoformat()})
            boxes.append({"game_id":1,"athlete_id":p,"team_id":team,"game_date":D,"did_not_play":False,"starter":i<5,"minutes":minutes})
        incoming,outgoing=team*100+5,team*100
        p1,p2=(outgoing,incoming) if reverse else (incoming,outgoing)
        plays.append({"game_id":1,"game_date":D,"period_number":1,"clock_display_value":"6:00","type_text":"Substitution","id":team*100+1,"team_id":team,"athlete_id_1":p1,"athlete_id_2":p2,"scoring_play":False})
        plays.append({"game_id":1,"game_date":D,"period_number":1,"clock_display_value":"5:00","type_text":"Jump Shot","id":team*100+2,"team_id":team,"athlete_id_1":incoming,"scoring_play":True})
    for q in range(1,5):
        plays.append({"game_id":1,"game_date":D,"period_number":q,"clock_display_value":"0:00","type_text":"End Period","id":q,"scoring_play":False})
    return rows,boxes,plays

def probe(rows,boxes,plays):
    return s.probe(rows,boxes,plays,identifier=n.identifier,day=n.day,clock_seconds=n.clock_seconds)

class DirectionTests(unittest.TestCase):
    def test_both_conventions_tested_on_identical_games(self):
        for reverse in (False,True):
            a=probe(*fixture(reverse))
            d="ATHLETE_2_IN" if reverse else "ATHLETE_1_IN"
            other="ATHLETE_1_IN" if reverse else "ATHLETE_2_IN"
            self.assertEqual(a["common_eligible_games"],1)
            self.assertEqual(a["paired_scoring_consistency"]["first_quarter"],{"ONLY_"+d:1})
            self.assertEqual(a["paired_scoring_consistency"]["full_game_carry"],{"ONLY_"+d:1})
            c=a["hypotheses"]["full_game_carry"][d]["counts"]
            self.assertEqual(c["scoring_and_box_within_60s_games"],1)
            self.assertEqual(c["all_players_within_30s_games"],1)
            self.assertEqual(a["hypotheses"]["full_game_carry"][other]["rejections"],{"IMPOSSIBLE_LINEUP_TRANSITION":1})
            self.assertFalse(a["direction_certified"]);self.assertFalse(a["minutes_certified"])
    def test_scoring_membership_and_box_mismatch(self):
        rows,boxes,plays=fixture()
        plays[1]["athlete_id_1"]=100
        boxes[0]["minutes"]=1
        a=probe(rows,boxes,plays)["hypotheses"]["full_game_carry"]["ATHLETE_1_IN"]
        self.assertEqual(a["counts"]["scoring_mismatches"],1)
        self.assertEqual(a["counts"]["legal_transition_games"],1)
        self.assertNotIn("scoring_and_box_within_60s_games",a["counts"])
        self.assertNotIn("all_players_within_60s_games",a["counts"])
    def test_closed_chain_is_rejected_regardless_of_feed_order(self):
        rows,boxes,plays=fixture()
        plays.append({**plays[0],"id":900,"athlete_id_1":100,"athlete_id_2":105})
        a=probe(rows,boxes,plays)
        self.assertEqual(a["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["rejections"],{"SIMULTANEOUS_EXCHANGES_AMBIGUOUS":1})
        self.assertEqual(a,probe(rows,boxes,list(reversed(plays))))
    def test_open_chain_is_order_independent_and_conserves_exposure(self):
        players = {p: team for team in (1, 2) for p in range(team*100, team*100+8)}
        starters = {1: set(range(100, 105)), 2: set(range(200, 205))}
        # 100 -> 105 -> 106; 105 is only on court at the exchange itself.
        # The other team and the 101 -> 107 exchange can run independently.
        batch = [(1, 106, 105), (1, 105, 100), (1, 107, 101), (2, 205, 200)]
        for order in permutations(batch):
            events = {5: {Decimal("120.5"): {
                "subs": order, "scoring": [(1, 100), (1, 106), (2, 205)],
            }}}
            outcome, reason = s.run_hypothesis(players, starters, events, [5], "ATHLETE_1_IN")
            self.assertIsNone(reason)
            self.assertEqual(outcome["chain_batches"], 1)
            self.assertEqual(outcome["scoring_boundary_excluded"], 3)
            self.assertEqual(outcome["swaps"], 4)
            totals = outcome["totals"]
            self.assertEqual([totals[100], totals[105], totals[106]],
                             [Decimal("179.5"), Decimal(0), Decimal("120.5")])
            for team in starters:
                self.assertEqual(sum(totals[p] for p in players if players[p] == team), 1500)

    def test_open_chain_can_require_the_middle_player_to_leave_first(self):
        before = {1, 2, 3, 4, 5}
        # Player 2 is already on court and must leave before re-entering.
        self.assertEqual(s.reconcile_exchanges(before, [(2, 1), (6, 2)]),
                         ({2, 3, 4, 5, 6}, None))

    def test_rejects_repeated_edges_forks_joins_and_closed_components(self):
        before = {1, 2, 3, 4, 5}
        cases = (
            ([(6, 1), (6, 1)], "REPEATED_PAIR"),
            ([(6, 1), (7, 1)], "BRANCH_OR_JOIN"),
            ([(6, 1), (6, 2)], "BRANCH_OR_JOIN"),
            ([(6, 1), (7, 6), (1, 7), (8, 2)], "CLOSED_LOOP"),
            ([(7, 6), (8, 7)], "LINEUP_MEMBERSHIP_CONFLICT"),
        )
        for changes, cause in cases:
            for order in permutations(changes):
                self.assertEqual(s.reconcile_exchanges(before, order), (None, cause))

    def test_exchanges_have_an_explicit_batch_limit(self):
        before = {1, 2, 3, 4, 5}
        edges = [(p+1, p) for p in range(5, 5+s.MAX_TEAM_CLOCK_EXCHANGES)]
        self.assertEqual(s.reconcile_exchanges(before, edges),
                         ({1, 2, 3, 4, 5+s.MAX_TEAM_CLOCK_EXCHANGES}, None))
        self.assertEqual(s.reconcile_exchanges(before, edges + [(6, 1)]),
                         (None, "BATCH_LIMIT"))

    def test_rejects_scorer_available_only_in_a_transient_lineup(self):
        players = {p: team for team in (1, 2) for p in range(team*100, team*100+7)}
        starters = {1: set(range(100, 105)), 2: set(range(200, 205))}
        events = {1: {Decimal(360): {"subs": [(1, 105, 100), (1, 106, 105)], "scoring": [(1, 105)]}}}
        self.assertEqual(s.run_hypothesis(players, starters, events, [1], "ATHLETE_1_IN"),
                         (None, "SAME_CLOCK_SCORER_NOT_ON_EITHER_BOUNDARY"))
        events[1][Decimal(360)]["scoring"] = [(1, 104)]
        out, reason = s.run_hypothesis(players, starters, events, [1], "ATHLETE_1_IN")
        self.assertIsNone(reason)
        self.assertEqual(out["scoring_boundary_excluded"], 1)

    def test_rejects_incompatible_same_clock_scoring_and_identity_in_source_rows(self):
        rows, boxes, plays = fixture()
        rows.append({**rows[0], "player_id": 106})
        boxes.append({**boxes[0], "athlete_id": 106, "starter": False, "minutes": 42})
        plays[1].update(clock_display_value="6:00", athlete_id_1=100)
        plays[0]["clock_display_value"] = "7:00"
        plays.append({**plays[0], "id": 900, "clock_display_value": "6:00",
                      "athlete_id_1": 106, "athlete_id_2": 101})
        result = probe(rows, boxes, plays)
        self.assertEqual(result["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["rejections"],
                         {"SAME_CLOCK_SCORER_NOT_ON_EITHER_BOUNDARY": 1})
        plays[-1]["athlete_id_1"] = 205
        result = probe(rows, boxes, plays)
        self.assertEqual(result["common_eligible_games"], 0)
        self.assertEqual(result["excluded_game_reasons"], {"RELEVANT_PLAY_IDENTITY_OR_CLOCK": 1})

    def test_first_exchange_failure_uses_clock_order_and_aggregate_fields_only(self):
        rows, boxes, plays = fixture()
        # Quarter one is legal. At the start of quarter two, distinct event
        # IDs report the same exchange. A later impossible swap also exists.
        duplicate = {**plays[0], "period_number": 2, "clock_display_value": "12:00",
                     "athlete_id_1": 100, "athlete_id_2": 105}
        later = {**plays[0], "period_number": 2, "clock_display_value": "0:00", "id": 902}
        plays.extend([later, {**duplicate, "id": 900}, {**duplicate, "id": 901}])
        result = probe(rows, boxes, plays)
        self.assertEqual(result, probe(rows[::-1], boxes[::-1], plays[::-1]))
        self.assertEqual(result["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["first_exchange_failures"], [])
        full = result["hypotheses"]["full_game_carry"]["ATHLETE_1_IN"]
        self.assertEqual(full["rejections"], {"SIMULTANEOUS_EXCHANGES_AMBIGUOUS": 1})
        self.assertEqual(full["first_exchange_failures"], [{
            "period": 2, "clock_window": "PERIOD_START",
            "rejection": "SIMULTANEOUS_EXCHANGES_AMBIGUOUS",
            "cause": "REPEATED_PAIR", "games": 1,
        }])

    def test_closed_loop_study_preserves_strict_failure_and_matches_box_exposure(self):
        rows, boxes, plays = fixture()
        plays.extend([
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 900},
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 901,
             "athlete_id_1": 100, "athlete_id_2": 105},
        ])
        result = probe(rows, boxes, plays)
        self.assertEqual(result, probe(rows[::-1], boxes[::-1], plays[::-1]))
        strict = result["hypotheses"]["full_game_carry"]["ATHLETE_1_IN"]
        self.assertEqual(strict["first_exchange_failures"][0]["cause"], "CLOSED_LOOP")
        self.assertNotIn("legal_transition_games", strict["counts"])
        study = result["closed_loop_study"]
        self.assertTrue(study["research_only"])
        self.assertEqual(set(study["counts"].values()), {1})
        self.assertEqual(study["rejections"], {})
        self.assertEqual(probe(rows, boxes, plays[:-2])["closed_loop_study"]["counts"]["attempted_games"], 0)

    def test_closed_loop_study_rejects_unstartable_loop(self):
        rows, boxes, plays = fixture()
        plays.extend([
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 900,
             "athlete_id_1": 101, "athlete_id_2": 102},
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 901,
             "athlete_id_1": 102, "athlete_id_2": 101},
        ])
        study = probe(rows, boxes, plays)["closed_loop_study"]
        self.assertEqual(study["counts"]["attempted_games"], 1)
        self.assertEqual(study["counts"]["first_closed_loop_batch_legal_games"], 0)
        self.assertEqual(study["counts"]["scoring_consistent_games"], 0)
        self.assertEqual(study["rejections"], {"IMPOSSIBLE_LINEUP_TRANSITION": 1})

    def test_closed_loop_study_requires_scorer_membership_at_boundary(self):
        rows, boxes, plays = fixture()
        plays.extend([
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 900},
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 901,
             "athlete_id_1": 100, "athlete_id_2": 105},
            {**plays[1], "period_number": 4, "clock_display_value": "0:05", "id": 902,
             "athlete_id_1": 100},
        ])
        study = probe(rows, boxes, plays)["closed_loop_study"]
        self.assertEqual(study["counts"]["first_closed_loop_batch_legal_games"], 1)
        self.assertEqual(study["counts"]["scoring_consistent_games"], 0)
        self.assertEqual(study["rejections"], {"SAME_CLOCK_SCORER_NOT_ON_EITHER_BOUNDARY": 1})

    def test_closed_loop_study_still_rejects_later_conflicting_exchanges(self):
        rows, boxes, plays = fixture()
        plays.extend([
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 900},
            {**plays[0], "period_number": 4, "clock_display_value": "0:05", "id": 901,
             "athlete_id_1": 100, "athlete_id_2": 105},
            {**plays[0], "period_number": 4, "clock_display_value": "0:04", "id": 902},
        ])
        study = probe(rows, boxes, plays)["closed_loop_study"]
        self.assertEqual(study["counts"]["first_closed_loop_batch_legal_games"], 1)
        self.assertEqual(study["counts"]["legal_transition_games"], 0)
        self.assertEqual(study["rejections"], {"IMPOSSIBLE_LINEUP_TRANSITION": 1})

    def test_clock_windows_include_regulation_and_overtime_boundaries(self):
        for period, opening in ((1, 720), (5, 300)):
            cases = (
                (opening, "PERIOD_START"), (opening - 60, "OPENING_MINUTE"),
                (Decimal(opening - 60) - Decimal("0.1"), "INTERIOR"),
                (Decimal("60.1"), "INTERIOR"),
                (60, "CLOSING_MINUTE"), (0, "PERIOD_END"),
            )
            for clock, window in cases:
                self.assertEqual(s.clock_window(period, clock), window)

    def test_same_clock_scoring_is_unordered(self):
        rows,boxes,plays=fixture()
        plays[1]["clock_display_value"]="6:00"
        a=probe(rows,boxes,plays)["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["counts"]
        self.assertEqual(a["scoring_checked"],1);self.assertEqual(a["scoring_boundary_excluded"],1)
        self.assertEqual(a["scoring_consistent_games"],1)
    def test_missing_box_minutes_not_imputed(self):
        rows,boxes,plays=fixture();boxes[0]["minutes"]=None
        a=probe(rows,boxes,plays)
        self.assertEqual(a["full_game_box_comparable_games"],0)
        self.assertEqual(a["common_eligible_games"],1)
        self.assertNotIn("box_comparable_legal_games",a["hypotheses"]["full_game_carry"]["ATHLETE_1_IN"]["counts"])
    def test_conflicting_events_and_missing_period_end(self):
        rows,boxes,plays=fixture()
        a=probe(rows,boxes,plays+[{**plays[0],"clock_display_value":"4:00"}])
        self.assertEqual(a["common_eligible_games"],0)
        self.assertEqual(a["excluded_game_reasons"]["RELEVANT_PLAY_CONFLICT"],1)
        a=probe(rows,boxes,plays[:-1])
        self.assertEqual(a["common_eligible_games"],0)
        self.assertEqual(a["excluded_game_reasons"]["PERIOD_END_EVIDENCE_INCOMPLETE"],1)
    def test_quarter_opening_scorer_conflict_before_team_swap(self):
        rows, boxes, plays = fixture()
        plays.append({**plays[1], "id": 990, "period_number": 2,
                      "clock_display_value": "11:45", "athlete_id_1": 100})
        report = probe(rows, boxes, plays)
        full = report["hypotheses"]["full_game_carry"]["ATHLETE_1_IN"]
        self.assertEqual(full["first_scoring_failures"], [{
            "period": 2, "clock_window": "OPENING_MINUTE",
            "prior_team_swap": "NO_PRIOR_TEAM_SWAP",
            "cause": "SCORER_NOT_ACTIVE", "games": 1,
        }])
        self.assertEqual(report["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["first_scoring_failures"], [])
        self.assertEqual(report, probe(rows[::-1], boxes[::-1], plays[::-1]))
        self.assertFalse(report["minutes_certified"])
        self.assertFalse(report["model_authorized"])

    def test_first_scoring_conflict_after_swap_counted_once(self):
        rows, boxes, plays = fixture()
        plays[1]["athlete_id_1"] = 100
        plays.append({**plays[1], "id": 991, "clock_display_value": "4:00"})
        report = probe(rows, boxes, plays)
        first = report["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]
        self.assertEqual(first["counts"]["scoring_mismatches"], 2)
        self.assertEqual(first["first_scoring_failures"], [{
            "period": 1, "clock_window": "INTERIOR",
            "prior_team_swap": "AFTER_PRIOR_TEAM_SWAP",
            "cause": "SCORER_NOT_ACTIVE", "games": 1,
        }])

if __name__=="__main__":unittest.main()
