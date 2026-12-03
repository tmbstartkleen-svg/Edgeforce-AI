"""V203: source-separated NFL player-game warehouse. Standard library only.
Data: nflverse (CC BY 4.0), game schedules maintained by Lee Sharpe/nfldata.
Never joins unverified ESPN identities or modifies production records.
"""
import csv
import datetime as dt
import hashlib
import io
import json
import math
import os
import re
import urllib.request
import urllib.parse
from pathlib import Path
from zoneinfo import ZoneInfo

BASE = "https://github.com/nflverse/nflverse-data/releases/download/"
SCHEDULE_URL = BASE + "schedules/games.csv"
PILOT_DB = "a0a52a55-0e2e-42c5-b9c0-a2bc906bb32a"
LICENSE = "https://creativecommons.org/licenses/by/4.0/"
ATTRIBUTION = "nflverse; NFL schedule data maintained by Lee Sharpe/nfldata; normalized by EdgeForce"
SCHEMA = [
    """CREATE TABLE IF NOT EXISTS nflverse_games (game_id TEXT PRIMARY KEY, game_date TEXT NOT NULL, season INTEGER NOT NULL, week INTEGER NOT NULL, home_team TEXT NOT NULL, away_team TEXT NOT NULL, home_score INTEGER NOT NULL, away_score INTEGER NOT NULL, espn_reference TEXT, source_url TEXT NOT NULL, source_sha TEXT NOT NULL, collected_at TEXT NOT NULL, player_count INTEGER NOT NULL, snapshot_hash TEXT NOT NULL, verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED','MISMATCH')))""",
    "CREATE INDEX IF NOT EXISTS nflverse_games_date ON nflverse_games(game_date,verification)",
    """CREATE TABLE IF NOT EXISTS nflverse_player_games (game_id TEXT NOT NULL, player_id TEXT NOT NULL, player_name TEXT NOT NULL, team TEXT NOT NULL, opponent TEXT NOT NULL, position TEXT, game_date TEXT NOT NULL, stats TEXT NOT NULL CHECK(json_valid(stats)), row_hash TEXT NOT NULL, source_url TEXT NOT NULL, source_sha TEXT NOT NULL, collected_at TEXT NOT NULL, PRIMARY KEY(game_id,player_id))""",
    "CREATE INDEX IF NOT EXISTS nflverse_player_history ON nflverse_player_games(player_id,game_date)",
]
META = {"player_id","player_name","player_display_name","position","position_group","headshot_url","season","week","season_type","game_id","team","opponent_team","recent_team"}
GAME_ID = re.compile(r"^\d{4}_\d{2}_[A-Z0-9]{2,4}_[A-Z0-9]{2,4}$")
PLAYER_ID = re.compile(r"^\d{2}-\d{7}$")
TEAM = re.compile(r"^[A-Z0-9]{2,4}$")

def utcnow():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")

def today_et():
    return dt.datetime.now(ZoneInfo("America/New_York")).date()

def stable(value):
    return json.dumps(value, sort_keys=True, separators=(",",":"), ensure_ascii=False, allow_nan=False)

def digest(value):
    return hashlib.sha256(stable(value).encode()).hexdigest()

def date_value(value):
    try:
        result = dt.date.fromisoformat(value)
        return result if result.isoformat() == value else None
    except (TypeError, ValueError):
        return None

def integer(value):
    return int(value) if isinstance(value,str) and re.fullmatch(r"\d{1,5}",value) else None

def numeric(value):
    if value is None or str(value).strip() in ("","NA","NaN","null"):
        return None
    try:
        n = float(value)
        if math.isfinite(n):
            return int(n) if n.is_integer() else n
    except (TypeError, ValueError, OverflowError):
        pass
    return None

def asset_url(season):
    if not isinstance(season,int) or not 1999 <= season <= 2100:
        raise ValueError("INVALID_SEASON")
    return BASE + f"stats_player/stats_player_week_{season}.csv"

