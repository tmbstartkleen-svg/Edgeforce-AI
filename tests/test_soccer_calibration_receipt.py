import copy
import datetime as dt
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import soccer_calibration_receipt as r
import soccer_historical_calibration as c
import openfootball_warehouse as s
from test_soccer_historical_calibration import fixture,replay

def report():
    items=fixture();cases,skipped,coverage=replay(items)
    cutoff=dt.date(2024,12,3);before=dt.date(2026,12,2)
    assets=[]
    for year in s.seasons(cutoff,before):
        for league,(code,_,_) in s.LEAGUES.items():
            rows=[m for m,_ in items if m["league"]==code and m["season"]==s.season_name(year)]
            assets.append({"url":s.source_url(year,league),"sha256":"a"*64,"league":code,"season":s.season_name(year),
                "quality":{"ACCEPTED":len(rows),"ACCEPTED_HALF_TIME":sum(m["half_time"] is not None for m in rows)},
                "latest_scored_date":max((m["game_date"] for m in rows),default=None)})
    return {"version":c.VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY","result":"RETROSPECTIVE_EVALUATED",
        "point_in_time_certified":False,"independent_score_verification":False,"live_feed":False,"forecast_authorized":False,
        "model_authorized":False,"persisted_rows":0,"source":"openfootball/football.json","license":s.LICENSE,
        "retention_days":730,"holdout_start":c.HOLDOUT.isoformat(),"brier_definition":"SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2",
        "evaluation_digest":"b"*64,"cutoff":cutoff.isoformat(),"before":before.isoformat(),"finished_at":"2026-12-02T13:00:00+00:00",
        "latest_source_game":max(m["game_date"] for m,_ in items),"source_games":len(items),
        "source_half_time_games":sum(m["half_time"] is not None for m,_ in items),"source_assets":assets,
        "targets":c.all_summaries(cases,skipped,coverage)}
class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
    def capacity(self):return {"pilot_bytes":1000,"account_bytes":2000}
    def sql(self,batch,estimate=0):
        out=[]
        with self.db:
            for sql,params in batch:
                cur=self.db.execute(sql,params)
                out.append({"results":[dict(x) for x in cur.fetchall()] if cur.description else []})
        return out
class ReceiptTests(unittest.TestCase):
    def test_exact_cohort_and_immutable_readback(self):
        db=LocalDB()
        try:
            receipt=r.normalize(report(),"123","c"*40)
            self.assertEqual(receipt["source_games"],6)
            self.assertEqual(receipt["source_by_league"]["EPL"]["matches"],6)
            self.assertEqual(receipt["targets"]["full_time"]["overall"]["evaluated"],1)
            self.assertEqual(receipt["targets"]["full_time"]["by_league"]["BUNDESLIGA"]["evaluated"],0)
            self.assertIsNone(receipt["targets"]["full_time"]["by_league"]["BUNDESLIGA"]["models"]["team_goals"]["multiclass_brier"])
            self.assertFalse(receipt["forecast_authorized"])
            self.assertNotIn("game_id",json.dumps(receipt))
            first=r.publish(db,receipt)
            self.assertEqual(first,r.publish(db,receipt))
            self.assertEqual(db.db.execute("SELECT count(*) FROM soccer_calibration_receipts").fetchone()[0],1)
            db.db.execute("UPDATE soccer_calibration_receipts SET payload='{}'");db.db.commit()
            with self.assertRaisesRegex(ValueError,"RECEIPT_READBACK_MISMATCH"):r.publish(db,receipt)
        finally:db.db.close()
    def test_reject_invalid_identity_counts_and_scores(self):
        mutations=[
            ("REPORT_AUTHORIZATION",lambda v:v.update(forecast_authorized=True)),
            ("REPORT_SOURCE_SCOPE",lambda v:v.update(retention_days=365)),
            ("SOURCE_ACCOUNTING",lambda v:v.update(source_games=7)),
            ("SOURCE_ASSET_IDENTITY",lambda v:v["source_assets"][0].update(sha256="invalid")),
            ("TARGET_TIMING_OR_LEAGUES",lambda v:v["targets"]["halftime_conditional_full_time"].update(timing="PREGAME_HISTORICAL_REPLAY")),
            ("GROUP_COUNTS",lambda v:v["targets"]["full_time"]["overall"].update(evaluated_matches=99)),
            ("MODEL_SCORE",lambda v:v["targets"]["full_time"]["overall"]["models"]["team_goals"].update(multiclass_brier=2.1)),
            ("BIN_ACCOUNTING",lambda v:v["targets"]["full_time"]["overall"]["models"]["team_goals"]["classes"]["home"]["bins"][0].update(n=99)),
            ("LEAGUE_SCORE_ACCOUNTING",lambda v:v["targets"]["full_time"]["overall"]["models"]["team_goals"].update(multiclass_brier=.12345)),
        ]
        for reason,mutate in mutations:
            raw=report();mutate(raw)
            with self.subTest(reason=reason),self.assertRaisesRegex(ValueError,reason):r.normalize(raw,"123","c"*40)
    def test_main_only(self):
        with patch.dict(r.os.environ,{"GITHUB_REF":"refs/pull/1/merge"}),patch.object(r.w,"D1") as db:
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY"):r.main()
            db.assert_not_called()
if __name__=="__main__":unittest.main()
