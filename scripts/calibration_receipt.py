"""V223: publish compact, immutable, historical-only calibration receipts."""
import argparse
import datetime as dt
import hashlib
import json
import math
import os
import re
from pathlib import Path
import nflverse_warehouse as w
import nfl_historical_calibration as nfl
import mlb_historical_calibration as mlb

VERSION="calibration-receipt-v1"
SCHEMA="""CREATE TABLE IF NOT EXISTS historical_calibration_receipts(
 sport TEXT NOT NULL,receipt_sha TEXT NOT NULL,finished_at TEXT NOT NULL,
 run_id TEXT NOT NULL,commit_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(sport,receipt_sha))"""
INDEX="CREATE INDEX IF NOT EXISTS historical_calibration_latest ON historical_calibration_receipts(sport,finished_at DESC,receipt_sha DESC)"
MAX_BYTES=120000
MODELS={"nfl":{"personal":"empirical","smoothed":"laplace_smoothed","neutral":"neutral_baseline"},
        "mlb":{"personal":"empirical","smoothed":"smoothed","population":"population","population_shrunk":"population_shrunk","neutral":"neutral"}}

def check(ok,reason):
    if not ok:raise ValueError(reason)
def integer(v):return type(v) is int and v>=0
def number(v,lo=0,hi=None):return type(v) in (int,float) and math.isfinite(v) and v>=lo and (hi is None or v<=hi)
def sha(v,n=64):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{"+str(n)+"}",v) is not None
def timestamp(v):
    check(isinstance(v,str),"RECEIPT_TIME_INVALID")
    try:t=dt.datetime.fromisoformat(v)
    except ValueError:raise ValueError("RECEIPT_TIME_INVALID") from None
    check(t.tzinfo is not None,"RECEIPT_TIME_INVALID")
    return t.astimezone(dt.timezone.utc).isoformat(timespec="seconds")
def probability_model(raw,n):
    check(isinstance(raw,dict),"MODEL_SCHEMA")
    result={k:raw.get(k) for k in ("brier","log_loss","ece","mean_probability","observed_rate")}
    for k,v in result.items():
        check(v is None if not n else number(v,0,None if k=="log_loss" else 1),"MODEL_VALUE_INVALID")
    bins=raw.get("bins")
    check(isinstance(bins,list) and len(bins)==(10 if n else 0),"CALIBRATION_BIN_COUNT")
    compact=[];total=0
    for i,b in enumerate(bins):
        check(isinstance(b,dict) and b.get("lower")==i/10 and b.get("upper")== (i+1)/10 and integer(b.get("n")),"CALIBRATION_BIN_INVALID")
        k=b["n"];p=b.get("mean_probability");a=b.get("observed_rate")
        check((number(p,0,1) and number(a,0,1)) if k else p is None and a is None,"CALIBRATION_BIN_VALUE")
        total+=k;compact.append({"lower":b["lower"],"upper":b["upper"],"n":k,"mean_probability":p,"observed_rate":a})
    check(total==n,"CALIBRATION_BIN_TOTAL")
    result["bins"]=compact
    return result

