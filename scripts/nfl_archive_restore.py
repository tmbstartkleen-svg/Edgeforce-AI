"""V213: verified NFL game snapshot export and isolated SQLite restore.
Private R2 upload requires an explicitly enabled existing bucket and scoped credentials.
No D1 writes, raw public GitHub artifacts, deletion or retention enforcement.
"""
import argparse
import datetime as dt
import gzip
import hashlib
import io
import json
import os
import re
import sqlite3
import subprocess
import tempfile
from pathlib import Path
import nflverse_warehouse as w
import nflverse_player_timelines as t
import nfl_player_profiles as p
import warehouse_capacity as c

VERSION="edgeforce-nfl-archive-v1"
MAX_GAMES=20
MAX_RAW_BYTES=2_000_000
GAME_COLS=c.GAME_FIELDS+("source_url","source_sha","collected_at","player_count","snapshot_hash","verification")
PLAYER_COLS=p.WEEKLY_FIELDS+("source_url","source_sha","collected_at")
TIMED_GAME_COLS=("game_id","game_date","version","weekly_snapshot_hash","timeline_hash","source_url","source_sha","collected_at","row_count","metric_count","mismatched_metrics","verification")
TIMED_PLAYER_COLS=p.TIMELINE_FIELDS
TABLES={
    "nflverse_games":GAME_COLS,"nflverse_player_games":PLAYER_COLS,
    "nflverse_timeline_games":TIMED_GAME_COLS,"nflverse_player_timeline":TIMED_PLAYER_COLS
}

def digest(raw):return hashlib.sha256(raw).hexdigest()
def sha(v):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) is not None
def select(db,table,where,params=(),suffix=""):
    if table not in TABLES:raise ValueError("UNKNOWN_ARCHIVE_TABLE")
    return c.read(db,"SELECT "+",".join(TABLES[table])+" FROM "+table+" WHERE "+where+" "+suffix,params)

def validate(bundle):
    if bundle.get("version")!=VERSION or bundle.get("attribution")!=w.ATTRIBUTION or bundle.get("license")!=w.LICENSE:
        raise ValueError("ARCHIVE_VERSION_OR_ATTRIBUTION")
    g=bundle["game"];players=bundle["players"];tg=bundle["timeline_game"];timed=bundle["timeline_players"]
    if set(g)!=set(GAME_COLS) or g["verification"]!="VERIFIED" or g["source_url"]!=w.SCHEDULE_URL or not sha(g["source_sha"]) or not sha(g["snapshot_hash"]):
        raise ValueError("GAME_PROVENANCE_INVALID")
    if not all(set(r)==set(PLAYER_COLS) and r["source_url"]==w.asset_url(g["season"]) and sha(r["source_sha"]) for r in players):
        raise ValueError("PLAYER_PROVENANCE_INVALID")
    parsed=c.validate_bundle({"game":{k:g[k] for k in c.GAME_FIELDS},"players":players,
                              "snapshot_hash":g["snapshot_hash"],"player_count":g["player_count"]})
    # Ensure canonical player IDs and totals match the current verified timeline.
    if tg is None:
        if timed:raise ValueError("ORPHAN_TIMELINE")
        return
    if set(tg)!=set(TIMED_GAME_COLS) or tg["verification"]!="VERIFIED" or tg["version"]!=t.VERSION or tg["game_id"]!=g["game_id"] or tg["game_date"]!=g["game_date"] or tg["weekly_snapshot_hash"]!=g["snapshot_hash"] or tg["source_url"]!=t.pbp_url(g["season"]) or not sha(tg["source_sha"]):
        raise ValueError("TIMELINE_PROVENANCE_INVALID")
    if len(timed)!=tg["row_count"] or not timed or len(timed)>200 or len({r["player_id"] for r in timed})!=len(timed):
        raise ValueError("TIMELINE_COUNT_INVALID")
    weekly={r["player_id"]:r for r in parsed};metric_count=0
    for row in timed:
        if set(row)!=set(TIMED_PLAYER_COLS) or row["player_id"] not in weekly:
            raise ValueError("TIMELINE_IDENTITY_INVALID")
        metrics=p.validated_timeline(row,weekly[row["player_id"]])
        if not metrics:raise ValueError("TIMELINE_EMPTY")
        metric_count+=len(metrics)
    if type(tg["mismatched_metrics"]) is not int or tg["mismatched_metrics"]<0 or metric_count!=tg["metric_count"]:
        raise ValueError("TIMELINE_METRIC_COUNT_INVALID")
    expected=w.digest({"version":tg["version"],"weekly":g["snapshot_hash"],
                       "rows":[r["row_hash"] for r in sorted(timed,key=lambda r:r["player_id"])],"mismatch":tg["mismatched_metrics"]})
    if expected!=tg["timeline_hash"]:raise ValueError("TIMELINE_SNAPSHOT_MISMATCH")