def download(url):
    if not url.startswith(BASE):
        raise ValueError("UNAPPROVED_SOURCE")
    req=urllib.request.Request(url,headers={"User-Agent":"EdgeForce-history/203","Accept":"text/csv"})
    with urllib.request.urlopen(req,timeout=45) as res:
        host=urllib.parse.urlparse(res.geturl()).hostname
        if host not in {"github.com","release-assets.githubusercontent.com","objects.githubusercontent.com"}:
            raise ValueError("UNAPPROVED_REDIRECT")
        raw=res.read(24_000_001)
    if not raw or len(raw)>24_000_000:
        raise ValueError("ASSET_SIZE_INVALID")
    return raw, hashlib.sha256(raw).hexdigest()

def csv_rows(raw,required):
    reader=csv.DictReader(io.StringIO(raw.decode("utf-8-sig"),newline=""))
    if not reader.fieldnames or len(set(reader.fieldnames))!=len(reader.fieldnames) or not required.issubset(reader.fieldnames):
        raise ValueError("SOURCE_SCHEMA_UNVERIFIED")
    return list(reader)

def schedule_index(rows,cutoff,today):
    games={}
    for r in rows:
        day=date_value(r.get("gameday"))
        gid=r.get("game_id","")
        home=r.get("home_team","")
        away=r.get("away_team","")
        season=integer(r.get("season")); week=integer(r.get("week"))
        hs=integer(r.get("home_score")); aws=integer(r.get("away_score"))
        if not day or not cutoff<=day<=today or not GAME_ID.fullmatch(gid) or not TEAM.fullmatch(home) or not TEAM.fullmatch(away) or home==away:
            continue
        if not season or not week or hs is None or aws is None or not 0<=hs<=100 or not 0<=aws<=100:
            continue
        if gid!=f"{season}_{week:02d}_{away}_{home}":
            continue
        espn=r.get("espn") or None
        if espn and not re.fullmatch(r"\d{1,30}",espn):
            espn=None
        g={"game_id":gid,"game_date":day.isoformat(),"season":season,"week":week,"home_team":home,"away_team":away,"home_score":hs,"away_score":aws,"espn_reference":espn}
        if gid in games and games[gid]!=g:
            raise ValueError("CONFLICTING_GAME_ID")
        games[gid]=g
    return games

def normalize_players(rows,games):
    by_game={}; invalid=set(); rejected=0
    for r in rows:
        gid=r.get("game_id","")
        if gid not in games:
            continue
        g=games[gid]; pid=r.get("player_id",""); team=r.get("team",""); opp=r.get("opponent_team","")
        name=(r.get("player_display_name") or r.get("player_name") or "").strip()
        if not PLAYER_ID.fullmatch(pid) or not name or len(name)>200 or {team,opp}!={g["home_team"],g["away_team"]} or integer(r.get("season"))!=g["season"] or integer(r.get("week"))!=g["week"]:
            rejected+=1; invalid.add(gid); continue
        stats={k:n for k,v in r.items() if k and k not in META and re.fullmatch(r"[a-z][a-z0-9_]{0,100}",k) and (n:=numeric(v)) is not None}
        if not stats:
            rejected+=1; invalid.add(gid); continue
        p={"game_id":gid,"player_id":pid,"player_name":name,"team":team,"opponent":opp,"position":(r.get("position") or "").strip()[:20] or None,"game_date":g["game_date"],"stats":stats}
        p["row_hash"]=digest(p)
        group=by_game.setdefault(gid,{})
        if pid in group and group[pid]!=p:
            invalid.add(gid); rejected+=1
        group[pid]=p
    valid={gid:sorted(group.values(),key=lambda p:p["player_id"]) for gid,group in by_game.items() if gid not in invalid and 2<=len(group)<=200 and {p["team"] for p in group.values()}=={games[gid]["home_team"],games[gid]["away_team"]}}
    return valid,{"rejected_rows":rejected,"quarantined_games":len(set(by_game)-set(valid)|invalid)}