def normalize(sport,r,run_id,commit):
    check(sport in MODELS and isinstance(r,dict),"SPORT_OR_REPORT_INVALID")
    check(isinstance(run_id,str) and re.fullmatch(r"[0-9]{1,20}",run_id) is not None and sha(commit,40),"RELEASE_IDENTITY_INVALID")
    check(r.get("version")== (nfl.VERSION if sport=="nfl" else mlb.VERSION) and r.get("mode")=="RETROSPECTIVE_RESEARCH_ONLY","REPORT_VERSION")
    check(all(r.get(k) is False for k in ("forecast_authorized","model_authorized","point_in_time_certified")),"REPORT_AUTHORIZATION_INVALID")
    result=r.get("result")
    check(result=="RETROSPECTIVE_EVALUATED" or (sport=="mlb" and result=="NO_ELIGIBLE_HISTORICAL_GAMES"),"REPORT_NOT_EVALUATED")
    finished=timestamp(r.get("finished_at"))
    cutoff=r.get("cutoff");before=r.get("before")
    check(w.date_value(cutoff) is not None and w.date_value(before) is not None and cutoff<before,"REPORT_SCOPE_INVALID")
    check(r.get("retention_days")==730,"REPORT_RETENTION_INVALID")
    source_games=r.get("source_games_with_stats" if sport=="nfl" else "source_games")
    source_rows=r.get("source_player_rows" if sport=="nfl" else "source_player_game_rows")
    check(integer(source_games) and integer(source_rows),"REPORT_SOURCE_COUNTS")
    if result=="RETROSPECTIVE_EVALUATED":
        check(source_games>0 and source_rows>0 and sha(r.get("evaluation_digest")),"REPORT_SOURCE_EVIDENCE")
    else:check(source_games==0 and source_rows==0,"EMPTY_REPORT_CONFLICT")
    out={"version":VERSION,"sport":sport,"evaluation_version":r["version"],"result":result,
         "finished_at":finished,"cutoff":cutoff,"before":before,"source_games":source_games,"source_player_rows":source_rows,
         "evaluation_digest":r.get("evaluation_digest"),"run_id":run_id,"commit_sha":commit,
         "point_in_time_certified":False,"forecast_authorized":False,"model_authorized":False,
         "baseline_rule":"PRIOR_MEDIAN_HALF_INTEGER; NEUTRAL_0.5" if sport=="nfl" else "FIXED_STATISTICAL_THRESHOLD; STRICTLY_PRIOR_POPULATION",
         "attribution":w.ATTRIBUTION if sport=="nfl" else mlb.r.NOTICE,"metrics":{}}
    if sport=="nfl":
        assets=r.get("assets")
        check(isinstance(assets,list) and 1<=len(assets)<=5 and all(isinstance(a,dict) and sha(a.get("sha256")) for a in assets),"SOURCE_HASH_INVALID")
        out["source_hashes"]=[a["sha256"] for a in assets]
    else:
        check(sha(r.get("source_sha")),"SOURCE_HASH_INVALID");out["source_hashes"]=[r["source_sha"]]
    if result!="RETROSPECTIVE_EVALUATED":return out
    metrics=r.get("metrics")
    check(isinstance(metrics,dict) and set(metrics)==set(nfl.ROLES if sport=="nfl" else mlb.TARGETS),"METRIC_SET_INVALID")
    for key,s in metrics.items():
        n=s.get("evaluated_player_games");g=s.get("distinct_games");players=s.get("distinct_players")
        check(all(integer(x) for x in (n,g,players)) and g<=min(n,source_games) and players<=n and n<=source_rows,"METRIC_COUNTS_INVALID")
        check(s.get("status") in ("RETROSPECTIVE_REVIEW_ONLY","INSUFFICIENT_RESEARCH_SAMPLE"),"METRIC_STATUS_INVALID")
        first=s.get("first_evaluation");last=s.get("last_evaluation")
        check((w.date_value(first) is not None and w.date_value(last) is not None and cutoff<=first<=last<before) if n else first is None and last is None,"METRIC_SCOPE_INVALID")
        origin=s if sport=="nfl" else s.get("models")
        check(isinstance(origin,dict),"MODEL_SET_INVALID")
        models={name:probability_model(origin.get(src),n) for name,src in MODELS[sport].items()}
        coverage=s.get("evaluation_coverage_of_observed_targets") if sport=="mlb" else None
        check(coverage is None or number(coverage,0,1),"METRIC_COVERAGE_INVALID")
        out["metrics"][key]={"evaluations":n,"games":g,"players":players,"first":first,"last":last,"status":s["status"],
                             "coverage":coverage,"models":models}
    return out

def publish(db,receipt):
    data=w.stable(receipt);raw=data.encode()
    check(len(raw)<=MAX_BYTES,"RECEIPT_SIZE_LIMIT")
    digest=hashlib.sha256(raw).hexdigest()
    db.capacity()
    db.sql([(SCHEMA,[]),(INDEX,[])],estimate=100)
    key=[receipt["sport"],digest]
    db.sql([("INSERT INTO historical_calibration_receipts(sport,receipt_sha,finished_at,run_id,commit_sha,payload) VALUES(?,?,?,?,?,?) ON CONFLICT(sport,receipt_sha) DO NOTHING",
             key+[receipt["finished_at"],receipt["run_id"],receipt["commit_sha"],data])],estimate=10)
    rows=db.sql([("SELECT sport,receipt_sha,finished_at,run_id,commit_sha,payload FROM historical_calibration_receipts WHERE sport=? AND receipt_sha=?",key)])[0]["results"]
    check(rows==[{"sport":key[0],"receipt_sha":digest,"finished_at":receipt["finished_at"],"run_id":receipt["run_id"],"commit_sha":receipt["commit_sha"],"payload":data}],"RECEIPT_READBACK_MISMATCH")
    return {"sport":key[0],"receipt_sha":digest,"bytes":len(raw),"result":"VERIFIED_AGGREGATE_RECEIPT","forecast_authorized":False}

def main():
    parser=argparse.ArgumentParser();parser.add_argument("sport",choices=tuple(MODELS));a=parser.parse_args()
    check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_PUBLICATION")
    file=Path(a.sport+"-historical-calibration.json")
    check(file.stat().st_size<=1_000_000,"REPORT_SIZE_LIMIT")
    report=json.loads(file.read_text())
    receipt=normalize(a.sport,report,os.environ.get("GITHUB_RUN_ID",""),os.environ.get("GITHUB_SHA",""))
    print(json.dumps(publish(w.D1(),receipt)))
if __name__=="__main__":main()
