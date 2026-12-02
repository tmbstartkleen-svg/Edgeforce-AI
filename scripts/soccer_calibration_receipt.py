"""V228: publish bounded, immutable soccer historical research aggregates."""
import datetime as dt
import math
import json
import os
import re
from pathlib import Path
import nflverse_warehouse as w
import openfootball_warehouse as s
import soccer_historical_calibration as c

VERSION="soccer-calibration-receipt-v1"
MAX_BYTES=64000
LEAGUES={x[0] for x in s.LEAGUES.values()}
SCHEMA="""CREATE TABLE IF NOT EXISTS soccer_calibration_receipts(
 receipt_sha TEXT PRIMARY KEY,finished_at TEXT NOT NULL,run_id TEXT NOT NULL,
 commit_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)))"""
INDEX="CREATE INDEX IF NOT EXISTS soccer_calibration_receipts_latest ON soccer_calibration_receipts(finished_at DESC,receipt_sha DESC)"
REASONS={"TARGET_MISSING","INSUFFICIENT_LEAGUE_OR_STATE_HISTORY","INSUFFICIENT_VENUE_TEAM_HISTORY"}
def check(ok,reason):
    if not ok:raise ValueError(reason)
def count(x):return type(x) is int and 0<=x<=s.MAX_ACTIVE
def finite(x,high):return type(x) in (int,float) and math.isfinite(x) and 0<=x<=high
def date(x):return w.date_value(x)
def normalize_group(g,cutoff,before,min_sample,source_games):
    check(isinstance(g,dict),"GROUP_SCHEMA")
    n,h,o=(g.get(k) for k in ("evaluated_matches","holdout_matches","observed_targets"))
    check(all(count(v) for v in (n,h,o)) and n<=o<=h<=source_games,"GROUP_COUNTS")
    skip=g.get("skipped")
    check(isinstance(skip,dict) and set(skip)<=REASONS and all(count(v) for v in skip.values()) and n+sum(skip.values())==h and skip.get("TARGET_MISSING",0)==h-o,"COHORT_ACCOUNTING")
    coverage=g.get("evaluation_coverage")
    check((coverage is None) if not o else finite(coverage,1) and abs(coverage-n/o)<1e-12,"GROUP_COVERAGE")
    first,last=g.get("first_evaluation"),g.get("last_evaluation")
    check((first is None and last is None) if not n else bool(date(first) and date(last) and max(cutoff,c.HOLDOUT.isoformat())<=first<=last<before),"GROUP_DATE_SCOPE")
    status="RETROSPECTIVE_REVIEW_ONLY" if n>=min_sample else "INSUFFICIENT_RESEARCH_SAMPLE"
    check(g.get("status")==status,"GROUP_STATUS")
    models=g.get("models")
    check(isinstance(models,dict) and set(models)==set(c.MODELS),"MODEL_SET")
    compact={}
    for name,m in models.items():
        check(isinstance(m,dict),"MODEL_SCHEMA")
        scores={k:m.get(k) for k in ("multiclass_brier","log_loss","classwise_ece")}
        check(all(v is None for v in scores.values()) if not n else finite(scores["multiclass_brier"],2) and finite(scores["log_loss"],-math.log(1e-9)+1e-9) and finite(scores["classwise_ece"],1),"MODEL_SCORE")
        classes=m.get("classes")
        check(isinstance(classes,dict) and set(classes)==(set(c.LABELS) if n else set()),"CLASS_SET")
        for label,b in classes.items():
            bins=b.get("bins")
            check(isinstance(bins,list) and len(bins)==10 and all(isinstance(v,dict) and count(v.get("n")) and v.get("lower")==i/10 and v.get("upper")== (i+1)/10 for i,v in enumerate(bins)) and sum(v["n"] for v in bins)==n,"BIN_ACCOUNTING")
            for v in bins:
                check((v.get("mean_probability") is None and v.get("observed_rate") is None) if not v["n"] else finite(v.get("mean_probability"),1) and finite(v.get("observed_rate"),1),"BIN_VALUE")
        compact[name]=scores
    return {"evaluated":n,"holdout":h,"observed":o,"coverage":coverage,"first":first,"last":last,"status":status,"skipped":skip,"models":compact}