def snapshot_hash(game,players):
    return digest({"game":game,"players":[p["row_hash"] for p in sorted(players,key=lambda p:p["player_id"])]})

def statements(game,players,schedule_sha,stats_sha,at):
    if not players or any(p["game_id"]!=game["game_id"] for p in players) or len({p["player_id"] for p in players})!=len(players):
        raise ValueError("INVALID_GAME_BATCH")
    h=snapshot_hash(game,players); gid=game["game_id"]
    vals=[game[k] for k in ("game_id","game_date","season","week","home_team","away_team","home_score","away_score","espn_reference")]
    game_sql="""INSERT INTO nflverse_games(game_id,game_date,season,week,home_team,away_team,home_score,away_score,espn_reference,source_url,source_sha,collected_at,player_count,snapshot_hash,verification) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(game_id) DO UPDATE SET game_date=excluded.game_date,season=excluded.season,week=excluded.week,home_team=excluded.home_team,away_team=excluded.away_team,home_score=excluded.home_score,away_score=excluded.away_score,espn_reference=excluded.espn_reference,source_url=excluded.source_url,source_sha=excluded.source_sha,collected_at=excluded.collected_at,player_count=excluded.player_count,snapshot_hash=excluded.snapshot_hash,verification='PENDING' WHERE nflverse_games.collected_at<=excluded.collected_at AND (nflverse_games.snapshot_hash<>excluded.snapshot_hash OR nflverse_games.verification<>'VERIFIED')"""
    player_sql="""INSERT INTO nflverse_player_games(game_id,player_id,player_name,team,opponent,position,game_date,stats,row_hash,source_url,source_sha,collected_at) SELECT json_extract(value,'$.game_id'),json_extract(value,'$.player_id'),json_extract(value,'$.player_name'),json_extract(value,'$.team'),json_extract(value,'$.opponent'),json_extract(value,'$.position'),json_extract(value,'$.game_date'),json_extract(value,'$.stats'),json_extract(value,'$.row_hash'),?,?,? FROM json_each(?) WHERE 1 ON CONFLICT(game_id,player_id) DO UPDATE SET player_name=excluded.player_name,team=excluded.team,opponent=excluded.opponent,position=excluded.position,game_date=excluded.game_date,stats=excluded.stats,row_hash=excluded.row_hash,source_url=excluded.source_url,source_sha=excluded.source_sha,collected_at=excluded.collected_at WHERE nflverse_player_games.collected_at<=excluded.collected_at AND nflverse_player_games.row_hash<>excluded.row_hash"""
    payload=stable(players)
    if len(payload.encode())>600_000:
        raise ValueError("GAME_BATCH_TOO_LARGE")
    return [(game_sql,vals+[SCHEDULE_URL,schedule_sha,at,len(players),h]),(player_sql,[asset_url(game["season"]),stats_sha,at,payload])]

READBACK_SQL="SELECT game_id,player_id,player_name,team,opponent,position,game_date,stats,row_hash FROM nflverse_player_games WHERE game_id=? ORDER BY player_id"

def verify_rows(rows,players):
    expected={p["player_id"]:p for p in players}
    if len(rows)!=len(expected):
        return False
    for row in rows:
        actual=dict(row)
        pid=actual.get("player_id")
        p=expected.pop(pid,None)
        try:
            actual["stats"]=json.loads(actual["stats"])
        except (KeyError, TypeError, ValueError):
            return False
        if p is None or actual!=p:
            return False
    return not expected

