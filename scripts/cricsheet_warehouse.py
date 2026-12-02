"""V230: immutable Cricsheet match and observed player-role revisions in isolated D1."""
import datetime as dt
import json
import os
import re
from pathlib import Path
import cricsheet_t20_preview as c
import nflverse_warehouse as w

VERSION="cricsheet-t20-warehouse-v1"
MAX_GAMES=30
MAX_ACTIVE=2500
MAX_WRITES=8000
GID=re.compile(r"cricsheet:[1-9]\d{3,11}")
PID=re.compile(r"cricsheet:[a-f0-9]{8}")
SCHEMA=[
"""CREATE TABLE IF NOT EXISTS cricsheet_match_revisions(
 game_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,game_date TEXT NOT NULL,league TEXT NOT NULL,
 source_revision INTEGER NOT NULL,game_json TEXT NOT NULL CHECK(json_valid(game_json)),player_count INTEGER NOT NULL,
 archive_sha TEXT NOT NULL,member_sha TEXT NOT NULL,source_url TEXT NOT NULL,attribution TEXT NOT NULL,
 notice_hashes TEXT NOT NULL CHECK(json_valid(notice_hashes)),collected_at TEXT NOT NULL,
 verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED')),
 PRIMARY KEY(game_id,snapshot_hash))""",
"""CREATE TABLE IF NOT EXISTS cricsheet_player_revisions(
 game_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,player_id TEXT NOT NULL,game_date TEXT NOT NULL,
 name TEXT NOT NULL,team TEXT NOT NULL,roles TEXT NOT NULL CHECK(json_valid(roles)),row_hash TEXT NOT NULL,
 PRIMARY KEY(game_id,snapshot_hash,player_id))""",
"""CREATE TABLE IF NOT EXISTS cricsheet_active_matches(
 game_id TEXT PRIMARY KEY,snapshot_hash TEXT NOT NULL,game_date TEXT NOT NULL,published_at TEXT NOT NULL)""",
"CREATE INDEX IF NOT EXISTS cricsheet_player_date ON cricsheet_player_revisions(player_id,game_date)",
"CREATE INDEX IF NOT EXISTS cricsheet_active_date ON cricsheet_active_matches(game_date,game_id)",
]
ACTIVE="""SELECT a.game_id,a.snapshot_hash,a.game_date,g.source_revision,g.league,g.verification
 FROM cricsheet_active_matches a LEFT JOIN cricsheet_match_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date ORDER BY a.game_date,a.game_id LIMIT 2501"""
MATCH_READ="""SELECT game_id,snapshot_hash,game_date,league,source_revision,game_json,player_count,archive_sha,member_sha,source_url,attribution,notice_hashes,collected_at,verification
 FROM cricsheet_match_revisions WHERE game_id=? AND snapshot_hash=?"""
PLAYER_READ="""SELECT game_id,game_date,player_id,name,team,roles,row_hash FROM cricsheet_player_revisions WHERE game_id=? AND snapshot_hash=? ORDER BY player_id"""
INNINGS_KEYS={"team","runs","batter_runs","extras","delivery_events","legal_deliveries","wickets","bowler_wickets"}
def check(ok,reason):
    if not ok:raise ValueError(reason)
def sha(v):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) is not None
def ident(v,pattern):return isinstance(v,str) and pattern.fullmatch(v) is not None
def integer(v,hi=21600):return type(v) is int and 0<=v<=hi
def stat_map(values,keys,role):
    check(isinstance(values,dict) and set(values)==set(keys) and all(integer(v) for v in values.values()),"METRIC_SCHEMA")
    if role=="batting":
        check(values["batting_delivery_events"]>0 and values["boundary_fours"]+values["boundary_sixes"]<=values["batting_delivery_events"] and 4*values["boundary_fours"]+6*values["boundary_sixes"]<=values["batter_runs"],"BATTING_TOTALS")
    else:
        check(values["bowling_delivery_events"]>0 and values["legal_deliveries"]<=values["bowling_delivery_events"] and values["bowler_wickets"]<=values["bowling_delivery_events"],"BOWLING_TOTALS")
