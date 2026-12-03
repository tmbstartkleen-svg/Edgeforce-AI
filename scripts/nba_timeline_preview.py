"""V205 NBA source preview. No persistence or forecast authorization.
SportsDataverse/hoopR NBA data (ESPN upstream); publisher states CC BY 4.0.
Upstream rights and production source approval remain separate gates.
"""
import datetime as dt
import hashlib
import json
import math
import re
import tempfile
import urllib.request
import urllib.parse
from collections import Counter, defaultdict
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo
from nba_scoring_replay import replay
from nba_exposure_source_audit import audit as audit_exposure
from nba_substitution_direction import probe as probe_direction
from nba_period_opening_audit import PeriodOpeningAudit

BASE="https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
ASSETS={
    "schedule":("espn_nba_schedules/nba_schedule_{season}.parquet",["game_id","game_date","status_type_completed","status_type_name","home_id","away_id","home_score","away_score"]),
    "box":("espn_nba_player_boxscores/player_box_{season}.parquet",["game_id","game_date","athlete_id","team_id","did_not_play","points","three_point_field_goals_made","free_throws_made"]),
    "plays":("espn_nba_pbp/play_by_play_{season}.parquet",["game_id","id","game_date","period_number","clock_display_value","team_id","athlete_id_1","scoring_play","score_value"])
}
OPTIONAL_COLUMNS={"box":["minutes","starter"],"plays":["type_text","athlete_id_2"]}
METRICS=("points","three_point_field_goals_made","free_throws_made")
VERSION="nba-clock-scoring-v3"

def integer(v):
    if isinstance(v,bool) or v is None:
        return None
    if isinstance(v,int):
        return v
    if isinstance(v,float) and math.isfinite(v) and v.is_integer() and abs(v)<2**53:
        return int(v)
    if isinstance(v,str) and re.fullmatch(r"\d+",v):
        return int(v)
    return None

def identifier(v):
    n=integer(v)
    return n if n is not None and n>0 else None

def day(v):
    if isinstance(v,dt.datetime):
        return v.date()
    if isinstance(v,dt.date):
        return v
    if isinstance(v,str):
        try:
            return dt.date.fromisoformat(v)
        except ValueError:
            pass
    return None

