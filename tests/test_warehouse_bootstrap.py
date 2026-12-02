import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import warehouse_bootstrap as b

class FakeDB:
    def __init__(self,tables=(),n=2):
        self.tables=tables
        self.n=n
        self.queries=[]
    def sql(self,batch):
        sql=batch[0][0]
        self.queries.append(sql)
        if "sqlite_master" in sql:
            return [{"results":[{"name":t} for t in self.tables]}]
        return [{"results":[{"n":self.n}]}]

class BootstrapTests(unittest.TestCase):
    def test_empty_database_never_queries_missing_tables(self):
        db=FakeDB()
        self.assertTrue(all(v==0 for v in b.counts(db).values()))
        self.assertEqual(len(db.queries),1)
    def test_verified_parent_join_required(self):
        db=FakeDB(["nflverse_games","nflverse_player_games","nflverse_timeline_games","nflverse_player_timeline","warehouse_game_evidence"])
        self.assertEqual(b.counts(db)["nfl_timeline_rows"],2)
        self.assertTrue(any("t.weekly_snapshot_hash=g.snapshot_hash" in q for q in db.queries))
        self.assertTrue(any("g.verification='VERIFIED'" in q for q in db.queries))
    def test_bad_receipt_fails_closed(self):
        with self.assertRaises(ValueError):
            b.counts(FakeDB(["nflverse_games"],"2"))
    def test_no_pr_execution(self):
        with patch.dict(b.os.environ,{"GITHUB_REF":"refs/pull/1/merge","WAREHOUSE_BOOTSTRAP":"true"}):
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY_ACTIVATION"):
                b.main()

if __name__=="__main__":
    unittest.main()