class D1:
    def __init__(self):
        self.account=os.environ.get("CLOUDFLARE_ACCOUNT_ID","")
        self.token=os.environ.get("CLOUDFLARE_D1_API_TOKEN","")
        if not re.fullmatch(r"[0-9a-fA-F]{32}",self.account) or not self.token:
            raise ValueError("PILOT_CREDENTIALS_REQUIRED")
        self.reads=0;self.writes=0
    def request(self,path,body=None):
        url=f"https://api.cloudflare.com/client/v4/accounts/{self.account}"+path
        req=urllib.request.Request(url,data=stable(body).encode() if body is not None else None,headers={"Authorization":"Bearer "+self.token,"Content-Type":"application/json"})
        with urllib.request.urlopen(req,timeout=45) as res:
            data=json.loads(res.read(8_000_001))
        if data.get("success") is not True:
            raise ValueError("D1_API_FAILURE")
        return data
    def capacity(self, *, enforce_guardrail=True):
        total=0;pilot=None;seen=set();expected_total=None;page_size=None
        for page in range(1,21):
            r=self.request(f"/d1/database?per_page=100&page={page}")
            rows=r.get("result");info=r.get("result_info")
            if not isinstance(rows,list) or not isinstance(info,dict):
                raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
            n=info.get("total_count");size=info.get("per_page")
            if any(type(info.get(k)) is not int for k in ("page","count","per_page","total_count")) or info["page"]!=page or info["count"]!=len(rows) or not 1<=size<=100 or n<0:
                raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
            pages=max(1,(n+size-1)//size)
            if pages>20 or page>pages or len(rows)!=min(size,max(0,n-(page-1)*size)):
                raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
            if "total_pages" in info and (type(info["total_pages"]) is not int or info["total_pages"]!=pages):
                raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
            if expected_total is not None and (n!=expected_total or size!=page_size):
                raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
            expected_total=n;page_size=size
            for db in rows:
                if not isinstance(db,dict):
                    raise ValueError("CAPACITY_UNVERIFIED")
                db_id=db.get("uuid");db_size=db.get("file_size")
                if not isinstance(db_id,str) or not db_id or db_id in seen or type(db_size) is not int or db_size<0:
                    raise ValueError("CAPACITY_UNVERIFIED")
                seen.add(db_id);total+=db_size
                if db_id==PILOT_DB:
                    pilot=db_size
            if page==pages:
                break
        if expected_total is None or len(seen)!=expected_total:
            raise ValueError("CAPACITY_PAGINATION_UNVERIFIED")
        if pilot is None or (enforce_guardrail and (pilot>=400_000_000 or total>=4_000_000_000)):
            raise ValueError("CAPACITY_GUARDRAIL")
        return {"pilot_bytes":pilot,"account_bytes":total}
    def sql(self,batch,estimate=0):
        if self.reads>=200000 or self.writes+estimate>20000:
            raise ValueError("RUN_DATABASE_BUDGET")
        data=self.request(f"/d1/database/{PILOT_DB}/query",{"batch":[{"sql":s,"params":[None if v is None else str(v) for v in p]} for s,p in batch]})
        results=data["result"]
        if len(results)!=len(batch):
            raise ValueError("D1_BATCH_UNVERIFIED")
        for r in results:
            meta=r.get("meta",{})
            a=meta.get("rows_read");b=meta.get("rows_written")
            if r.get("success") is not True or type(a) is not int or type(b) is not int or min(a,b)<0:
                raise ValueError("D1_USAGE_UNVERIFIED")
            self.reads+=a;self.writes+=b
        return results

def select_history_batch(changed,today):
    """Reserve ten slots per lane, then lend unused slots without raising the cap."""
    recent=(today-dt.timedelta(days=14)).isoformat()
    key=lambda g:(g["game_date"],g["game_id"])
    current=sorted((g for g in changed if g["game_date"]>=recent),key=key,reverse=True)
    old=sorted((g for g in changed if g["game_date"]<recent),key=key,reverse=True)
    selected=current[:10]+old[:10]
    spare=20-len(selected)
    if spare:
        selected+=(current[10:]+old[10:])[:spare]
    return selected,{"recent_queued":len(current),"historical_queued":len(old),
        "recent_selected":sum(g["game_date"]>=recent for g in selected),
        "historical_selected":sum(g["game_date"]<recent for g in selected)}

def main():
    mode=os.environ.get("NFLVERSE_MODE","preview")
    if mode not in ("preview","collect"):
        raise ValueError("INVALID_MODE")
    today=today_et();retention=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    if retention not in (365,730):
        raise ValueError("INVALID_RETENTION")
    cutoff=today-dt.timedelta(days=retention-1)
    report={"mode":mode,"today":today.isoformat(),"cutoff":cutoff.isoformat(),"source":"nflverse","attribution":ATTRIBUTION,"license":LICENSE,"collected_at":utcnow(),"verified_games":0,"verified_players":0,"assets":[],"model_authorized":False}
    try:
        raw,schedule_sha=download(SCHEDULE_URL)
        report["assets"].append({"url":SCHEDULE_URL,"sha256":schedule_sha,"bytes":len(raw)})
        games=schedule_index(csv_rows(raw,{"game_id","gameday","season","week","home_team","away_team","home_score","away_score"}),cutoff,today)
        all_players={};stats_shas={};errors=[]
        for season in sorted({g["season"] for g in games.values()}):
            url=asset_url(season);raw,sha=download(url);stats_shas[season]=sha
            report["assets"].append({"url":url,"sha256":sha,"bytes":len(raw)})
            rows=csv_rows(raw,{"game_id","player_id","season","week","team","opponent_team","player_display_name"})
            p,q=normalize_players(rows,{gid:g for gid,g in games.items() if g["season"]==season})
            all_players.update(p);errors.append(q)
        report.update(eligible_games=len(games),games_with_stats=len(all_players),eligible_player_rows=sum(map(len,all_players.values())),quality=errors)
        if not all_players:
            raise ValueError("NO_VALID_PLAYER_GAMES")
        if mode=="collect":
            db=D1();report["capacity"]=db.capacity()
            db.sql([(s,[]) for s in SCHEMA],estimate=100)
            existing=db.sql([("SELECT game_id,snapshot_hash,verification FROM nflverse_games WHERE game_date>=?",[cutoff.isoformat()])])[0]["results"]
            verified={r["game_id"]:r["snapshot_hash"] for r in existing if r["verification"]=="VERIFIED"}
            changed=[g for gid,g in games.items() if gid in all_players and verified.get(gid)!=snapshot_hash(g,all_players[gid])]
            selected,lanes=select_history_batch(changed,today)
            report.update(queued_games=len(changed),selected_games=len(selected),lanes=lanes)
            report["verified_before_games"]=len(verified)
            for g in selected:
                p=all_players[g["game_id"]];at=utcnow();h=snapshot_hash(g,p)
                if db.writes+len(p)*10+100>20000 or db.reads>=180000:
                    break
                db.sql(statements(g,p,schedule_sha,stats_shas[g["season"]],at),estimate=len(p)*10+100)
                read=db.sql([(READBACK_SQL,[g["game_id"]])])[0]["results"]
                ok=verify_rows(read,p)
                status="VERIFIED" if ok else "MISMATCH"
                final=db.sql([("UPDATE nflverse_games SET verification=? WHERE game_id=? AND snapshot_hash=? AND collected_at=?",[status,g["game_id"],h,at])],estimate=10)[0]
                if final["meta"].get("changes")!=1 or not ok:
                    raise ValueError("EXACT_READBACK_FAILED")
                report["verified_games"]+=1;report["verified_players"]+=len(p)
            report["remaining_source_candidates"]=len(changed)-report["verified_games"]
            report["selection_completed"]=report["verified_games"]==len(selected)
            report.update(d1_reads=db.reads,d1_writes=db.writes)
        report["result"]="PREVIEW" if mode=="preview" else "COLLECTED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:200]
        raise
    finally:
        Path("nflverse-warehouse-report.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))

if __name__=="__main__":
    main()
