"""V220: bounded private CFBD/CBBD source contract probe.
No database writes, bulk exports, live forecasts or automatic collection.
"""
import datetime as dt
import hashlib
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from zoneinfo import ZoneInfo
import nflverse_warehouse as w

VERSION="college-source-contract-v1"
HOSTS={"cfb":"https://api.collegefootballdata.com","cbb":"https://api.collegebasketballdata.com"}
PATHS={"/info","/games","/games/players"}
MAX_REQUESTS=6
RESERVE=100
MAX_BODY=24_000_000
ET=ZoneInfo("America/New_York")
CFB_METRICS={
    ("passing","YDS"):"passing_yards",("passing","TD"):"passing_tds",("passing","INT"):"interceptions",
    ("rushing","CAR"):"rushing_attempts",("rushing","YDS"):"rushing_yards",("rushing","TD"):"rushing_tds",
    ("receiving","REC"):"receptions",("receiving","YDS"):"receiving_yards",("receiving","TD"):"receiving_tds",
}
CBB_COUNTS={"points":"points","assists":"assists","steals":"steals","blocks":"blocks","turnovers":"turnovers","fouls":"fouls"}
class ContractError(ValueError):pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,req,fp,code,msg,headers,newurl):
        raise ContractError("UNAPPROVED_REDIRECT")

def integer(x):return type(x) is int
def nonnegative(x):return integer(x) and x>=0
def ident(x):return integer(x) and 0<x<=2_147_483_647
def label(x):return isinstance(x,str) and 0<len(x.strip())<=160 and not any(ord(c)<32 for c in x)
def timestamp(x):
    if not isinstance(x,str):raise ContractError("INVALID_TIMESTAMP")
    try:v=dt.datetime.fromisoformat(x.replace("Z","+00:00"))
    except ValueError:raise ContractError("INVALID_TIMESTAMP") from None
    if v.tzinfo is None:raise ContractError("NAIVE_TIMESTAMP")
    return v.astimezone(dt.timezone.utc)
def require(ok,reason):
    if not ok:raise ContractError(reason)
def array(x,limit):
    require(isinstance(x,list) and len(x)<limit and all(isinstance(v,dict) for v in x),"RESPONSE_SHAPE_OR_TRUNCATION")
    return x

class Client:
    def __init__(self,product,key,opener=None):
        require(product in HOSTS and isinstance(key,str) and bool(key.strip()) and not any(c in key for c in "\r\n"),"CREDENTIAL_NOT_CONFIGURED")
        self.product=product;self.key=key.strip();self.opener=opener or urllib.request.build_opener(NoRedirect())
        self.requests=0;self.balance=None;self.evidence=[]
    def get(self,path,params=None):
        require(path in PATHS,"ENDPOINT_NOT_ALLOWED")
        require(self.requests<3,"REQUEST_BUDGET_REACHED")
        if path!="/info":
            require(self.balance is not None and self.balance>RESERVE,"SHARED_QUOTA_RESERVED")
            self.balance-=1
        url=HOSTS[self.product]+path
        if params:url+="?"+urllib.parse.urlencode(params)
        self.requests+=1
        req=urllib.request.Request(url,headers={"Authorization":"Bearer "+self.key,"Accept":"application/json","User-Agent":"EdgeForce-Historical-Contract/220"})
        try:
            with self.opener.open(req,timeout=35) as res:
                require(res.status==200 and res.geturl()==url,"RESPONSE_ENDPOINT_UNVERIFIED")
                raw=res.read(MAX_BODY+1)
        except urllib.error.HTTPError as exc:
            raise ContractError("PROVIDER_HTTP_"+str(exc.code)) from None
        except (urllib.error.URLError,TimeoutError):
            raise ContractError("PROVIDER_UNREACHABLE") from None
        require(0<len(raw)<=MAX_BODY,"RESPONSE_SIZE_LIMIT")
        try:data=json.loads(raw)
        except (ValueError,UnicodeError):raise ContractError("INVALID_JSON_RESPONSE") from None
        self.evidence.append({"endpoint":path,"response_bytes":len(raw),"response_sha256":hashlib.sha256(raw).hexdigest()})
        return data
    def info(self):
        data=self.get("/info")
        require(isinstance(data,dict) and data.get("sharedPool") is True and nonnegative(data.get("monthlyLimit")) and nonnegative(data.get("remainingCalls")) and data["remainingCalls"]<=data["monthlyLimit"],"SHARED_QUOTA_UNVERIFIED")
        require(isinstance(data.get("products"),list) and all(isinstance(x,str) for x in data["products"]),"PRODUCT_ACCESS_UNVERIFIED")
        timestamp(data.get("resetAt"))
        self.balance=data["remainingCalls"]
        return {"monthly_limit":data["monthlyLimit"],"remaining_before":self.balance,"reset_at":data["resetAt"],"shared_pool":True}

