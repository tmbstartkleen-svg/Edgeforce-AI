import datetime as dt
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nba_timeline_preview as n
import nba_exposure_source_audit as e

D=dt.date(2026,11,30)
def fixture(overtime=False):
    rows=[];boxes=[];plays=[]
    for team in (1,2):
        for i in range(5):
            p=team*100+i
            rows.append({"game_id":11,"player_id":p,"team_id":team,"game_date":D.isoformat()})
            boxes.append({"game_id":11,"athlete_id":p,"team_id":team,"game_date":D,"did_not_play":False,"starter":True,"minutes":53 if overtime else 48})
    for period in range(1,6 if overtime else 5):
        plays.append({"game_id":11,"game_date":D,"period_number":period,"clock_display_value":"0:00","id":period,"type_text":"End Period"})
    return rows,boxes,plays
def audit(rows,boxes,plays):
    return e.audit(rows,boxes,plays,identifier=n.identifier,day=n.day,clock_seconds=n.clock_seconds)
class ExposureTests(unittest.TestCase):
    def test_minute_formats_and_invalid_values(self):
        for v,secs,kind in [(33,1980,"WHOLE_MINUTES"),(33.5,2010,"DECIMAL_MINUTES"),("33:30",2010,"CLOCK_MINUTE_SECOND"),("0:00",0,"CLOCK_MINUTE_SECOND")]:
            self.assertEqual(e.minutes_seconds(v),(secs,kind))
        for v in (None,True,-1,129,float("inf"),float("nan"),"33:60","PT33M","1e2",""):
            self.assertIsNone(e.minutes_seconds(v)[0],v)
    def test_exact_regulation_and_overtime_team_minutes(self):
        for overtime in (False,True):
            a=audit(*fixture(overtime))
            self.assertEqual(a["minute_complete_games"],1)
            self.assertEqual(a["starter_five_per_side_games"],1)
            self.assertEqual(a["max_team_seconds_deviation_bands"],{"EXACT_WITHIN_0_01_SECONDS":1})
            self.assertEqual(a["max_observed_team_seconds_deviation"],0)
            self.assertFalse(a["minutes_independently_certified"])
            self.assertFalse(a["lineups_reconstructed"])
    def test_tolerance_is_descriptive_and_missing_minutes_not_zero(self):
        rows,boxes,plays=fixture()
        boxes[0]["minutes"]=47
        a=audit(rows,boxes,plays)
        self.assertEqual(a["max_team_seconds_deviation_bands"],{"WITHIN_60_SECONDS":1})
        boxes[0]["minutes"]=None
        a=audit(rows,boxes,plays)
        self.assertEqual(a["minute_complete_games"],0)
        self.assertEqual(a["starter_five_per_side_games"],1)
        self.assertEqual(a["minute_rows_with_valid_observed_duration"],9)
        self.assertEqual(a["max_team_seconds_deviation_bands"],{})
    def test_incomplete_periods_and_conflicting_starter_records(self):
        rows,boxes,plays=fixture()
        a=audit(rows,boxes,plays[1:])
        self.assertEqual(a["minute_complete_games"],0)
        self.assertEqual(a["duration_status"],{"DURATION_EVIDENCE_INCOMPLETE":1})
        a=audit(rows,boxes+[{**boxes[0],"starter":False}],plays)
        self.assertEqual(a["starter_five_per_side_games"],0)
        self.assertEqual(a["minute_complete_games"],0)
    def test_substitutions_require_two_distinct_same_team_players(self):
        rows,boxes,plays=fixture()
        sub={"game_id":11,"game_date":D,"period_number":1,"clock_display_value":"6:00","id":100,"type_text":"Substitution","team_id":1,"athlete_id_1":100,"athlete_id_2":101}
        a=audit(rows,boxes,plays+[sub,sub,{**sub,"id":101,"athlete_id_2":200}])
        s=a["substitution_field_audit"]
        self.assertEqual(s["candidate_rows"],3)
        self.assertEqual(s["two_player_same_team_clock_candidates"],1)
        self.assertEqual(s["incomplete_identity_or_clock_candidates"],1)
        self.assertEqual(s["duplicate_rows"],1)
        self.assertFalse(s["direction_certified"])
    def test_absent_optional_fields_preserve_scoring_cohort(self):
        rows,boxes,plays=fixture()
        boxes=[{k:v for k,v in x.items() if k not in ("minutes","starter")} for x in boxes]
        a=audit(rows,boxes,plays)
        self.assertEqual(a["games"],1)
        self.assertEqual(a["player_rows"],10)
        self.assertEqual(a["minute_complete_games"],0)
        self.assertEqual(a["starter_five_per_side_games"],0)
        self.assertFalse(a["model_authorized"])
if __name__=="__main__":unittest.main()
