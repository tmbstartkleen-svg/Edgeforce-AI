"""V227: immutable aggregate receipts for completed prospective NFL collections."""
import datetime as dt
import json
import math
import os
import re
from pathlib import Path
import nflverse_warehouse as w
import prospective_nfl_research as p
import prospective_nfl_scoreboard as scoreboard

VERSION="prospective-nfl-receipt-v1"
SCHEMA="""CREATE TABLE IF NOT EXISTS prospective_nfl_receipts(
 receipt_sha TEXT PRIMARY KEY,finished_at TEXT NOT NULL,run_id TEXT NOT NULL,
 commit_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)))"""
INDEX="CREATE INDEX IF NOT EXISTS prospective_nfl_receipts_latest ON prospective_nfl_receipts(finished_at DESC,receipt_sha DESC)"
UNSCORED={"SOURCE_FIXTURE_MISSING_OR_OUT_OF_SCOPE","SCHEDULE_IDENTITY_CHANGED","AWAITING_RESULT","SETTLEMENT_BATCH_LIMIT"}
MAX_BYTES=16000

def require(ok,reason):
    if not ok:raise ValueError(reason)
def count(x):return type(x) is int and 0<=x<=p.MAX_LEDGER
def score(x,upper):return type(x) in (int,float) and math.isfinite(x) and 0<=x<=upper
def breakdown(value,keys):
    require(isinstance(value,dict) and set(value)<=set(keys) and all(count(v) for v in value.values()),"INVALID_BREAKDOWN")
    return dict(sorted(value.items()))