def bundle_game(db,g):
    gid=g["game_id"]
    players=select(db,"nflverse_player_games","game_id=?",[gid],"ORDER BY player_id LIMIT 201")
    tg=select(db,"nflverse_timeline_games","game_id=? AND verification='VERIFIED' AND weekly_snapshot_hash=?",[gid,g["snapshot_hash"]])
    if len(tg)>1:raise ValueError("AMBIGUOUS_TIMELINE")
    timed=select(db,"nflverse_player_timeline","game_id=?",[gid],"ORDER BY player_id LIMIT 201") if tg else []
    bundle={"version":VERSION,"attribution":w.ATTRIBUTION,"license":w.LICENSE,
            "game":g,"players":players,"timeline_game":tg[0] if tg else None,"timeline_players":timed}
    validate(bundle)
    if select(db,"nflverse_games","game_id=?",[gid])!=[g]:
        raise ValueError("SOURCE_SNAPSHOT_CHANGED")
    if tg and select(db,"nflverse_timeline_games","game_id=?",[gid])!=tg:
        raise ValueError("SOURCE_TIMELINE_CHANGED")
    return bundle

def encode(bundle):
    validate(bundle)
    raw=w.stable(bundle).encode()
    if len(raw)>MAX_RAW_BYTES:raise ValueError("ARCHIVE_SIZE_LIMIT")
    return gzip.compress(raw,mtime=0)

def restore(compressed,expected_sha):
    if len(compressed)>MAX_RAW_BYTES or digest(compressed)!=expected_sha:
        raise ValueError("ARCHIVE_CHECKSUM_MISMATCH")
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as f:
        raw=f.read(MAX_RAW_BYTES+1)
    if len(raw)>MAX_RAW_BYTES:raise ValueError("ARCHIVE_SIZE_LIMIT")
    bundle=json.loads(raw)
    validate(bundle)
    # Restore into a fresh, isolated SQLite database; never execute arbitrary
    # SQL from the archive. Verify exact columns, values and snapshot hashes.
    rows={"nflverse_games":[bundle["game"]],"nflverse_player_games":bundle["players"],
          "nflverse_timeline_games":[bundle["timeline_game"]] if bundle["timeline_game"] else [],
          "nflverse_player_timeline":bundle["timeline_players"]}
    db=sqlite3.connect(":memory:");db.row_factory=sqlite3.Row
    try:
        for sql in w.SCHEMA+t.SCHEMA:db.execute(sql)
        for table,columns in TABLES.items():
            if rows[table]:
                db.executemany("INSERT INTO "+table+" ("+",".join(columns)+") VALUES ("+",".join("?" for _ in columns)+")",
                               [tuple(r[k] for k in columns) for r in rows[table]])
            key="player_id" if table.endswith(("player_games","player_timeline")) else "game_id"
            actual=[dict(r) for r in db.execute("SELECT "+",".join(columns)+" FROM "+table+" ORDER BY "+key)]
            if actual!=sorted(rows[table],key=lambda r:r[key]):raise ValueError("SQLITE_RESTORE_MISMATCH")
        if db.execute("PRAGMA integrity_check").fetchone()[0]!="ok":raise ValueError("SQLITE_INTEGRITY_FAILURE")
    finally:db.close()
    return {"weekly_rows":len(rows["nflverse_player_games"]),"timeline_rows":len(rows["nflverse_player_timeline"]),
            "timeline_included":bundle["timeline_game"] is not None,"sqlite_restore_verified":True}

