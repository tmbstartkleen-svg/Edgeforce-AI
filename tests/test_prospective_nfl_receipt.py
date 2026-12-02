import copy
import json
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import prospective_nfl_receipt as r
import prospective_nfl_research as p

def fixture(scored=False):
    n=int(scored)
    return {"version":p.VERSION,"mode":"collect","result":"COLLECTED","research_only":True,
            "production_forecast_authorized":False,"model_authorized":False,"actual_start_independently_certified":False,
            "independent_result_certification":False,"market_prices_used":False,"deletion_authorized":False,
            "source":p.w.SCHEDULE_URL,"source_sha":"a"*64,"source_fetched_at":"2026-12-02T13:01:20Z","finished_at":"2026-12-02T13:01:35Z",
            "history_through":"2026-11-30","history_games":529,"eligible_candidates":14,"locked_total":14,
            "new_locked":14 if not scored else 0,"lock_window_closed":0,"outcome_revisions_total":n,"new_outcomes":n,"corrected_outcomes":0,
            "unscored":{"AWAITING_RESULT":14-n},
            "accuracy":{"evaluated_games":n,"model":{"multiclass_brier":.3 if scored else None,"log_loss":.5 if scored else None},
                        "baseline":{"multiclass_brier":.6 if scored else None,"log_loss":.9 if scored else None},"outcomes":{"home":1} if scored else {},
                        "status":"INSUFFICIENT_PROSPECTIVE_SAMPLE","brier_definition":"SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2","log_loss_clip":1e-6}}
class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
    def capacity(self):return {"pilot_bytes":1000,"account_bytes":2000}
    def sql(self,batch,estimate=0):
        out=[]
        with self.db:
            for sql,params in batch:
                c=self.db.execute(sql,params);out.append({"results":[dict(x) for x in c.fetchall()] if c.description else []})
        return out
class ReceiptTests(unittest.TestCase):
    def test_no_results_preserves_null_and_counts(self):
        p_=r.normalize(fixture(),"123","b"*40)
        self.assertEqual(p_["locked_total"],14)
        self.assertEqual(p_["unscored"],{"AWAITING_RESULT":14})
        self.assertEqual(p_["accuracy"]["evaluated_games"],0)
        self.assertIsNone(p_["accuracy"]["model"]["multiclass_brier"])
        self.assertFalse(p_["forecast_authorized"])
        self.assertNotIn("game_id",json.dumps(p_))
    def test_scored_common_cohort_and_immutable_readback(self):
        db=LocalDB()
        try:
            a=r.normalize(fixture(),"123","b"*40)
            first=r.publish(db,a)
            self.assertEqual(first,r.publish(db,a))
            b=r.normalize(fixture(True),"124","c"*40)
            second=r.publish(db,b)
            self.assertNotEqual(first["receipt_sha"],second["receipt_sha"])
            self.assertEqual(second["evaluated_games"],1)
            self.assertEqual(db.db.execute("SELECT count(*) FROM prospective_nfl_receipts").fetchone()[0],2)
            db.db.execute("UPDATE prospective_nfl_receipts SET payload='{}' WHERE receipt_sha=?",[second["receipt_sha"]]);db.db.commit()
            with self.assertRaisesRegex(ValueError,"RECEIPT_READBACK_MISMATCH"):r.publish(db,b)
        finally:db.db.close()
    def test_invalid_or_failed_evidence_is_not_published(self):
        for key,value in (("result","STOPPED"),("mode","preview"),("model_authorized",True),("source_sha","bad"),("new_locked",15),("corrected_outcomes",1),("history_through","2026-12-02"),("finished_at","2026-12-02T12:01:35Z"),("unscored",{"AWAITING_RESULT":13}),("unscored",{"UNKNOWN":14})):
            bad=fixture();bad[key]=value
            with self.subTest(key=key,value=value),self.assertRaises(ValueError):r.normalize(bad,"123","b"*40)
        bad=fixture();bad["accuracy"]["model"]["multiclass_brier"]=0
        with self.assertRaisesRegex(ValueError,"INVALID_SCORE"):r.normalize(bad,"123","b"*40)
        bad=fixture(True);bad["accuracy"]["outcomes"]={"home":2}
        with self.assertRaisesRegex(ValueError,"COHORT_ACCOUNTING"):r.normalize(bad,"123","b"*40)
        bad=fixture(True);bad["accuracy"]["baseline"]["multiclass_brier"]=2.1
        with self.assertRaisesRegex(ValueError,"INVALID_SCORE"):r.normalize(bad,"123","b"*40)
    def test_scoreboard_audit_backward_compatible_and_strict(self):
        old=fixture(True)
        self.assertNotIn("scoreboard_reconciliation",r.normalize(old,"123","b"*40))
        audit={"version":"nfl-scoreboard-reconciliation-v1","status":"RECONCILED_ALL","eligible":1,"matched":1,"counts":{"AGREED":1},"checked_at":"2026-12-02T13:01:30.123456+00:00","independent_result_certification":False,"matched_accuracy":copy.deepcopy(old["accuracy"])}
        old["scoreboard_reconciliation"]=audit
        verified=r.normalize(old,"123","b"*40)["scoreboard_reconciliation"]
        self.assertEqual(verified["checked_at"],"2026-12-02T13:01:30Z")
        self.assertEqual(verified["matched"],1)
        for key,value in (("matched",2),("counts",{"AGREED":0}),("checked_at","2026-12-03T00:00:00+00:00"),("independent_result_certification",True)):
            bad=copy.deepcopy(old);bad["scoreboard_reconciliation"][key]=value
            with self.assertRaises(ValueError):r.normalize(bad,"123","b"*40)
        bad=copy.deepcopy(old);bad["scoreboard_reconciliation"]["matched_accuracy"]["model"]["multiclass_brier"]=.1
        with self.assertRaisesRegex(ValueError,"FULL_AUDIT_SCORE_MISMATCH"):r.normalize(bad,"123","b"*40)
        no=fixture();no["scoreboard_reconciliation"]={"version":audit["version"],"status":"NO_EVALUATED_OUTCOMES","eligible":0,"matched":0,"counts":{},"independent_result_certification":False,"matched_accuracy":copy.deepcopy(no["accuracy"])}
        self.assertIsNone(r.normalize(no,"123","b"*40)["scoreboard_reconciliation"]["matched_accuracy"]["model"]["log_loss"])
        partial=copy.deepcopy(old);partial["scoreboard_reconciliation"]={**audit,"status":"RECONCILIATION_PARTIAL","matched":0,"counts":{"SCORE_DISAGREEMENT":1},"matched_accuracy":copy.deepcopy(no["accuracy"])}
        self.assertEqual(r.normalize(partial,"123","b"*40)["scoreboard_reconciliation"]["matched"],0)
    def test_main_only_publication(self):
        with patch.dict(r.os.environ,{"GITHUB_REF":"refs/pull/1/merge"}),patch.object(r.w,"D1") as db:
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY"):r.main()
            db.assert_not_called()
if __name__=="__main__":unittest.main()
