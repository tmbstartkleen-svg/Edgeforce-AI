"""V211: bounded read-only capacity audit, NFL retention scenarios and archive roundtrip."""
import datetime as dt
import gzip
import hashlib
import json
import math
import os
import tempfile
from pathlib import Path
import nflverse_warehouse as w
import nfl_player_profiles as p

SCAN_LIMIT=50000
GAME_FIELDS=("game_id","game_date","season","week","home_team","away_team","home_score","away_score","espn_reference")
PLANNING_LIMITS={"pilot_bytes":500_000_000,"account_bytes":5_000_000_000}
def projection(size,rows,target):
    if any(type(x) is not int or x<0 for x in (size,rows,target)):
        raise ValueError("INVALID_CAPACITY_INPUT")
    if not rows:return None
    # No automatic deletion or assumed shrinkage. Whole-file ratio includes
    # indexes, other sports and fixed overhead; not a measured marginal cost.
    return max(size,(size*target+rows-1)//rows)

def assess(size,account,rows,targets=None):
    if any(type(x) is not int or x<0 for x in (size,account,rows)) or size>account:
        raise ValueError("INVALID_INVENTORY")
    fraction=max(size/PLANNING_LIMITS["pilot_bytes"],account/PLANNING_LIMITS["account_bytes"])
    scenarios=[]
    for days,target in sorted((targets or {}).items()):
        if days not in (365,730):raise ValueError("INVALID_WINDOW")
        estimate=projection(size,rows,target)
        scenarios.append({"days":days,"source_eligible_player_rows":target,"estimated_file_bytes":estimate,
            "planning_status":None if estimate is None else "STOP" if estimate>=400_000_000 or account-size+estimate>=4_000_000_000 else "WARN" if estimate>=350_000_000 or account-size+estimate>=3_500_000_000 else "OK"})
    return {"pilot_bytes":size,"account_bytes":account,"planning_limits":PLANNING_LIMITS,
        "pilot_utilization":size/PLANNING_LIMITS["pilot_bytes"],"account_utilization":account/PLANNING_LIMITS["account_bytes"],
        "status":"STOP" if fraction>=.8 else "WARN" if fraction>=.7 else "OK",
        "pilot_guardrail_headroom":max(0,400_000_000-size),
        "blended_bytes_per_weekly_record":size/rows if rows else None,"scenarios":scenarios,
        "projection_basis":"NFL_SOURCE_COUNTS_TIMES_WHOLE_FILE_BLENDED_RATIO_NOT_MARGINAL_COST",
        "projection_excludes_future_MULTISPORT_GROWTH":True,
        "deletion_authorized":False,"archive_destination_verified":False}

def read(db,sql,params=()):
    if not sql.lstrip().upper().startswith("SELECT "):
        raise ValueError("READ_ONLY_QUERY_REQUIRED")
    result=db.sql([(sql,list(params))])[0]["results"]
    if db.writes:raise ValueError("READ_ONLY_VIOLATION")
    if db.reads>180000:raise ValueError("AUDIT_READ_BUDGET")
    return result

def measure(db,tables):
    counts={}
    for table,column in (("nflverse_player_games","stats"),("nflverse_player_timeline","metrics")):
        if table not in tables:
            counts[table]={"status":"MISSING","rows":None,"payload_bytes":None}
            continue
        sql=f"SELECT count(*) AS n,coalesce(sum(length(CAST({column} AS BLOB))),0) AS bytes FROM (SELECT {column} FROM {table} LIMIT {SCAN_LIMIT+1})"
        r=read(db,sql)[0];n=r["n"];size=r["bytes"]
        if any(type(x) is not int or x<0 for x in (n,size)):raise ValueError("INVALID_MEASUREMENT")
        counts[table]={"status":"SCAN_LIMIT_EXCEEDED" if n>SCAN_LIMIT else "MEASURED",
            "rows":n if n<=SCAN_LIMIT else None,"payload_bytes":size if n<=SCAN_LIMIT else None,
            "rows_at_least":n}
    return counts

def source_targets(today):
    cutoff=today-dt.timedelta(days=729)
    raw,sha=w.download(w.SCHEDULE_URL)
    assets=[{"url":w.SCHEDULE_URL,"sha256":sha}]
    games=w.schedule_index(w.csv_rows(raw,{"game_id","gameday","season","week","home_team","away_team","home_score","away_score"}),cutoff,today)
    players={}
    for season in sorted({g["season"] for g in games.values()}):
        url=w.asset_url(season);raw,sha=w.download(url);assets.append({"url":url,"sha256":sha})
        group,_=w.normalize_players(w.csv_rows(raw,{"game_id","player_id","season","week","team","opponent_team","player_display_name"}),{gid:g for gid,g in games.items() if g["season"]==season})
        players.update(group)
    if not players:raise ValueError("NO_SOURCE_TARGETS")
    targets={}
    for days in (365,730):
        start=(today-dt.timedelta(days=days-1)).isoformat()
        targets[days]=sum(len(group) for gid,group in players.items() if games[gid]["game_date"]>=start)
    return targets,assets

def validate_bundle(bundle):
    game=bundle["game"];players=bundle["players"]
    if set(game)!=set(GAME_FIELDS) or not w.GAME_ID.fullmatch(game["game_id"]) or not 2<=len(players)<=200:
        raise ValueError("ARCHIVE_GAME_INVALID")
    parsed=[p.validated_weekly(r) for r in players]
    if len({r["player_id"] for r in parsed})!=len(parsed) or any(r["game_id"]!=game["game_id"] or r["game_date"]!=game["game_date"] or not w.PLAYER_ID.fullmatch(r["player_id"]) or {r["team"],r["opponent"]}!={game["home_team"],game["away_team"]} for r in parsed):
        raise ValueError("ARCHIVE_PLAYER_IDENTITY")
    if w.snapshot_hash(game,parsed)!=bundle["snapshot_hash"] or len(parsed)!=bundle["player_count"]:
        raise ValueError("ARCHIVE_SNAPSHOT_MISMATCH")
    return parsed

def archive_roundtrip(bundle):
    players=validate_bundle(bundle)
    raw=w.stable(bundle).encode()
    if len(raw)>2_000_000:raise ValueError("ARCHIVE_SAMPLE_LIMIT")
    with tempfile.TemporaryDirectory() as folder:
        path=Path(folder)/"sample.json.gz"
        path.write_bytes(gzip.compress(raw,mtime=0))
        compressed=path.read_bytes()
        restored=gzip.decompress(compressed)
        if restored!=raw or validate_bundle(json.loads(restored))!=players:
            raise ValueError("ARCHIVE_ROUNDTRIP_MISMATCH")
        return {"status":"LOCAL_ROUNDTRIP_VERIFIED","game_count":1,"player_rows":len(players),
                "uncompressed_bytes":len(raw),"compressed_bytes":len(compressed),
                "sha256":hashlib.sha256(compressed).hexdigest(),
                "snapshot_hash":bundle["snapshot_hash"],"destination":"EPHEMERAL_LOCAL_TEST",
                "durable_archive":False,"deletion_authorized":False}

def sample_archive(db,tables):
    if not {"nflverse_games","nflverse_player_games"}<=tables:return {"status":"MISSING_TABLES"}
    rows=read(db,"SELECT "+",".join(GAME_FIELDS)+",snapshot_hash,player_count,source_url,source_sha,collected_at FROM nflverse_games WHERE verification='VERIFIED' ORDER BY game_date,game_id LIMIT 1")
    if not rows:return {"status":"NO_VERIFIED_GAMES"}
    g=rows[0]
    players=read(db,w.READBACK_SQL+" LIMIT 201",[g["game_id"]])
    # Reconstitute the exact canonical game and player snapshot. Do not export
    # entire tables or write the archive to a remote destination.
    bundle={"game":{k:g[k] for k in GAME_FIELDS},"players":[p.validated_weekly(r) for r in players],
            "snapshot_hash":g["snapshot_hash"],"player_count":g["player_count"],
            "source":{"schedule_url":g["source_url"],"schedule_sha":g["source_sha"],"collected_at":g["collected_at"],
                      "player_stats_url":w.asset_url(g["season"]),"attribution":w.ATTRIBUTION,"license":w.LICENSE}}
    return archive_roundtrip(bundle)

def main():
    report={"version":"warehouse-capacity-v211","checked_at":w.utcnow(),"result":"STOPPED",
            "deletion_authorized":False,"archive_destination_verified":False}
    try:
        retention=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
        if retention not in (365,730):raise ValueError("INVALID_RETENTION")
        db=w.D1()
        inventory=db.capacity(enforce_guardrail=False)
        report.update(assess(inventory["pilot_bytes"],inventory["account_bytes"],0))
        report["retention_days"]=retention
        if report["status"]=="STOP":
            report["result"]="CAPACITY_STOP"
            return
        tables={r["name"] for r in read(db,"SELECT name FROM sqlite_master WHERE type='table'")}
        counts=measure(db,tables);report["tables"]=counts
        rows=counts["nflverse_player_games"]["rows"]
        if rows is None or rows==0:
            report["result"]="INSUFFICIENT_STORAGE_SAMPLE"
            return
        targets,assets=source_targets(w.today_et())
        report.update(assess(inventory["pilot_bytes"],inventory["account_bytes"],rows,targets))
        report["source_assets"]=assets
        report["archive_test"]=sample_archive(db,tables)
        report.update(reads=db.reads,writes=db.writes,result="AUDITED")
    except Exception as exc:
        report["error"]=str(exc)[:160]
        raise
    finally:
        Path("warehouse-capacity.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))

if __name__=="__main__":main()
