"""V208: descriptive NFL player history profiles, research only.
Uses V203 verified weekly totals and V204 verified game-clock intervals.
No forecasts, markets, bets, data writes or automated model promotion.
"""
import argparse
import datetime as dt
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path

import nflverse_warehouse as w
import nflverse_player_timelines as t

VERSION="nfl-player-history-profile-v1"
WINDOWS=(5,10,20,"all")
MAX_GAMES=100
WEEKLY_TABLES={"nflverse_games","nflverse_player_games"}
TIMELINE_TABLES={"nflverse_timeline_games","nflverse_player_timeline"}
WEEKLY_FIELDS=("game_id","player_id","player_name","team","opponent","position","game_date","stats","row_hash")
TIMELINE_FIELDS=("game_id","player_id","game_date","metrics","row_hash")
PROFILE_METRICS=tuple(t.METRICS)
INTERVALS={
    "q1":(0,3),"q2":(3,6),"q3":(6,9),"q4":(9,12),
    "first_half":(0,6),"second_half":(6,12),"regulation":(0,12),"overtime":(12,13),
    **{f"q{q+1}_bin{b+1}":(q*3+b,q*3+b+1) for q in range(4) for b in range(3)},
}

def finite(value):
    return type(value) in (int,float) and math.isfinite(value)

def quantile(sorted_values,p):
    pos=(len(sorted_values)-1)*p
    lo=math.floor(pos);hi=math.ceil(pos)
    return sorted_values[lo]+(sorted_values[hi]-sorted_values[lo])*(pos-lo)

def distribution(values,eligible):
    if not isinstance(eligible,int) or eligible<0 or len(values)>eligible or not all(finite(v) for v in values):
        raise ValueError("PROFILE_SAMPLE_INVALID")
    n=len(values);s=sorted(values)
    result={"n":n,"eligible_games":eligible,"missing_games":eligible-n,"coverage":n/eligible if eligible else None,
            "sample_status":"NO_DATA" if not n else "SMALL_SAMPLE" if n<10 else "DESCRIPTIVE_SAMPLE"}
    if n:
        result.update(mean=statistics.fmean(s),median=statistics.median(s),
                      sample_sd=statistics.stdev(s) if n>1 else None,
                      p10=quantile(s,.1),p25=quantile(s,.25),p75=quantile(s,.75),p90=quantile(s,.9),
                      minimum=s[0],maximum=s[-1])
    return result

def validated_weekly(row):
    r={k:row[k] for k in WEEKLY_FIELDS}
    r["stats"]=json.loads(r["stats"]) if isinstance(r["stats"],str) else r["stats"]
    if not isinstance(r["stats"],dict) or not all(finite(v) for v in r["stats"].values()) or r["row_hash"]!=w.digest({k:v for k,v in r.items() if k!="row_hash"}):
        raise ValueError("WEEKLY_ROW_HASH_OR_SCHEMA_INVALID")
    return r

def validated_timeline(row,weekly):
    if row is None:
        return {}
    r={k:row[k] for k in TIMELINE_FIELDS}
    r["metrics"]=json.loads(r["metrics"]) if isinstance(r["metrics"],str) else r["metrics"]
    if any(r[k]!=weekly[k] for k in ("game_id","player_id","game_date")) or not isinstance(r["metrics"],dict):
        raise ValueError("TIMELINE_IDENTITY_INVALID")
    if r["row_hash"]!=w.digest({k:v for k,v in r.items() if k!="row_hash"}):
        raise ValueError("TIMELINE_ROW_HASH_INVALID")
    result={}
    for metric,item in r["metrics"].items():
        if metric not in PROFILE_METRICS or not isinstance(item,dict) or set(item)!={"bins","total"}:
            raise ValueError("TIMELINE_METRIC_INVALID")
        bins=item["bins"];total=item["total"]
        if not isinstance(bins,list) or len(bins)!=13 or any(type(x) is not int for x in bins) or type(total) is not int or sum(bins)!=total or weekly["stats"].get(metric)!=total:
            raise ValueError("TIMELINE_TOTAL_INVALID")
        result[metric]=bins
    return result

def prepare_history(weekly_rows,timeline_rows,player_id,as_of,retention_days=730):
    if not w.PLAYER_ID.fullmatch(player_id) or not isinstance(as_of,dt.date) or isinstance(as_of,dt.datetime) or retention_days not in (365,730):
        raise ValueError("PROFILE_REQUEST_INVALID")
    cutoff=as_of-dt.timedelta(days=retention_days)
    seen=set();records=[]
    for raw in weekly_rows:
        row=validated_weekly(raw);gid=row["game_id"];date=w.date_value(row["game_date"])
        if row["player_id"]!=player_id or not date or not cutoff<=date<as_of or gid in seen:
            raise ValueError("PROFILE_HISTORY_SCOPE_INVALID")
        seen.add(gid)
        timed=validated_timeline(timeline_rows.get(gid),row)
        records.append({"game_id":gid,"game_date":row["game_date"],"team":row["team"],"opponent":row["opponent"],"stats":row["stats"],"timeline":timed})
    if len(records)>MAX_GAMES or set(timeline_rows)-seen:
        raise ValueError("PROFILE_HISTORY_LIMIT_OR_ORPHAN")
    return sorted(records,key=lambda r:(r["game_date"],r["game_id"]),reverse=True)

