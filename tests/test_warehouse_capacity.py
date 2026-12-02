import datetime as dt
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nflverse_warehouse as w
import warehouse_capacity as c

class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
        self.reads=0;self.writes=0
        for s in w.SCHEMA:self.db.execute(s)
    def sql(self,batch):
        out=[]
        for sql,params in batch:
            if not sql.startswith("SELECT "):raise AssertionError("READ_ONLY")
            rows=[dict(r) for r in self.db.execute(sql,params)]
            self.reads+=len(rows);out.append({"results":rows})
        return out

def fixture():
    g={"game_id":"2026_12_KC_BUF","game_date":"2026-11-29","season":2026,"week":12,
       "home_team":"BUF","away_team":"KC","home_score":28,"away_score":24,"espn_reference":None}
    ps=[]
    for i,team,opp in [(1,"BUF","KC"),(2,"KC","BUF")]:
        row={"game_id":g["game_id"],"player_id":f"00-{i:07d}","player_name":"Fixture "+str(i),
             "team":team,"opponent":opp,"position":"QB","game_date":g["game_date"],"stats":{"passing_yards":i*100}}
        row["row_hash"]=w.digest(row);ps.append(row)
    return {"game":g,"players":ps,"snapshot_hash":w.snapshot_hash(g,ps),"player_count":len(ps)}

class CapacityTests(unittest.TestCase):
    def test_planning_limits_and_no_shrink_assumption(self):
        r=c.assess(6_492_160,108_621_824,1390,{365:17500,730:35022})
        self.assertEqual(r["status"],"OK")
        self.assertEqual(r["scenarios"][1]["estimated_file_bytes"],(6492160*35022+1389)//1390)
        self.assertEqual(c.projection(1000,10,1),1000)
        self.assertIsNone(c.projection(1000,0,10))
        self.assertFalse(r["deletion_authorized"])
        self.assertFalse(r["archive_destination_verified"])
        self.assertEqual(c.assess(350_000_000,350_000_000,1)["status"],"WARN")
        self.assertEqual(c.assess(1,4_000_000_000,1)["status"],"STOP")
        self.assertEqual(c.assess(400_000_000,400_000_000,1)["status"],"STOP")
        with self.assertRaises(ValueError):c.assess(2,1,1)
    def test_inventory_still_reports_when_collection_blocks(self):
        db=object.__new__(w.D1)
        db.request=lambda path:{"result":[{"uuid":w.PILOT_DB,"file_size":400_000_000}],"result_info":{"page":1,"count":1,"per_page":100,"total_count":1}}
        with self.assertRaisesRegex(ValueError,"CAPACITY_GUARDRAIL"):db.capacity()
        self.assertEqual(db.capacity(enforce_guardrail=False)["pilot_bytes"],400_000_000)
    def test_measurement_and_truncation(self):
        db=LocalDB()
        db.db.execute("CREATE TABLE nflverse_player_timeline(metrics TEXT)")
        db.db.executemany("INSERT INTO nflverse_player_timeline VALUES(?)",[('{"x":1}',),('{"x":22}',)])
        tables={"nflverse_player_games","nflverse_player_timeline"}
        r=c.measure(db,tables)
        self.assertEqual(r["nflverse_player_timeline"]["rows"],2)
        self.assertEqual(r["nflverse_player_timeline"]["payload_bytes"],15)
        with patch.object(c,"SCAN_LIMIT",1):
            r=c.measure(db,tables)
            self.assertEqual(r["nflverse_player_timeline"]["status"],"SCAN_LIMIT_EXCEEDED")
            self.assertIsNone(r["nflverse_player_timeline"]["rows"])
            self.assertEqual(r["nflverse_player_timeline"]["rows_at_least"],2)
        self.assertIsNone(c.measure(db,set())["nflverse_player_games"]["rows"])
        db.db.close()
    def test_archive_roundtrip_and_tamper_detection(self):
        b=fixture()
        r=c.archive_roundtrip(b)
        self.assertEqual(r["status"],"LOCAL_ROUNDTRIP_VERIFIED")
        self.assertEqual(r["player_rows"],2)
        self.assertLess(r["compressed_bytes"],r["uncompressed_bytes"])
        self.assertFalse(r["durable_archive"])
        self.assertEqual(r["sha256"],c.archive_roundtrip(b)["sha256"])
        with self.assertRaisesRegex(ValueError,"ARCHIVE_SNAPSHOT_MISMATCH"):c.archive_roundtrip({**b,"snapshot_hash":"bad"})
        b["players"][0]["stats"]["passing_yards"]=999
        with self.assertRaisesRegex(ValueError,"WEEKLY_ROW_HASH"):c.archive_roundtrip(b)
    def test_archive_reads_only_verified_games(self):
        db=LocalDB();b=fixture()
        tables={"nflverse_games","nflverse_player_games"}
        self.assertEqual(c.sample_archive(db,tables)["status"],"NO_VERIFIED_GAMES")
        for sql,params in w.statements(b["game"],b["players"],"schedule-sha","stats-sha","2026-12-01T12:00:00+00:00"):
            db.db.execute(sql,params)
        self.assertEqual(c.sample_archive(db,tables)["status"],"NO_VERIFIED_GAMES")
        db.db.execute("UPDATE nflverse_games SET verification='VERIFIED'")
        self.assertEqual(c.sample_archive(db,tables)["player_rows"],2)
        db.db.execute("UPDATE nflverse_games SET player_count=3")
        with self.assertRaisesRegex(ValueError,"ARCHIVE_SNAPSHOT_MISMATCH"):c.sample_archive(db,tables)
        db.db.close()
    def test_read_only_query_guard(self):
        with self.assertRaisesRegex(ValueError,"READ_ONLY_QUERY_REQUIRED"):c.read(None,"DELETE FROM nflverse_games")

if __name__=="__main__":unittest.main()
