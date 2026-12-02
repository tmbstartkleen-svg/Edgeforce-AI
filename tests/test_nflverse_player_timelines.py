import datetime as dt
import gzip
import io
import csv
import json
import sqlite3
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nflverse_warehouse as w
import nflverse_player_timelines as t

GID="2026_12_KC_BUF"
DATE="2026-11-29"
PID="00-0000001"
RID="00-0000002"
GAME={"game_id":GID,"game_date":DATE,"season":2026,"week":12,"home_team":"BUF","away_team":"KC","home_score":28,"away_score":24,"espn_reference":None}
def person(pid,team,opp,stats):
    p={"game_id":GID,"player_id":pid,"player_name":"Test "+pid,"team":team,"opponent":opp,"position":"QB","game_date":DATE,"stats":stats}
    p["row_hash"]=w.digest(p)
    return p
PLAYERS=[person(PID,"BUF","KC",{"passing_yards":23,"passing_tds":1,"rushing_yards":-2}),person(RID,"BUF","KC",{"receiving_yards":23,"receptions":2,"receiving_tds":1})]
def play(id,q,clock,**kw):
    r={k:"" for k in t.REQUIRED}
    r.update(game_id=GID,play_id=str(id),drive="1",game_date=DATE,home_team="BUF",away_team="KC",posteam="BUF",qtr=str(q),quarter_seconds_remaining=str(clock),play_type="pass",two_point_attempt="0",total_home_score="28",total_away_score="24")
    r.update({k:str(v) for k,v in kw.items()})
    return r
PLAYS=[
    play(1,1,900,passer_player_id=PID,receiver_player_id=RID,passing_yards=10,receiving_yards=10,complete_pass=1,pass_touchdown=0),
    play(2,2,0,passer_player_id=PID,receiver_player_id=RID,passing_yards=13,receiving_yards=13,complete_pass=1,pass_touchdown=1),
    play(3,4,299,play_type="run",rusher_player_id=PID,rushing_yards=-2,rush_touchdown=0),
]
def derive(plays=PLAYS,players=PLAYERS):
    return t.reconcile(plays,{GID:GAME},{GID:players})

class TimelineTest(unittest.TestCase):
    def test_clock_boundaries(self):
        self.assertEqual([t.clock_slot(*x) for x in [(1,900),(1,601),(1,600),(1,300),(1,0),(2,900),(4,0),(5,600),(6,900)]],[0,0,1,2,2,3,11,12,12])
        self.assertIsNone(t.clock_slot(1,901))
        self.assertIsNone(t.clock_slot(0,300))
        self.assertIsNone(t.clock_slot(1,"NA"))
    def test_reconciles_time_bins_and_negative_yards(self):
        results,q=derive()
        rows=results[GID]["rows"]
        qb=rows[0]["metrics"]; rec=rows[1]["metrics"]
        self.assertEqual(qb["passing_yards"]["bins"],[10,0,0,0,0,13,0,0,0,0,0,0,0])
        self.assertEqual(qb["rushing_yards"]["bins"][11],-2)
        self.assertEqual(rec["receptions"]["total"],2)
        self.assertEqual(q["verified_metrics"],6)
        self.assertNotIn("rushing_tds",qb)
        self.assertFalse(q["mismatched_metrics"])
    def test_disagreement_quarantines_metric_not_other_metrics(self):
        corrected=[person(PID,"BUF","KC",{"passing_yards":24,"passing_tds":1,"rushing_yards":-2}),PLAYERS[1]]
        data,quality=derive(players=corrected)
        self.assertNotIn("passing_yards",data[GID]["rows"][0]["metrics"])
        self.assertEqual(quality["mismatched_metrics"],1)
        self.assertIn("passing_tds",data[GID]["rows"][0]["metrics"])
    def test_duplicates_and_unverified_games(self):
        self.assertEqual(derive(PLAYS+[PLAYS[0]])[0],derive()[0])
        self.assertFalse(derive(PLAYS+[{**PLAYS[0],"passing_yards":"99"}])[0])
        self.assertFalse(derive([{**r,"total_home_score":"27"} for r in PLAYS])[0])
        self.assertFalse(derive([{**PLAYS[0],"posteam":"KC"},*PLAYS[1:]])[0])
        self.assertFalse(derive([{**PLAYS[0],"quarter_seconds_remaining":"NA"},*PLAYS[1:]])[0])
        skipped=play(4,3,100,play_type="no_play",passer_player_id=PID,passing_yards=1000)
        two=play(5,4,100,two_point_attempt=1,passer_player_id=PID,passing_yards=1000)
        self.assertEqual(derive(PLAYS+[skipped,two])[0],derive()[0])
    def test_csv_and_sqlite_roundtrip(self):
        stream=io.StringIO(); writer=csv.DictWriter(stream,fieldnames=sorted(t.REQUIRED));writer.writeheader();writer.writerows(PLAYS)
        self.assertEqual(derive(list(t.pbp_rows(gzip.compress(stream.getvalue().encode()))))[0],derive()[0])
        item=derive()[0][GID]
        db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row
        for s in t.SCHEMA:db.execute(s)
        for s,p in t.statements(item,t.pbp_url(2026),"a","2026-12-01T14:00:00+00:00"):db.execute(s,p)
        self.assertTrue(t.verify_rows(db.execute(t.READBACK,[GID]).fetchall(),item["rows"]))
        self.assertEqual(db.execute("SELECT verification FROM nflverse_timeline_games").fetchone()[0],"PENDING")
        db.execute("UPDATE nflverse_timeline_games SET verification='VERIFIED'")
        for s,p in t.statements(item,t.pbp_url(2026),"a","2026-12-01T14:00:00+00:00"):
            self.assertEqual(db.execute(s,p).rowcount,0)
        self.assertFalse(t.verify_rows(db.execute(t.READBACK,[GID]).fetchall(),item["rows"][:1]))
        db.close()

if __name__=="__main__":
    unittest.main()