def game_index(product,games,start,end,season=None):
    out={};bad=Counter();seen=set()
    for g in array(games,3000):
        if product=="cfb":
            if g.get("completed") is not True:continue
            h,a=g.get("homeId"),g.get("awayId")
        else:
            if g.get("status")!="final":continue
            h,a=g.get("homeTeamId"),g.get("awayTeamId")
        try:
            d=timestamp(g.get("startDate"));day=d.astimezone(ET).date()
            require(start<=day<=end,"OUTSIDE_DATE_SCOPE")
            gid=g.get("id");hs=g.get("homePoints");aws=g.get("awayPoints")
            require(ident(gid) and ident(h) and ident(a) and h!=a and nonnegative(hs) and nonnegative(aws) and hs!=aws,"GAME_IDENTITY_OR_SCORE")
            require(label(g.get("homeTeam")) and label(g.get("awayTeam")) and g["homeTeam"]!=g["awayTeam"],"GAME_TEAM")
            require(g.get("seasonType") in ("regular","postseason") and ident(g.get("season")) and (season is None or g["season"]==season),"GAME_SEASON")
            if product=="cfb":
                require(g.get("startTimeTBD") is False and nonnegative(g.get("week")),"CFB_WEEK_OR_START")
            else:require(g.get("startTimeTbd") is False,"CBB_START")
            require(gid not in seen,"DUPLICATE_GAME")
            out[gid]={"id":gid,"date":day.isoformat(),"timestamp":d.isoformat(),"season":g["season"],"season_type":g["seasonType"],"week":g.get("week"),
                      "teams":{"home":{"id":h,"name":g["homeTeam"],"points":hs},"away":{"id":a,"name":g["awayTeam"],"points":aws}}}
            seen.add(gid)
        except ContractError as exc:
            bad[str(exc)]+=1
            if integer(g.get("id")) and str(exc)!="OUTSIDE_DATE_SCOPE":
                out.pop(g["id"],None);seen.add(g["id"])
    return out,bad

def cfb_players(game,box):
    teams=box.get("teams")
    require(isinstance(teams,list) and len(teams)==2,"CFB_TEAM_COUNT")
    sides=set();players={}
    for team in teams:
        require(isinstance(team,dict) and team.get("homeAway") in ("home","away"),"CFB_TEAM_SIDE")
        side=team["homeAway"];expected=game["teams"][side]
        require(side not in sides and team.get("team")==expected["name"] and type(team.get("points")) is int and team["points"]==expected["points"],"CFB_TEAM_SCORE_MISMATCH")
        sides.add(side)
        cats=team.get("categories")
        require(isinstance(cats,list) and len(cats)<=100,"CFB_CATEGORY_SHAPE")
        for category in cats:
            require(isinstance(category,dict) and isinstance(category.get("name"),str) and isinstance(category.get("types"),list),"CFB_CATEGORY_SHAPE")
            for kind in category["types"]:
                require(isinstance(kind,dict) and isinstance(kind.get("name"),str),"CFB_STAT_TYPE_SHAPE")
                metric=CFB_METRICS.get((category["name"].lower(),kind["name"].upper()))
                if not metric:continue
                athletes=kind.get("athletes")
                require(isinstance(athletes,list) and len(athletes)<=200,"CFB_ATHLETE_SHAPE")
                for athlete in athletes:
                    require(isinstance(athlete,dict),"CFB_ATHLETE_SHAPE")
                    pid=athlete.get("id");raw=athlete.get("stat")
                    # Skip explicitly absent values; no absent statistic is zero.
                    if raw is None or raw=="":continue
                    require(isinstance(pid,str) and re.fullmatch(r"[0-9]{1,12}",pid) is not None and int(pid)>0 and label(athlete.get("name")),"CFB_PLAYER_IDENTITY")
                    require(isinstance(raw,str) and re.fullmatch(r"-?\d{1,5}",raw) is not None,"CFB_STAT_FORMAT")
                    value=int(raw)
                    require(value>=0 or metric in ("passing_yards","rushing_yards","receiving_yards"),"CFB_NEGATIVE_COUNT")
                    entry=players.setdefault(pid,{"player_id":"cfbd:"+pid,"team_id":expected["id"],"name":athlete["name"],"stats":{}})
                    require(entry["team_id"]==expected["id"] and entry["name"]==athlete["name"] and metric not in entry["stats"],"CFB_DUPLICATE_OR_CONFLICT")
                    entry["stats"][metric]=value
    require(players and len(players)<=400 and {p["team_id"] for p in players.values()}=={v["id"] for v in game["teams"].values()},"CFB_PLAYER_COVERAGE")
    return sorted(players.values(),key=lambda p:p["player_id"])