def build_profile(player_id,metric,as_of,weekly_rows,timeline_rows,retention_days=730):
    if metric not in PROFILE_METRICS:
        raise ValueError("PROFILE_METRIC_UNSUPPORTED")
    history=prepare_history(weekly_rows,timeline_rows,player_id,as_of,retention_days)
    result={"version":VERSION,"source":"nflverse/nflfastR","attribution":w.ATTRIBUTION,
            "player_id":player_id,"metric":metric,"game_date_before":as_of.isoformat(),
            "retention_days":retention_days,"history_games":len(history),"model_authorized":False,
            "snapshot_semantics":"LATEST_VERIFIED_SOURCE_SNAPSHOT_NOT_POINT_IN_TIME_BACKTEST",
            "time_basis":"PLAY_START_GAME_CLOCK_NOT_PLAYER_MINUTES",
            "sample_basis":"LAST_RECORDED_PLAYER_GAMES_IN_VERIFIED_WAREHOUSE_NOT_TEAM_SCHEDULE",
            "windows":{}}
    for window in WINDOWS:
        rows=history if window=="all" else history[:window]
        eligible=len(rows)
        totals=[r["stats"][metric] for r in rows if metric in r["stats"]]
        timed=[r["timeline"][metric] for r in rows if metric in r["timeline"]]
        result["windows"][str(window)]={"games":eligible,"first_game_date":rows[-1]["game_date"] if rows else None,
             "last_game_date":rows[0]["game_date"] if rows else None,
             "full_game":distribution(totals,eligible),
             "verified_timeline_games":len(timed),
             "intervals":{name:distribution([sum(bins[start:end]) for bins in timed],eligible) for name,(start,end) in INTERVALS.items()}}
    return result

def read_history(db,player_id,as_of,retention_days):
    if not w.PLAYER_ID.fullmatch(player_id) or retention_days not in (365,730):
        raise ValueError("PROFILE_REQUEST_INVALID")
    tables={r["name"] for r in db.sql([("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nflverse_%'",[])])[0]["results"]}
    if not WEEKLY_TABLES<=tables:
        return [],{},"WAREHOUSE_NOT_INITIALIZED"
    cutoff=(as_of-dt.timedelta(days=retention_days)).isoformat()
    # Read all eligible rows for this player, then join matching verified timeline revisions.
    # Limit + sentinel prevents silent truncation. No user input is interpolated into SQL.
    weekly_select=",".join("p."+k+" AS "+k for k in WEEKLY_FIELDS)
    common=" FROM nflverse_player_games p JOIN nflverse_games g ON p.game_id=g.game_id AND p.game_date=g.game_date "
    where=" WHERE p.player_id=? AND p.game_date>=? AND p.game_date<? AND g.verification='VERIFIED' ORDER BY p.game_date DESC,p.game_id DESC LIMIT ?"
    has_timeline=TIMELINE_TABLES<=tables
    if has_timeline:
        extra=",CASE WHEN v.player_id IS NOT NULL THEN v.metrics END AS timed_metrics,CASE WHEN v.player_id IS NOT NULL THEN v.row_hash END AS timed_hash"
        joins=" LEFT JOIN nflverse_timeline_games t ON t.game_id=g.game_id AND t.game_date=g.game_date AND t.weekly_snapshot_hash=g.snapshot_hash AND t.verification='VERIFIED' AND t.version=? LEFT JOIN nflverse_player_timeline v ON v.game_id=p.game_id AND v.player_id=p.player_id AND v.game_date=p.game_date AND v.game_id=t.game_id "
        sql="SELECT "+weekly_select+extra+common+joins+where
        params=[t.VERSION,player_id,cutoff,as_of.isoformat(),MAX_GAMES+1]
    else:
        sql="SELECT "+weekly_select+",NULL AS timed_metrics,NULL AS timed_hash"+common+where
        params=[player_id,cutoff,as_of.isoformat(),MAX_GAMES+1]
    rows=db.sql([(sql,params)])[0]["results"]
    if len(rows)>MAX_GAMES:
        raise ValueError("PROFILE_HISTORY_LIMIT")
    weekly=[];timed={}
    for r in rows:
        weekly.append({k:r[k] for k in WEEKLY_FIELDS})
        if r["timed_metrics"] is not None:
            timed[r["game_id"]]={"game_id":r["game_id"],"player_id":r["player_id"],"game_date":r["game_date"],"metrics":r["timed_metrics"],"row_hash":r["timed_hash"]}
    return weekly,timed,"CURRENT_VERIFIED_SNAPSHOTS" if rows else "NO_VERIFIED_HISTORY"

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--player-id",required=True)
    parser.add_argument("--metric",required=True,choices=PROFILE_METRICS)
    parser.add_argument("--as-of",default=w.today_et().isoformat())
    parser.add_argument("--retention-days",type=int,default=730,choices=(365,730))
    parser.add_argument("--output",default="nfl-player-profile.json")
    args=parser.parse_args()
    as_of=w.date_value(args.as_of);today=w.today_et()
    if as_of is None or as_of>today or as_of<today-dt.timedelta(days=730) or not w.PLAYER_ID.fullmatch(args.player_id):
        raise ValueError("PROFILE_REQUEST_INVALID")
    db=w.D1()
    weekly,timed,status=read_history(db,args.player_id,as_of,args.retention_days)
    result=build_profile(args.player_id,args.metric,as_of,weekly,timed,args.retention_days)
    result.update(storage_status=status,d1_reads=db.reads,d1_writes=db.writes,retrieved_at=w.utcnow())
    if db.writes:
        raise ValueError("READ_ONLY_PROFILE_VIOLATION")
    Path(args.output).write_text(json.dumps(result,indent=2)+"\n")
    print(json.dumps(result))

if __name__=="__main__":
    main()
