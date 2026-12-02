"""Daily bounded pilot source-health receipt. Operational metadata only."""
import datetime as dt
import json
import os
import re
import urllib.request
from pathlib import Path
import nflverse_warehouse as w

VERSION="source-health-v1"
API="https://api.github.com/repos/tmbstartkleen-svg/Edgeforce-AI"
WORKFLOWS={
 "nfl_full":("nflverse-warehouse.yml","collect"),
 "nfl_clock":("nflverse-player-timelines.yml","collect"),
 "mlb_full":("retrosheet-warehouse.yml","collect"),
 "mlb_innings":("retrosheet-inning-warehouse.yml","collect"),
 "soccer":("openfootball-warehouse.yml","collect"),
 "cricket":("cricsheet-warehouse.yml","collect"),
 "prospective_nfl":("prospective-nfl-research.yml","collect"),
 "capacity":("warehouse-capacity.yml","audit"),
}
LANES={
 "nfl_full":({"nflverse_games"},"SELECT game_date AS day,player_count AS declared,collected_at AS collected FROM nflverse_games WHERE verification='VERIFIED'"),
 "nfl_clock":({"nflverse_timeline_games","nflverse_games"},"SELECT t.game_date AS day,t.row_count AS declared,t.collected_at AS collected FROM nflverse_timeline_games t JOIN nflverse_games g ON g.game_id=t.game_id AND g.game_date=t.game_date AND g.snapshot_hash=t.weekly_snapshot_hash WHERE t.verification='VERIFIED' AND g.verification='VERIFIED'"),
 "mlb_full":({"retrosheet_active_games","retrosheet_game_revisions"},"SELECT g.game_date AS day,g.player_count AS declared,g.collected_at AS collected FROM retrosheet_active_games a JOIN retrosheet_game_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date WHERE g.verification='VERIFIED'"),
 "mlb_innings":({"retrosheet_active_innings","retrosheet_active_games","retrosheet_inning_revisions","retrosheet_game_revisions"},"SELECT t.game_date AS day,t.row_count AS declared,t.collected_at AS collected FROM retrosheet_active_innings i JOIN retrosheet_active_games a ON i.game_id=a.game_id AND i.parent_snapshot_hash=a.snapshot_hash JOIN retrosheet_game_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date JOIN retrosheet_inning_revisions t ON t.game_id=i.game_id AND t.parent_snapshot_hash=i.parent_snapshot_hash AND t.timeline_hash=i.timeline_hash AND t.game_date=a.game_date WHERE t.verification='VERIFIED' AND g.verification='VERIFIED'"),
 "soccer":({"openfootball_active_matches","openfootball_match_revisions"},"SELECT g.game_date AS day,0 AS declared,g.collected_at AS collected FROM openfootball_active_matches a JOIN openfootball_match_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date WHERE g.verification='VERIFIED'"),
 "cricket":({"cricsheet_active_matches","cricsheet_match_revisions"},"SELECT g.game_date AS day,g.player_count AS declared,g.collected_at AS collected FROM cricsheet_active_matches a JOIN cricsheet_match_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date WHERE g.verification='VERIFIED'"),
}
SCHEMA="""CREATE TABLE IF NOT EXISTS source_health_receipts(
 receipt_sha TEXT PRIMARY KEY,finished_at TEXT NOT NULL,run_id TEXT NOT NULL,
 commit_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)))"""
INDEX="CREATE INDEX IF NOT EXISTS source_health_latest ON source_health_receipts(finished_at DESC,receipt_sha DESC)"
STATES={"queued","in_progress","completed","waiting","requested","pending"}
CONCLUSIONS={"success","failure","cancelled","skipped","timed_out","action_required","neutral","stale","startup_failure"}
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise ValueError("GITHUB_REDIRECT")
def check(ok,reason):
    if not ok:raise ValueError(reason)
