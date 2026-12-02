"""V204: research-only NFL player performance intervals, reconciled to weekly totals.
Data: nflverse/nflfastR, CC BY 4.0; schedule data Lee Sharpe/nfldata.
Five-minute game-clock bins (12 regulation, one combined overtime). Not player minutes played.
"""
import csv
import datetime as dt
import gzip
import io
import json
import os
from collections import defaultdict
from pathlib import Path
import nflverse_warehouse as w

VERSION="nflverse-clock-v1"
METRICS={
    "passing_yards":("passer_player_id","passing_yards"),
    "rushing_yards":("rusher_player_id","rushing_yards"),
    "receiving_yards":("receiver_player_id","receiving_yards"),
    "receptions":("receiver_player_id","complete_pass"),
    "passing_tds":("passer_player_id","pass_touchdown"),
    "rushing_tds":("rusher_player_id","rush_touchdown"),
    "receiving_tds":("receiver_player_id","pass_touchdown"),
}
REQUIRED={"game_id","play_id","drive","game_date","home_team","away_team","posteam","qtr","quarter_seconds_remaining","play_type","two_point_attempt","total_home_score","total_away_score"}|{x for pair in METRICS.values() for x in pair}
SCHEMA=[
    """CREATE TABLE IF NOT EXISTS nflverse_timeline_games (game_id TEXT PRIMARY KEY, game_date TEXT NOT NULL, version TEXT NOT NULL, weekly_snapshot_hash TEXT NOT NULL, timeline_hash TEXT NOT NULL, source_url TEXT NOT NULL, source_sha TEXT NOT NULL, collected_at TEXT NOT NULL, row_count INTEGER NOT NULL, metric_count INTEGER NOT NULL, mismatched_metrics INTEGER NOT NULL, verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED','MISMATCH')))""",
    "CREATE INDEX IF NOT EXISTS nflverse_timeline_game_date_idx ON nflverse_timeline_games(game_date,verification)",
    """CREATE TABLE IF NOT EXISTS nflverse_player_timeline (game_id TEXT NOT NULL, player_id TEXT NOT NULL, game_date TEXT NOT NULL, metrics TEXT NOT NULL CHECK(json_valid(metrics)), row_hash TEXT NOT NULL, PRIMARY KEY(game_id,player_id))""",
    "CREATE INDEX IF NOT EXISTS nflverse_player_timeline_idx ON nflverse_player_timeline(player_id,game_date)",
]
READBACK="SELECT game_id,player_id,game_date,metrics,row_hash FROM nflverse_player_timeline WHERE game_id=? ORDER BY player_id"

def pbp_url(season):
    if not isinstance(season,int) or not 1999<=season<=2100:
        raise ValueError("INVALID_SEASON")
    return w.BASE+f"pbp/play_by_play_{season}.csv.gz"

def whole(value):
    n=w.numeric(value)
    return n if type(n) is int else None

