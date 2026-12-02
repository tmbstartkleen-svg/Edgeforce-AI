import copy
import datetime as dt
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import openfootball_warehouse as s

TODAY=dt.date(2026,12,2)
CUTOFF=TODAY-dt.timedelta(days=729)
def fixture():
    return {"name":"English Premier League 2026/27","matches":[
        {"round":"Matchday 1","date":"2026-08-21","team1":"Home FC","team2":"Away FC","score":{"ft":[2,1],"ht":[0,1]}},
        {"round":"Matchday 2","date":"2026-08-28","team1":"Away FC","team2":"Home FC","score":{"ft":[0,0]}},
        {"round":"Matchday 3","date":"2026-09-01","team1":"Home FC","team2":"Other FC","score":[2,0]},
        {"round":"Matchday 4","date":"2026-12-03","team1":"Other FC","team2":"Home FC","score":{"ft":[9,9]}},
        {"round":"Matchday 5","date":"2026-09-08","team1":"Away FC","team2":"Other FC","score":{"ft":[0,1],"ht":[1,0]}}]}
def items(data=None):
    rows,quality=s.normalize(data or fixture(),2026,"en.1",CUTOFF,TODAY)
    return [(m,h,s.source_url(2026,"en.1"),"a"*64) for m,h in rows],quality
class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
        self.reads=0;self.writes=0
    def capacity(self,**kwargs):return {"pilot_bytes":1000,"account_bytes":2000}
    def sql(self,batch,estimate=0):
        out=[]
        with self.db:
            for sql,params in batch:
                cur=self.db.execute(sql,params)
                rows=[dict(r) for r in cur.fetchall()] if cur.description else []
                self.reads+=len(rows);self.writes+=max(0,cur.rowcount)
                out.append({"results":rows})
        return out
class SourceTests(unittest.TestCase):
    def test_scope_missing_halves_and_score_reconciliation(self):
        rows,q=items()
        self.assertEqual(len(rows),2)
        self.assertEqual(rows[0][0]["second_half"],[2,0])
        self.assertEqual(rows[1][0]["full_time"],[0,0])
        self.assertIsNone(rows[1][0]["half_time"])
        self.assertIsNone(rows[1][0]["second_half"])
        self.assertEqual(q["quality"]["PAST_FIXTURE_WITHOUT_EXPLICIT_FINAL_SCORE"],1)
        self.assertEqual(q["quality"]["NOT_COMPLETED_DATE"],1)
        self.assertEqual(q["quality"]["INVALID_SCORE"],1)
        self.assertEqual(q["latest_scored_date"],"2026-08-28")
        self.assertGreater(q["source_age_days"],0)
    def test_duplicate_identity_and_wrong_league(self):
        raw=fixture();raw["matches"].append(copy.deepcopy(raw["matches"][0]))
        rows,q=items(raw)
        self.assertEqual(len(rows),1)
        self.assertEqual(q["quality"]["AMBIGUOUS_FIXTURE_IDENTITY"],2)
        raw["name"]="Unrecognized 2026/27"
        with self.assertRaisesRegex(ValueError,"SOURCE_LEAGUE"):items(raw)
    def test_exact_fixture_id_correction_and_retention(self):
        raw=fixture()
        old,_=items(raw)
        raw["matches"][0]["date"]="2026-08-22"
        raw["matches"][0]["score"]["ft"]=[3,1]
        new,_=items(raw)
        self.assertEqual(old[0][0]["game_id"],new[0][0]["game_id"])
        self.assertNotEqual(old[0][1],new[0][1])
        self.assertNotEqual(old[0][0]["game_id"],old[1][0]["game_id"])
        self.assertEqual(list(s.seasons(CUTOFF,TODAY)),[2024,2025,2026])
        self.assertEqual(list(s.seasons(TODAY-dt.timedelta(days=364),TODAY)),[2025,2026])
        raw["matches"][0]["score"]["ft"]=[True,1]
        self.assertEqual(len(items(raw)[0]),1)
    def test_no_redirect_and_unsupported_score(self):
        with self.assertRaisesRegex(ValueError,"SOURCE_REDIRECT"):s.NoRedirect().redirect_request()
        raw=fixture();raw["matches"][0]["score"]["et"]=[3,2]
        self.assertEqual(items(raw)[1]["quality"]["UNSUPPORTED_SCORE_KIND"],1)
    def test_revision_persistence_idempotence_and_corruption(self):
        db=LocalDB()
        try:
            old,_=items();report={}
            s.collect(db,old,report)
            self.assertEqual(report["newly_published"],2)
            self.assertEqual(report["matching_current_source"],2)
            again={};s.collect(db,old,again)
            self.assertEqual(again["newly_published"],0)
            raw=fixture();raw["matches"][0]["score"]["ft"]=[3,1]
            new,_=items(raw);receipt={};s.collect(db,new,receipt)
            self.assertEqual(receipt["correction_revisions"],1)
            self.assertEqual(db.db.execute("SELECT count(*) FROM openfootball_match_revisions").fetchone()[0],3)
            self.assertEqual(db.db.execute("SELECT count(*) FROM openfootball_active_matches").fetchone()[0],2)
            # A corrupt existing older revision must fail if requested again.
            db.db.execute("UPDATE openfootball_match_revisions SET match_json='{}' WHERE snapshot_hash=?",[old[0][1]])
            db.db.commit()
            with self.assertRaisesRegex(ValueError,"MATCH_READBACK_MISMATCH"):s.collect(db,old,{})
            self.assertEqual(db.db.execute("SELECT snapshot_hash FROM openfootball_active_matches WHERE game_id=?",[new[0][0]["game_id"]]).fetchone()[0],new[0][1])
        finally:db.db.close()
    def test_bounded_run_and_main_gate(self):
        db=LocalDB()
        try:
            with patch.object(s,"MAX_GAMES",1):
                r={};s.collect(db,items()[0],r)
            self.assertEqual(r["newly_published"],1)
            self.assertEqual(r["remaining_source_matches"],1)
        finally:db.db.close()
        with patch.dict(s.os.environ,{"OPENFOOTBALL_MODE":"collect","GITHUB_REF":"refs/pull/1/merge","WAREHOUSE_RETENTION_DAYS":"730"}),patch.object(s.Path,"write_text"),patch.object(s,"download") as fetch:
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY"):s.main()
            fetch.assert_not_called()
if __name__=="__main__":unittest.main()