def normalize(match):
    check(isinstance(match,dict) and set(match)=={"game_id","league","date","source_revision","winner","innings","players"},"MATCH_SCHEMA")
    gid=match["game_id"];day=match["date"];league=match["league"]
    check(ident(gid,GID) and w.date_value(day) is not None and league in c.SOURCES and integer(match["source_revision"],10000) and match["source_revision"]>0,"MATCH_IDENTITY")
    innings=match["innings"]
    check(isinstance(innings,list) and len(innings)==2,"INNINGS_SCHEMA")
    for i in innings:
        check(isinstance(i,dict) and set(i)==INNINGS_KEYS and c.label(i["team"]) and all(integer(i[k]) for k in INNINGS_KEYS-{"team"}),"INNINGS_SCHEMA")
        check(i["runs"]==i["batter_runs"]+i["extras"] and 0<i["delivery_events"]<=600 and i["legal_deliveries"]<=min(120,i["delivery_events"]) and i["bowler_wickets"]<=i["wickets"]<=10,"INNINGS_COUNTS")
    a,b=innings;teams={a["team"],b["team"]}
    check(len(teams)==2 and a["runs"]!=b["runs"] and match["winner"]==(a["team"] if a["runs"]>b["runs"] else b["team"]),"RESULT_LINEAGE")
    check(a["legal_deliveries"]==120 or a["wickets"]==10,"FIRST_INNINGS_COMPLETION")
    if a["runs"]>b["runs"]:check(b["legal_deliveries"]==120 or b["wickets"]==10,"CHASE_COMPLETION")
    players=match["players"]
    check(isinstance(players,list) and 2<=len(players)<=40,"PLAYER_COUNT")
    rows=[];seen=set();names=set()
    for p in players:
        check(isinstance(p,dict) and set(p)=={"player_id","name","team","roles"},"PLAYER_SCHEMA")
        pid=p["player_id"]
        check(ident(pid,PID) and pid not in seen and c.label(p["name"]) and p["name"] not in names and p["team"] in teams,"PLAYER_IDENTITY")
        seen.add(pid);names.add(p["name"])
        roles=p["roles"]
        check(isinstance(roles,dict) and bool(roles) and set(roles)<={"batting","bowling"},"OBSERVED_ROLE_SCHEMA")
        for role,data in roles.items():
            keys=c.BAT if role=="batting" else c.BOWL
            check(isinstance(data,dict) and set(data)=={"totals","phases"} and isinstance(data["phases"],dict) and bool(data["phases"]) and set(data["phases"])<=set(c.PHASES),"PHASE_SCHEMA")
            stat_map(data["totals"],keys,role)
            for values in data["phases"].values():stat_map(values,keys,role)
            check(all(sum(x[k] for x in data["phases"].values())==data["totals"][k] for k in keys),"PHASE_RECONCILIATION")
        row={"game_id":gid,"game_date":day,**p}
        row["row_hash"]=w.digest(row);rows.append(row)
    for i in innings:
        bat=[p["roles"]["batting"]["totals"] for p in rows if p["team"]==i["team"] and "batting" in p["roles"]]
        bowl=[p["roles"]["bowling"]["totals"] for p in rows if p["team"]!=i["team"] and "bowling" in p["roles"]]
        check(sum(x["batter_runs"] for x in bat)==i["batter_runs"] and sum(x["batting_delivery_events"] for x in bat)==i["delivery_events"] and sum(x["bowling_delivery_events"] for x in bowl)==i["delivery_events"] and sum(x["legal_deliveries"] for x in bowl)==i["legal_deliveries"] and sum(x["bowler_wickets"] for x in bowl)==i["bowler_wickets"],"PLAYER_RECONCILIATION")
    header={k:v for k,v in match.items() if k!="players"}
    rows.sort(key=lambda p:p["player_id"])
    return header,rows,w.digest({"version":VERSION,"game":header,"row_hashes":[p["row_hash"] for p in rows]})

def load_sources(cutoff,today):
    items=[];reports={};seen=set()
    for league,(_,url) in c.SOURCES.items():
        accepted=[]
        report=c.preview(c.download(url),league,cutoff,today,lambda match,checksum:accepted.append((match,checksum)))
        check(len(accepted)==report["quality"].get("accepted_games",0)>0,"NO_ACCEPTED_GAMES")
        notices=report["notices"]
        check(isinstance(notices,list) and bool(notices) and all(isinstance(n,dict) and set(n)=={"name","sha256"} and sha(n["sha256"]) for n in notices),"SOURCE_NOTICE_MISSING")
        for match,member_sha in accepted:
            g,ps,h=normalize(match)
            check(g["game_id"] not in seen and sha(member_sha),"DUPLICATE_MATCH_OR_SOURCE_HASH")
            seen.add(g["game_id"])
            items.append((g,ps,h,{"archive_sha":report["archive_sha256"],"member_sha":member_sha,"source_url":url,"notice_hashes":notices}))
        check(sum(len(x[0]["players"]) for x in accepted)==report["quality"]["player_game_rows"],"PREVIEW_ROW_ACCOUNTING")
        reports[league]={"url":url,**report}
    check(len(items)<=MAX_ACTIVE,"SOURCE_INVENTORY_LIMIT")
    return items,reports