def cbb_player(p,team_id,game_minutes):
    require(isinstance(p,dict) and ident(p.get("athleteId")) and label(p.get("name")),"CBB_PLAYER_IDENTITY")
    stats={}
    for source,target in CBB_COUNTS.items():
        if p.get(source) is not None:
            require(nonnegative(p[source]),"CBB_STAT_FORMAT")
            stats[target]=p[source]
    mins=p.get("minutes")
    if mins is not None:
        require(type(mins) in (int,float) and math.isfinite(mins) and 0<=mins<=game_minutes,"CBB_MINUTES_FORMAT")
        stats["minutes"]=mins
    rebounds=p.get("rebounds")
    if rebounds is not None:
        require(isinstance(rebounds,dict),"CBB_REBOUNDS_FORMAT")
        for k in ("total","offensive","defensive"):
            if rebounds.get(k) is not None:
                require(nonnegative(rebounds[k]),"CBB_REBOUNDS_FORMAT")
                stats["rebounds" if k=="total" else k+"_rebounds"]=rebounds[k]
        if {"rebounds","offensive_rebounds","defensive_rebounds"}<=stats.keys():
            require(stats["rebounds"]==stats["offensive_rebounds"]+stats["defensive_rebounds"],"CBB_REBOUNDS_MISMATCH")
    for field,key in (("fieldGoals","fg"),("twoPointFieldGoals","two"),("threePointFieldGoals","three"),("freeThrows","ft")):
        obj=p.get(field)
        if obj is None:continue
        require(isinstance(obj,dict),"CBB_SHOOTING_FORMAT")
        for sub in ("made","attempted"):
            if obj.get(sub) is not None:
                require(nonnegative(obj[sub]),"CBB_SHOOTING_FORMAT")
                stats[key+"_"+sub]=obj[sub]
        if key+"_made" in stats and key+"_attempted" in stats:
            require(stats[key+"_made"]<=stats[key+"_attempted"],"CBB_SHOOTING_MISMATCH")
    if {"points","two_made","three_made","ft_made"}<=stats.keys():
        require(stats["points"]==2*stats["two_made"]+3*stats["three_made"]+stats["ft_made"],"CBB_POINTS_ARITHMETIC")
    if {"fg_made","two_made","three_made"}<=stats.keys():
        require(stats["fg_made"]==stats["two_made"]+stats["three_made"],"CBB_FIELD_GOALS_MISMATCH")
    require("points" in stats and bool(stats),"CBB_POINTS_MISSING")
    return {"player_id":"cbbd:"+str(p["athleteId"]),"team_id":team_id,"name":p["name"],"stats":stats}

def cbb_players(game,boxes):
    require(len(boxes)==2,"CBB_TEAM_COUNT")
    sides=set();seen=set();rows=[]
    for box in boxes:
        require(type(box.get("isHome")) is bool,"CBB_TEAM_SIDE")
        side="home" if box["isHome"] else "away";other="away" if side=="home" else "home"
        t,o=game["teams"][side],game["teams"][other]
        require(side not in sides and box.get("teamId")==t["id"] and box.get("opponentId")==o["id"] and box.get("team")==t["name"] and box.get("opponent")==o["name"],"CBB_TEAM_IDENTITY")
        require(timestamp(box.get("startDate")).isoformat()==game["timestamp"] and box.get("season")==game["season"] and box.get("seasonType")==game["season_type"] and box.get("startTimeTbd") is False,"CBB_GAME_LINEAGE")
        sides.add(side)
        gm=box.get("gameMinutes")
        require(type(gm) in (int,float) and math.isfinite(gm) and 40<=gm<=100,"CBB_GAME_MINUTES")
        players=box.get("players")
        require(isinstance(players,list) and 1<=len(players)<=40,"CBB_PLAYER_COUNT")
        total=0
        for player in players:
            p=cbb_player(player,t["id"],gm)
            require(p["player_id"] not in seen,"CBB_DUPLICATE_PLAYER")
            seen.add(p["player_id"]);total+=p["stats"]["points"];rows.append(p)
        require(total==t["points"],"CBB_FINAL_SCORE_MISMATCH")
    return sorted(rows,key=lambda p:p["player_id"])

