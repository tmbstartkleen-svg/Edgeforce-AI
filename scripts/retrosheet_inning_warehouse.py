"""V218: bounded verified Retrosheet inning persistence.

Historical-only. Active inning pointers are scoped to a verified full-game
revision. No replacement of historical payloads, deletion or model consumption.
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import nflverse_warehouse as w
import retrosheet_history_preview as r
import retrosheet_warehouse as m
import retrosheet_inning_preview as t

VERSION="retrosheet-inning-warehouse-v1"
MAX_GAMES=30
MAX_WRITES=10000
SCHEMA=[
    """CREATE TABLE IF NOT EXISTS retrosheet_inning_revisions(
       game_id TEXT NOT NULL,parent_snapshot_hash TEXT NOT NULL,timeline_hash TEXT NOT NULL,
       game_date TEXT NOT NULL,version TEXT NOT NULL,source_url TEXT NOT NULL,source_sha TEXT NOT NULL,
       attribution TEXT NOT NULL,collected_at TEXT NOT NULL,row_count INTEGER NOT NULL,metric_count INTEGER NOT NULL,
       verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED')),
       PRIMARY KEY(game_id,parent_snapshot_hash,timeline_hash))""",
    """CREATE TABLE IF NOT EXISTS retrosheet_inning_player_revisions(
       game_id TEXT NOT NULL,parent_snapshot_hash TEXT NOT NULL,timeline_hash TEXT NOT NULL,
       player_id TEXT NOT NULL,game_date TEXT NOT NULL,metrics TEXT NOT NULL CHECK(json_valid(metrics)),row_hash TEXT NOT NULL,
       PRIMARY KEY(game_id,parent_snapshot_hash,timeline_hash,player_id))""",
    "CREATE INDEX IF NOT EXISTS retrosheet_inning_player_date_idx ON retrosheet_inning_player_revisions(player_id,game_date)",
    """CREATE TABLE IF NOT EXISTS retrosheet_active_innings(
       game_id TEXT NOT NULL,parent_snapshot_hash TEXT NOT NULL,timeline_hash TEXT NOT NULL,
       published_at TEXT NOT NULL,PRIMARY KEY(game_id,parent_snapshot_hash))""",
]
GAME_READ="""SELECT game_id,parent_snapshot_hash,timeline_hash,game_date,version,source_url,source_sha,attribution,collected_at,row_count,metric_count,verification
             FROM retrosheet_inning_revisions WHERE game_id=? AND parent_snapshot_hash=? AND timeline_hash=?"""
PLAYER_READ="""SELECT game_id,player_id,game_date,metrics,row_hash FROM retrosheet_inning_player_revisions
               WHERE game_id=? AND parent_snapshot_hash=? AND timeline_hash=? ORDER BY player_id LIMIT 201"""
ACTIVE_READ="""SELECT a.game_id,a.parent_snapshot_hash,a.timeline_hash,i.verification
              FROM retrosheet_active_innings a JOIN retrosheet_active_games p
              ON a.game_id=p.game_id AND a.parent_snapshot_hash=p.snapshot_hash
              LEFT JOIN retrosheet_inning_revisions i ON i.game_id=a.game_id AND i.parent_snapshot_hash=a.parent_snapshot_hash AND i.timeline_hash=a.timeline_hash
              ORDER BY a.game_id LIMIT 5001"""
PARENT_MATCH="""EXISTS (SELECT 1 FROM retrosheet_active_games a JOIN retrosheet_game_revisions p
                 ON a.game_id=p.game_id AND a.snapshot_hash=p.snapshot_hash AND a.game_date=p.game_date
                 WHERE a.game_id=? AND a.snapshot_hash=? AND p.verification='VERIFIED')"""

def validate(item,parent):
    g,ps,ph=parent
    if set(item)!={"game_id","game_date","parent_snapshot_hash","timeline_hash","players"} or item["game_id"]!=g["game_id"] or item["game_date"]!=g["game_date"] or item["parent_snapshot_hash"]!=ph:
        raise ValueError("INNING_PARENT_MISMATCH")
    rows=item["players"]
    if not isinstance(rows,list) or not 1<=len(rows)<=200:raise ValueError("INNING_ROW_COUNT")
    weekly={p["player_id"]:p for p in ps};seen=set();count=0
    for row in rows:
        if set(row)!={"game_id","game_date","player_id","metrics","row_hash"} or row["game_id"]!=g["game_id"] or row["game_date"]!=g["game_date"]:
            raise ValueError("INNING_ROW_IDENTITY")
        pid=row["player_id"]
        if pid not in weekly or pid in seen:raise ValueError("INNING_PLAYER_IDENTITY")
        seen.add(pid)
        metrics=row["metrics"]
        if not isinstance(metrics,dict) or not metrics or set(metrics)-t.METRICS:raise ValueError("INNING_METRIC_SCHEMA")
        for key,metric in metrics.items():
            if not isinstance(metric,dict) or set(metric)!={"bins","total"}:raise ValueError("INNING_METRIC_SCHEMA")
            bins=metric["bins"];total=metric["total"]
            if not isinstance(bins,list) or len(bins)!=10 or any(type(x) is not int or x<0 for x in bins) or type(total) is not int or sum(bins)!=total or weekly[pid]["stats"].get(key)!=total:
                raise ValueError("INNING_TOTAL_MISMATCH")
            count+=1
        if row["row_hash"]!=w.digest({k:v for k,v in row.items() if k!="row_hash"}):raise ValueError("INNING_ROW_HASH")
    ordered=sorted(rows,key=lambda row:row["player_id"])
    digest=w.digest({"version":t.VERSION,"parent":ph,"rows":[row["row_hash"] for row in ordered]})
    if digest!=item["timeline_hash"]:raise ValueError("INNING_SNAPSHOT_HASH")
    return ordered,count

def keys(item):
    return [item["game_id"],item["parent_snapshot_hash"],item["timeline_hash"]]

def statements(item,parent,source_sha,at):
    if not m.sha(source_sha):raise ValueError("SOURCE_HASH_INVALID")
    rows,count=validate(item,parent);gid,ph,th=keys(item);payload=w.stable(rows)
    if len(payload.encode())>500000:raise ValueError("INNING_BATCH_TOO_LARGE")
    return [
        ("""INSERT INTO retrosheet_inning_revisions(game_id,parent_snapshot_hash,timeline_hash,game_date,version,source_url,source_sha,attribution,collected_at,row_count,metric_count,verification)
           SELECT ?,?,?,?,?,?,?,?,?,?,?,'PENDING' WHERE """+PARENT_MATCH+" ON CONFLICT(game_id,parent_snapshot_hash,timeline_hash) DO NOTHING",
         [gid,ph,th,item["game_date"],t.VERSION,r.URL,source_sha,r.NOTICE,at,len(rows),count,gid,ph]),
        ("""INSERT INTO retrosheet_inning_player_revisions(game_id,parent_snapshot_hash,timeline_hash,player_id,game_date,metrics,row_hash)
           SELECT json_extract(value,'$.game_id'),?,?,json_extract(value,'$.player_id'),json_extract(value,'$.game_date'),json_extract(value,'$.metrics'),json_extract(value,'$.row_hash')
           FROM json_each(?) WHERE """+PARENT_MATCH+" ON CONFLICT(game_id,parent_snapshot_hash,timeline_hash,player_id) DO NOTHING",
         [ph,th,payload,gid,ph]),
    ]

def verify_readback(item,parent,games,players):
    expected,count=validate(item,parent)
    if len(games)!=1 or len(players)!=len(expected):raise ValueError("INNING_READBACK_COUNT")
    g=games[0];gid,ph,th=keys(item)
    if [g[k] for k in ("game_id","parent_snapshot_hash","timeline_hash")]!=[gid,ph,th] or g["game_date"]!=item["game_date"] or g["version"]!=t.VERSION or g["source_url"]!=r.URL or not m.sha(g["source_sha"]) or g["attribution"]!=r.NOTICE or g["row_count"]!=len(expected) or g["metric_count"]!=count or g["verification"] not in ("PENDING","VERIFIED"):
        raise ValueError("INNING_GAME_READBACK")
    actual=[{**row,"metrics":json.loads(row["metrics"])} for row in players]
    if actual!=expected:raise ValueError("INNING_PLAYER_READBACK")
    validate({**item,"players":actual},parent)
    return len(expected),count

def publish(item,at,previous):
    gid,ph,th=keys(item)
    return [
        ("UPDATE retrosheet_inning_revisions SET verification='VERIFIED' WHERE game_id=? AND parent_snapshot_hash=? AND timeline_hash=? AND verification='PENDING' AND "+PARENT_MATCH,[gid,ph,th,gid,ph]),
        ("""INSERT INTO retrosheet_active_innings(game_id,parent_snapshot_hash,timeline_hash,published_at)
            SELECT game_id,parent_snapshot_hash,timeline_hash,? FROM retrosheet_inning_revisions
            WHERE game_id=? AND parent_snapshot_hash=? AND timeline_hash=? AND verification='VERIFIED' AND """+PARENT_MATCH+
         """ ON CONFLICT(game_id,parent_snapshot_hash) DO UPDATE SET timeline_hash=excluded.timeline_hash,published_at=excluded.published_at
             WHERE retrosheet_active_innings.timeline_hash=? AND retrosheet_active_innings.published_at<=excluded.published_at""",
         [at,gid,ph,th,gid,ph,previous or "NO_PREVIOUS_REVISION"])
    ]

def active_index(rows):
    if len(rows)>m.MAX_ACTIVE:raise ValueError("INNING_ACTIVE_LIMIT")
    out={}
    for row in rows:
        key=(row["game_id"],row["parent_snapshot_hash"])
        if key in out or row["verification"]!="VERIFIED" or not all(m.sha(row[k]) for k in ("parent_snapshot_hash","timeline_hash")):raise ValueError("INNING_ACTIVE_UNVERIFIED")
        out[key]=row["timeline_hash"]
    return out

def collect(db,items,parents,source_sha,report):
    report["capacity_before"]=db.capacity()
    tables={row["name"] for row in db.sql([("SELECT name FROM sqlite_master WHERE type='table'",[])])[0]["results"]}
    if not {"retrosheet_active_games","retrosheet_game_revisions","retrosheet_player_revisions"}<=tables:raise ValueError("PARENT_WAREHOUSE_NOT_INITIALIZED")
    active_parent=m.active_index(db.sql([(m.ACTIVE_READ,[])])[0]["results"])
    db.sql([(sql,[]) for sql in SCHEMA],estimate=100)
    old=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    eligible=[x for x in items if active_parent.get(x["game_id"])==x["parent_snapshot_hash"]]
    changed=[x for x in eligible if old.get(tuple(keys(x)[:2]))!=x["timeline_hash"]]
    changed.sort(key=lambda x:(x["game_date"],x["game_id"]),reverse=True)
    report.update(source_timeline_games=len(items),eligible_matching_parent_games=len(eligible),
                  queued_games=len(changed),persisted_games=0,persisted_player_timelines=0,persisted_metric_timelines=0)
    planned=100
    for item in changed[:MAX_GAMES]:
        rows,count=validate(item,parents[item["game_id"]]);cost=len(rows)*8+60
        if planned+cost>MAX_WRITES or db.writes+cost>MAX_WRITES or db.reads>=180000:break
        planned+=cost;at=w.utcnow();k=keys(item);previous=old.get(tuple(k[:2]))
        db.sql(statements(item,parents[item["game_id"]],source_sha,at),estimate=cost)
        results=db.sql([(GAME_READ,k),(PLAYER_READ,k)])
        n,metric_count=verify_readback(item,parents[item["game_id"]],results[0]["results"],results[1]["results"])
        db.sql(publish(item,at,previous),estimate=10)
        result=db.sql([("""SELECT a.timeline_hash,i.verification FROM retrosheet_active_innings a
                          JOIN retrosheet_inning_revisions i ON i.game_id=a.game_id AND i.parent_snapshot_hash=a.parent_snapshot_hash AND i.timeline_hash=a.timeline_hash
                          JOIN retrosheet_active_games p ON p.game_id=a.game_id AND p.snapshot_hash=a.parent_snapshot_hash
                          JOIN retrosheet_game_revisions g ON g.game_id=p.game_id AND g.snapshot_hash=p.snapshot_hash AND g.game_date=p.game_date
                          WHERE a.game_id=? AND a.parent_snapshot_hash=? AND g.verification='VERIFIED'""",k[:2])])[0]["results"]
        if result!=[{"timeline_hash":k[2],"verification":"VERIFIED"}]:raise ValueError("INNING_PUBLICATION_FAILED")
        report["persisted_games"]+=1;report["persisted_player_timelines"]+=n;report["persisted_metric_timelines"]+=metric_count
    after=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    report.update(active_matching_parent_after=len(after),source_matched_timelines=sum(after.get(tuple(keys(x)[:2]))==x["timeline_hash"] for x in eligible),
                  remaining_matching_parent_games=sum(after.get(tuple(keys(x)[:2]))!=x["timeline_hash"] for x in eligible),
                  d1_reads=db.reads,d1_writes=db.writes,estimated_write_budget_used=planned,
                  capacity_after=db.capacity(enforce_guardrail=False))
    if changed and not report["persisted_games"]:raise ValueError("INNING_BACKFILL_NO_PROGRESS")

def main():
    mode=os.environ.get("RETROSHEET_INNING_MODE","preview")
    days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    report={"version":VERSION,"mode":mode,"source":r.URL,"attribution":r.NOTICE,"source_season":r.SEASON,
            "live_feed":False,"model_authorized":False,"forecast_authorized":False,"deletion_authorized":False}
    try:
        if mode not in ("preview","collect") or days not in (365,730):raise ValueError("INVALID_MODE_OR_RETENTION")
        if mode=="collect" and os.environ.get("GITHUB_REF")!="refs/heads/main":raise ValueError("MAIN_ONLY_COLLECTION")
        today=w.today_et();cutoff=today-dt.timedelta(days=days-1)
        raw=r.download();source_sha=hashlib.sha256(raw).hexdigest()
        full,quality=r.reconcile(r.archive_members(raw),cutoff,today-dt.timedelta(days=1))
        parents=[m.normalize(g,ps) for g,ps in full]
        indexed={p[0]["game_id"]:p for p in parents}
        items,q=t.reconcile(parents,t.plays(raw))
        for item in items:validate(item,indexed[item["game_id"]])
        report.update(source_sha=source_sha,source_bytes=len(raw),cutoff=cutoff.isoformat(),as_of=today.isoformat(),
                      full_game_quality=quality,inning_quality=q,eligible_games=len(items),
                      eligible_player_timelines=sum(len(item["players"]) for item in items),
                      eligible_metric_timelines=sum(q["matched_metrics"].values()))
        if not items:
            if parents:raise ValueError("NO_RECONCILED_INNING_TIMELINES")
            report["result"]="NO_ELIGIBLE_HISTORICAL_GAMES";return
        if mode=="collect":collect(w.D1(),items,indexed,source_sha,report)
        report["result"]="COLLECTED" if mode=="collect" else "SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        Path("retrosheet-inning-warehouse-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
