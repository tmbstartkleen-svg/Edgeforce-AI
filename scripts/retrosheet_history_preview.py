"""V212: MLB historical source validation. No D1 writes or forecast integration."""
import csv
import datetime as dt
import hashlib
import io
import json
import re
import urllib.request
import urllib.parse
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
import nflverse_warehouse as w

VERSION="retrosheet-mlb-history-v1"
SEASON=2025
URL=f"https://www.retrosheet.org/downloads/{SEASON}/{SEASON}csvs.zip"
NOTICE=("The information used here was obtained free of charge from and is copyrighted by Retrosheet. "
        "Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.")
BAT=("b_pa","b_ab","b_r","b_h","b_d","b_t","b_hr","b_rbi","b_w","b_k","b_sb","b_cs")
PITCH=("p_ipouts","p_bfp","p_h","p_hr","p_r","p_er","p_w","p_k","p_hbp")
TEAM=re.compile(r"[A-Z0-9]{3}")
PID=re.compile(r"[a-z-]{5}[0-9]{3}")
GID=re.compile(r"[A-Z0-9]{3}\d{9}")
SCHEMAS={
    "gameinfo.csv":{"gid","date","season","visteam","hometeam","vruns","hruns","wteam","lteam","gametype","forfeit","suspend"},
    "batting.csv":{"gid","id","team",*BAT},
    "pitching.csv":{"gid","id","team",*PITCH},
    "teamstats.csv":{"gid","team",*BAT,*PITCH},
}
def integer(v):
    if isinstance(v,str) and re.fullmatch(r"\d{1,5}",v):
        return int(v)
    return None

def date_value(v):
    if isinstance(v,str) and re.fullmatch(r"\d{8}",v):
        try:return dt.datetime.strptime(v,"%Y%m%d").date()
        except ValueError:return None
    return w.date_value(v)

def archive_members(raw):
    if not raw or len(raw)>80_000_000:raise ValueError("ASSET_SIZE_LIMIT")
    out={}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for name,fields in SCHEMAS.items():
            stem=Path(name).stem
            candidates={name,f"{stem}{SEASON}.csv",f"{stem}_{SEASON}.csv",f"{stem}-{SEASON}.csv",f"{SEASON}{stem}.csv",f"{SEASON}_{stem}.csv",f"{SEASON}-{stem}.csv"}
            members=[i for i in z.infolist() if Path(i.filename).name.lower() in candidates and not i.is_dir()]
            if len(members)!=1 or members[0].file_size>120_000_000:raise ValueError("ZIP_MEMBER_UNVERIFIED:"+name)
            with z.open(members[0]) as file,io.TextIOWrapper(file,encoding="utf-8-sig",newline="") as stream:
                reader=csv.DictReader(stream)
                if not reader.fieldnames or len(reader.fieldnames)!=len(set(reader.fieldnames)) or not fields<=set(reader.fieldnames):
                    raise ValueError("CSV_SCHEMA_UNVERIFIED:"+name)
                rows=[]
                for row in reader:
                    if len(rows)>=250000 or None in row:raise ValueError("CSV_ROW_LIMIT_OR_SHAPE:"+name)
                    # A seasonal simplified file may omit stattype; otherwise
                    # preserve alternatives so ambiguous games can be excluded.
                    rows.append({k:row.get(k) for k in fields|{"stattype"} if k in row})
                out[name]=rows
    return out

def values(row,fields):
    data={k:integer(row.get(k)) for k in fields}
    return data if all(v is not None for v in data.values()) else None

