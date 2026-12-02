import datetime as dt
import sqlite3
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import source_health as h

NOW=dt.datetime(2026,12,2,20,tzinfo=dt.timezone.utc)
def run(id,conclusion="success",event="schedule",status="completed"):
    return {"id":id,"event":event,"head_branch":"main","status":status,"conclusion":conclusion,"created_at":f"2026-12-02T{10+id:02}:00:00Z"}
def job(conclusion="success",status="completed"):
    return {"name":"collect","status":status,"conclusion":conclusion,"completed_at":"2026-12-02T12:00:00Z" if status=="completed" else None}
def fetcher(runs,jobs):
    def fetch(path):
        if "/workflows/" in path:return {"workflow_runs":runs}
        id=int(path.split("/")[3])
        rows=jobs[id];return {"jobs":rows,"total_count":len(rows)}
    return fetch
class DB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
    def capacity(self):return {}
    def sql(self,batch,estimate=0):
        with self.db:
            out=[]
            for s,p in batch:
                c=self.db.execute(s,p);out.append({"results":[dict(r) for r in c.fetchall()] if c.description else []})
        return out
class Tests(unittest.TestCase):
    def test_failed_collection_not_masked_by_older_success(self):
        r=h.workflow_health(("x","collect"),fetcher([run(1),run(2,"failure")],{1:[job()],2:[job("failure")]}),NOW)
        self.assertEqual(r["status"],"COLLECTION_FAILED")
        self.assertEqual(r["latest"]["run_id"],2)
        self.assertEqual(r["last_success"]["run_id"],1)
        self.assertEqual(r["last_success_age_hours"],8)
    def test_manual_preview_skipped_and_validation_only_not_success(self):
        r=h.workflow_health(("x","collect"),fetcher([run(3,event="workflow_dispatch"),run(2,"failure"),run(1)],{3:[job("skipped")],2:[],1:[job()]}),NOW)
        self.assertEqual(r["status"],"COLLECTION_NOT_COMPLETED")
        self.assertEqual(r["manual_skips_excluded"],1)
        self.assertEqual(r["last_success"]["run_id"],1)
    def test_pending_and_missing(self):
        r=h.workflow_health(("x","collect"),fetcher([run(1,None,status="in_progress")],{1:[]}),NOW)
        self.assertEqual(r["status"],"COLLECTION_PENDING")
        self.assertIsNone(r["last_success"])
        self.assertEqual(h.workflow_health(("x","collect"),fetcher([],{}),NOW)["status"],"NO_COLLECTION_ATTEMPT")
    def test_metadata_separate_from_collection_age_and_exact_receipt(self):
        db=DB()
        db.db.execute("CREATE TABLE nflverse_games(game_date TEXT,player_count INTEGER,collected_at TEXT,verification TEXT)")
        db.db.execute("INSERT INTO nflverse_games VALUES('2025-10-01',50,'2026-12-02T12:00:00Z','VERIFIED')")
        db.db.execute("INSERT INTO nflverse_games VALUES('2026-12-01',50,'2026-12-02T12:00:00Z','PENDING')")
        lanes=h.warehouse_health(db,NOW)
        self.assertEqual(lanes["nfl_full"]["games"],1)
        self.assertEqual(lanes["nfl_full"]["declared_rows"],50)
        self.assertGreater(lanes["nfl_full"]["game_age_days"],365)
        self.assertEqual(lanes["cricket"]["status"],"MISSING_TABLES")
        self.assertIsNone(lanes["cricket"]["games"])
        r=h.audit(db,lambda _:{"workflow_runs":[]},NOW,"123","a"*40)
        self.assertEqual(r["result"],"OBSERVED_WITH_GAPS")
        d=h.publish(db,r);self.assertEqual(h.publish(db,r),d)
        self.assertEqual(db.db.execute("SELECT count(*) FROM source_health_receipts").fetchone()[0],1)
        db.db.execute("UPDATE source_health_receipts SET payload='{}'");db.db.commit()
        with self.assertRaisesRegex(ValueError,"RECEIPT_READBACK"):h.publish(db,r)
        db.db.close()
    def test_legacy_manual_preview_cannot_certify_collection(self):
        r=h.workflow_health(("nflverse-warehouse.yml","collect"),fetcher([run(2,event="workflow_dispatch"),run(1)],{2:[job()],1:[job()]}),NOW)
        self.assertEqual(r["status"],"MANUAL_MODE_UNVERIFIED")
        self.assertEqual(r["latest"]["run_id"],2)
        self.assertEqual(r["last_success"]["run_id"],1)
    def test_catchup_requires_exact_successful_step_and_release(self):
        r=run(1,event="push");j=job();j["steps"]=[{"name":"Bounded timeline catch-up after warehouse workflow release","status":"completed","conclusion":"success"}]
        evidence=h.timeline_catchup(fetcher([r],{1:[j]}),NOW)
        self.assertEqual(evidence["evidence_kind"],"NFL_RELEASE_TIMELINE_CATCHUP")
        j["steps"][0]["conclusion"]="skipped"
        self.assertIsNone(h.timeline_catchup(fetcher([r],{1:[j]}),NOW))
        j["steps"][0]["conclusion"]="success"
        r["event"]="workflow_dispatch"
        self.assertIsNone(h.timeline_catchup(fetcher([r],{1:[j]}),NOW))
if __name__=="__main__":unittest.main()