def archive_key(bundle,checksum):
    if not sha(checksum):raise ValueError("INVALID_ARCHIVE_CHECKSUM")
    gid=bundle["game"]["game_id"]
    if not w.GAME_ID.fullmatch(gid):raise ValueError("INVALID_ARCHIVE_KEY")
    return "edgeforce/nfl/v1/"+gid+"/"+checksum+".json.gz"

class R2:
    def __init__(self):
        self.bucket=os.environ.get("EDGEFORCE_R2_ARCHIVE_BUCKET","")
        account=os.environ.get("CLOUDFLARE_ACCOUNT_ID","")
        if os.environ.get("EDGEFORCE_PRIVATE_ARCHIVE_ENABLED")!="true" or not re.fullmatch(r"edgeforce-[a-z0-9-]{3,49}",self.bucket) or not re.fullmatch(r"[a-fA-F0-9]{32}",account):
            raise ValueError("PRIVATE_R2_DESTINATION_NOT_CONFIGURED")
        if not os.environ.get("AWS_ACCESS_KEY_ID") or not os.environ.get("AWS_SECRET_ACCESS_KEY"):
            raise ValueError("R2_SCOPED_CREDENTIALS_REQUIRED")
        self.endpoint="https://"+account+".r2.cloudflarestorage.com"
    def call(self,args):
        return subprocess.run(["aws","--endpoint-url",self.endpoint,"--region","auto","--no-cli-pager","s3api",*args],
                              stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=90,check=False)
    def put_verified(self,key,data):
        checksum=digest(data)
        with tempfile.TemporaryDirectory() as folder:
            source=Path(folder)/"source.gz";remote=Path(folder)/"remote.gz"
            source.write_bytes(data)
            # Conditional creation; never overwrite. If the response is
            # ambiguous, only accept a subsequent exact byte-for-byte read.
            self.call(["put-object","--bucket",self.bucket,"--key",key,"--body",str(source),"--if-none-match","*",
                       "--content-type","application/gzip","--metadata","sha256="+checksum])
            result=self.call(["get-object","--bucket",self.bucket,"--key",key,str(remote)])
            if result.returncode or not remote.exists() or remote.stat().st_size!=len(data):
                raise ValueError("REMOTE_ARCHIVE_READBACK_FAILED")
            returned=remote.read_bytes()
            if returned!=data:raise ValueError("REMOTE_ARCHIVE_BYTES_MISMATCH")
            return restore(returned,checksum)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--mode",choices=("preview","archive"),default="preview")
    parser.add_argument("--from-date",required=True)
    parser.add_argument("--to-date",required=True)
    a=parser.parse_args()
    start=w.date_value(a.from_date);end=w.date_value(a.to_date)
    report={"version":VERSION,"mode":a.mode,"result":"STOPPED","remote_archive_verified":False,
            "deletion_authorized":False,"complete_database_backup":False,"objects":[]}
    try:
        if not start or not end or start>end or end>=w.today_et() or (end-start).days>6:
            raise ValueError("ARCHIVE_DATE_RANGE_INVALID")
        if a.mode=="archive" and os.environ.get("GITHUB_REF")!="refs/heads/main":
            raise ValueError("MAIN_ONLY_ARCHIVE")
        target=R2() if a.mode=="archive" else None
        db=w.D1()
        games=select(db,"nflverse_games","verification='VERIFIED' AND game_date>=? AND game_date<=?",
                     [start.isoformat(),end.isoformat()],f"ORDER BY game_date,game_id LIMIT {MAX_GAMES+1}")
        if not games or len(games)>MAX_GAMES:raise ValueError("ARCHIVE_GAME_COUNT_LIMIT_OR_EMPTY")
        for game in games:
            bundle=bundle_game(db,game);compressed=encode(bundle);checksum=digest(compressed);key=archive_key(bundle,checksum)
            receipt=restore(compressed,checksum)
            if target:receipt=target.put_verified(key,compressed)
            report["objects"].append({"key":key,"sha256":checksum,"compressed_bytes":len(compressed),**receipt})
        report.update(result="REMOTE_RESTORE_VERIFIED" if target else "LOCAL_RESTORE_VERIFIED",
                      remote_archive_verified=target is not None,reads=db.reads,writes=db.writes)
    except Exception as exc:
        report["error"]=str(exc)[:200];raise
    finally:
        Path("archive-restore-receipt.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))
if __name__=="__main__":main()
