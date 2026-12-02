import copy
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import cricsheet_warehouse as w
import cricsheet_t20_preview as c
from test_cricsheet_t20_preview import fixture,norm,archive,TODAY,CUTOFF

def item(match=None):
    g,ps,h=w.normalize(match or norm(fixture()))
    return g,ps,h,{"archive_sha":"a"*64,"member_sha":"b"*64,"source_url":c.SOURCES[g["league"]][1],"notice_hashes":[{"name":"LICENSE.txt","sha256":"c"*64}]}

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
    def close(self):self.db.close()

class WarehouseTests(unittest.TestCase):
    def test_role_reconciliation_and_snapshot_hash(self):
        match=norm(fixture());g,ps,h,e=item(match)
        self.assertEqual(len(ps),8)
        self.assertEqual(len(h),64)
        self.assertEqual(w.normalize({**match,"players":list(reversed(match["players"]))})[2],h)
        p=next(p for p in ps if p["name"]=="A0")
        self.assertEqual(p["roles"]["batting"]["totals"]["batter_runs"],1)
        self.assertNotIn("bowling",p["roles"])
        self.assertEqual(p["row_hash"],w.w.digest({k:v for k,v in p.items() if k!="row_hash"}))
        broken=copy.deepcopy(match)
        broken["players"][0]["roles"]["batting"]["phases"]["overs_1_6"]["batter_runs"]+=1
        with self.assertRaisesRegex(ValueError,"PHASE_RECONCILIATION"):w.normalize(broken)
        broken=copy.deepcopy(match);broken["winner"]="A"
        with self.assertRaisesRegex(ValueError,"RESULT_LINEAGE"):w.normalize(broken)
    def test_source_callback_same_accepted_cohort(self):
        raw=archive(fixture());found=[]
        a=c.preview(raw,"IPL",CUTOFF,TODAY)
        b=c.preview(raw,"IPL",CUTOFF,TODAY,lambda m,h:found.append((m,h)))
        self.assertEqual(a,b);self.assertEqual(len(found),1)
        self.assertEqual(found[0][0],norm(fixture()))
        self.assertEqual(len(found[0][1]),64)
    def test_exact_roundtrip_idempotence_and_correction(self):
        db=LocalDB()
        try:
            original=item();r={};w.collect(db,[original],r)
            self.assertEqual(r["newly_verified_games"],1)
            self.assertEqual(r["newly_verified_player_rows"],8)
            self.assertEqual(r["matching_source_games"],1)
            again={};w.collect(db,[original],again)
            self.assertEqual(again["newly_verified_games"],0)
            revised=norm(fixture());revised["source_revision"]=2
            newer=item(revised);result={};w.collect(db,[newer],result)
            self.assertEqual(result["correction_revisions"],1)
            self.assertEqual(db.db.execute("SELECT count(*) FROM cricsheet_match_revisions").fetchone()[0],2)
            self.assertEqual(db.db.execute("SELECT count(*) FROM cricsheet_player_revisions").fetchone()[0],16)
            old={};w.collect(db,[original],old)
            self.assertEqual(old["older_source_revisions_ignored"],1)
            self.assertEqual(old["remaining_source_games"],1)
            self.assertEqual(db.db.execute("SELECT snapshot_hash FROM cricsheet_active_matches").fetchone()[0],newer[2])
            conflict=copy.deepcopy(revised);conflict["players"][0]["name"]="Renamed"
            with self.assertRaisesRegex(ValueError,"CONFLICTING_EQUAL_SOURCE_REVISION"):w.collect(db,[item(conflict)],{})
        finally:db.close()
    def test_partial_pending_corruption_prevents_publication(self):
        db=LocalDB()
        try:
            g,ps,h,e=item()
            db.sql([(sql,[]) for sql in w.SCHEMA])
            # A pre-existing incorrect child row must not be overwritten or published.
            p=ps[0]
            db.db.execute("INSERT INTO cricsheet_player_revisions VALUES(?,?,?,?,?,?,?,?)",(g["game_id"],h,p["player_id"],g["date"],p["name"],p["team"],'{}',p["row_hash"]))
            db.db.commit()
            with self.assertRaisesRegex(ValueError,"PLAYER_READBACK_MISMATCH"):w.collect(db,[(g,ps,h,e)],{})
            self.assertEqual(db.db.execute("SELECT count(*) FROM cricsheet_active_matches").fetchone()[0],0)
            self.assertEqual(db.db.execute("SELECT verification FROM cricsheet_match_revisions").fetchone()[0],"PENDING")
        finally:db.close()
    def test_batch_bound_and_main_only(self):
        db=LocalDB()
        try:
            a=norm(fixture());b=copy.deepcopy(a);b["game_id"]="cricsheet:12346"
            with patch.object(w,"MAX_GAMES",1):
                r={};w.collect(db,[item(a),item(b)],r)
            self.assertEqual(r["newly_verified_games"],1);self.assertEqual(r["remaining_source_games"],1)
        finally:db.close()
        with patch.dict(w.os.environ,{"CRICSHEET_WAREHOUSE_MODE":"collect","GITHUB_REF":"refs/pull/1/merge"}),patch.object(w.Path,"write_text"),patch.object(w,"load_sources") as load:
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY_COLLECTION"):w.main()
            load.assert_not_called()
if __name__=="__main__":unittest.main()
