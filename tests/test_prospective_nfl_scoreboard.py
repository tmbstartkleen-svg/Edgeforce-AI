import datetime as dt
import json
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import prospective_nfl_scoreboard as s
NOW=dt.datetime(2026,12,2,13,tzinfo=dt.timezone.utc)
def game(ref="401873081",gid="2026_12_CHI_DET",**changes):
    return {"game_id":gid,"espn_reference":ref,"game_date":"2026-11-26","kickoff":"2026-11-26T18:00:00Z","home_team":"DET","away_team":"CHI","score":[35,39],**changes}
def record(g,**changes):
    key=s.event_key(g["espn_reference"])
    return {"event_id":key,"source_event_id":g["espn_reference"],"source_id":"espn-scoreboard-nfl","league":"nfl","event_league":"nfl","provider_event_id":key,"game_date":g["game_date"],"start_time":"2026-11-26T18:00:00.000Z","observed_at":"2026-11-26T22:01:00.000Z","completed":1,"status":"STATUS_FINAL","home_name":"Detroit Lions","away_name":"Chicago Bears","home_score":35,"away_score":39,**changes}
class DB:
    def __init__(self,rows):self.rows=rows;self.calls=0
    def sql(self,batch):
        self.calls+=1
        sql,params=batch[0]
        assert sql==s.QUERY
        keys=json.loads(params[0])
        assert len(keys)<=50
        return [{"results":[r for r in self.rows if r["event_id"] in keys]}]
class AuditTests(unittest.TestCase):
    def test_exact_reference_team_time_and_score_agreement(self):
        g=game();r,m=s.audit(DB([record(g)]),[g],[g],NOW)
        self.assertEqual(r["status"],"RECONCILED_ALL");self.assertEqual(r["matched"],1)
        self.assertEqual(r["counts"],{"AGREED":1});self.assertEqual(m,{g["game_id"]})
        self.assertFalse(r["independent_result_certification"])
    def test_wrong_scores_teams_source_start_and_late_observations_excluded(self):
        g=game()
        for patch,reason in [
          ({"away_score":38},"SCORE_DISAGREEMENT"),({"home_name":"Chicago Bears"},"IDENTITY_DISAGREEMENT"),
          ({"start_time":"2026-11-26T18:05:00Z"},"IDENTITY_DISAGREEMENT"),
          ({"source_id":"other"},"IDENTITY_DISAGREEMENT"),({"status":"STATUS_IN_PROGRESS"},"SCOREBOARD_NOT_FINAL"),
          ({"observed_at":"2026-11-26T17:00:00Z"},"INVALID_RESULT_TIMESTAMP"),
          ({"observed_at":"2026-12-03T00:00:00Z"},"INVALID_RESULT_TIMESTAMP"),
          ({"home_score":None},"INVALID_SCOREBOARD_SCORE")]:
            r,m=s.audit(DB([record(g,**patch)]),[g],[g],NOW)
            self.assertEqual(r["counts"],{reason:1});self.assertEqual(m,set())
    def test_unmatched_and_duplicate_reference_and_empty_cohort(self):
        g=game();db=DB([])
        self.assertEqual(s.audit(db,[g],[g],NOW)[0]["counts"],{"SCOREBOARD_NOT_FOUND":1})
        other=game(gid="other")
        self.assertEqual(s.audit(db,[g],[g,other],NOW)[0]["counts"],{"AMBIGUOUS_REFERENCE":1})
        no_ref=game(ref=None)
        self.assertEqual(s.audit(db,[no_ref],[no_ref],NOW)[0]["counts"],{"MISSING_REFERENCE":1})
        self.assertEqual(s.audit(db,[],[g],NOW)[0]["status"],"NO_EVALUATED_OUTCOMES")
        self.assertEqual(db.calls,1)
    def test_database_failure_never_claims_reconciliation(self):
        g=game()
        class Broken:
            def sql(self,batch):raise RuntimeError("private database error")
        r,m=s.audit(Broken(),[g],[g],NOW)
        self.assertEqual(r["status"],"AUDIT_UNAVAILABLE");self.assertEqual(r["matched"],0)
        self.assertEqual(m,set());self.assertNotIn("private",str(r))
if __name__=="__main__":unittest.main()
