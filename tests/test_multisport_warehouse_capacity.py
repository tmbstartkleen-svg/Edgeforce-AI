import datetime as dt
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import multisport_warehouse_capacity as c
import nflverse_warehouse as w
import nflverse_player_timelines as t
import retrosheet_warehouse as m
import retrosheet_inning_warehouse as it
import openfootball_warehouse as soccer
import cricsheet_warehouse as cricket

class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
        self.reads=0;self.writes=0
        for sql in w.SCHEMA+t.SCHEMA+m.SCHEMA+it.SCHEMA+soccer.SCHEMA+cricket.SCHEMA:self.db.execute(sql)
    def sql(self,batch):
        results=[]
        for sql,params in batch:
            if not sql.startswith("SELECT "):raise AssertionError("READ_ONLY")
            rows=[dict(r) for r in self.db.execute(sql,params)]
            self.reads+=len(rows);results.append({"results":rows})
        return results
    def tables(self):
        return {r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    def close(self):self.db.close()

class CapacityTests(unittest.TestCase):
    def test_actual_payloads_and_parent_scope_are_separate(self):
        db=LocalDB()
        try:
            db.db.execute("INSERT INTO nflverse_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("g","2026-11-30",2026,13,"KC","BUF",10,20,None,"url","sha","time",2,"hash","VERIFIED"))
            db.db.execute("INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                ("g","00-0000001","Player","KC","BUF","QB","2026-11-30",'{"yards":0}',"hash","url","sha","time"))
            db.db.execute("INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                ("pending","00-0000001","Player","KC","BUF","QB","2026-11-30",'{"yards":12}',"hash","url","sha","time"))
            result=c.measure(db,db.tables())
            lane=result["nfl_full"]
            self.assertEqual(lane["physical_rows"],2)
            self.assertEqual(lane["json_payload_bytes"],23)
            self.assertEqual(lane["active_verified_games"],1)
            self.assertEqual(lane["active_declared_player_rows"],2)
            self.assertEqual(lane["active_coverage_status"],"VERIFIED_PARENT_METADATA")
            self.assertEqual(result["mlb_innings"]["physical_rows"],0)
            self.assertEqual(db.writes,0)
            with patch.object(c,"SCAN_LIMIT",1):
                db.db.execute("INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("extra","00-0000001","Player","KC","BUF","QB","2026-11-30",'{"yards":99}',"hash","url","sha","time"))
                lane=c.measure(db,db.tables())["nfl_full"]
                self.assertEqual(lane["physical_status"],"BOUNDED_LOWER_BOUND")
                self.assertIsNone(lane["physical_rows"])
                self.assertEqual(lane["physical_rows_at_least"],2)
                self.assertIsNone(lane["json_payload_bytes"])
                self.assertGreater(lane["json_payload_bytes_at_least"],0)
            self.assertEqual(c.measure(db,set())["mlb_full"]["physical_status"],"MISSING_TABLE")
        finally:db.close()
    def test_current_parent_revision_controls_mlb_coverage(self):
        db=LocalDB()
        try:
            for snapshot,state in (("old","VERIFIED"),("new","VERIFIED")):
                db.db.execute("INSERT INTO retrosheet_game_revisions VALUES(?,?,?,?,?,?,?,?,?,?)",
                    ("retrosheet:BOS202510010",snapshot,"2025-10-01",'{}',2,"url","sha","notice","time",state))
            db.db.execute("INSERT INTO retrosheet_active_games VALUES(?,?,?,?)",("retrosheet:BOS202510010","new","2025-10-01","time"))
            db.db.execute("INSERT INTO retrosheet_inning_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                ("retrosheet:BOS202510010","old","t","2025-10-01","retrosheet-innings-v1","url","sha","notice","time",1,2,"VERIFIED"))
            db.db.execute("INSERT INTO retrosheet_active_innings VALUES(?,?,?,?)",("retrosheet:BOS202510010","old","t","time"))
            result=c.measure(db,db.tables())
            self.assertEqual(result["mlb_full"]["active_verified_games"],1)
            self.assertEqual(result["mlb_innings"]["active_verified_games"],0)
        finally:db.close()
    def test_available_source_window_sizing(self):
        today=dt.date(2026,12,2);targets=c.empty_targets()
        c.add_game(targets,"mlb_full","2025-10-01",[{"stats":{"b_h":2}}],"stats",today)
        c.add_game(targets,"nfl_full","2026-11-30",[{"stats":{"rushing_yards":-2}}],"stats",today)
        self.assertEqual(targets[365]["mlb_full"]["source_games"],0)
        self.assertEqual(targets[730]["mlb_full"]["source_player_rows"],1)
        self.assertEqual(targets[730]["mlb_full"]["source_json_payload_bytes"],9)
        self.assertEqual(targets[365]["nfl_full"],targets[730]["nfl_full"])
        with self.assertRaisesRegex(ValueError,"SOURCE_DATE_INVALID"):
            c.add_game(targets,"nfl_full",today.isoformat(),[{"stats":{}}],"stats",today)
    def test_scenarios_are_additive_and_do_not_credit_deletion(self):
        targets=c.empty_targets()
        targets[730]["nfl_full"]={"source_games":510,"source_player_rows":35000,"source_json_payload_bytes":100_000_000}
        targets[730]["mlb_innings"]={"source_games":2450,"source_player_rows":70000,"source_json_payload_bytes":30_000_000}
        r=c.scenarios(14_000_000,117_000_000,targets)
        self.assertEqual(len(r),6)
        self.assertEqual(r[-1]["pilot_bytes_scenario"],404_000_000)
        self.assertEqual(r[-1]["planning_status"],"STOP")
        self.assertEqual(r[0]["pilot_bytes_scenario"],14_000_000)
        self.assertEqual(r[-2]["account_bytes_scenario"],377_000_000)
        self.assertEqual(c.status(350_000_000,350_000_000),"WARN")
        self.assertEqual(c.status(1,4_000_000_000),"STOP")
        with self.assertRaises(ValueError):c.status(2,1)
    def test_new_lanes_count_headers_and_roles_without_double_counting(self):
        today=dt.date(2026,12,2);targets=c.empty_targets()
        game={"game_id":"cricsheet:12345","date":"2026-05-01"}
        roles={"batting":{"totals":{"batter_runs":0}}}
        c.add_game(targets,"cricket_matches",game["date"],[{"game_json":game}],"game_json",today)
        c.add_game(targets,"cricket_players",game["date"],[{"roles":roles}],"roles",today)
        c.add_game(targets,"soccer_matches","2025-01-01",[{"match_json":{"full_time":[1,0]}}],"match_json",today)
        self.assertEqual(targets[365]["cricket_matches"]["source_player_rows"],0)
        self.assertEqual(targets[365]["cricket_matches"]["source_games"],1)
        self.assertEqual(targets[365]["cricket_players"]["source_player_rows"],1)
        self.assertEqual(targets[365]["soccer_matches"]["source_games"],0)
        self.assertEqual(targets[730]["soccer_matches"]["source_games"],1)
        self.assertEqual(targets[730]["cricket_players"]["source_json_payload_bytes"],c.bytes_of(roles))
        result=c.scenarios(100,200,targets)
        self.assertEqual(result[-1]["additional_bytes_scenario"],3*(c.bytes_of(game)+c.bytes_of(roles)+c.bytes_of({"full_time":[1,0]})))
    def test_new_physical_lanes_include_pending_and_superseded_rows(self):
        db=LocalDB()
        try:
            for h,status in (("old","VERIFIED"),("new","VERIFIED"),("pending","PENDING")):
                db.db.execute("INSERT INTO cricsheet_match_revisions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    ("cricsheet:12345",h,"2026-05-01","IPL",1,'{}',1,"a","b","url","notice",'[]',"time",status))
                db.db.execute("INSERT INTO cricsheet_player_revisions VALUES(?,?,?,?,?,?,?,?)",
                    ("cricsheet:12345",h,"cricsheet:1234abcd","2026-05-01","Name","Team",'{}',"hash"))
            db.db.execute("INSERT INTO cricsheet_active_matches VALUES(?,?,?,?)",("cricsheet:12345","new","2026-05-01","time"))
            db.db.execute("INSERT INTO openfootball_match_revisions VALUES(?,?,?,?,?,?,?,?,?,?)",
                ("soccer","hash","EPL","2025-26","2026-05-01",'{}',"url","sha","time","VERIFIED"))
            db.db.execute("INSERT INTO openfootball_active_matches VALUES(?,?,?,?)",("soccer","hash","2026-05-01","time"))
            lanes=c.measure(db,db.tables())
            self.assertEqual(lanes["cricket_players"]["physical_rows"],3)
            self.assertEqual(lanes["cricket_players"]["json_payload_bytes"],6)
            self.assertEqual(lanes["cricket_players"]["active_declared_player_rows"],1)
            self.assertEqual(lanes["cricket_matches"]["physical_rows"],3)
            self.assertEqual(lanes["cricket_matches"]["active_verified_games"],1)
            self.assertEqual(lanes["cricket_matches"]["active_declared_player_rows"],0)
            self.assertEqual(lanes["soccer_matches"]["physical_rows"],1)
            self.assertEqual(lanes["soccer_matches"]["active_verified_games"],1)
            self.assertEqual(db.writes,0)
        finally:db.close()
    def test_sport_summary_distinguishes_missing_and_empty_payloads(self):
        db=LocalDB()
        try:
            lanes=c.measure(db,db.tables())
            report=c.sport_summary(lanes)
            self.assertEqual(report["nfl"]["measurement_status"],"MEASURED")
            self.assertEqual(report["nfl"]["json_payload_bytes"],0)
            self.assertEqual(report["nba"]["measurement_status"],"NOT_IN_AUDIT_SCOPE")
            self.assertIsNone(report["nba"]["json_payload_bytes_at_least"])
            missing=c.sport_summary(c.measure(db,db.tables()-{"nflverse_player_timeline"}))
            self.assertEqual(missing["nfl"]["measurement_status"],"PARTIAL_OR_MISSING")
            self.assertIsNone(missing["nfl"]["json_payload_bytes"])
            self.assertEqual(missing["nfl"]["json_payload_bytes_at_least"],0)
            self.assertFalse(missing["nfl"]["allocated_bytes_known"])
        finally:db.close()

    def test_sport_summary_preserves_source_lanes_and_window_scope(self):
        db=LocalDB()
        try:
            lanes=c.measure(db,db.tables())
            targets=c.empty_targets()
            for days in c.WINDOWS:
                targets[days]["nfl_full"].update(source_games=2,source_player_rows=12,source_json_payload_bytes=20)
                targets[days]["nfl_clock"].update(source_games=1,source_player_rows=5,source_json_payload_bytes=10)
            summary=c.sport_summary(lanes,targets)
            self.assertEqual(summary["nfl"]["source_windows"][365],{
                "source_json_payload_bytes":30,"source_player_rows":17,
                "source_games_by_lane":{"nfl_full":2,"nfl_clock":1}})
            self.assertIsNone(summary["tennis"]["source_windows"])
            self.assertIsNone(c.sport_summary(lanes)["nfl"]["source_windows"])
        finally:db.close()

    def test_scoreboard_coverage_windows_and_missing_states(self):
        db=LocalDB()
        try:
            today=dt.date(2026,12,2)
            missing=c.scoreboard_coverage(db,db.tables(),today)
            self.assertEqual(missing["leagues"]["nba"]["status"],"MISSING_TABLE")
            self.assertEqual(missing["leagues"]["tennis"]["status"],"NOT_IN_SCOREBOARD_CATALOG")
            db.db.execute("CREATE TABLE warehouse_game_evidence(league TEXT,game_date TEXT,completed INTEGER,stats_state TEXT,player_count INTEGER)")
            db.db.executemany("INSERT INTO warehouse_game_evidence VALUES(?,?,?,?,?)",[
                ("nba","2026-12-01",1,"COMPLETE",24),
                ("nba","2026-11-30",1,"PENDING",0),
                ("nba","2026-12-02",0,"PENDING",0),
                ("nba","2025-10-01",1,"COMPLETE",20),
                ("nba","2024-01-01",1,"COMPLETE",99),
                ("nba","2026-12-03",1,"COMPLETE",99),
            ])
            report=c.scoreboard_coverage(db,db.tables(),today)
            recent=report["leagues"]["nba"]["windows"][365]
            older=report["leagues"]["nba"]["windows"][730]
            self.assertEqual(recent,{"stored_games":3,"completed_games":2,"player_stats_complete_games":1,"declared_player_rows":24,"completed_games_without_complete_player_stats":1})
            self.assertEqual(older["declared_player_rows"],44)
            self.assertEqual(older["stored_games"],4)
            self.assertEqual(report["leagues"]["nfl"]["windows"][730]["stored_games"],0)
            self.assertFalse(report["child_rows_reverified"])
            with patch.object(c,"SCOREBOARD_SCAN_LIMIT",1):
                limited=c.scoreboard_coverage(db,db.tables(),today)["leagues"]["nba"]
                self.assertEqual(limited["status"],"BOUNDED_LOWER_BOUND")
                self.assertIsNone(limited["windows"])
                self.assertEqual(limited["game_records_at_least"],2)
            db.reads=150001
            self.assertEqual(c.scoreboard_coverage(db,db.tables(),today)["leagues"]["nba"]["status"],"READ_BUDGET_RESERVED")
            self.assertEqual(db.writes,0)
        finally:db.close()

if __name__=="__main__":unittest.main()

