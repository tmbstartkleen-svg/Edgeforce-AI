import datetime as dt
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nba_timeline_preview as n
D=dt.date(2026,11,30)
G={"game_id":11,"game_date":D,"status_type_completed":True,"status_type_name":"STATUS_FINAL","home_id":1,"away_id":2,"home_score":3,"away_score":1}
def box(pid,team,pts,three,ft):
    return {"game_id":11,"game_date":D,"athlete_id":pid,"team_id":team,"did_not_play":False,"points":pts,"three_point_field_goals_made":three,"free_throws_made":ft}
def play(id,pid,team,points,q=1,clock="6:12"):
    return {"game_id":11,"game_date":D,"id":id,"athlete_id_1":pid,"team_id":team,"scoring_play":True,"score_value":points,"period_number":q,"clock_display_value":clock}
B=[box(100,1,3,1,0),box(200,2,1,0,1),box(201,2,0,0,0)]
P=[play(9007199254740993,100,1,3),play(9007199254740994,200,2,1,5,"0:01")]
class TestNBA(unittest.TestCase):
    def derive(self,plays=P,boxes=B,games=[G]):
        return n.reconcile(games,boxes,plays,D,D)
    def test_clock_boundaries(self):
        self.assertEqual([n.slot(*x) for x in [(1,"12:00"),(1,"9:00"),(1,"6:00"),(1,"3:00"),(1,"0:00"),(2,"12:00"),(4,"0:00"),(5,"5:00"),(5,"0.2")]],[0,1,2,3,3,4,15,16,16])
        self.assertIsNone(n.slot(1,"12:01"))
        self.assertIsNone(n.slot(5,"5:01"))
    def test_exact_reconciliation(self):
        rows,q=self.derive()
        self.assertEqual(q["verified_games"],1)
        self.assertEqual(q["timeline_rows"],3)
        self.assertEqual(rows[0]["metrics"]["points"]["bins"][1],3)
        self.assertEqual(rows[1]["metrics"]["free_throws_made"]["bins"][16],1)
        self.assertEqual(sum(rows[2]["metrics"]["points"]["bins"]),0)
    def test_duplicate_and_wrong_team(self):
        self.assertEqual(self.derive(P+[P[0]])[1]["verified_games"],1)
        self.assertEqual(self.derive(P+[{**P[0],"score_value":2}])[1]["verified_games"],0)
        self.assertEqual(self.derive([{**P[0],"team_id":2},P[1]])[1]["verified_games"],0)
    def test_no_partial_game_or_imputation(self):
        self.assertEqual(self.derive([P[0]])[1]["verified_games"],0)
        self.assertEqual(self.derive(boxes=[{**B[0],"three_point_field_goals_made":0},*B[1:]])[1]["verified_games"],0)
        self.assertEqual(self.derive(games=[{**G,"status_type_completed":False}])[1]["eligible_games"],0)
        self.assertEqual(self.derive(boxes=[{**B[0],"points":None},*B[1:]])[1]["verified_games"],0)
    def test_rejection_diagnostics_are_complete(self):
        _,q=self.derive(plays=[{**P[0],"team_id":2,"clock_display_value":"13:00"},P[1]])
        self.assertEqual(q["verified_games"],0)
        self.assertEqual(q["quarantined_games"],1)
        self.assertEqual(q["rejection_reasons"]["PLAY_TEAM_MISMATCH"],1)
        self.assertEqual(q["rejection_reasons"]["PLAY_CLOCK_INVALID"],1)
        self.assertEqual(sum(q["reason_combinations"].values()),1)
        self.assertEqual(q["row_diagnostics"]["PLAY_CLOCK_INVALID_ROWS"],1)
    def test_missing_box_and_date_offsets_reported(self):
        _,q=self.derive(boxes=[])
        self.assertEqual(q["rejection_reasons"]["NO_BOX_PLAYERS"],1)
        self.assertEqual(q["rejection_reasons"]["BOX_TEAM_COVERAGE_INCOMPLETE"],1)
        _,q=self.derive(plays=[{**P[0],"game_date":D+dt.timedelta(days=1)},P[1]])
        self.assertEqual(q["rejection_reasons"]["PLAY_DATE_MISMATCH"],1)
        self.assertEqual(q["row_diagnostics"]["PLAY_DATE_OFFSET_1"],1)
    def test_success_has_no_rejection_reasons(self):
        _,q=self.derive()
        self.assertEqual(q["rejection_reasons"],{})
        self.assertEqual(q["reason_combinations"],{})
    def test_fractional_and_unpadded_clocks(self):
        for value in ("0:9.8","0:09.8","9.8",":9.8"," 9.8 ",".8","0:0.8","0:00.8"):
            self.assertEqual(n.slot(1,value),3,value)
            self.assertEqual(n.slot(5,value),16,value)
        self.assertEqual(n.slot(2,"9:0"),5)
        self.assertEqual(n.slot(2,"8:59.999"),5)
        self.assertEqual(n.slot(2,"9:00.001"),4)
        for value in ("13:00","12:00.001","0:60","1:90","-1",".","0:1:00","NaN","inf","1e1",None,9.8):
            self.assertIsNone(n.slot(1,value),value)
        self.assertIsNone(n.slot(5,"5:00.001"))
    def test_recovery_retains_totals(self):
        _,q=self.derive(plays=[{**P[0],"clock_display_value":"0:9.8"},P[1]])
        self.assertEqual(q["verified_games"],1)
        self.assertEqual(q["legacy_clock_recovery"],{"MINUTE_SECOND":1})
        _,q=self.derive(plays=[{**P[0],"clock_display_value":"0:60"},P[1]])
        self.assertEqual(q["verified_games"],0)
        self.assertEqual(q["rejection_reasons"]["PLAY_CLOCK_INVALID"],1)
        self.assertEqual(q["unparsed_clock_samples"],{"0:60 | period=1":1})
    def test_legacy_accepted_clock_bins_are_stable(self):
        for period in range(1,8):
            end=720 if period<=4 else 300
            for seconds in range(end+1):
                value=f"{seconds//60}:{seconds%60:02d}"
                self.assertEqual(n.slot(period,value),n.legacy_slot(period,value))
    def test_large_integer_ids(self):
        self.assertEqual(n.identifier(9007199254740993),9007199254740993)
        self.assertIsNone(n.identifier(float(9007199254740993)))
    def test_payload_sizing_windows_and_no_storage_claim(self):
        rows,_=self.derive()
        old=[{**r,"game_id":12,"game_date":(D-dt.timedelta(days=400)).isoformat()} for r in rows]
        report=n.payload_sizing(rows+old,D)
        self.assertEqual(report["windows"][365]["games"],1)
        self.assertEqual(report["windows"][730]["games"],2)
        self.assertEqual(report["windows"][365]["player_rows"],3)
        self.assertEqual(report["windows"][730]["metrics_json_bytes"],2*report["windows"][365]["metrics_json_bytes"])
        self.assertFalse(report["allocated_bytes_known"])
        self.assertFalse(report["production_rights_certified"])
        self.assertFalse(report["complete_history_certified"])
        with self.assertRaisesRegex(ValueError,"PAYLOAD_IDENTITY_OR_DATE"):
            n.payload_sizing(rows+rows,D)

if __name__=="__main__":
    unittest.main()
