import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import retrosheet_inning_warehouse as a
import retrosheet_inning_preview as t
import retrosheet_warehouse as m
import nflverse_warehouse as w
from test_retrosheet_warehouse import LocalDB,item
from test_retrosheet_inning_preview import data,plays

class InningWarehouseTests(unittest.TestCase):
    def setUp(self):
        self.db=LocalDB()
        self.parent=data()[0]
        self.items,_=t.reconcile([self.parent],plays())
        self.assertEqual(len(self.items),1)
        self.index={self.parent[0]["game_id"]:self.parent}
        m.collect(self.db,[self.parent],"a"*64,{})
    def tearDown(self):self.db.close()
    def run_collect(self):
        report={}
        a.collect(self.db,self.items,self.index,"b"*64,report)
        return report
    def test_persistence_exact_readback_and_idempotence(self):
        receipt=self.run_collect()
        self.assertEqual(receipt["persisted_games"],1)
        self.assertEqual(receipt["persisted_player_timelines"],3)
        self.assertEqual(receipt["remaining_matching_parent_games"],0)
        self.assertEqual(self.run_collect()["persisted_games"],0)
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_inning_revisions").fetchone()[0],1)
    def test_pending_snapshot_recovery(self):
        self.db.sql([(s,[]) for s in a.SCHEMA])
        self.db.sql(a.statements(self.items[0],self.parent,"b"*64,w.utcnow()))
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_active_innings").fetchone()[0],0)
        self.assertEqual(self.run_collect()["persisted_games"],1)
    def test_corrupted_pending_row_never_published(self):
        self.db.sql([(s,[]) for s in a.SCHEMA])
        self.db.sql(a.statements(self.items[0],self.parent,"b"*64,w.utcnow()))
        self.db.db.execute("UPDATE retrosheet_inning_player_revisions SET metrics='{}'")
        with self.assertRaisesRegex(ValueError,"INNING_PLAYER_READBACK"):self.run_collect()
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_active_innings").fetchone()[0],0)
    def test_corrected_full_game_hides_stale_innings(self):
        self.run_collect()
        new=item(True)
        self.assertNotEqual(new[2],self.parent[2])
        m.collect(self.db,[new],"c"*64,{})
        receipt=self.run_collect()
        self.assertEqual(receipt["eligible_matching_parent_games"],0)
        self.assertEqual(receipt["active_matching_parent_after"],0)
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_inning_revisions WHERE verification='VERIFIED'").fetchone()[0],1)
    def test_inactive_parent_blocks_publication(self):
        self.db.sql([(s,[]) for s in a.SCHEMA])
        self.db.sql(a.statements(self.items[0],self.parent,"b"*64,w.utcnow()))
        m.collect(self.db,[item(True)],"c"*64,{})
        self.db.sql(a.publish(self.items[0],w.utcnow(),None))
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_active_innings").fetchone()[0],0)
    def test_invalid_totals_and_hashes(self):
        altered=copy.deepcopy(self.items[0]);metric=next(iter(altered["players"][0]["metrics"].values()))
        metric["bins"][0]+=1
        with self.assertRaisesRegex(ValueError,"INNING_TOTAL_MISMATCH"):a.validate(altered,self.parent)
        altered=copy.deepcopy(self.items[0]);altered["timeline_hash"]="f"*64
        with self.assertRaisesRegex(ValueError,"INNING_SNAPSHOT_HASH"):a.validate(altered,self.parent)
    def test_budget_prevents_unbounded_writes(self):
        with patch.object(a,"MAX_WRITES",100):
            with self.assertRaisesRegex(ValueError,"INNING_BACKFILL_NO_PROGRESS"):self.run_collect()
        self.assertEqual(self.db.db.execute("SELECT count(*) FROM retrosheet_inning_revisions").fetchone()[0],0)
    def test_main_only_collection(self):
        with patch.dict(a.os.environ,{"RETROSHEET_INNING_MODE":"collect","GITHUB_REF":"refs/pull/1/merge","WAREHOUSE_RETENTION_DAYS":"730"}):
            with patch.object(a.r,"download") as download,patch.object(a.Path,"write_text"):
                with self.assertRaisesRegex(ValueError,"MAIN_ONLY_COLLECTION"):a.main()
                download.assert_not_called()
if __name__=="__main__":unittest.main()