def active_index(rows):
    check(len(rows)<=MAX_ACTIVE,"ACTIVE_INVENTORY_LIMIT")
    active={}
    for row in rows:
        gid=row["game_id"]
        check(ident(gid,GID) and gid not in active and sha(row["snapshot_hash"]) and row["verification"]=="VERIFIED" and w.date_value(row["game_date"]) is not None and row["league"] in c.SOURCES and integer(row["source_revision"],10000) and row["source_revision"]>0,"ACTIVE_POINTER_INVALID")
        active[gid]=row
    return active

def check_evidence(e,g):
    check(set(e)=={"archive_sha","member_sha","source_url","notice_hashes"} and sha(e["archive_sha"]) and sha(e["member_sha"]) and e["source_url"]==c.SOURCES[g["league"]][1] and isinstance(e["notice_hashes"],list) and bool(e["notice_hashes"]) and all(isinstance(n,dict) and set(n)=={"name","sha256"} and isinstance(n["name"],str) and sha(n["sha256"]) for n in e["notice_hashes"]),"SOURCE_LINEAGE")

def persist(db,g,ps,h,e,previous):
    gid=g["game_id"];at=w.utcnow()
    original={**g,"players":[{k:p[k] for k in ("player_id","name","team","roles")} for p in ps]}
    check(normalize(original)==(g,ps,h),"NORMALIZED_SNAPSHOT_MISMATCH")
    check_evidence(e,g)
    payload=w.stable(ps);check(len(payload.encode())<=100000,"PLAYER_BATCH_LIMIT")
    db.sql([
        ("""INSERT INTO cricsheet_match_revisions(game_id,snapshot_hash,game_date,league,source_revision,game_json,player_count,archive_sha,member_sha,source_url,attribution,notice_hashes,collected_at,verification)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(game_id,snapshot_hash) DO NOTHING""",
         [gid,h,g["date"],g["league"],g["source_revision"],w.stable(g),len(ps),e["archive_sha"],e["member_sha"],e["source_url"],c.ATTRIBUTION,w.stable(e["notice_hashes"]),at]),
        ("""INSERT INTO cricsheet_player_revisions(game_id,snapshot_hash,player_id,game_date,name,team,roles,row_hash)
         SELECT json_extract(value,'$.game_id'),?,json_extract(value,'$.player_id'),json_extract(value,'$.game_date'),json_extract(value,'$.name'),json_extract(value,'$.team'),json_extract(value,'$.roles'),json_extract(value,'$.row_hash')
         FROM json_each(?) WHERE 1 ON CONFLICT(game_id,snapshot_hash,player_id) DO NOTHING""",[h,payload])
    ],estimate=len(ps)*8+50)
    result=db.sql([(MATCH_READ,[gid,h]),(PLAYER_READ,[gid,h])])
    matches=result[0]["results"];players=result[1]["results"]
    check(len(matches)==1 and len(players)==len(ps),"READBACK_COUNTS")
    m=matches[0]
    check(m["game_id"]==gid and m["snapshot_hash"]==h and m["game_date"]==g["date"] and m["league"]==g["league"] and m["source_revision"]==g["source_revision"] and json.loads(m["game_json"])==g and m["player_count"]==len(ps) and m["attribution"]==c.ATTRIBUTION and m["verification"] in ("PENDING","VERIFIED"),"MATCH_READBACK_MISMATCH")
    check_evidence({**{k:m[k] for k in ("archive_sha","member_sha","source_url")},"notice_hashes":json.loads(m["notice_hashes"])},g)
    actual=[{**r,"roles":json.loads(r["roles"])} for r in players]
    check(actual==ps,"PLAYER_READBACK_MISMATCH")
    check(normalize({**json.loads(m["game_json"]),"players":[{k:p[k] for k in ("player_id","name","team","roles")} for p in actual]})==(g,ps,h),"SNAPSHOT_READBACK_MISMATCH")
    db.sql([
        ("UPDATE cricsheet_match_revisions SET verification='VERIFIED' WHERE game_id=? AND snapshot_hash=? AND verification='PENDING'",[gid,h]),
        ("""INSERT INTO cricsheet_active_matches(game_id,snapshot_hash,game_date,published_at)
         SELECT game_id,snapshot_hash,game_date,? FROM cricsheet_match_revisions WHERE game_id=? AND snapshot_hash=? AND verification='VERIFIED'
         ON CONFLICT(game_id) DO UPDATE SET snapshot_hash=excluded.snapshot_hash,game_date=excluded.game_date,published_at=excluded.published_at
         WHERE cricsheet_active_matches.snapshot_hash=? AND cricsheet_active_matches.published_at<=excluded.published_at""",
         [at,gid,h,previous or "NO_PREVIOUS_REVISION"])
    ],estimate=10)
    result=db.sql([("""SELECT a.snapshot_hash,g.verification FROM cricsheet_active_matches a JOIN cricsheet_match_revisions g
      ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date WHERE a.game_id=?""",[gid])])[0]["results"]
    check(result==[{"snapshot_hash":h,"verification":"VERIFIED"}],"ACTIVE_PUBLICATION_FAILED")