def reconcile(data,cutoff,end):
    games={};bad=defaultdict(set);excluded=Counter();game_types=Counter()
    for r in data["gameinfo.csv"]:
        gid=r["gid"];day=date_value(r["date"])
        if not day or not cutoff<=day<=end:continue
        game_types[str(r["gametype"])]+=1
        # Only regular and postseason MLB games, no exhibitions or unfinished,
        # forfeited or suspended games (completion-date semantics deferred).
        if r["gametype"] not in {"regular","regular-season","post","postseason","post-season","playoff","wildcard","divisionseries","lcs","worldseries"}:
            excluded["GAME_TYPE"]+=1;continue
        h=r["hometeam"];a=r["visteam"];hs=integer(r["hruns"]);aws=integer(r["vruns"])
        if not GID.fullmatch(gid or "") or not TEAM.fullmatch(h or "") or not TEAM.fullmatch(a or "") or h==a or gid[:3]!=h or gid[3:11]!=day.strftime("%Y%m%d") or integer(r["season"])!=day.year:
            excluded["GAME_IDENTITY"]+=1;continue
        if r["forfeit"] or r["suspend"] or hs is None or aws is None or hs==aws or (r["wteam"],r["lteam"])!=((h,a) if hs>aws else (a,h)):
            excluded["FINAL_UNVERIFIED"]+=1;continue
        game={"game_id":gid,"game_date":day.isoformat(),"home_team":h,"away_team":a,"home_runs":hs,"away_runs":aws,"game_type":r["gametype"]}
        if gid in games and games[gid]!=game:bad[gid].add("CONFLICTING_GAME")
        games[gid]=game
    groups={};team_rows={}
    for name,fields in (("batting.csv",BAT),("pitching.csv",PITCH),("teamstats.csv",BAT+PITCH)):
        indexed={}
        for r in data[name]:
            gid=r["gid"]
            if gid not in games:continue
            game=games[gid];team=r["team"]
            if r.get("stattype") not in (None,"value"):
                bad[gid].add("SOURCE_ALTERNATIVE_STAT");continue
            if team not in (game["home_team"],game["away_team"]):
                bad[gid].add("TEAM_IDENTITY");continue
            stat=values(r,fields)
            if stat is None:
                bad[gid].add("MISSING_OR_INVALID_STAT");continue
            pid=r.get("id")
            if name!="teamstats.csv" and not PID.fullmatch(pid or ""):
                bad[gid].add("PLAYER_IDENTITY");continue
            key=(gid,team) if name=="teamstats.csv" else (gid,team,pid)
            if key in indexed and indexed[key]!=stat:
                bad[gid].add("CONFLICTING_STAT")
            indexed[key]=stat
        groups[name]=indexed
    by_game=defaultdict(dict)
    for name in ("batting.csv","pitching.csv"):
        for (gid,team,pid),stats in groups[name].items():
            row=by_game[gid].setdefault(pid,{"player_id":"retrosheet:"+pid,"game_id":"retrosheet:"+gid,"team":team,"game_date":games[gid]["game_date"],"stats":{}})
            if row["team"]!=team:bad[gid].add("PLAYER_TEAM_CONFLICT")
            row["stats"].update(stats)
    verified=[];counts=Counter()
    for gid,g in sorted(games.items()):
        rows=list(by_game[gid].values())
        for team,opp,score in ((g["home_team"],g["away_team"],g["home_runs"]),(g["away_team"],g["home_team"],g["away_runs"])):
            tr=groups["teamstats.csv"].get((gid,team))
            other=groups["teamstats.csv"].get((gid,opp))
            if tr is None or other is None:
                bad[gid].add("TEAM_TOTAL_MISSING");continue
            if tr["b_r"]!=score or tr["p_r"]!=other["b_r"] or tr["p_h"]!=other["b_h"] or tr["p_hr"]!=other["b_hr"] or tr["p_k"]!=other["b_k"]:
                bad[gid].add("TEAM_SCORE_OR_OPPONENT_MISMATCH")
            for fields in (BAT,PITCH):
                relevant=[r["stats"] for r in rows if r["team"]==team and fields[0] in r["stats"]]
                if not relevant or any(sum(r[k] for r in relevant)!=tr[k] for k in fields):
                    bad[gid].add("PLAYER_TOTAL_MISMATCH")
            for r in rows:
                if r["team"]!=team:continue
                s=r["stats"]
                if "b_h" in s and (s["b_h"]>s["b_ab"] or s["b_ab"]>s["b_pa"] or s["b_d"]+s["b_t"]+s["b_hr"]>s["b_h"]):
                    bad[gid].add("BATTING_CONSISTENCY")
                if "p_h" in s and (s["p_hr"]>s["p_h"] or s["p_er"]>s["p_r"]):
                    bad[gid].add("PITCHING_CONSISTENCY")
        if bad[gid]:
            counts.update(bad[gid]);continue
        for r in rows:
            s=r["stats"]
            if "b_h" in s:s["b_total_bases"]=s["b_h"]+s["b_d"]+2*s["b_t"]+3*s["b_hr"]
            r["row_hash"]=w.digest(r)
        verified.append((g,sorted(rows,key=lambda r:r["player_id"])))
    return verified,{"eligible_games":len(games),"verified_games":len(verified),"quarantined_games":len(games)-len(verified),
                    "rejection_reasons":dict(counts),"excluded_games":dict(excluded),"source_game_types":dict(game_types)}

def download():
    req=urllib.request.Request(URL,headers={"User-Agent":"EdgeForce-Retrosheet-research/212"})
    with urllib.request.urlopen(req,timeout=90) as res:
        target=urllib.parse.urlparse(res.geturl())
        if target.scheme!="https" or target.hostname not in {"www.retrosheet.org","retrosheet.org"} or target.path!=f"/downloads/{SEASON}/{SEASON}csvs.zip":
            raise ValueError("UNAPPROVED_REDIRECT")
        raw=res.read(80_000_001)
    if len(raw)>80_000_000 or not raw:raise ValueError("SOURCE_SIZE_INVALID")
    return raw

def main():
    today=w.today_et()
    report={"version":VERSION,"mode":"PREVIEW_ONLY","source_url":URL,"attribution":NOTICE,
            "source_season":SEASON,"source_live":False,"model_authorized":False,"persisted_rows":0}
    try:
        raw=download()
        report["asset_bytes"]=len(raw);report["sha256"]=hashlib.sha256(raw).hexdigest()
        with zipfile.ZipFile(io.BytesIO(raw)) as z:
            report["archive_members"]=[{"name":Path(i.filename).name[:120],"bytes":i.file_size} for i in z.infolist()[:30] if not i.is_dir()]
        data=archive_members(raw)
        verified,quality=reconcile(data,today-dt.timedelta(days=729),today)
        report["quality"]=quality
        report["player_game_rows"]=sum(len(rows) for _,rows in verified)
        report["unique_players"]=len({r["player_id"] for _,rows in verified for r in rows})
        report["latest_verified_game"]=max((g["game_date"] for g,_ in verified),default=None)
        report["normalized_json_bytes"]=sum(len(w.stable(r).encode()) for _,rows in verified for r in rows)
        if not verified:raise ValueError("NO_VERIFIED_MLB_GAMES")
        report["result"]="SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        Path("retrosheet-history-preview.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))
if __name__=="__main__":main()