AUDIT_REASONS=set(["MISSING_REFERENCE","AMBIGUOUS_REFERENCE","SCOREBOARD_NOT_FOUND","AMBIGUOUS_SCOREBOARD","IDENTITY_DISAGREEMENT","UNMAPPED_TEAM","INVALID_SCHEDULE_TIMESTAMP","SCOREBOARD_NOT_FINAL","INVALID_RESULT_TIMESTAMP","INVALID_SCOREBOARD_SCORE","SCORE_DISAGREEMENT","AGREED"])
def normalize_audit(v,primary,fetched,finished):
    require(isinstance(v,dict) and v.get("version")==scoreboard.VERSION and v.get("independent_result_certification") is False,"INVALID_SCOREBOARD_AUDIT")
    n=primary["evaluated_games"];matched=v.get("matched");status=v.get("status")
    require(count(v.get("eligible")) and v["eligible"]==n and count(matched) and matched<=n and isinstance(status,str),"INVALID_AUDIT_COUNTS")
    counts=breakdown(v.get("counts"),AUDIT_REASONS)
    checked=None
    if status in ("RECONCILED_ALL","RECONCILIATION_PARTIAL"):
        require(n>0 and sum(counts.values())==n and counts.get("AGREED",0)==matched and (status=="RECONCILED_ALL")== (matched==n),"INVALID_AUDIT_ACCOUNTING")
        raw=v.get("checked_at")
        require(isinstance(raw,str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+00:00",raw) is not None,"INVALID_AUDIT_TIME")
        checked=p.iso(dt.datetime.fromisoformat(raw))
        require(fetched<=p.parse_time(checked)<=finished,"INVALID_AUDIT_TIME")
    else:
        require(status in ("AUDIT_UNAVAILABLE","AUDIT_SCOPE_LIMIT","NO_EVALUATED_OUTCOMES") and matched==0 and not counts and v.get("checked_at") is None and (status=="NO_EVALUATED_OUTCOMES")== (n==0),"INVALID_AUDIT_STATUS")
    a=v.get("matched_accuracy")
    require(isinstance(a,dict) and count(a.get("evaluated_games")) and a["evaluated_games"]==matched and a.get("brier_definition")==primary["brier_definition"] and a.get("log_loss_clip")==1e-6 and a.get("status")==("PROSPECTIVE_RESEARCH_SAMPLE" if matched>=100 else "INSUFFICIENT_PROSPECTIVE_SAMPLE"),"INVALID_MATCHED_ACCURACY")
    outcomes=breakdown(a.get("outcomes"),p.OUTCOMES)
    require(sum(outcomes.values())==matched and all(x<=primary["outcomes"].get(k,0) for k,x in outcomes.items()),"INVALID_MATCHED_OUTCOMES")
    metrics={}
    for key in ("model","baseline"):
        m=a.get(key)
        require(isinstance(m,dict) and set(m)=={"multiclass_brier","log_loss"} and (all(x is None for x in m.values()) if not matched else score(m["multiclass_brier"],2) and score(m["log_loss"],-math.log(1e-6)+1e-9)),"INVALID_MATCHED_SCORES")
        if matched==n:
            require(m==primary[key],"FULL_AUDIT_SCORE_MISMATCH")
        metrics[key]=m
    return {"version":scoreboard.VERSION,"status":status,"eligible":n,"matched":matched,"counts":counts,"checked_at":checked,"independent_result_certification":False,"matched_accuracy":{"evaluated_games":matched,**metrics,"outcomes":outcomes,"status":a["status"],"brier_definition":a["brier_definition"],"log_loss_clip":1e-6}}
def normalize(r,run_id,commit):
    require(isinstance(r,dict) and r.get("version")==p.VERSION and r.get("mode")=="collect" and r.get("result")=="COLLECTED","COLLECTION_NOT_SUCCESSFUL")
    require(r.get("research_only") is True and all(r.get(k) is False for k in ("production_forecast_authorized","model_authorized","actual_start_independently_certified","independent_result_certification","market_prices_used","deletion_authorized")),"INVALID_AUTHORIZATION")
    require(isinstance(run_id,str) and re.fullmatch(r"\d{1,20}",run_id) is not None and isinstance(commit,str) and re.fullmatch(r"[a-f0-9]{40}",commit) is not None,"INVALID_RELEASE_IDENTITY")
    require(r.get("source")==w.SCHEDULE_URL and p.sha(r.get("source_sha")),"INVALID_SOURCE")
    fetched=p.parse_time(r.get("source_fetched_at"));finished=p.parse_time(r.get("finished_at"))
    require(fetched<=finished and (finished-fetched).total_seconds()<=3600,"INVALID_COLLECTION_TIME")
    through=w.date_value(r.get("history_through"))
    require(through is not None and through<fetched.astimezone(p.ET).date(),"INVALID_HISTORY_SCOPE")
    fields=("history_games","eligible_candidates","locked_total","new_locked","lock_window_closed","outcome_revisions_total","new_outcomes","corrected_outcomes")
    require(all(count(r.get(k)) for k in fields),"INVALID_COUNTS")
    require(r["history_games"]>=p.MIN_HISTORY and r["new_locked"]<=min(r["locked_total"],r["eligible_candidates"],p.MAX_NEW) and r["lock_window_closed"]+r["new_locked"]<=p.MAX_NEW and r["corrected_outcomes"]<=r["new_outcomes"]<=min(r["outcome_revisions_total"],p.MAX_SETTLEMENTS),"INCONSISTENT_COUNTS")
    unscored=breakdown(r.get("unscored"),UNSCORED)
    a=r.get("accuracy")
    require(isinstance(a,dict) and count(a.get("evaluated_games")),"INVALID_ACCURACY")
    n=a["evaluated_games"]
    outcomes=breakdown(a.get("outcomes"),p.OUTCOMES)
    require(n+sum(unscored.values())==r["locked_total"] and sum(outcomes.values())==n and n<=r["outcome_revisions_total"],"COHORT_ACCOUNTING_MISMATCH")
    status="PROSPECTIVE_RESEARCH_SAMPLE" if n>=100 else "INSUFFICIENT_PROSPECTIVE_SAMPLE"
    require(a.get("status")==status and a.get("brier_definition")=="SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2" and a.get("log_loss_clip")==1e-6,"INVALID_ACCURACY_METHOD")
    metrics={}
    for k in ("model","baseline"):
        v=a.get(k)
        require(isinstance(v,dict) and set(v)=={"multiclass_brier","log_loss"},"INVALID_SCORE_FIELDS")
        require(all(x is None for x in v.values()) if not n else score(v["multiclass_brier"],2) and score(v["log_loss"],-math.log(1e-6)+1e-9),"INVALID_SCORE")
        metrics[k]=v
    receipt={"version":VERSION,"model_version":p.VERSION,"result":"COLLECTED","finished_at":r["finished_at"],
            "source_fetched_at":r["source_fetched_at"],"source_sha":r["source_sha"],"history_through":r["history_through"],
            "source":w.SCHEDULE_URL,"attribution":w.ATTRIBUTION,"run_id":run_id,"commit_sha":commit,
            **{k:r[k] for k in fields},"unscored":unscored,
            "accuracy":{"evaluated_games":n,**metrics,"outcomes":outcomes,"status":status,
                        "brier_definition":a["brier_definition"],"log_loss_clip":1e-6},
            "minimum_lock_lead_minutes":p.LOCK_LEAD_MIN,"research_only":True,"model_authorized":False,
            "forecast_authorized":False,"independent_result_certification":False,"actual_start_independently_certified":False}
    if "scoreboard_reconciliation" in r:
        receipt["scoreboard_reconciliation"]=normalize_audit(r["scoreboard_reconciliation"],receipt["accuracy"],fetched,finished)
    return receipt
def publish(db,receipt):
    data=w.stable(receipt);require(len(data.encode())<=MAX_BYTES,"RECEIPT_SIZE_LIMIT")
    digest=w.digest(receipt)
    db.capacity()
    db.sql([(SCHEMA,[]),(INDEX,[])],estimate=100)
    expected={"receipt_sha":digest,"finished_at":receipt["finished_at"],"run_id":receipt["run_id"],"commit_sha":receipt["commit_sha"],"payload":data}
    db.sql([("INSERT INTO prospective_nfl_receipts(receipt_sha,finished_at,run_id,commit_sha,payload) VALUES(?,?,?,?,?) ON CONFLICT(receipt_sha) DO NOTHING",list(expected.values()))],estimate=10)
    rows=db.sql([("SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM prospective_nfl_receipts WHERE receipt_sha=?",[digest])])[0]["results"]
    require(rows==[expected],"RECEIPT_READBACK_MISMATCH")
    return {"result":"VERIFIED_PROSPECTIVE_AGGREGATE_RECEIPT","receipt_sha":digest,"locked_total":receipt["locked_total"],"evaluated_games":receipt["accuracy"]["evaluated_games"],"forecast_authorized":False}
def main():
    require(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_PUBLICATION")
    file=Path("prospective-nfl-report.json");require(file.stat().st_size<=100000,"REPORT_SIZE_LIMIT")
    receipt=normalize(json.loads(file.read_text()),os.environ.get("GITHUB_RUN_ID",""),os.environ.get("GITHUB_SHA",""))
    print(json.dumps(publish(w.D1(),receipt),allow_nan=False))
if __name__=="__main__":main()
