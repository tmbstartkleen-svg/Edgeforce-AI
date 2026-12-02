"""V225: schedule-bound prospective NFL research, no market or production outputs."""
import datetime as dt
import json
import math
import os
import re
import statistics
from collections import Counter,defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo
import nflverse_warehouse as w
import prospective_nfl_scoreboard as scoreboard

VERSION="nfl-prospective-elo-v1"
ET=ZoneInfo("America/New_York")
UTC=dt.timezone.utc
OUTCOMES=("home","away","tie")
HISTORY_DAYS=730
HORIZON_DAYS=7
LOCK_LEAD_MIN=60
PREVIEW_LEAD_MIN=90
MAX_NEW=24
MAX_SETTLEMENTS=40
MAX_LEDGER=2000
MIN_HISTORY=200
MIN_TEAM_GAMES=10
SCHEMA=[
"""CREATE TABLE IF NOT EXISTS prospective_nfl_estimates(
 game_id TEXT NOT NULL,version TEXT NOT NULL,kickoff TEXT NOT NULL,locked_at TEXT NOT NULL,
 payload_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(game_id,version))""",
"""CREATE TABLE IF NOT EXISTS prospective_nfl_outcomes(
 game_id TEXT NOT NULL,version TEXT NOT NULL,estimate_sha TEXT NOT NULL,outcome_sha TEXT NOT NULL,
 observed_at TEXT NOT NULL,payload_sha TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(game_id,version,estimate_sha,outcome_sha))""",
"CREATE INDEX IF NOT EXISTS prospective_nfl_outcome_game ON prospective_nfl_outcomes(game_id,version,observed_at)",
]
ESTIMATE_READ="SELECT game_id,version,kickoff,locked_at,payload_sha,payload FROM prospective_nfl_estimates WHERE version=? ORDER BY kickoff,game_id LIMIT 2001"
OUTCOME_READ="SELECT game_id,version,estimate_sha,outcome_sha,observed_at,payload_sha,payload FROM prospective_nfl_outcomes WHERE version=? ORDER BY observed_at,game_id LIMIT 2001"
REQUIRED={"game_id","season","week","game_type","gameday","gametime","home_team","away_team","location","home_score","away_score","result","total"}
def sha(v):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) is not None
def iso(v):return v.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
def parse_time(v):
    if not isinstance(v,str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ",v):raise ValueError("TIMESTAMP_INVALID")
    return dt.datetime.strptime(v,"%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=UTC)
def check(ok,reason):
    if not ok:raise ValueError(reason)
def number(v):
    if isinstance(v,str) and re.fullmatch(r"-?\d{1,4}(?:\.0+)?",v):return int(float(v))
    return None
def missing(v):return v in (None,"","NA","NaN","null")
def probabilities(v):
    check(isinstance(v,dict) and set(v)==set(OUTCOMES) and all(type(x) in (int,float) and math.isfinite(x) and 0<x<1 for x in v.values()) and abs(sum(v.values())-1)<1e-9,"PROBABILITY_VECTOR_INVALID")
    return v
def match_identity(g):
    return {k:g[k] for k in ("game_id","kickoff","game_date","home_team","away_team","location")}
def normalize(rows,now):
    today=now.astimezone(ET).date()
    lower=today-dt.timedelta(days=HISTORY_DAYS)
    upper=today+dt.timedelta(days=HORIZON_DAYS)
    out={};seen=set();bad=set();quality=Counter()
    for r in rows:
        day=w.date_value(r.get("gameday"))
        if not day or not lower<=day<=upper or r.get("game_type")!="REG":continue
        gid=r.get("game_id","");home=r.get("home_team","");away=r.get("away_team","")
        season=w.integer(r.get("season"));week=w.integer(r.get("week"))
        try:
            check(bool(w.GAME_ID.fullmatch(gid) and w.TEAM.fullmatch(home) and w.TEAM.fullmatch(away) and home!=away and season and week and 1<=week<=18 and gid==f"{season}_{week:02d}_{away}_{home}"),"GAME_IDENTITY")
            check(r.get("location") in ("Home","Neutral"),"LOCATION_UNKNOWN")
            time=r.get("gametime")
            check(isinstance(time,str) and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d",time) is not None,"KICKOFF_UNKNOWN")
            local=dt.datetime.combine(day,dt.time.fromisoformat(time),ET)
            # Reject ambiguous or nonexistent local clocks.
            check(local.utcoffset()==local.replace(fold=1).utcoffset() and local.astimezone(UTC).astimezone(ET).replace(tzinfo=None)==local.replace(tzinfo=None),"KICKOFF_AMBIGUOUS")
            check(gid not in seen,"DUPLICATE_FIXTURE");seen.add(gid)
            scores=[r.get(k) for k in ("home_score","away_score","result","total")]
            g={"game_id":gid,"kickoff":iso(local),"game_date":day.isoformat(),"home_team":home,"away_team":away,"location":r["location"],"score":None,
               "espn_reference":scoreboard.reference(r.get("espn"))}
            if all(missing(x) for x in scores):
                check(local.astimezone(UTC)>now,"PAST_RESULT_MISSING")
            else:
                h,a,result,total=map(number,scores)
                check(h is not None and a is not None and 0<=h<=100 and 0<=a<=100 and result==h-a and total==h+a,"SCORE_RECONCILIATION")
                check(day<today,"SAME_DAY_OR_FUTURE_SCORE_EXCLUDED")
                g["score"]=[h,a]
            out[gid]=g
        except ValueError as exc:
            quality[str(exc)]+=1
            if w.GAME_ID.fullmatch(gid):bad.add(gid)
    for gid in bad:out.pop(gid,None)
    return out,dict(quality)

def outcome(score):
    return "home" if score[0]>score[1] else "away" if score[0]<score[1] else "tie"
def history_model(games):
    history=sorted((g for g in games.values() if g["score"] is not None),key=lambda g:(g["game_date"],g["game_id"]))
    ratings=defaultdict(lambda:1500.0);counts=Counter();pools=defaultdict(Counter);days=defaultdict(list)
    for g in history:days[g["game_date"]].append(g)
    for day,group in days.items():
        teams=[g[k] for g in group for k in ("home_team","away_team")]
        check(len(teams)==len(set(teams)),"SAME_DAY_TEAM_CONFLICT")
        updates=[]
        for g in group:
            h,a=g["home_team"],g["away_team"];actual=outcome(g["score"])
            p=1/(1+10**((ratings[a]-ratings[h]-(55 if g["location"]=="Home" else 0))/400))
            delta=20*((1 if actual=="home" else 0 if actual=="away" else .5)-p)
            updates.append((h,a,delta))
            pools[g["location"]][actual]+=1;counts[h]+=1;counts[a]+=1
        for h,a,delta in updates:ratings[h]+=delta;ratings[a]-=delta
    digest=w.digest([{**match_identity(g),"score":g["score"]} for g in history])
    return ratings,counts,pools,len(history),digest,history[-1]["game_date"] if history else None

def candidates(games,source_sha,fetched_at):
    check(sha(source_sha),"SOURCE_HASH_INVALID")
    ratings,counts,pools,n,digest,through=history_model(games)
    now=parse_time(fetched_at);out=[];skips=Counter()
    for g in sorted(games.values(),key=lambda g:(g["kickoff"],g["game_id"])):
        if g["score"] is not None:continue
        kickoff=parse_time(g["kickoff"])
        if kickoff-now<dt.timedelta(minutes=PREVIEW_LEAD_MIN):
            skips["LEAD_TIME"]+=1;continue
        if n<MIN_HISTORY or min(counts[g["home_team"]],counts[g["away_team"]])<MIN_TEAM_GAMES:
            skips["INSUFFICIENT_HISTORY"]+=1;continue
        h,a=g["home_team"],g["away_team"];pool=pools[g["location"]]
        # Prior-only location-specific outcome frequency with a fixed
        # pseudocount of one per outcome; tie remains a distinct category.
        base={key:(pool[key]+1)/(sum(pool.values())+3) for key in OUTCOMES}
        decisive=1/(1+10**((ratings[a]-ratings[h]-(55 if g["location"]=="Home" else 0))/400))
        tie=base["tie"]
        model={"home":(1-tie)*decisive,"away":(1-tie)*(1-decisive),"tie":tie}
        payload={"version":VERSION,**match_identity(g),"source_sha":source_sha,"source_fetched_at":fetched_at,
                 "history_digest":digest,"history_games":n,"history_through":through,
                 "home_history_games":counts[h],"away_history_games":counts[a],
                 "home_rating":ratings[h],"away_rating":ratings[a],"location_pool_games":sum(pool.values()),
                 "model":probabilities(model),"baseline":probabilities(base),
                 "research_only":True,"actual_start_independently_certified":False}
        out.append(payload)
    return out,{"history_games":n,"history_through":through,"candidate_skips":dict(skips),"eligible_candidates":len(out)}

def validate_estimate(row):
    check(row["version"]==VERSION and sha(row["payload_sha"]),"ESTIMATE_ROW_INVALID")
    p=json.loads(row["payload"])
    check(w.digest(p)==row["payload_sha"] and p["version"]==VERSION and p["game_id"]==row["game_id"] and p["kickoff"]==row["kickoff"] and p["research_only"] is True and p["actual_start_independently_certified"] is False and sha(p["source_sha"]) and sha(p["history_digest"]),"ESTIMATE_HASH_OR_LINEAGE")
    locked=parse_time(row["locked_at"]);kickoff=parse_time(row["kickoff"]);fetched=parse_time(p["source_fetched_at"])
    check(w.date_value(p["history_through"]) is not None and p["game_date"]==kickoff.astimezone(ET).date().isoformat() and fetched<=locked<=kickoff-dt.timedelta(minutes=LOCK_LEAD_MIN) and p["history_through"]<fetched.astimezone(ET).date().isoformat(),"ESTIMATE_TEMPORAL_GATE")
    probabilities(p["model"]);probabilities(p["baseline"])
    return p
def estimate_row(db,p):
    payload=w.stable(p);digest=w.digest(p);cutoff=iso(parse_time(p["kickoff"])-dt.timedelta(minutes=LOCK_LEAD_MIN))
    # The database's own time, not a caller-provided lock timestamp,
    # must pass both the fetched-at and scheduled-start checks.
    clock="strftime('%Y-%m-%dT%H:%M:%SZ','now')"
    db.sql([("""INSERT INTO prospective_nfl_estimates(game_id,version,kickoff,locked_at,payload_sha,payload)
               SELECT ?,?,?,"""+clock+""",?,? WHERE """+clock+""" BETWEEN ? AND ?
               ON CONFLICT(game_id,version) DO NOTHING""",
             [p["game_id"],VERSION,p["kickoff"],digest,payload,p["source_fetched_at"],cutoff])],estimate=10)
    rows=db.sql([("SELECT game_id,version,kickoff,locked_at,payload_sha,payload FROM prospective_nfl_estimates WHERE game_id=? AND version=?",[p["game_id"],VERSION])])[0]["results"]
    if not rows:return None
    check(len(rows)==1,"ESTIMATE_READBACK_COUNT")
    validate_estimate(rows[0])
    return rows[0]

def outcome_payload(estimate,g,source_sha):
    p=validate_estimate(estimate)
    if any(g[k]!=p[k] for k in match_identity(g)):return None
    if g["score"] is None:return None
    check(sha(source_sha),"OUTCOME_SOURCE_HASH_INVALID")
    return {"version":VERSION,"game_id":g["game_id"],"estimate_sha":estimate["payload_sha"],"kickoff":g["kickoff"],"score":g["score"],"outcome":outcome(g["score"]),"source_sha":source_sha,"independent_result_certification":False}
def outcome_key(p):
    # Identical results across later source-file refreshes are idempotent.
    return w.digest({k:v for k,v in p.items() if k!="source_sha"})
def validate_outcome(row):
    p=json.loads(row["payload"])
    check(row["version"]==VERSION and sha(row["payload_sha"]) and w.digest(p)==row["payload_sha"] and p["version"]==VERSION and p["game_id"]==row["game_id"] and p["estimate_sha"]==row["estimate_sha"] and sha(p["source_sha"]) and p["independent_result_certification"] is False and outcome_key(p)==row["outcome_sha"],"OUTCOME_HASH_OR_LINEAGE")
    check(isinstance(p["score"],list) and len(p["score"])==2 and all(type(x) is int and 0<=x<=100 for x in p["score"]) and outcome(p["score"])==p["outcome"] and parse_time(row["observed_at"])>parse_time(p["kickoff"]),"OUTCOME_TEMPORAL_OR_SCORE_GATE")
    return p
def publish_outcome(db,p):
    digest=outcome_key(p)
    key=[p["game_id"],VERSION,p["estimate_sha"],digest]
    db.sql([("""INSERT INTO prospective_nfl_outcomes(game_id,version,estimate_sha,outcome_sha,observed_at,payload_sha,payload)
                SELECT ?,?,?,?,strftime('%Y-%m-%dT%H:%M:%SZ','now'),?,?
                WHERE strftime('%Y-%m-%dT%H:%M:%SZ','now')>?
                ON CONFLICT(game_id,version,estimate_sha,outcome_sha) DO NOTHING""",key+[w.digest(p),w.stable(p),p["kickoff"]])],estimate=10)
    rows=db.sql([("SELECT game_id,version,estimate_sha,outcome_sha,observed_at,payload_sha,payload FROM prospective_nfl_outcomes WHERE game_id=? AND version=? AND estimate_sha=? AND outcome_sha=?",key)])[0]["results"]
    check(len(rows)==1,"OUTCOME_READBACK_COUNT")
    stored=validate_outcome(rows[0])
    check(outcome_key(stored)==digest,"OUTCOME_READBACK_MISMATCH")
    return rows[0]

def summarize(pairs):
    def metrics(key):
        if not pairs:return {"multiclass_brier":None,"log_loss":None}
        return {"multiclass_brier":statistics.fmean(sum((p[key][label]-int(y==label))**2 for label in OUTCOMES) for p,y in pairs),
                "log_loss":statistics.fmean(-math.log(max(1e-6,p[key][y])) for p,y in pairs)}
    return {"evaluated_games":len(pairs),"model":metrics("model"),"baseline":metrics("baseline"),"outcomes":dict(Counter(y for _,y in pairs)),
            "brier_definition":"SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2","log_loss_clip":1e-6,
            "status":"PROSPECTIVE_RESEARCH_SAMPLE" if len(pairs)>=100 else "INSUFFICIENT_PROSPECTIVE_SAMPLE"}
def collect(db,games,proposals,source_sha,report):
    report["capacity_before"]=db.capacity()
    db.sql([(s,[]) for s in SCHEMA],estimate=100)
    estimates=db.sql([(ESTIMATE_READ,[VERSION])])[0]["results"]
    check(len(estimates)<=MAX_LEDGER,"ESTIMATE_INVENTORY_LIMIT")
    locked={}
    for row in estimates:
        validate_estimate(row);check(row["game_id"] not in locked,"DUPLICATE_ESTIMATE");locked[row["game_id"]]=row
    outcomes=db.sql([(OUTCOME_READ,[VERSION])])[0]["results"]
    check(len(outcomes)<=MAX_LEDGER,"OUTCOME_INVENTORY_LIMIT")
    stored={}
    for row in outcomes:
        p=validate_outcome(row);gid=row["game_id"]
        check(gid in locked and locked[gid]["payload_sha"]==row["estimate_sha"] and locked[gid]["kickoff"]==p["kickoff"],"OUTCOME_ORPHAN")
        key=(gid,row["outcome_sha"]);check(key not in stored,"DUPLICATE_OUTCOME");stored[key]=p
    report.update(new_locked=0,lock_window_closed=0,new_outcomes=0,corrected_outcomes=0)
    for p in [p for p in proposals if p["game_id"] not in locked][:MAX_NEW]:
        row=estimate_row(db,p)
        if row is None:report["lock_window_closed"]+=1;continue
        locked[row["game_id"]]=row;report["new_locked"]+=1
    counts=Counter();pairs=[];evaluated=[]
    for gid,row in sorted(locked.items()):
        g=games.get(gid)
        if not g:counts["SOURCE_FIXTURE_MISSING_OR_OUT_OF_SCOPE"]+=1;continue
        p=validate_estimate(row)
        if any(g[k]!=p[k] for k in match_identity(g)):
            counts["SCHEDULE_IDENTITY_CHANGED"]+=1;continue
        if g["score"] is None:counts["AWAITING_RESULT"]+=1;continue
        result=outcome_payload(row,g,source_sha);key=(gid,outcome_key(result))
        if key not in stored:
            if report["new_outcomes"]>=MAX_SETTLEMENTS:counts["SETTLEMENT_BATCH_LIMIT"]+=1;continue
            correction=any(k[0]==gid for k in stored)
            new=publish_outcome(db,result);stored[key]=validate_outcome(new)
            report["new_outcomes"]+=1;report["corrected_outcomes"]+=int(correction)
        pairs.append((p,stored[key]["outcome"]))
        evaluated.append((g,p,stored[key]["outcome"]))
    report.update(locked_total=len(locked),outcome_revisions_total=len(stored),unscored=dict(counts),
                  accuracy=summarize(pairs),reads=db.reads,writes=db.writes,capacity_after=db.capacity(enforce_guardrail=False))
    return evaluated
def main():
    mode=os.environ.get("PROSPECTIVE_NFL_MODE","preview")
    report={"version":VERSION,"mode":mode,"result":"STOPPED","research_only":True,
            "production_forecast_authorized":False,"model_authorized":False,"actual_start_independently_certified":False,
            "independent_result_certification":False,"source":w.SCHEDULE_URL,"attribution":w.ATTRIBUTION,
            "license":w.LICENSE,"market_prices_used":False,"deletion_authorized":False}
    try:
        check(mode in ("preview","collect"),"INVALID_MODE")
        if mode=="collect":check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_COLLECTION")
        raw,sha_=w.download(w.SCHEDULE_URL);now=dt.datetime.now(UTC);fetched=iso(now)
        games,quality=normalize(w.csv_rows(raw,REQUIRED),now)
        proposals,q=candidates(games,sha_,fetched)
        check(q["history_games"]>=MIN_HISTORY,"INSUFFICIENT_SOURCE_HISTORY")
        report.update(source_sha=sha_,source_bytes=len(raw),source_fetched_at=fetched,source_quality=quality,**q)
        if mode=="collect":
            db=w.D1()
            evaluated=collect(db,games,proposals,sha_,report)
            # Secondary read-only audit: never replaces the source-ledger cohort.
            audit,matched=scoreboard.audit(db,[g for g,_,_ in evaluated],list(games.values()))
            report["scoreboard_reconciliation"]={**audit,"matched_accuracy":summarize([(p,y) for g,p,y in evaluated if g["game_id"] in matched])}
            report.update(reads=db.reads,writes=db.writes)
        report["result"]="COLLECTED" if mode=="collect" else "SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        report["finished_at"]=iso(dt.datetime.now(UTC))
        Path("prospective-nfl-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