def reconcile(product,games,boxes):
    grouped=defaultdict(list);reasons=Counter();counts=Counter();players=set();accepted=0;rows=0;orphan=0
    # CBBD documents 1000 games per request; 1000 team rows is a
    # deliberately more conservative cap until live semantics are certified.
    for box in array(boxes,1000):
        gid=box.get("id" if product=="cfb" else "gameId")
        if not ident(gid) or gid not in games:orphan+=1;continue
        grouped[gid].append(box)
    for gid,g in games.items():
        try:
            records=grouped.get(gid,[])
            if product=="cfb":
                require(len(records)==1,"CFB_BOX_MISSING_OR_DUPLICATE")
                ps=cfb_players(g,records[0])
            else:ps=cbb_players(g,records)
            accepted+=1;rows+=len(ps)
            for p in ps:
                players.add(p["player_id"]);counts.update(p["stats"].keys())
        except ContractError as exc:reasons[str(exc)]+=1
    return {"eligible_games":len(games),"accepted_games":accepted,"quarantined_games":len(games)-accepted,
            "player_game_rows":rows,"unique_provider_players":len(players),"metric_observations":dict(counts),
            "quarantine_reasons":dict(reasons),"unmatched_box_rows":orphan,
            "validation_basis":"TEAM_AND_SCORE_MATCH; PLAYER_STAT_SHAPE_ONLY" if product=="cfb" else "TEAM_IDENTITY_AND_PLAYER_POINTS_RECONCILED_TO_FINAL_SCORE"}

def probe(product,client,today):
    info=client.info()
    require(client.balance>=RESERVE+2,"SHARED_QUOTA_RESERVED")
    end=today-dt.timedelta(days=1)
    if product=="cfb":
        # At New Year use the previous football season, including bowls.
        season=end.year-1 if end.month<7 else end.year
        start=today-dt.timedelta(days=730)
        games,bad=game_index(product,client.get("/games",{"year":season,"classification":"fbs","seasonType":"both"}),start,end,season)
        require(bool(games),"NO_COMPLETED_GAMES")
        latest=max(games.values(),key=lambda g:(g["timestamp"],g["id"]))
        games={gid:g for gid,g in games.items() if (g["week"],g["season_type"])==(latest["week"],latest["season_type"])}
        params={"year":season,"week":latest["week"],"seasonType":latest["season_type"],"classification":"fbs"}
        scope={"season":season,"week":latest["week"],"season_type":latest["season_type"]}
    else:
        start=today-dt.timedelta(days=3)
        begin=dt.datetime.combine(start,dt.time.min,ET).astimezone(dt.timezone.utc)
        finish=dt.datetime.combine(today,dt.time.min,ET).astimezone(dt.timezone.utc)-dt.timedelta(milliseconds=1)
        params={"startDateRange":begin.isoformat(),"endDateRange":finish.isoformat()}
        games,bad=game_index(product,client.get("/games",{**params,"status":"final"}),start,end)
        scope={"start":start.isoformat(),"end":end.isoformat()}
        require(bool(games),"NO_COMPLETED_GAMES")
    quality=reconcile(product,games,client.get("/games/players",params))
    return {"status":"SOURCE_SAMPLE_ACCEPTED" if quality["accepted_games"] else "NO_ACCEPTED_PLAYER_GAMES",
            "scope":scope,"quota":info,"remaining_estimate":client.balance,"schedule_rejections":dict(bad),**quality}

def main():
    report={"version":VERSION,"mode":"PRIVATE_SOURCE_CONTRACT_PROBE","terms":"https://collegefootballdata.com/terms",
            "checked_at":w.utcnow(),"model_authorized":False,"live_forecast_authorized":False,"persisted_rows":0,
            "products":{},"total_http_requests":0}
    for product,key in (("cfb",os.environ.get("CFBD_API_KEY","")),("cbb",os.environ.get("CBBD_API_KEY") or os.environ.get("CFBD_API_KEY",""))):
        if not key.strip():
            report["products"][product]={"status":"CREDENTIAL_NOT_CONFIGURED"};continue
        client=None
        try:
            client=Client(product,key)
            report["products"][product]=probe(product,client,w.today_et())
        except ContractError as exc:
            report["products"][product]={"status":"BLOCKED","reason":str(exc)}
        except Exception:
            # Do not print exception bodies, URL parameters, credentials or
            # raw source records to the public repository's Actions logs.
            report["products"][product]={"status":"BLOCKED","reason":"UNEXPECTED_CONTRACT_FAILURE"}
        finally:
            if client:
                report["products"][product]["response_evidence"]=client.evidence
                report["products"][product]["http_requests"]=client.requests
                report["total_http_requests"]+=client.requests
    require(report["total_http_requests"]<=MAX_REQUESTS,"REQUEST_BUDGET_REACHED")
    report["result"]="SOURCE_SAMPLE_ACCEPTED" if all(p["status"]=="SOURCE_SAMPLE_ACCEPTED" for p in report["products"].values()) else "SOURCE_CERTIFICATION_INCOMPLETE"
    Path("college-source-contract-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
    print(json.dumps(report,allow_nan=False))
    # Credential-free main run is a visible blocked receipt, never a claim of
    # live source certification. Configured but failed probes fail the job.
    if any(p["status"] not in ("SOURCE_SAMPLE_ACCEPTED","CREDENTIAL_NOT_CONFIGURED") for p in report["products"].values()):
        raise SystemExit("College source certification incomplete; inspect aggregate receipt.")
if __name__=="__main__":main()
