import datetime as dt
import importlib.util
import json
import sqlite3
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location("nflverse_warehouse",Path(__file__).resolve().parents[1]/"scripts/nflverse_warehouse.py")
w=importlib.util.module_from_spec(spec)
spec.loader.exec_module(w)
DAY=dt.date(2026,11,30)
GAME="2026_12_KC_BUF"
schedule={"game_id":GAME,"gameday":"2026-11-29","season":"2026","week":"12","home_team":"BUF","away_team":"KC","home_score":"28","away_score":"24","espn":"401234567"}
def player(pid,team,opponent,**extra):
    return {"game_id":GAME,"player_id":pid,"player_display_name":"Fixture "+pid,"position":"QB","season":"2026","week":"12","team":team,"opponent_team":opponent,"passing_yards":"0","passing_tds":"1","rushing_yards":"NA","headshot_url":"https://example.invalid",**extra}

class WarehouseTest(unittest.TestCase):
    def setUp(self):
        self.games=w.schedule_index([schedule],DAY-dt.timedelta(days=729),DAY)
        self.game=self.games[GAME]
        self.source=[player("00-0000001","BUF","KC",passing_yards="230"),player("00-0000002","KC","BUF")]
        self.players=w.normalize_players(self.source,self.games)[0][GAME]
    def test_schedule_retention_and_final_only(self):
        self.assertEqual(self.game["espn_reference"],"401234567")
        self.assertEqual(w.schedule_index([{**schedule,"home_score":""}],DAY-dt.timedelta(days=729),DAY),{})
        self.assertEqual(w.schedule_index([{**schedule,"gameday":"2024-01-01"}],DAY-dt.timedelta(days=729),DAY),{})
        self.assertRaises(ValueError,w.schedule_index,[schedule,{**schedule,"home_score":"40"}],DAY-dt.timedelta(days=729),DAY)
    def test_missing_not_zero(self):
        self.assertEqual(self.players[0]["stats"]["passing_yards"],230)
        self.assertEqual(self.players[1]["stats"]["passing_yards"],0)
        self.assertNotIn("rushing_yards",self.players[1]["stats"])
        self.assertNotIn("headshot_url",self.players[0]["stats"])
        self.assertEqual(w.normalize_players(self.source+[player("bad","BUF","KC")],self.games)[0],{})
        self.assertEqual(w.normalize_players(self.source+[player("00-0000001","BUF","KC",passing_yards="99")],self.games)[0],{})
    def test_idempotence_and_exact_readback(self):
        db=sqlite3.connect(":memory:")
        db.row_factory=sqlite3.Row
        for sql in w.SCHEMA: db.execute(sql)
        at="2026-12-01T14:00:00+00:00"
        for sql,p in w.statements(self.game,self.players,"a","b",at): db.execute(sql,p)
        actual=db.execute(w.READBACK_SQL,[GAME]).fetchall()
        self.assertTrue(w.verify_rows(actual,self.players))
        self.assertEqual(db.execute("SELECT verification FROM nflverse_games").fetchone()[0],"PENDING")
        db.execute("UPDATE nflverse_games SET verification='VERIFIED' WHERE game_id=?",[GAME])
        for sql,p in w.statements(self.game,self.players,"a","b",at):
            self.assertEqual(db.execute(sql,p).rowcount,0)
        self.assertEqual(db.execute("SELECT count(*) FROM nflverse_player_games").fetchone()[0],2)
        corrected=w.normalize_players([self.source[0],{**self.source[1],"passing_yards":"42"}],self.games)[0][GAME]
        for sql,p in w.statements(self.game,corrected,"a","c","2026-12-02T14:00:00+00:00"): db.execute(sql,p)
        self.assertTrue(w.verify_rows(db.execute(w.READBACK_SQL,[GAME]).fetchall(),corrected))
        self.assertFalse(w.verify_rows(db.execute(w.READBACK_SQL,[GAME]).fetchall(),self.players))
        self.assertFalse(w.verify_rows(db.execute(w.READBACK_SQL,[GAME]).fetchall(),corrected[:1]))
        db.close()
    def test_capacity_documented_pagination(self):
        db=object.__new__(w.D1)
        rows=[{"uuid":w.PILOT_DB,"file_size":360448},{"uuid":"other","file_size":500}]
        db.request=lambda path:{"result":rows,"result_info":{"page":1,"count":2,"per_page":100,"total_count":2}}
        self.assertEqual(db.capacity(),{"pilot_bytes":360448,"account_bytes":360948})
        def multi(path):
            page=int(path.split("page=")[-1])
            return {"result":[rows[page-1]],"result_info":{"page":page,"count":1,"per_page":1,"total_count":2}}
        db.request=multi
        self.assertEqual(db.capacity()["account_bytes"],360948)
    def test_capacity_rejects_incomplete_or_duplicate_inventory(self):
        db=object.__new__(w.D1)
        row={"uuid":w.PILOT_DB,"file_size":360448}
        db.request=lambda path:{"result":[row],"result_info":{"page":1,"count":1,"per_page":100,"total_count":2}}
        self.assertRaisesRegex(ValueError,"CAPACITY_PAGINATION_UNVERIFIED",db.capacity)
        db.request=lambda path:{"result":[row,row],"result_info":{"page":1,"count":2,"per_page":100,"total_count":2}}
        self.assertRaisesRegex(ValueError,"CAPACITY_UNVERIFIED",db.capacity)
        db.request=lambda path:{"result":[{**row,"file_size":400000000}],"result_info":{"page":1,"count":1,"per_page":100,"total_count":1}}
        self.assertRaisesRegex(ValueError,"CAPACITY_GUARDRAIL",db.capacity)
    def test_backlog_batch_fills_unused_slots_without_exceeding_cap(self):
        def g(i,age):
            return {"game_id":str(i),"game_date":(DAY-dt.timedelta(days=age)).isoformat()}
        recent=[g(i,1) for i in range(3)]
        history=[g(i,30+i) for i in range(3,33)]
        batch,lanes=w.select_history_batch(recent+history,DAY)
        self.assertEqual(len(batch),20)
        self.assertEqual(lanes,{"recent_queued":3,"historical_queued":30,"recent_selected":3,"historical_selected":17})
        self.assertEqual(len({x["game_id"] for x in batch}),20)
        batch,lanes=w.select_history_batch([g(i,1) for i in range(30)]+[g(99,40)],DAY)
        self.assertEqual(lanes["recent_selected"],19)
        self.assertEqual(lanes["historical_selected"],1)
        batch,lanes=w.select_history_batch([g(i,1) for i in range(30)]+[g(i,40) for i in range(30,60)],DAY)
        self.assertEqual(lanes["recent_selected"],10)
        self.assertEqual(lanes["historical_selected"],10)
        self.assertEqual(w.select_history_batch([],DAY)[0],[])
    def test_source_validation(self):
        self.assertRaises(ValueError,w.csv_rows,b"bad,header\n1,2",{"player_id"})
        self.assertRaises(ValueError,w.asset_url,2200)
        self.assertTrue(w.asset_url(2026).endswith("stats_player_week_2026.csv"))
        self.assertIsNone(w.numeric("NaN"))
        self.assertEqual(w.numeric("0"),0)

if __name__=="__main__":
    unittest.main()