def legacy_slot(period,clock):
    q=integer(period)
    if q is None or not 1<=q<=20 or not isinstance(clock,str):
        return None
    if re.fullmatch(r"\d{1,2}:[0-5]\d(?:\.\d+)?",clock):
        m,s=clock.split(":");seconds=int(m)*60+float(s)
    elif re.fullmatch(r"\d{1,2}(?:\.\d+)?",clock):
        seconds=float(clock)
    else:
        return None
    if not 0<=seconds<=(720 if q<=4 else 300):
        return None
    return (q-1)*4+min(3,int((720-seconds)//180)) if q<=4 else 16

def clock_seconds(period,clock):
    """Parse explicit ESPN clock display forms; never guess, clamp or impute.
    Return exact Decimal seconds and a format label; reject clocks outside the period.
    """
    q=integer(period)
    if q is None or not 1<=q<=20 or not isinstance(clock,str) or len(clock)>40:
        return None,"TYPE_OR_PERIOD_INVALID"
    token=clock.strip()
    # Seconds after a colon can be single digit; fractional seconds are exact.
    m=re.fullmatch(r"(\d{1,2}):([0-5]?\d(?:\.\d{1,9})?)",token)
    if m:
        value=Decimal(m.group(1))*60+Decimal(m.group(2))
        kind="MINUTE_SECOND"
    elif re.fullmatch(r"\d{1,2}(?:\.\d{1,9})?",token):
        value=Decimal(token)
        kind="SECONDS"
    elif re.fullmatch(r"\.\d{1,9}",token):
        value=Decimal(token)
        kind="FRACTIONAL_SECONDS"
    elif re.fullmatch(r":[0-5]?\d(?:\.\d{1,9})?",token):
        value=Decimal(token[1:])
        kind="OMITTED_ZERO_MINUTE"
    else:
        return None,"FORMAT_UNSUPPORTED"
    if not 0<=value<=(720 if q<=4 else 300):
        return None,"PERIOD_BOUNDS_INVALID"
    return value,kind

def slot(period,clock):
    value,_=clock_seconds(period,clock)
    if value is None:
        return None
    q=integer(period)
    return (q-1)*4+min(3,int((Decimal(720)-value)//180)) if q<=4 else 16

def reconcile(schedules,boxes,plays,cutoff,today):
    games={};bad=set();reasons=defaultdict(set);diagnostics=Counter();clock_formats=Counter();clock_recovery=Counter();unparsed_samples=Counter()
    def reject(g,reason):
        bad.add(g);reasons[g].add(reason)
    def count(reason):
        diagnostics[reason]+=1
    for row in schedules:
        g=identifier(row["game_id"]);d=day(row["game_date"])
        h=identifier(row["home_id"]);a=identifier(row["away_id"])
        hs=integer(row["home_score"]);aws=integer(row["away_score"])
        if not g or not d or not cutoff<=d<=today or row["status_type_completed"] is not True or row["status_type_name"]!="STATUS_FINAL":
            continue
        if not h or not a or h==a or hs is None or aws is None or min(hs,aws)<1:
            continue
        record=(d,h,a,hs,aws)
        if g in games and games[g]!=record:
            reject(g,"SCHEDULE_CONFLICT")
        games[g]=record
    roster=defaultdict(dict)
    for row in boxes:
        g=identifier(row["game_id"])
        if g not in games:
            continue
        if row["did_not_play"] is True:
            count("DNP_ROWS_SKIPPED");continue
        pid=identifier(row["athlete_id"]);team=identifier(row["team_id"])
        totals=tuple(integer(row[k]) for k in METRICS)
        errors=[]
        if row["did_not_play"] is not False: errors.append("BOX_PARTICIPATION_UNVERIFIED")
        if not pid: errors.append("BOX_PLAYER_ID_INVALID")
        if team not in games[g][1:3]: errors.append("BOX_TEAM_MISMATCH")
        if day(row["game_date"])!=games[g][0]:
            errors.append("BOX_DATE_MISMATCH")
            observed=day(row["game_date"])
            if observed: count("BOX_DATE_OFFSET_"+str((observed-games[g][0]).days))
        if any(n is None or n<0 for n in totals): errors.append("BOX_TOTAL_INVALID")
        if errors:
            for reason in errors: reject(g,reason);count(reason+"_ROWS")
            continue
        item=(team,totals)
        if pid in roster[g] and roster[g][pid]!=item:
            reject(g,"BOX_PLAYER_CONFLICT")
        roster[g][pid]=item
    bins=defaultdict(lambda:[[0]*17 for _ in METRICS])
    seen={};game_plays=set()
    for row in plays:
        g=identifier(row["game_id"])
        if g not in games:
            continue
        if day(row["game_date"])!=games[g][0]:
            reject(g,"PLAY_DATE_MISMATCH");count("PLAY_DATE_MISMATCH_ROWS")
            observed=day(row["game_date"])
            if observed: count("PLAY_DATE_OFFSET_"+str((observed-games[g][0]).days))
            continue
        if row["scoring_play"] is not True:
            if row["scoring_play"] is None:
                reject(g,"PLAY_SCORING_FLAG_MISSING");count("PLAY_SCORING_FLAG_MISSING_ROWS")
            continue
        game_plays.add(g)
        play=identifier(row["id"]);pid=identifier(row["athlete_id_1"]);team=identifier(row["team_id"])
        period=row["period_number"];clock=row["clock_display_value"]
        s=slot(period,clock);old_slot=legacy_slot(period,clock)
        _,clock_kind=clock_seconds(period,clock)
        clock_formats[clock_kind]+=1
        if old_slot is None and s is not None:
            clock_recovery[clock_kind]+=1
        elif old_slot is not None and old_slot!=s:
            reject(g,"LEGACY_CLOCK_INTERVAL_CHANGED");count("LEGACY_CLOCK_INTERVAL_CHANGED_ROWS")
        if s is None:
            label=str(clock)[:40]+" | period="+str(period)[:8]
            if len(unparsed_samples)<30 or label in unparsed_samples:
                unparsed_samples[label]+=1
        points=integer(row["score_value"])
        errors=[]
        if not play: errors.append("PLAY_ID_INVALID")
        if not pid: errors.append("PLAY_PLAYER_ID_INVALID")
        elif pid not in roster[g]: errors.append("PLAY_PLAYER_NOT_IN_BOX")
        elif team!=roster[g][pid][0]: errors.append("PLAY_TEAM_MISMATCH")
        if s is None: errors.append("PLAY_CLOCK_INVALID")
        if points not in (1,2,3): errors.append("PLAY_SCORE_VALUE_INVALID")
        if errors:
            for reason in errors: reject(g,reason);count(reason+"_ROWS")
            continue
        signature=(pid,team,s,points)
        if (g,play) in seen:
            if seen[g,play]!=signature:
                reject(g,"PLAY_ID_CONFLICT");count("PLAY_ID_CONFLICT_ROWS")
            continue
        seen[g,play]=signature
        b=bins[g,pid];b[0][s]+=points;b[1][s]+=int(points==3);b[2][s]+=int(points==1)
    out=[];quality={"eligible_games":len(games),"verified_games":0,"quarantined_games":0,"timeline_rows":0,"mismatched_player_rows":0}
    for g,(d,h,a,hs,aws) in sorted(games.items()):
        p=roster[g]
        if g not in game_plays: reject(g,"NO_SCORING_PLAYS")
        if not p: reject(g,"NO_BOX_PLAYERS")
        if {v[0] for v in p.values()}!={h,a}: reject(g,"BOX_TEAM_COVERAGE_INCOMPLETE")
        if sum(v[1][0] for v in p.values() if v[0]==h)!=hs or sum(v[1][0] for v in p.values() if v[0]==a)!=aws: reject(g,"BOX_TEAM_SCORE_MISMATCH")
        if g in bad:
            quality["quarantined_games"]+=1;continue
        rows=[];mismatch=0
        for pid,(team,totals) in sorted(p.items()):
            values=bins[g,pid]
            if tuple(map(sum,values))!=totals:
                mismatch+=1;continue
            rows.append({"game_id":g,"player_id":pid,"team_id":team,"game_date":d.isoformat(),"metrics":{k:{"bins":b,"total":total} for k,b,total in zip(METRICS,values,totals)}})
        quality["mismatched_player_rows"]+=mismatch
        if mismatch:
            reject(g,"PLAYER_TIMELINE_TOTAL_MISMATCH")
            quality["quarantined_games"]+=1;continue
        out.extend(rows);quality["verified_games"]+=1
    quality["timeline_rows"]=len(out)
    quality["rejection_reasons"]=dict(sorted(Counter(reason for g in games for reason in reasons[g]).items()))
    quality["row_diagnostics"]=dict(sorted(diagnostics.items()))
    quality["clock_formats"]=dict(sorted(clock_formats.items()))
    quality["legacy_clock_recovery"]=dict(sorted(clock_recovery.items()))
    quality["unparsed_clock_samples"]=dict(unparsed_samples.most_common(20))
    quality["reason_combinations"]=dict(sorted(Counter("+".join(sorted(reasons[g])) for g in games if reasons[g]).items()))
    if sum(quality["reason_combinations"].values())!=quality["quarantined_games"]: raise ValueError("REJECTION_ACCOUNTING_MISMATCH")
    return out,quality

def download(kind,season,directory):
    rel,columns=ASSETS[kind]
    url=BASE+rel.format(season=season)
    path=Path(directory)/(kind+".parquet")
    sha=hashlib.sha256();size=0
    req=urllib.request.Request(url,headers={"User-Agent":"EdgeForce-NBA-research/205"})
    with urllib.request.urlopen(req,timeout=60) as res,path.open("wb") as f:
        parsed=urllib.parse.urlparse(res.geturl())
        if parsed.scheme!="https" or parsed.hostname not in {"github.com","release-assets.githubusercontent.com","objects.githubusercontent.com"}:
            raise ValueError("UNAPPROVED_REDIRECT")
        while chunk:=res.read(1024*1024):
            size+=len(chunk)
            if size>60_000_000:
                raise ValueError("SOURCE_ASSET_SIZE_CAP")
            f.write(chunk);sha.update(chunk)
    if not size:
        raise ValueError("EMPTY_SOURCE_ASSET")
    import pyarrow.parquet as pq
    table=pq.ParquetFile(path)
    if table.metadata.num_rows>1_000_000 or not set(columns)<=set(table.schema_arrow.names):
        raise ValueError("SOURCE_SCHEMA_OR_ROW_LIMIT")
    optional=[c for c in OPTIONAL_COLUMNS.get(kind,[]) if c in table.schema_arrow.names]
    return table.read(columns=columns+optional).to_pylist(),{"url":url,"sha256":sha.hexdigest(),"bytes":size,"rows":table.metadata.num_rows,"optional_columns":{c:str(table.schema_arrow.field(c).type) if c in optional else None for c in OPTIONAL_COLUMNS.get(kind,[])}}

def payload_sizing(rows, today):
    """Observed metrics JSON bytes, not storage forecasts or allocated bytes."""
    if len(rows)>30000:
        raise ValueError("PAYLOAD_SCOPE_LIMIT")
    windows={days:{"games":set(),"player_rows":0,"metrics_json_bytes":0}
             for days in (365,730)}
    seen=set();game_dates={}
    for row in rows:
        g,p=identifier(row["game_id"]),identifier(row["player_id"])
        d=day(row["game_date"])
        if not g or not p or not d or d>today or (g,p) in seen:
            raise ValueError("PAYLOAD_IDENTITY_OR_DATE")
        if g in game_dates and game_dates[g]!=d:
            raise ValueError("PAYLOAD_GAME_DATE_CONFLICT")
        seen.add((g,p));game_dates[g]=d
        size=len(json.dumps(row["metrics"],sort_keys=True,separators=(",",":"),allow_nan=False).encode("utf-8"))
        for days,entry in windows.items():
            if today-dt.timedelta(days=days-1)<=d<=today:
                entry["games"].add(g)
                entry["player_rows"]+=1
                entry["metrics_json_bytes"]+=size
    return {
        "basis":"SCORING_RECONCILED_ROWS_FROM_CURRENT_SEASON_ASSETS_ONLY",
        "complete_history_certified":False,
        "allocated_bytes_known":False,
        "production_rights_certified":False,
        "windows":{days:{**entry,"games":len(entry["games"])} for days,entry in windows.items()},
    }

def main():
    today=dt.datetime.now(ZoneInfo("America/New_York")).date()
    season=today.year+int(today.month>=10)
    report={"mode":"preview","version":VERSION,"season":season,"source":"SportsDataverse/hoopR NBA; upstream ESPN","publisher_license":"https://github.com/sportsdataverse/hoopR-nba-data/blob/main/LICENSE.md","production_rights_certified":False,"model_authorized":False,"persisted_rows":0,"assets":[]}
    try:
        with tempfile.TemporaryDirectory() as d:
            datasets={}
            for kind in ASSETS:
                datasets[kind],asset=download(kind,season,d);report["assets"].append({"kind":kind,**asset})
            rows,quality=reconcile(datasets["schedule"],datasets["box"],datasets["plays"],today-dt.timedelta(days=729),today)
            report["quality"]=quality
            report["payload_sizing"]=payload_sizing(rows,today)
            if quality["verified_games"]==0 or quality["timeline_rows"]==0:
                raise ValueError("NO_RECONCILED_NBA_GAMES")
            report["scoring_replay"]=replay(rows,today)
            report["exposure_source_audit"]=audit_exposure(rows,datasets["box"],datasets["plays"],identifier=identifier,day=day,clock_seconds=clock_seconds)
            opening_audit = PeriodOpeningAudit()
            report["substitution_direction_probe"]=probe_direction(
                rows, datasets["box"], datasets["plays"], identifier=identifier, day=day,
                clock_seconds=clock_seconds, observe_game=opening_audit.observe,
            )
            report["period_opening_audit"] = opening_audit.report()
        report["result"]="PREVIEW"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:200]
        raise
    finally:
        Path("nba-timeline-preview.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))
if __name__=="__main__":
    main()
