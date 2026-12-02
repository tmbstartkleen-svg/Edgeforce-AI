import copy
import json
import sqlite3
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import calibration_receipt as c
import nfl_historical_calibration as nfl
import mlb_historical_calibration as mlb

def report(sport):
    case={"game_id":"g","player_id":"p","game_date":"2025-08-01","outcome":1,"empirical":.4,"smoothed":.5,"population":.3,"population_shrunk":.35}
    metric={"evaluated_player_games":1,"distinct_games":1,"distinct_players":1,"first_evaluation":"2025-08-01","last_evaluation":"2025-08-01","status":"INSUFFICIENT_RESEARCH_SAMPLE"}
    base={"version":nfl.VERSION if sport=="nfl" else mlb.VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY",
          "forecast_authorized":False,"model_authorized":False,"point_in_time_certified":False,
          "result":"RETROSPECTIVE_EVALUATED","finished_at":"2026-12-02T10:00:00+00:00","cutoff":"2024-12-03","before":"2026-12-02","retention_days":730,
          "evaluation_digest":"a"*64}
    if sport=="nfl":
        return {**base,"source_games_with_stats":1,"source_player_rows":2,"assets":[{"sha256":"b"*64}],
                "metrics":{k:{**metric,"empirical":nfl.probability_summary([case],"empirical"),
                    "laplace_smoothed":nfl.probability_summary([case],"smoothed"),
                    "neutral_baseline":nfl.probability_summary([case],"neutral")} for k in nfl.ROLES}}
    return {**base,"source_games":1,"source_player_game_rows":2,"source_sha":"b"*64,
            "metrics":{k:{**metric,"evaluation_coverage_of_observed_targets":.5,
                         "models":{name:nfl.probability_summary([case],name) for name in mlb.MODELS}} for k in mlb.TARGETS}}

class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
    def capacity(self):return {"pilot_bytes":1000,"account_bytes":2000}
    def sql(self,batch,estimate=0):
        out=[]
        with self.db:
            for sql,params in batch:
                cur=self.db.execute(sql,params)
                out.append({"results":[dict(r) for r in cur.fetchall()] if cur.description else []})
        return out

class ReceiptTests(unittest.TestCase):
    def test_normalize_same_cohort_and_immutable_publication(self):
        db=LocalDB()
        try:
            for sport,n in (("nfl",7),("mlb",10)):
                receipt=c.normalize(sport,report(sport),"123","f"*40)
                self.assertEqual(len(receipt["metrics"]),n)
                self.assertFalse(receipt["forecast_authorized"])
                for v in receipt["metrics"].values():
                    self.assertEqual(v["models"]["neutral"]["brier"],.25)
                first=c.publish(db,receipt)
                self.assertEqual(first,c.publish(db,receipt))
                self.assertEqual(first["result"],"VERIFIED_AGGREGATE_RECEIPT")
            self.assertEqual(db.db.execute("SELECT count(*) FROM historical_calibration_receipts").fetchone()[0],2)
            stored=json.loads(db.db.execute("SELECT payload FROM historical_calibration_receipts WHERE sport='mlb'").fetchone()[0])
            self.assertEqual(stored["metrics"]["hits_full"]["coverage"],.5)
            self.assertNotIn("player_id",json.dumps(stored))
        finally:db.db.close()
    def test_reject_invalid_status_bins_and_auth(self):
        r=report("mlb");r["forecast_authorized"]=True
        with self.assertRaisesRegex(ValueError,"REPORT_AUTHORIZATION"):c.normalize("mlb",r,"123","a"*40)
        r=report("mlb");r["metrics"]["hits_full"]["models"]["population"]["bins"][0]["n"]=5
        with self.assertRaises(ValueError):c.normalize("mlb",r,"123","a"*40)
        r=report("nfl");r["metrics"]["passing_yards"]["evaluated_player_games"]=999
        with self.assertRaisesRegex(ValueError,"METRIC_COUNTS"):c.normalize("nfl",r,"123","a"*40)
        r=report("nfl");r["metrics"]["passing_yards"]["last_evaluation"]=r["before"]
        with self.assertRaisesRegex(ValueError,"METRIC_SCOPE"):c.normalize("nfl",r,"123","a"*40)
    def test_empty_mlb_supersedes_old_report_without_fabricated_metrics(self):
        r=report("mlb");r.update(result="NO_ELIGIBLE_HISTORICAL_GAMES",source_games=0,source_player_game_rows=0)
        del r["metrics"];del r["evaluation_digest"]
        receipt=c.normalize("mlb",r,"123","f"*40)
        self.assertEqual(receipt["metrics"],{})
        self.assertIsNone(receipt["evaluation_digest"])
    def test_readback_conflict_fails(self):
        db=LocalDB()
        try:
            receipt=c.normalize("nfl",report("nfl"),"123","f"*40)
            c.publish(db,receipt)
            db.db.execute("UPDATE historical_calibration_receipts SET payload='{}'");db.db.commit()
            with self.assertRaisesRegex(ValueError,"RECEIPT_READBACK"):c.publish(db,receipt)
        finally:db.db.close()
if __name__=="__main__":unittest.main()