def collect(db,items,report):
    report["capacity_before"]=db.capacity()
    db.sql([(sql,[]) for sql in SCHEMA],estimate=100)
    active=active_index(db.sql([(ACTIVE,[])])[0]["results"])
    current={g["game_id"]:h for g,_,h,_ in items}
    check(len(current)==len(items),"DUPLICATE_SOURCE_MATCH")
    queued=[];older=0
    for g,ps,h,e in items:
        a=active.get(g["game_id"])
        if a:
            check(a["league"]==g["league"],"COMPETITION_IDENTITY_CHANGED")
            if a["snapshot_hash"]==h:continue
            if a["source_revision"]>g["source_revision"]:older+=1;continue
            check(a["source_revision"]<g["source_revision"],"CONFLICTING_EQUAL_SOURCE_REVISION")
        queued.append((g,ps,h,e))
    queued.sort(key=lambda item:(item[0]["date"],item[0]["game_id"]),reverse=True)
    report.update(active_before=len(active),queued_games=len(queued),older_source_revisions_ignored=older,newly_verified_games=0,newly_verified_player_rows=0,correction_revisions=0)
    planned=100
    for g,ps,h,e in queued[:MAX_GAMES]:
        cost=len(ps)*8+60
        if planned+cost>MAX_WRITES or db.writes+cost>MAX_WRITES or db.reads>=180000:break
        previous=active.get(g["game_id"])
        persist(db,g,ps,h,e,previous["snapshot_hash"] if previous else None)
        planned+=cost
        report["newly_verified_games"]+=1;report["newly_verified_player_rows"]+=len(ps);report["correction_revisions"]+=int(previous is not None)
    after=active_index(db.sql([(ACTIVE,[])])[0]["results"])
    report.update(active_after=len(after),matching_source_games=sum(after.get(gid,{}).get("snapshot_hash")==h for gid,h in current.items()),
                  remaining_source_games=sum(after.get(gid,{}).get("snapshot_hash")!=h for gid,h in current.items()),
                  active_absent_from_source=sum(gid not in current for gid in after),estimated_write_budget_used=planned,reads=db.reads,writes=db.writes,capacity_after=db.capacity(enforce_guardrail=False))
    check(not queued or report["newly_verified_games"]>0,"BACKFILL_NO_PROGRESS")

def main():
    mode=os.environ.get("CRICSHEET_WAREHOUSE_MODE","preview")
    report={"version":VERSION,"mode":mode,"result":"STOPPED","source":"https://cricsheet.org/","license":c.LICENSE,"attribution":c.ATTRIBUTION,
            "role_basis":"OBSERVED_DELIVERY_EVENTS_ONLY","live_feed":False,"model_authorized":False,"forecast_authorized":False,
            "independent_result_verification":False,"deletion_authorized":False,"newly_verified_games":0,"newly_verified_player_rows":0}
    try:
        check(mode in ("preview","collect"),"INVALID_MODE")
        if mode=="collect":check(os.environ.get("GITHUB_REF")=="refs/heads/main","MAIN_ONLY_COLLECTION")
        days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"));check(days in (365,730),"INVALID_RETENTION")
        today=dt.datetime.now(dt.timezone.utc).date();cutoff=today-dt.timedelta(days=days-1)
        items,sources=load_sources(cutoff,today)
        report.update(cutoff=cutoff.isoformat(),before=today.isoformat(),sources=sources,source_games=len(items),source_player_rows=sum(len(ps) for _,ps,_,_ in items),latest_source_game=max(g["date"] for g,_,_,_ in items))
        if mode=="collect":collect(w.D1(),items,report)
        report["result"]="COLLECTED" if mode=="collect" else "SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        Path("cricsheet-warehouse-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
