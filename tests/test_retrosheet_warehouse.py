import copy
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import retrosheet_warehouse as m
import retrosheet_history_preview as r
import nflverse_warehouse as w
from test_retrosheet_history_preview import fixture,DAY

class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
        self.reads=0;self.writes=0
    def capacity(self,**kwargs):
        return {"pilot_bytes":1000000,"account_bytes":2000000}
    def sql(self,batch,estimate=0):
        results=[]
        with self.db:
            for sql,params in batch:
                cur=self.db.execute(sql,params)
                rows=[dict(row) for row in cur.fetchall()] if cur.description else []
                self.reads+=len(rows);self.writes+=max(0,cur.rowcount)
                results.append({"results":rows})
        return results
    def close(self):self.db.close()

def item(change=False):
    d=fixture()
    if change:
        d["batting.csv"][0]["b_sb"]="1"
        d["teamstats.csv"][0]["b_sb"]="1"
    rows,q=r.reconcile(d,DAY,DAY)
    assert q["verified_games"]==1
    return m.normalize(*rows[0])

class WarehouseTests(unittest.TestCase):
    def setUp(self):self.db=LocalDB()
    def tearDown(self):self.db.close()
    def collect(self,items):
        report={}
        m.collect(self.db,items,"a"*64,report)
        return report
    def test_initial_import_and_idempotence(self):
        g,ps,h=item()
        a=self.collect([(g,ps,h)])
        self.assertEqual(a["newly_verified_games"],1)
        self.assertEqual(a["newly_verified_player_rows"],len(ps))
        self.assertEqual(a["currently_matching_source_games"],1)
        b=self.collect([(g,ps,h)])
        self.assertEqual(b["newly_verified_games"],0)
        self.assertEqual(b["remaining_eligible_games"],0)
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_game_revisions").fetchone()[0],1)
    def test_correction_preserves_previous_revision(self):
        old=item();new=item(True)
        self.assertNotEqual(old[2],new[2])
        self.collect([old])
        receipt=self.collect([new])
        self.assertEqual(receipt["correction_revisions"],1)
        self.assertEqual(receipt["active_after"],1)
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_game_revisions WHERE verification='VERIFIED'").fetchone()[0],2)
        self.assertEqual(self.db.db.execute("SELECT snapshot_hash FROM retrosheet_active_games").fetchone()[0],new[2])
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_player_revisions").fetchone()[0],len(old[1])+len(new[1]))
    def test_pending_is_not_published_and_recovers(self):
        g,ps,h=item()
        self.db.sql([(s,[]) for s in m.SCHEMA])
        self.db.sql(m.statements(g,ps,h,"a"*64,w.utcnow()))
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_active_games").fetchone()[0],0)
        self.assertEqual(self.collect([(g,ps,h)])["newly_verified_games"],1)
    def test_corrupt_pending_row_prevents_publication(self):
        g,ps,h=item()
        self.db.sql([(s,[]) for s in m.SCHEMA])
        self.db.sql(m.statements(g,ps,h,"a"*64,w.utcnow()))
        self.db.db.execute("UPDATE retrosheet_player_revisions SET stats='{}'")
        with self.assertRaisesRegex(ValueError,"PLAYER_READBACK_MISMATCH"):self.collect([(g,ps,h)])
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_active_games").fetchone()[0],0)
    def test_compare_and_swap_rejects_stale_pointer(self):
        old=item();new=item(True)
        self.collect([old])
        g,ps,h=new
        self.db.sql(m.statements(g,ps,h,"a"*64,w.utcnow()))
        self.db.sql(m.publish_statements(g,h,w.utcnow(),"f"*64))
        self.assertEqual(self.db.db.execute("SELECT snapshot_hash FROM retrosheet_active_games").fetchone()[0],old[2])
    def test_hash_tamper_and_ineligible_input(self):
        g,ps,h=item()
        raw={**g,"game_id":g["game_id"].removeprefix("retrosheet:")}
        altered=copy.deepcopy(ps);altered[0]["stats"]["b_h"]=999
        with self.assertRaisesRegex(ValueError,"PLAYER_HASH_MISMATCH"):m.normalize(raw,altered)
        with self.assertRaisesRegex(ValueError,"PLAYER_IDENTITY_INVALID"):m.normalize(raw,ps+[ps[0]])
    def test_budget_and_expired_scope(self):
        self.collect([item()])
        with patch.object(m,"MAX_ESTIMATED_WRITES",100):
            with self.assertRaisesRegex(ValueError,"BACKFILL_NO_PROGRESS"):self.collect([item(True)])
        report=self.collect([])
        self.assertEqual(report["active_outside_or_absent_from_current_source"],1)
        self.assertEqual(report["active_after"],1)
    def test_branch_gate(self):
        with patch.dict(m.os.environ,{"RETROSHEET_MODE":"collect","GITHUB_REF":"refs/pull/1/merge","WAREHOUSE_RETENTION_DAYS":"730"}):
            with patch.object(m.r,"download") as fetch,patch.object(m.Path,"write_text"):
                with self.assertRaisesRegex(ValueError,"MAIN_ONLY_COLLECTION"):m.main()
                fetch.assert_not_called()

if __name__=="__main__":unittest.main()
