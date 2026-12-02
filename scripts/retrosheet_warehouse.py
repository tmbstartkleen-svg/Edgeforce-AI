"""V215: bounded, source-separated Retrosheet historical persistence.
Only verified snapshots may be published. Older revisions are retained.
"""
import datetime as dt
import hashlib
import json
import os
import re
from pathlib import Path
import nflverse_warehouse as w
import retrosheet_history_preview as r

VERSION="retrosheet-warehouse-v1"
MAX_GAMES=60
MAX_ESTIMATED_WRITES=15000
MAX_ACTIVE=5000
GAME_FIELDS={"game_id","game_date","home_team","away_team","home_runs","away_runs","game_type"}
ROW_FIELDS={"game_id","player_id","team","game_date","stats","row_hash"}
SCHEMA=[
    """CREATE TABLE IF NOT EXISTS retrosheet_game_revisions (
        game_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,game_date TEXT NOT NULL,
        game_json TEXT NOT NULL CHECK(json_valid(game_json)),player_count INTEGER NOT NULL,
        source_url TEXT NOT NULL,source_sha TEXT NOT NULL,attribution TEXT NOT NULL,
        collected_at TEXT NOT NULL,verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED')),
        PRIMARY KEY(game_id,snapshot_hash))""",
    """CREATE TABLE IF NOT EXISTS retrosheet_player_revisions (
        game_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,player_id TEXT NOT NULL,
        game_date TEXT NOT NULL,team TEXT NOT NULL,stats TEXT NOT NULL CHECK(json_valid(stats)),row_hash TEXT NOT NULL,
        PRIMARY KEY(game_id,snapshot_hash,player_id))""",
    "CREATE INDEX IF NOT EXISTS retrosheet_player_history_idx ON retrosheet_player_revisions(player_id,game_date)",
    """CREATE TABLE IF NOT EXISTS retrosheet_active_games (
        game_id TEXT PRIMARY KEY,snapshot_hash TEXT NOT NULL,game_date TEXT NOT NULL,published_at TEXT NOT NULL)""",
    "CREATE INDEX IF NOT EXISTS retrosheet_active_date_idx ON retrosheet_active_games(game_date,game_id)",
]
GAME_READ="SELECT game_id,snapshot_hash,game_date,game_json,player_count,source_url,source_sha,attribution,collected_at,verification FROM retrosheet_game_revisions WHERE game_id=? AND snapshot_hash=?"
PLAYER_READ="SELECT game_id,player_id,game_date,team,stats,row_hash FROM retrosheet_player_revisions WHERE game_id=? AND snapshot_hash=? ORDER BY player_id LIMIT 201"
ACTIVE_READ="SELECT a.game_id,a.snapshot_hash,a.game_date,g.verification FROM retrosheet_active_games a LEFT JOIN retrosheet_game_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date ORDER BY a.game_date,a.game_id LIMIT 5001"

def sha(value):
    return isinstance(value,str) and re.fullmatch(r"[a-f0-9]{64}",value) is not None

def normalize(game,players):
    if set(game)!=GAME_FIELDS or not r.GID.fullmatch(game["game_id"]) or not w.date_value(game["game_date"]):
        raise ValueError("GAME_SCHEMA_INVALID")
    if not all(r.TEAM.fullmatch(game[k]) for k in ("home_team","away_team")) or game["home_team"]==game["away_team"] or game["home_runs"]==game["away_runs"]:
        raise ValueError("GAME_TEAM_OR_SCORE_INVALID")
    if any(type(game[k]) is not int or game[k]<0 for k in ("home_runs","away_runs")):
        raise ValueError("GAME_SCORE_INVALID")
    if not 2<=len(players)<=200:
        raise ValueError("PLAYER_COUNT_INVALID")
    g={**game,"game_id":"retrosheet:"+game["game_id"]}
    seen=set()
    for row in players:
        if set(row)!=ROW_FIELDS or row["game_id"]!=g["game_id"] or row["game_date"]!=g["game_date"] or row["team"] not in (g["home_team"],g["away_team"]):
            raise ValueError("PLAYER_SCOPE_INVALID")
        pid=row["player_id"]
        if not pid.startswith("retrosheet:") or not r.PID.fullmatch(pid.removeprefix("retrosheet:")) or pid in seen:
            raise ValueError("PLAYER_IDENTITY_INVALID")
        seen.add(pid)
        stats=row["stats"]
        if not isinstance(stats,dict) or not stats or set(stats)-set(r.BAT+r.PITCH+("b_total_bases",)) or any(type(v) is not int or v<0 for v in stats.values()):
            raise ValueError("PLAYER_STATS_INVALID")
        if row["row_hash"]!=w.digest({k:v for k,v in row.items() if k!="row_hash"}):
            raise ValueError("PLAYER_HASH_MISMATCH")
    if {p["team"] for p in players}!={g["home_team"],g["away_team"]}:
        raise ValueError("TEAM_COVERAGE_INVALID")
    ordered=sorted(players,key=lambda p:p["player_id"])
    snapshot=w.digest({"game":g,"row_hashes":[p["row_hash"] for p in ordered],"version":VERSION})
    return g,ordered,snapshot