def normalize(r,run_id,commit):
    check(isinstance(r,dict) and r.get("version")==c.VERSION and r.get("mode")=="RETROSPECTIVE_RESEARCH_ONLY" and r.get("result")=="RETROSPECTIVE_EVALUATED","REPORT_VERSION_OR_RESULT")
    check(all(r.get(k) is False for k in ("point_in_time_certified","independent_score_verification","live_feed","forecast_authorized","model_authorized")) and type(r.get("persisted_rows")) is int and r["persisted_rows"]==0,"REPORT_AUTHORIZATION")
    check(r.get("source")=="openfootball/football.json" and r.get("license")==s.LICENSE and r.get("retention_days")==730 and r.get("holdout_start")==c.HOLDOUT.isoformat() and r.get("brier_definition")=="SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2" and s.sha(r.get("evaluation_digest")),"REPORT_SOURCE_SCOPE")
    check(isinstance(run_id,str) and re.fullmatch(r"\d{1,20}",run_id) and isinstance(commit,str) and re.fullmatch(r"[a-f0-9]{40}",commit),"RELEASE_IDENTITY")
    cutoff,before,latest=(r.get(k) for k in ("cutoff","before","latest_source_game"))
    check(all(date(x) for x in (cutoff,before,latest)) and (date(before)-date(cutoff)).days==729 and cutoff<=latest<before,"REPORT_DATES")
    finished=dt.datetime.fromisoformat(r["finished_at"])
    check(finished.tzinfo is not None and finished.astimezone(dt.timezone.utc).date()>=date(before),"REPORT_TIME")
    n,h=r.get("source_games"),r.get("source_half_time_games")
    check(count(n) and count(h) and 0<h<=n,"SOURCE_COUNTS")
    assets=r.get("source_assets")
    check(isinstance(assets,list) and 1<=len(assets)<=15,"SOURCE_ASSETS")
    expected={s.source_url(year,league):(s.LEAGUES[league][0],s.season_name(year)) for year in s.seasons(date(cutoff),date(before)) for league in s.LEAGUES}
    seen=set();source_counts={k:0 for k in LEAGUES};half_counts={k:0 for k in LEAGUES};latest_dates=[]
    for a in assets:
        url=a.get("url");league=a.get("league");season=a.get("season")
        check(url in expected and expected[url]==(league,season) and url not in seen and s.sha(a.get("sha256")),"SOURCE_ASSET_IDENTITY")
        q=a.get("quality")
        check(isinstance(q,dict),"SOURCE_QUALITY")
        accepted,halves=q.get("ACCEPTED",0),q.get("ACCEPTED_HALF_TIME",0)
        check(count(accepted) and count(halves) and halves<=accepted,"SOURCE_ASSET_COUNTS")
        seen.add(url);source_counts[league]+=accepted;half_counts[league]+=halves
        d=a.get("latest_scored_date")
        check(bool(date(d) and cutoff<=d<before) if accepted else d is None,"ASSET_DATE_SCOPE")
        if d:latest_dates.append(d)
    check(seen==set(expected) and sum(source_counts.values())==n and sum(half_counts.values())==h and max(latest_dates)==latest,"SOURCE_ACCOUNTING")
    targets=r.get("targets");check(isinstance(targets,dict) and set(targets)==set(c.TARGETS),"TARGET_SET")
    normalized={}
    for target,t in targets.items():
        timing="CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME" if target=="halftime_conditional_full_time" else "PREGAME_HISTORICAL_REPLAY"
        check(t.get("timing")==timing and isinstance(t.get("by_league"),dict) and set(t["by_league"])==LEAGUES,"TARGET_TIMING_OR_LEAGUES")
        overall=normalize_group(t["overall"],cutoff,before,200,n)
        by={k:normalize_group(v,cutoff,before,50,source_counts[k]) for k,v in t["by_league"].items()}
        check(all(sum(v[k] for v in by.values())==overall[k] for k in ("evaluated","holdout","observed")),"LEAGUE_ACCOUNTING")
        check(all(v["observed"]<=half_counts[k] for k,v in by.items()) if target!="full_time" else overall["observed"]==overall["holdout"],"PERIOD_COVERAGE")
        if overall["evaluated"]:
            for model in c.MODELS:
                for metric in ("multiclass_brier","log_loss","classwise_ece"):
                    # ECE is nonlinear across groups and cannot be averaged.
                    if metric=="classwise_ece":continue
                    weighted=sum(v["evaluated"]*v["models"][model][metric] for v in by.values() if v["evaluated"])/overall["evaluated"]
                    check(abs(weighted-overall["models"][model][metric])<1e-10,"LEAGUE_SCORE_ACCOUNTING")
        normalized[target]={"timing":timing,"overall":overall,"by_league":by}
    return {"version":VERSION,"evaluation_version":c.VERSION,"result":r["result"],"finished_at":finished.astimezone(dt.timezone.utc).isoformat(timespec="seconds"),
            "run_id":run_id,"commit_sha":commit,"source":r["source"],"license":s.LICENSE,"cutoff":cutoff,"before":before,"latest_source_game":latest,
            "source_games":n,"source_half_time_games":h,"source_by_league":{k:{"matches":source_counts[k],"halftime":half_counts[k]} for k in sorted(LEAGUES)},
            "source_assets":[{"url":a["url"],"sha256":a["sha256"]} for a in assets],"evaluation_digest":r["evaluation_digest"],
            "targets":normalized,"point_in_time_certified":False,"independent_score_verification":False,"live_feed":False,"model_authorized":False,"forecast_authorized":False}
def publish(db,receipt):
    payload=w.stable(receipt);check(len(payload.encode())<=MAX_BYTES,"RECEIPT_SIZE_LIMIT")
    digest=w.digest(receipt);db.capacity()
    db.sql([(SCHEMA,[]),(INDEX,[])],estimate=100)
    expected={"receipt_sha":digest,"finished_at":receipt["finished_at"],"run_id":receipt["run_id"],"commit_sha":receipt["commit_sha"],"payload":payload}
    db.sql([("INSERT INTO soccer_calibration_receipts(receipt_sha,finished_at,run_id,commit_sha,payload) VALUES(?,?,?,?,?) ON CONFLICT(receipt_sha) DO NOTHING",list(expected.values()))],estimate=10)
    rows=db.sql([("SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM soccer_calibration_receipts WHERE receipt_sha=?",[digest])])[0]["results"]
    check(rows==[expected],"RECEIPT_READBACK_MISMATCH")
    return {"result":"VERIFIED_SOCCER_AGGREGATE_RECEIPT","receipt_sha":digest,"source_games":receipt["source_games"],"forecast_authorized":False}
def main():
    check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_PUBLICATION")
    path=Path("soccer-historical-calibration.json");check(path.stat().st_size<=2_000_000,"REPORT_SIZE_LIMIT")
    receipt=normalize(json.loads(path.read_text()),os.environ.get("GITHUB_RUN_ID",""),os.environ.get("GITHUB_SHA",""))
    print(json.dumps(publish(w.D1(),receipt),allow_nan=False))
if __name__=="__main__":main()
