import datetime as dt
import sys
import unittest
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
    def test_simultaneous_chain_is_rejected_not_ordered_by_id(self):
        rows,boxes,plays=fixture()
        plays.append({**plays[0],"id":900,"athlete_id_1":100,"athlete_id_2":105})
        a=probe(rows,boxes,plays)
        self.assertEqual(a["hypotheses"]["first_quarter"]["ATHLETE_1_IN"]["rejections"],{"SIMULTANEOUS_EXCHANGES_AMBIGUOUS":1})
        self.assertEqual(a,probe(rows,boxes,list(reversed(plays))))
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
if __name__=="__main__":unittest.main()