def statements(game,players,snapshot,source_sha,at):
    if not sha(source_sha) or not sha(snapshot):raise ValueError("SOURCE_HASH_INVALID")
    payload=w.stable(players)
    if len(payload.encode())>500000:raise ValueError("GAME_BATCH_TOO_LARGE")
    return [
        ("""INSERT INTO retrosheet_game_revisions(game_id,snapshot_hash,game_date,game_json,player_count,source_url,source_sha,attribution,collected_at,verification)
             VALUES(?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(game_id,snapshot_hash) DO NOTHING""",
         [game["game_id"],snapshot,game["game_date"],w.stable(game),len(players),r.URL,source_sha,r.NOTICE,at]),
        ("""INSERT INTO retrosheet_player_revisions(game_id,snapshot_hash,player_id,game_date,team,stats,row_hash)
             SELECT json_extract(value,'$.game_id'),?,json_extract(value,'$.player_id'),json_extract(value,'$.game_date'),json_extract(value,'$.team'),json_extract(value,'$.stats'),json_extract(value,'$.row_hash')
             FROM json_each(?) WHERE 1 ON CONFLICT(game_id,snapshot_hash,player_id) DO NOTHING""",
         [snapshot,payload])
    ]

def verify_readback(game,players,snapshot,game_rows,player_rows):
    if len(game_rows)!=1 or len(player_rows)!=len(players):raise ValueError("READBACK_COUNT_MISMATCH")
    stored=game_rows[0]
    if (stored["game_id"]!=game["game_id"] or stored["snapshot_hash"]!=snapshot or stored["game_date"]!=game["game_date"]
        or json.loads(stored["game_json"])!=game or stored["player_count"]!=len(players)
        or stored["source_url"]!=r.URL or stored["attribution"]!=r.NOTICE or not sha(stored["source_sha"])
        or stored["verification"] not in ("PENDING","VERIFIED")):
        raise ValueError("GAME_READBACK_MISMATCH")
    actual=[{**row,"stats":json.loads(row["stats"])} for row in player_rows]
    if actual!=players:raise ValueError("PLAYER_READBACK_MISMATCH")
    original={**game,"game_id":game["game_id"].removeprefix("retrosheet:")}
    if normalize(original,actual)[2]!=snapshot:raise ValueError("SNAPSHOT_READBACK_MISMATCH")

def publish_statements(game,snapshot,at,previous):
    # Compare the previously observed pointer before publishing a correction.
    # No older revision or player record is overwritten or deleted.
    return [
        ("UPDATE retrosheet_game_revisions SET verification='VERIFIED' WHERE game_id=? AND snapshot_hash=? AND verification='PENDING'",[game["game_id"],snapshot]),
        ("""INSERT INTO retrosheet_active_games(game_id,snapshot_hash,game_date,published_at)
            SELECT game_id,snapshot_hash,game_date,? FROM retrosheet_game_revisions
            WHERE game_id=? AND snapshot_hash=? AND verification='VERIFIED'
            ON CONFLICT(game_id) DO UPDATE SET snapshot_hash=excluded.snapshot_hash,game_date=excluded.game_date,published_at=excluded.published_at
            WHERE retrosheet_active_games.snapshot_hash=? AND retrosheet_active_games.published_at<=excluded.published_at""",
         [at,game["game_id"],snapshot,previous or "NO_PREVIOUS_REVISION"])
    ]