def clock_slot(qtr,remaining):
    q=whole(qtr);r=whole(remaining)
    if q is None or r is None or not 1<=q<=20 or not 0<=r<=900:
        return None
    if q>=5:
        return 12
    return (q-1)*3+min(2,(900-r)//300)

def pbp_rows(raw):
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as compressed:
        with io.TextIOWrapper(compressed,encoding="utf-8-sig",newline="") as stream:
            reader=csv.DictReader(stream)
            if not reader.fieldnames or len(set(reader.fieldnames))!=len(reader.fieldnames) or not REQUIRED.issubset(reader.fieldnames):
                missing=REQUIRED-set(reader.fieldnames or [])
                raise ValueError("PBP_SCHEMA_UNVERIFIED:"+",".join(sorted(missing)))
            for i,row in enumerate(reader):
                if i>=150000:
                    raise ValueError("PBP_ROW_LIMIT")
                yield row

def reconcile(rows,games,players):
    # Contributions only from provider-labelled, non-null values and explicit player IDs.
    # The same game/drive/play cannot contribute twice. Conflicting duplicates block the game.
    sums={};seen={};bad=set();last_score={};seen_games=set()
    team_by_game={gid:{p["player_id"]:p["team"] for p in group} for gid,group in players.items()}
    for r in rows:
        gid=r.get("game_id")
        if gid not in players or gid not in games:
            continue
        g=games[gid];seen_games.add(gid)
        if r.get("game_date")!=g["game_date"] or r.get("home_team")!=g["home_team"] or r.get("away_team")!=g["away_team"]:
            bad.add(gid);continue
        play=whole(r.get("play_id"));drive=whole(r.get("drive"))
        hs=whole(r.get("total_home_score"));aws=whole(r.get("total_away_score"))
        if play is not None and hs is not None and aws is not None:
            prior=last_score.get(gid)
            if prior is None or play>prior[0]:
                last_score[gid]=(play,hs,aws)
            elif play==prior[0] and (hs,aws)!=prior[1:]:
                bad.add(gid)
        if r.get("play_type")=="no_play" or whole(r.get("two_point_attempt"))==1:
            continue
        values=[]
        for stat,(pid_key,value_key) in METRICS.items():
            pid=r.get(pid_key) or ""
            n=whole(r.get(value_key))
            if not w.PLAYER_ID.fullmatch(pid) or n is None or pid not in team_by_game[gid]:
                continue
            if r.get("posteam")!=team_by_game[gid][pid]:
                bad.add(gid);continue
            if stat.endswith("_tds") or stat=="receptions":
                if n not in (0,1):
                    bad.add(gid);continue
            values.append((pid,stat,n))
        if not values:
            continue
        slot=clock_slot(r.get("qtr"),r.get("quarter_seconds_remaining"))
        if play is None or drive is None or slot is None:
            bad.add(gid);continue
        key=(gid,drive,play)
        signature=(slot,tuple(values))
        if key in seen:
            if seen[key]!=signature:
                bad.add(gid)
            continue
        seen[key]=signature
        for pid,stat,n in values:
            bins=sums.setdefault((gid,pid,stat),[0]*13)
            bins[slot]+=n
    output={};quality={"games_with_pbp":len(seen_games),"quarantined_games":0,"mismatched_metrics":0,"verified_metrics":0,"rows":0}
    for gid in sorted(players):
        g=games[gid];score=last_score.get(gid)
        if gid in bad or score is None or score[1:]!=(g["home_score"],g["away_score"]):
            quality["quarantined_games"]+=1;continue
        result=[];mismatch=0;matched=0
        for p in players[gid]:
            metrics={}
            for stat in METRICS:
                bins=sums.get((gid,p["player_id"],stat))
                total=p["stats"].get(stat)
                if type(total) is not int:
                    continue
                if bins is None:
                    if total!=0:
                        mismatch+=1
                    continue
                if sum(bins)!=total:
                    mismatch+=1;continue
                metrics[stat]={"bins":bins,"total":total}
            if not metrics:
                continue
            matched+=len(metrics)
            row={"game_id":gid,"player_id":p["player_id"],"game_date":g["game_date"],"metrics":metrics}
            row["row_hash"]=w.digest(row)
            result.append(row)
        quality["mismatched_metrics"]+=mismatch
        quality["verified_metrics"]+=matched
        quality["rows"]+=len(result)
        if result:
            result.sort(key=lambda r:r["player_id"])
            weekly=w.snapshot_hash(g,players[gid])
            timeline=w.digest({"version":VERSION,"weekly":weekly,"rows":[r["row_hash"] for r in result],"mismatch":mismatch})
            output[gid]={"game":g,"weekly":weekly,"hash":timeline,"rows":result,"metrics":matched,"mismatches":mismatch}
    return output,quality

def statements(item,url,sha,at):
    g=item["game"];rows=item["rows"];gid=g["game_id"]
    if not rows or any(r["game_id"]!=gid for r in rows) or len({r["player_id"] for r in rows})!=len(rows):
        raise ValueError("INVALID_TIMELINE_BATCH")
    payload=w.stable(rows)
    if len(payload.encode())>600000:
        raise ValueError("TIMELINE_BATCH_TOO_LARGE")
    game_sql="""INSERT INTO nflverse_timeline_games(game_id,game_date,version,weekly_snapshot_hash,timeline_hash,source_url,source_sha,collected_at,row_count,metric_count,mismatched_metrics,verification) VALUES(?,?,?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(game_id) DO UPDATE SET game_date=excluded.game_date,version=excluded.version,weekly_snapshot_hash=excluded.weekly_snapshot_hash,timeline_hash=excluded.timeline_hash,source_url=excluded.source_url,source_sha=excluded.source_sha,collected_at=excluded.collected_at,row_count=excluded.row_count,metric_count=excluded.metric_count,mismatched_metrics=excluded.mismatched_metrics,verification='PENDING' WHERE nflverse_timeline_games.collected_at<=excluded.collected_at AND (nflverse_timeline_games.timeline_hash<>excluded.timeline_hash OR nflverse_timeline_games.verification<>'VERIFIED')"""
    player_sql="""INSERT INTO nflverse_player_timeline(game_id,player_id,game_date,metrics,row_hash) SELECT json_extract(value,'$.game_id'),json_extract(value,'$.player_id'),json_extract(value,'$.game_date'),json_extract(value,'$.metrics'),json_extract(value,'$.row_hash') FROM json_each(?) WHERE 1 ON CONFLICT(game_id,player_id) DO UPDATE SET game_date=excluded.game_date,metrics=excluded.metrics,row_hash=excluded.row_hash WHERE nflverse_player_timeline.row_hash<>excluded.row_hash"""
    return [(game_sql,[gid,g["game_date"],VERSION,item["weekly"],item["hash"],url,sha,at,len(rows),item["metrics"],item["mismatches"]]),(player_sql,[payload])]

def verify_rows(rows,expected):
    if len(rows)!=len(expected):
        return False
    expected={r["player_id"]:r for r in expected}
    for r in rows:
        actual=dict(r);pid=actual.get("player_id")
        try:
            actual["metrics"]=json.loads(actual["metrics"])
        except (KeyError,TypeError,ValueError):
            return False
        if expected.pop(pid,None)!=actual:
            return False
    return not expected

def main():
    mode=os.environ.get("NFL_TIMELINE_MODE","preview")
    today=w.today_et();retention=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    if mode not in ("preview","collect") or retention not in (365,730):
        raise ValueError("INVALID_TIMELINE_CONFIG")
    cutoff=today-dt.timedelta(days=retention-1)
    report={"source":"nflverse/nflfastR","attribution":w.ATTRIBUTION,"license":w.LICENSE,"version":VERSION,"mode":mode,"cutoff":cutoff.isoformat(),"started_at":w.utcnow(),"assets":[],"quality":[],"persisted_games":0,"persisted_players":0,"model_authorized":False}
    try:
        raw,sha=w.download(w.SCHEDULE_URL)
        games=w.schedule_index(w.csv_rows(raw,{"game_id","gameday","season","week","home_team","away_team","home_score","away_score"}),cutoff,today)
        timeline={};source={}
        for season in sorted({g["season"] for g in games.values()}):
            subset={gid:g for gid,g in games.items() if g["season"]==season}
            raw,weekly_sha=w.download(w.asset_url(season))
            players,_=w.normalize_players(w.csv_rows(raw,{"game_id","player_id","season","week","team","opponent_team","player_display_name"}),subset)
            url=pbp_url(season);raw,sha=w.download(url)
            report["assets"].append({"season":season,"url":url,"sha256":sha,"bytes":len(raw),"weekly_sha256":weekly_sha})
            source[season]=(url,sha)
            result,quality=reconcile(pbp_rows(raw),subset,players)
            timeline.update(result);report["quality"].append({"season":season,**quality})
        report.update(eligible_games=len(games),timeline_games=len(timeline),timeline_player_rows=sum(len(t["rows"]) for t in timeline.values()),reconciled_metrics=sum(t["metrics"] for t in timeline.values()))
        if not timeline:
            raise ValueError("NO_RECONCILED_TIMELINES")
        if mode=="collect":
            db=w.D1();report["capacity"]=db.capacity()
            db.sql([(s,[]) for s in SCHEMA],estimate=100)
            parents=db.sql([("SELECT game_id,snapshot_hash FROM nflverse_games WHERE verification='VERIFIED' AND game_date>=?",[cutoff.isoformat()])])[0]["results"]
            parent={r["game_id"]:r["snapshot_hash"] for r in parents}
            existing=db.sql([("SELECT game_id,timeline_hash FROM nflverse_timeline_games WHERE verification='VERIFIED' AND game_date>=?",[cutoff.isoformat()])])[0]["results"]
            old={r["game_id"]:r["timeline_hash"] for r in existing}
            eligible=[t for gid,t in timeline.items() if parent.get(gid)==t["weekly"] and old.get(gid)!=t["hash"]]
            recent=(today-dt.timedelta(days=14)).isoformat()
            sort=lambda t:(t["game"]["game_date"],t["game"]["game_id"])
            selected=sorted((t for t in eligible if t["game"]["game_date"]>=recent),key=sort,reverse=True)[:10]+sorted((t for t in eligible if t["game"]["game_date"]<recent),key=sort,reverse=True)[:10]
            report["eligible_persist_games"]=len(eligible)
            for item in selected:
                rows=item["rows"];g=item["game"];gid=g["game_id"];at=w.utcnow()
                if db.writes+len(rows)*10+100>15000 or db.reads>=180000:
                    break
                url,sha=source[g["season"]]
                db.sql(statements(item,url,sha,at),estimate=len(rows)*10+100)
                saved=db.sql([(READBACK,[gid])])[0]["results"]
                ok=verify_rows(saved,rows)
                final=db.sql([("UPDATE nflverse_timeline_games SET verification=? WHERE game_id=? AND timeline_hash=? AND collected_at=? AND EXISTS (SELECT 1 FROM nflverse_games p WHERE p.game_id=? AND p.verification='VERIFIED' AND p.snapshot_hash=?)",["VERIFIED" if ok else "MISMATCH",gid,item["hash"],at,gid,item["weekly"]])],estimate=10)[0]
                if not ok or final["meta"].get("changes")!=1:
                    raise ValueError("TIMELINE_READBACK_FAILED")
                report["persisted_games"]+=1;report["persisted_players"]+=len(rows)
            report.update(d1_reads=db.reads,d1_writes=db.writes)
        report["result"]="PREVIEW" if mode=="preview" else "COLLECTED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:200]
        raise
    finally:
        Path("nflverse-timeline-report.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))

if __name__=="__main__":
    main()