def count(x,hi):return type(x) is int and 0<=x<=hi
def stamp(x):
    check(isinstance(x,str),"TIMESTAMP")
    value=dt.datetime.fromisoformat(x.replace("Z","+00:00"))
    check(value.tzinfo is not None,"TIMESTAMP")
    return value.astimezone(dt.timezone.utc)
def api(path,token):
    allowed={"/actions/workflows/"+f+"/runs?branch=main&per_page=10" for f,_ in WORKFLOWS.values()}
    check(path in allowed or re.fullmatch(r"/actions/runs/\d+/jobs\?per_page=100&filter=latest",path),"GITHUB_PATH")
    req=urllib.request.Request(API+path,headers={"Authorization":"Bearer "+token,"Accept":"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"EdgeForce-Source-Health"})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=10) as response:
        raw=response.read(2_000_001)
    check(len(raw)<=2_000_000,"GITHUB_RESPONSE_LIMIT")
    return json.loads(raw)
def workflow_health(spec,fetch,now):
    filename,job_name=spec
    ambiguous_manual=filename in {"nflverse-warehouse.yml","nflverse-player-timelines.yml","retrosheet-warehouse.yml","retrosheet-inning-warehouse.yml"}
    runs=fetch("/actions/workflows/"+filename+"/runs?branch=main&per_page=10").get("workflow_runs")
    check(isinstance(runs,list) and len(runs)<=10,"RUN_LIST")
    selected=[]
    for r in runs:
        if r.get("event") not in ("schedule","push","workflow_dispatch") or r.get("head_branch")!="main":continue
        check(type(r.get("id")) is int and r["id"]>0 and r.get("status") in STATES and (r.get("conclusion") is None or r["conclusion"] in CONCLUSIONS),"RUN_IDENTITY")
        stamp(r["created_at"]);selected.append(r)
    selected.sort(key=lambda r:(stamp(r["created_at"]),r["id"]),reverse=True)
    latest=None;successful=None;preview_count=0;inspected=0
    for r in selected:
        data=fetch(f"/actions/runs/{r['id']}/jobs?per_page=100&filter=latest")
        jobs=data.get("jobs");inspected+=1
        check(isinstance(jobs,list) and len(jobs)<=100 and data.get("total_count")==len(jobs),"JOB_LIST")
        target=[j for j in jobs if j.get("name")==job_name]
        check(len(target)<=1,"DUPLICATE_TARGET_JOB")
        j=target[0] if target else None
        if j and j.get("conclusion")=="skipped" and r["event"]=="workflow_dispatch" and r.get("conclusion")=="success":
            preview_count+=1;continue
        if j:check(j.get("status") in STATES and (j.get("conclusion") is None or j["conclusion"] in CONCLUSIONS),"JOB_STATE")
        attempt={"run_id":r["id"],"event":r["event"],"created_at":r["created_at"],"run_status":r["status"],"run_conclusion":r.get("conclusion"),
                 "job_status":j["status"] if j else None,"job_conclusion":j.get("conclusion") if j else None,"job_completed_at":j.get("completed_at") if j else None}
        manual_unknown=ambiguous_manual and r["event"]=="workflow_dispatch" and j is not None and j.get("conclusion")=="success"
        if latest is None:
            latest=attempt
            if manual_unknown:latest["manual_mode_unverified"]=True
        if j and j.get("status")=="completed" and j.get("conclusion")=="success" and not manual_unknown:
            ended=stamp(j["completed_at"]);check(ended<=now+dt.timedelta(minutes=5),"FUTURE_JOB")
            successful=attempt;break
    if latest is None:state="NO_COLLECTION_ATTEMPT"
    elif latest.get("manual_mode_unverified"):state="MANUAL_MODE_UNVERIFIED"
    elif latest["job_conclusion"]=="success":state="COLLECTION_SUCCEEDED"
    elif latest["job_conclusion"] in ("failure","timed_out","startup_failure"):state="COLLECTION_FAILED"
    elif latest["run_status"]!="completed":state="COLLECTION_PENDING"
    else:state="COLLECTION_NOT_COMPLETED"
    age=None if successful is None else max(0,(now-stamp(successful["job_completed_at"])).total_seconds()/3600)
    return {"status":state,"latest":latest,"last_success":successful,"last_success_age_hours":age,
            "success_stale":None if age is None else age>36,"inspected_runs":inspected,"manual_skips_excluded":preview_count}
def timeline_catchup(fetch,now):
    """A successful named release step is distinct from a scheduled timeline job."""
    runs=fetch("/actions/workflows/nflverse-warehouse.yml/runs?branch=main&per_page=10").get("workflow_runs")
    check(isinstance(runs,list) and len(runs)<=10,"RUN_LIST")
    for r in sorted((x for x in runs if x.get("event")=="push" and x.get("head_branch")=="main"),key=lambda x:(stamp(x["created_at"]),x["id"]),reverse=True):
        check(type(r.get("id")) is int and r["id"]>0,"RUN_IDENTITY")
        data=fetch(f"/actions/runs/{r['id']}/jobs?per_page=100&filter=latest")
        jobs=data.get("jobs")
        check(isinstance(jobs,list) and len(jobs)<=100 and data.get("total_count")==len(jobs),"JOB_LIST")
        selected=[j for j in jobs if j.get("name")=="collect"]
        check(len(selected)<=1,"DUPLICATE_TARGET_JOB")
        if not selected:continue
        j=selected[0]
        if j.get("status")!="completed" or j.get("conclusion")!="success":continue
        steps=j.get("steps",[])
        check(isinstance(steps,list) and len(steps)<=100,"STEP_LIST")
        matches=[s for s in steps if s.get("name")=="Bounded timeline catch-up after warehouse workflow release"]
        check(len(matches)<=1,"DUPLICATE_CATCHUP_STEP")
        if not matches or matches[0].get("status")!="completed" or matches[0].get("conclusion")!="success":continue
        ended=stamp(j["completed_at"])
        check(ended<=now+dt.timedelta(minutes=5),"FUTURE_JOB")
        attempt={"run_id":r["id"],"event":"push","created_at":r["created_at"],"run_status":r["status"],"run_conclusion":r.get("conclusion"),"job_status":j["status"],"job_conclusion":j["conclusion"],"job_completed_at":j["completed_at"],"evidence_kind":"NFL_RELEASE_TIMELINE_CATCHUP"}
        return attempt
    return None

def missing(status):
    return {"status":status,"games":None,"declared_rows":None,"newest_game":None,"latest_collected":None,"game_age_days":None}
def warehouse_health(db,now):
    tables={x["name"] for x in db.sql([("SELECT name FROM sqlite_master WHERE type='table'",[])])[0]["results"]}
    result={}
    today=now.date()
    for key,(required,sql) in LANES.items():
        if not required<=tables:result[key]=missing("MISSING_TABLES");continue
        rows=db.sql([("SELECT count(*) AS games,sum(declared) AS declared_rows,min(day) AS oldest,max(day) AS newest_game,max(collected) AS latest_collected FROM ("+sql+" LIMIT 5001)",[])])[0]["results"]
        check(len(rows)==1,"WAREHOUSE_AGGREGATE")
        r=rows[0];check(count(r["games"],5001),"WAREHOUSE_COUNT")
        if r["games"]>5000:result[key]=missing("BOUNDED_INCOMPLETE");continue
        if r["games"]==0:
            result[key]={**missing("NO_VERIFIED_METADATA"),"games":0,"declared_rows":0};continue
        day=w.date_value(r["newest_game"]);old=w.date_value(r["oldest"])
        check(day is not None and old is not None and old<=day<=today and count(r["declared_rows"],1_000_000),"WAREHOUSE_METADATA")
        stamp(r["latest_collected"])
        result[key]={"status":"VERIFIED_PARENT_METADATA","games":r["games"],"declared_rows":r["declared_rows"],"oldest_game":r["oldest"],"newest_game":r["newest_game"],"latest_collected":r["latest_collected"],"game_age_days":(today-day).days}
    return result
def audit(db,fetch,now,run_id,commit):
    check(re.fullmatch(r"\d{1,20}",run_id) and re.fullmatch(r"[a-f0-9]{40}",commit),"RELEASE_IDENTITY")
    workflows={}
    for key,spec in WORKFLOWS.items():
        try:workflows[key]=workflow_health(spec,fetch,now)
        except Exception:workflows[key]={"status":"WORKFLOW_EVIDENCE_UNAVAILABLE","latest":None,"last_success":None,"last_success_age_hours":None,"success_stale":None}
    # A dedicated failed/pending run must never be hidden by release catch-up.
    clock=workflows["nfl_clock"]
    if clock["status"]=="NO_COLLECTION_ATTEMPT":
        try:
            catchup=timeline_catchup(fetch,now)
            if catchup:
                age=max(0,(now-stamp(catchup["job_completed_at"])).total_seconds()/3600)
                workflows["nfl_clock"]={**clock,"status":"COLLECTION_SUCCEEDED","latest":catchup,"last_success":catchup,"last_success_age_hours":age,"success_stale":age>36}
        except Exception:pass
    lanes=warehouse_health(db,now)
    return {"version":VERSION,"finished_at":w.utcnow(),"observed_at":now.isoformat(timespec="seconds"),"run_id":run_id,"commit_sha":commit,
            "workflows":workflows,"lanes":lanes,"forecast_authorized":False,"live_feed_certified":False,"scope":"HISTORICAL_PILOT_ONLY",
            "result":"OBSERVED_WITH_GAPS" if any(x["status"]!="COLLECTION_SUCCEEDED" or x.get("success_stale") is not False for x in workflows.values()) or any(x["status"]!="VERIFIED_PARENT_METADATA" for x in lanes.values()) else "OBSERVED",
            "unmonitored":{"college":"CREDENTIAL_GATE_NOT_RECHECKED","nba":"SOURCE_RIGHTS_GATE_NOT_RECHECKED","odds":"NOT_MONITORED_BY_HISTORICAL_AUDIT"}}
def publish(db,r):
    payload=w.stable(r);check(len(payload.encode())<=64000,"RECEIPT_SIZE")
    digest=w.digest(r);db.capacity()
    db.sql([(SCHEMA,[]),(INDEX,[])],estimate=100)
    expected={"receipt_sha":digest,"finished_at":r["finished_at"],"run_id":r["run_id"],"commit_sha":r["commit_sha"],"payload":payload}
    db.sql([("INSERT INTO source_health_receipts(receipt_sha,finished_at,run_id,commit_sha,payload) VALUES(?,?,?,?,?) ON CONFLICT(receipt_sha) DO NOTHING",list(expected.values()))],estimate=10)
    actual=db.sql([("SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM source_health_receipts WHERE receipt_sha=?",[digest])])[0]["results"]
    check(actual==[expected],"RECEIPT_READBACK")
    return digest
def main():
    check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY")
    token=os.environ.get("GITHUB_TOKEN","");check(bool(token),"GITHUB_TOKEN_MISSING")
    db=w.D1()
    r=audit(db,lambda path:api(path,token),dt.datetime.now(dt.timezone.utc),os.environ.get("GITHUB_RUN_ID",""),os.environ.get("GITHUB_SHA",""))
    Path("source-health.json").write_text(json.dumps(r,indent=2,allow_nan=False)+"\n")
    print(json.dumps({"receipt_sha":publish(db,r),"result":r["result"],"statuses":{k:v["status"] for k,v in r["workflows"].items()}},allow_nan=False))
if __name__=="__main__":main()