def active_index(rows):
    if len(rows)>MAX_ACTIVE:raise ValueError("ACTIVE_INVENTORY_LIMIT")
    active={}
    for row in rows:
        gid=row["game_id"]
        if not gid.startswith("retrosheet:") or not r.GID.fullmatch(gid.removeprefix("retrosheet:")) or gid in active or row["verification"]!="VERIFIED" or not sha(row["snapshot_hash"]):
            raise ValueError("ACTIVE_POINTER_UNVERIFIED")
        active[gid]=row["snapshot_hash"]
    return active

def collect(db,items,source_sha,report):
    report["capacity_before"]=db.capacity()
    db.sql([(sql,[]) for sql in SCHEMA],estimate=100)
    active=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    changed=[item for item in items if active.get(item[0]["game_id"])!=item[2]]
    changed.sort(key=lambda item:(item[0]["game_date"],item[0]["game_id"]),reverse=True)
    report.update(active_before=len(active),queued_games=len(changed),newly_verified_games=0,newly_verified_player_rows=0,correction_revisions=0)
    planned=100
    for game,players,snapshot in changed[:MAX_GAMES]:
        cost=len(players)*8+50
        if planned+cost>MAX_ESTIMATED_WRITES or db.writes+cost>MAX_ESTIMATED_WRITES or db.reads>=180000:break
        planned+=cost
        at=w.utcnow();gid=game["game_id"];previous=active.get(gid)
        db.sql(statements(game,players,snapshot,source_sha,at),estimate=cost)
        results=db.sql([(GAME_READ,[gid,snapshot]),(PLAYER_READ,[gid,snapshot])])
        verify_readback(game,players,snapshot,results[0]["results"],results[1]["results"])
        db.sql(publish_statements(game,snapshot,at,previous),estimate=10)
        result=db.sql([("SELECT a.snapshot_hash,g.verification FROM retrosheet_active_games a JOIN retrosheet_game_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash WHERE a.game_id=?",[gid])])[0]["results"]
        if result!=[{"snapshot_hash":snapshot,"verification":"VERIFIED"}]:raise ValueError("PUBLICATION_READBACK_FAILED")
        active[gid]=snapshot
        report["newly_verified_games"]+=1
        report["newly_verified_player_rows"]+=len(players)
        report["correction_revisions"]+=int(previous is not None)
    verified_after=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    eligible={g["game_id"]:snapshot for g,_,snapshot in items}
    report.update(active_after=len(verified_after),
        currently_matching_source_games=sum(verified_after.get(gid)==snapshot for gid,snapshot in eligible.items()),
        active_outside_or_absent_from_current_source=sum(gid not in eligible for gid in verified_after),
        remaining_eligible_games=sum(verified_after.get(gid)!=snapshot for gid,snapshot in eligible.items()),
        d1_reads=db.reads,d1_writes=db.writes,estimated_write_budget_used=planned,
        capacity_after=db.capacity(enforce_guardrail=False))
    if changed and report["newly_verified_games"]==0:raise ValueError("BACKFILL_NO_PROGRESS")

def main():
    mode=os.environ.get("RETROSHEET_MODE","preview");days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    report={"version":VERSION,"mode":mode,"source":r.URL,"attribution":r.NOTICE,"source_season":r.SEASON,
            "live_feed":False,"model_authorized":False,"forecast_authorized":False,"deletion_authorized":False}
    try:
        if mode not in ("preview","collect") or days not in (365,730):raise ValueError("INVALID_MODE_OR_RETENTION")
        if mode=="collect" and os.environ.get("GITHUB_REF")!="refs/heads/main":raise ValueError("MAIN_ONLY_COLLECTION")
        today=w.today_et();cutoff=today-dt.timedelta(days=days-1)
        raw=r.download();source_sha=hashlib.sha256(raw).hexdigest()
        verified,quality=r.reconcile(r.archive_members(raw),cutoff,today-dt.timedelta(days=1))
        items=[normalize(g,ps) for g,ps in verified]
        report.update(source_sha=source_sha,source_bytes=len(raw),cutoff=cutoff.isoformat(),as_of=today.isoformat(),
                      quality=quality,eligible_player_rows=sum(len(ps) for _,ps,_ in items),
                      eligible_games=len(items),latest_source_game=max((g["game_date"] for g,_,_ in items),default=None))
        if not items:
            report["result"]="NO_ELIGIBLE_HISTORICAL_GAMES"
            return
        if mode=="collect":collect(w.D1(),items,source_sha,report)
        report["result"]="COLLECTED" if mode=="collect" else "SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        Path("retrosheet-warehouse-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
