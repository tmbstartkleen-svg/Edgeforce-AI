import datetime as dt
import json
import sqlite3
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nflverse_warehouse as w
import nflverse_player_timelines as t
import nfl_player_profiles as p

PID="00-0000001"
D=dt.date(2026,12,1)
def weekly(n,stats=None,pid=PID):
    r={"game_id":f"2026_{n:02d}_BUF_KC","player_id":pid,"player_name":"Fixture Player","team":"BUF","opponent":"KC","position":"QB","game_date":(D-dt.timedelta(days=n)).isoformat(),"stats":{"passing_yards":n*10} if stats is None else stats}
    r["row_hash"]=w.digest(r)
    return r
def timeline(row,bins):
    r={"game_id":row["game_id"],"player_id":row["player_id"],"game_date":row["game_date"],"metrics":{"passing_yards":{"bins":bins,"total":sum(bins)}}}
    r["row_hash"]=w.digest(r)
    return r
class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:")
        self.db.row_factory=sqlite3.Row
        self.queries=[]
        for s in w.SCHEMA+t.SCHEMA:self.db.execute(s)
    def sql(self,batch):
        self.queries.extend(s for s,_ in batch)
        return [{"results":[dict(r) for r in self.db.execute(s,args).fetchall()]} for s,args in batch]
    def insert(self,row,verified=True,timeline_row=None,stale=False):
        gid=row["game_id"];date=row["game_date"];snap="fixture-"+gid
        self.db.execute("INSERT INTO nflverse_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",(gid,date,2026,1,"KC","BUF",24,21,None,"schedule","sha","2026-12-01T12:00:00+00:00",1,snap,"VERIFIED" if verified else "PENDING"))
        self.db.execute("INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",tuple(row[k] for k in p.WEEKLY_FIELDS[:7])+(json.dumps(row["stats"]),row["row_hash"],"weekly","sha","2026-12-01T12:00:00+00:00"))
        if timeline_row:
            self.db.execute("INSERT INTO nflverse_timeline_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",(gid,date,t.VERSION,"stale" if stale else snap,"timeline-hash","pbp","sha","2026-12-01T12:00:00+00:00",1,1,0,"VERIFIED"))
            self.db.execute("INSERT INTO nflverse_player_timeline VALUES(?,?,?,?,?)",(gid,row["player_id"],date,json.dumps(timeline_row["metrics"]),timeline_row["row_hash"]))

class ProfilesTest(unittest.TestCase):
    def test_descriptive_statistics_and_empty_sample(self):
        d=p.distribution([0,10,20,30],5)
        self.assertEqual(d["n"],4)
        self.assertEqual(d["mean"],15)
        self.assertEqual(d["median"],15)
        self.assertEqual(d["p10"],3.0000000000000004)
        self.assertEqual(d["missing_games"],1)
        self.assertEqual(d["coverage"],.8)
        self.assertEqual(d["sample_status"],"SMALL_SAMPLE")
        self.assertNotIn("mean",p.distribution([],5))
        self.assertIsNone(p.distribution([],0)["coverage"])
    def test_windows_count_missing_as_missing(self):
        rows=[weekly(n) for n in range(1,13)]
        rows[0]=weekly(1,{})
        rows[1]=weekly(2,{"passing_yards":0})
        tr=timeline(rows[2],[10,20]+[0]*11)
        r=p.build_profile(PID,"passing_yards",D,rows,{tr["game_id"]:tr})
        x=r["windows"]["5"]
        self.assertEqual(x["games"],5)
        self.assertEqual(x["full_game"]["n"],4)
        self.assertEqual(x["full_game"]["minimum"],0)
        self.assertEqual(x["verified_timeline_games"],1)
        self.assertEqual(x["intervals"]["q1"]["mean"],30)
        self.assertEqual(x["intervals"]["q1"]["coverage"],.2)
        self.assertEqual(r["windows"]["10"]["games"],10)
        self.assertEqual(r["windows"]["all"]["games"],12)
        self.assertFalse(r["model_authorized"])
    def test_negative_values_and_overtime_separate(self):
        row=weekly(1,{"passing_yards":20})
        tr=timeline(row,[-4,10,0,0,0,0,0,0,0,0,0,0,14])
        r=p.build_profile(PID,"passing_yards",D,[row],{row["game_id"]:tr})
        x=r["windows"]["all"]["intervals"]
        self.assertEqual(x["regulation"]["mean"],6)
        self.assertEqual(x["overtime"]["mean"],14)
        self.assertEqual(x["q1_bin1"]["mean"],-4)
    def test_hash_date_and_duplicate_guards(self):
        row=weekly(1)
        with self.assertRaisesRegex(ValueError,"WEEKLY_ROW_HASH"):
            p.build_profile(PID,"passing_yards",D,[{**row,"stats":{"passing_yards":999}}],{})
        with self.assertRaisesRegex(ValueError,"PROFILE_HISTORY_SCOPE"):
            p.build_profile(PID,"passing_yards",D,[row,row],{})
        with self.assertRaisesRegex(ValueError,"PROFILE_HISTORY_SCOPE"):
            p.build_profile(PID,"passing_yards",D,[weekly(0)],{})
        with self.assertRaisesRegex(ValueError,"TIMELINE_TOTAL"):
            p.build_profile(PID,"passing_yards",D,[row],{row["game_id"]:timeline(row,[99]+[0]*12)})
    def test_live_query_requires_current_verified_parent(self):
        db=LocalDB()
        a,b,c,d=weekly(1),weekly(2),weekly(3),weekly(0)
        db.insert(a,timeline_row=timeline(a,[10]+[0]*12))
        db.insert(b,timeline_row=timeline(b,[20]+[0]*12),stale=True)
        db.insert(c,verified=False)
        db.insert(d)
        rows,timed,status=p.read_history(db,PID,D,730)
        self.assertEqual(status,"CURRENT_VERIFIED_SNAPSHOTS")
        self.assertEqual([r["game_id"] for r in rows],[a["game_id"],b["game_id"]])
        self.assertEqual(list(timed),[a["game_id"]])
        self.assertEqual(p.build_profile(PID,"passing_yards",D,rows,timed)["windows"]["all"]["verified_timeline_games"],1)
        self.assertTrue(all(s.startswith("SELECT") for s in db.queries))
        db.db.close()
    def test_no_timeline_tables_or_empty_warehouse(self):
        db=LocalDB()
        db.insert(weekly(1))
        db.db.execute("DROP TABLE nflverse_timeline_games")
        db.db.execute("DROP TABLE nflverse_player_timeline")
        rows,timed,status=p.read_history(db,PID,D,730)
        self.assertEqual(len(rows),1)
        self.assertEqual(timed,{})
        db.db.execute("DROP TABLE nflverse_games")
        self.assertEqual(p.read_history(db,PID,D,730),([],{},"WAREHOUSE_NOT_INITIALIZED"))
        db.db.close()
if __name__=="__main__":
    unittest.main()
