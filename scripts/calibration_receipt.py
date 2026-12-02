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

def cricket_receipt(r,run_id,commit):
    import cricket_historical_calibration as cr
    import cricsheet_t20_preview as src
    check(isinstance(r,dict) and r.get("version")==cr.VERSION and r.get("mode")=="RETROSPECTIVE_RESEARCH_ONLY" and r.get("result")=="RETROSPECTIVE_EVALUATED","CRICKET_REPORT_VERSION")
    check(all(r.get(k) is False for k in ("forecast_authorized","model_authorized","point_in_time_certified","independent_result_verification")) and r.get("role_conditioned") is True and type(r.get("persisted_rows")) is int and r["persisted_rows"]==0,"CRICKET_AUTHORIZATION")
    check(isinstance(run_id,str) and re.fullmatch(r"\d{1,20}",run_id) and sha(commit,40),"RELEASE_IDENTITY_INVALID")
    cutoff,before,latest=(r.get(k) for k in ("cutoff","before","latest_source_game"))
    check(all(w.date_value(x) is not None for x in (cutoff,before,latest)) and (w.date_value(before)-w.date_value(cutoff)).days==729 and cutoff<=latest<before and r.get("retention_days")==730 and r.get("holdout_start")==cr.HOLDOUT.isoformat(),"CRICKET_SCOPE")
    finished=timestamp(r.get("finished_at"))
    check(finished[:10]>=before and r.get("source")=="https://cricsheet.org/" and r.get("license")==src.LICENSE and r.get("attribution")==src.ATTRIBUTION and sha(r.get("evaluation_digest")),"CRICKET_SOURCE")
    check(all(r.get(k)==v for k,v in (("window_role_games",cr.WINDOW),("min_player_observations",cr.MIN_PLAYER),("min_phase_coverage",cr.MIN_COVERAGE),("min_population_observations",cr.MIN_POOL),("population_shrinkage",cr.SHRINK))),"CRICKET_PROTOCOL")
    assets=r.get("sources")
    check(isinstance(assets,dict) and set(assets)==set(src.SOURCES),"CRICKET_ASSETS")
    sources={}
    for league,a in assets.items():
        check(isinstance(a,dict) and a.get("url")==src.SOURCES[league][1] and sha(a.get("archive_sha256")) and sha(a.get("evaluation_digest")),"CRICKET_ASSET_IDENTITY")
        q=a.get("quality");check(isinstance(q,dict),"CRICKET_QUALITY")
        games,rows=q.get("accepted_games"),q.get("player_game_rows")
        check(integer(games) and 0<games<=2500 and integer(rows) and games<=rows<=games*40 and w.date_value(a.get("latest_accepted_date")) is not None and cutoff<=a["latest_accepted_date"]<before,"CRICKET_SOURCE_COUNTS")
        sources[league]={"games":games,"rows":rows,"latest":a["latest_accepted_date"],"sha256":a["archive_sha256"]}
    source_games=sum(x["games"] for x in sources.values());source_rows=sum(x["rows"] for x in sources.values())
    check(r.get("source_games")==source_games and r.get("source_player_rows")==source_rows and max(x["latest"] for x in sources.values())==latest,"CRICKET_SOURCE_ACCOUNTING")
    reasons={"ROLE_NOT_OBSERVED","PHASE_NOT_OBSERVED","INSUFFICIENT_PLAYER_HISTORY","INSUFFICIENT_POPULATION_HISTORY"}
    model_map={"personal":"empirical","smoothed":"smoothed","population":"population","population_shrunk":"population_shrunk","neutral":"neutral"}
    def group(s,max_games,max_rows,keep_bins):
        check(isinstance(s,dict),"CRICKET_GROUP")
        n,g,p,recorded,role,observed=(s.get(k) for k in ("evaluated_player_games","distinct_games","distinct_players","holdout_recorded_rows","holdout_role_eligible_rows","holdout_observed_target_rows"))
        check(all(integer(x) for x in (n,g,p,recorded,role,observed)) and n<=observed<=role<=recorded<=max_rows and g<=min(n,max_games) and p<=n and (not n or (g>0 and p>0)),"CRICKET_GROUP_COUNTS")
        skip=s.get("skipped")
        check(isinstance(skip,dict) and set(skip)<=reasons and all(integer(v) for v in skip.values()) and n+sum(skip.values())==recorded and skip.get("ROLE_NOT_OBSERVED",0)==recorded-role and skip.get("PHASE_NOT_OBSERVED",0)==role-observed,"CRICKET_COHORT_ACCOUNTING")
        coverage=s.get("evaluation_coverage")
        check(coverage is None if not observed else number(coverage,0,1) and abs(coverage-n/observed)<1e-12,"CRICKET_COVERAGE")
        status="RETROSPECTIVE_REVIEW_ONLY" if n>=cr.MIN_EVALUATIONS and g>=cr.MIN_GAMES else "INSUFFICIENT_RESEARCH_SAMPLE"
        check(s.get("status")==status,"CRICKET_STATUS")
        first,last=s.get("first_evaluation"),s.get("last_evaluation")
        check((first is None and last is None) if not n else bool(w.date_value(first) and w.date_value(last) and max(cutoff,cr.HOLDOUT.isoformat())<=first<=last<before),"CRICKET_DATES")
        raw=s.get("models");check(isinstance(raw,dict) and set(raw)==set(cr.MODELS),"CRICKET_MODELS")
        models={name:probability_model(raw[src],n) for name,src in model_map.items()}
        if not keep_bins:
            for model in models.values():model.pop("bins")
        return {"evaluations":n,"games":g,"players":p,"recorded":recorded,"role_eligible":role,"observed":observed,"coverage":coverage,"first":first,"last":last,"status":status,"skipped":skip,"models":models}
    targets=r.get("targets");check(isinstance(targets,dict) and set(targets)==set(cr.TARGETS),"CRICKET_TARGETS")
    metrics={}
    for key,t in targets.items():
        role,metric,phase,line=cr.TARGETS[key]
        check(isinstance(t,dict) and (t.get("role"),t.get("metric"),t.get("phase"),t.get("fixed_statistical_threshold"))==(role,metric,phase,line) and isinstance(t.get("by_league"),dict) and set(t["by_league"])==set(sources),"CRICKET_TARGET_PROTOCOL")
        all_=group(t["overall"],source_games,source_rows,True)
        by={k:group(t["by_league"][k],v["games"],v["rows"],False) for k,v in sources.items()}
        check(all(sum(x[k] for x in by.values())==all_[k] for k in ("evaluations","games","recorded","role_eligible","observed")),"CRICKET_LEAGUE_ACCOUNTING")
        check(all(sum(x["skipped"].get(k,0) for x in by.values())==all_["skipped"].get(k,0) for k in reasons),"CRICKET_SKIP_ACCOUNTING")
        if all_["evaluations"]:
            for name in model_map:
                for metric_name in ("brier","log_loss","mean_probability","observed_rate"):
                    weighted=sum(x["evaluations"]*x["models"][name][metric_name] for x in by.values() if x["evaluations"])/all_["evaluations"]
                    check(abs(weighted-all_["models"][name][metric_name])<1e-10,"CRICKET_SCORE_ACCOUNTING")
        metrics[key]={**all_,"role":role,"metric":metric,"phase":phase,"threshold":line,"by_league":by}
    return {"version":VERSION,"sport":"cricket","evaluation_version":cr.VERSION,"result":r["result"],"finished_at":finished,"cutoff":cutoff,"before":before,
        "source_games":source_games,"source_player_rows":source_rows,"latest_source_game":latest,"sources":sources,"source_hashes":[sources[k]["sha256"] for k in sorted(sources)],
        "evaluation_digest":r["evaluation_digest"],"run_id":run_id,"commit_sha":commit,"point_in_time_certified":False,"forecast_authorized":False,"model_authorized":False,
        "role_conditioned":True,"baseline_rule":"FIXED_STATISTICAL_THRESHOLD; STRICTLY_PRIOR_SAME_COMPETITION_POPULATION","attribution":src.ATTRIBUTION,"metrics":metrics}

def normalize(sport,r,run_id,commit):
    if sport=="cricket":return cricket_receipt(r,run_id,commit)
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
    parser=argparse.ArgumentParser();parser.add_argument("sport",choices=(*MODELS,"cricket"));a=parser.parse_args()
    check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_PUBLICATION")
    file=Path(a.sport+"-historical-calibration.json")
    check(file.stat().st_size<=1_000_000,"REPORT_SIZE_LIMIT")
    report=json.loads(file.read_text())
    receipt=normalize(a.sport,report,os.environ.get("GITHUB_RUN_ID",""),os.environ.get("GITHUB_SHA",""))
    print(json.dumps(publish(w.D1(),receipt)))
if __name__=="__main__":main()
