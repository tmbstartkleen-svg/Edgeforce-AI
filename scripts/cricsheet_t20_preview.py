"""V229: bounded, historical-only Cricsheet T20 player/over source preview."""
import datetime as dt
import hashlib
import io
import json
import re
import os
import urllib.request
import zipfile
from collections import Counter, defaultdict
from pathlib import Path
import nflverse_warehouse as w

VERSION="cricsheet-t20-preview-v1"
SOURCES={"IPL":("Indian Premier League","https://cricsheet.org/downloads/ipl_json.zip"),
         "MLC":("Major League Cricket","https://cricsheet.org/downloads/mlc_json.zip")}
LICENSE="https://opendatacommons.org/licenses/by/1.0/"
ATTRIBUTION="Data: Cricsheet (https://cricsheet.org/), Open Data Commons Attribution 1.0. Normalized by EdgeForce."
MAX_ZIP=60_000_000
MAX_EXPANDED=300_000_000
MAX_MEMBER=512_000
MAX_FILES=2500
PHASES=("overs_1_6","overs_7_15","overs_16_20")
BAT=("batting_delivery_events","batter_runs","boundary_fours","boundary_sixes")
BOWL=("bowling_delivery_events","legal_deliveries","bowler_wickets")
CREDITED={"bowled","caught","caught and bowled","lbw","stumped","hit wicket"}
OTHER={"run out","obstructing the field","timed out","hit the ball twice","handled the ball"}
EXTRAS={"wides","noballs","byes","legbyes","penalty"}
class Reject(ValueError):pass
def require(ok,reason):
    if not ok:raise Reject(reason)
def integer(x,hi=1000):return type(x) is int and 0<=x<=hi
def label(x):return isinstance(x,str) and 0<len(x)<=160 and x==x.strip() and all(ord(y)>=32 for y in x)
def sha(x):return hashlib.sha256(x).hexdigest()
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise Reject("SOURCE_REDIRECT_FORBIDDEN")
def download(url):
    require(url in {v[1] for v in SOURCES.values()},"UNAPPROVED_SOURCE")
    req=urllib.request.Request(url,headers={"User-Agent":"EdgeForce-Historical-Preview/229","Accept":"application/zip"})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=60) as res:
        require(res.status==200 and res.geturl()==url,"SOURCE_ENDPOINT")
        raw=res.read(MAX_ZIP+1)
    require(0<len(raw)<=MAX_ZIP,"SOURCE_SIZE")
    return raw
def archive(raw):
    require(0<len(raw)<=MAX_ZIP,"ZIP_SIZE")
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos=z.infolist()
        require(0<len(infos)<=MAX_FILES and sum(x.file_size for x in infos)<=MAX_EXPANDED,"ZIP_EXPANSION")
        names=set();notices=[];matches=[]
        for info in infos:
            name=info.filename
            require(name not in names and not info.is_dir() and info.file_size<=MAX_MEMBER and not info.flag_bits&1,"ZIP_MEMBER")
            names.add(name)
            if re.fullmatch(r"[1-9]\d{3,11}\.json",name):matches.append(info)
            elif re.fullmatch(r"(?:README|LICENSE|LICENCE|COPYING)(?:\.txt|\.md)?",name,re.I):
                notices.append({"name":name,"sha256":sha(z.read(info))})
            else:raise Reject("UNEXPECTED_ARCHIVE_MEMBER")
        require(bool(matches),"ZIP_EMPTY")
        yield {"archive_matches":len(matches),"notices":notices}
        for info in matches:
            raw_match=z.read(info)
            yield info.filename[:-5],json.loads(raw_match),sha(raw_match)

def phase(over):return 0 if over<6 else 1 if over<15 else 2
def normalize(gid,data,league,cutoff,today):
    require(isinstance(data,dict) and isinstance(data.get("info"),dict) and isinstance(data.get("meta"),dict),"MATCH_SHAPE")
    i=data["info"];meta=data["meta"];dates=i.get("dates")
    require(isinstance(dates,list) and len(dates)==1,"MULTIDAY_OR_UNKNOWN_DATE")
    day=w.date_value(dates[0]);require(day is not None,"INVALID_DATE")
    if not cutoff<=day<today:return None
    require(meta.get("data_version") in ("1.0.0","1.1.0","1.2.0","1.3.0") and integer(meta.get("revision"),10000) and meta["revision"]>0,"DATA_VERSION")
    require(i.get("match_type")=="T20" and i.get("team_type")=="club" and i.get("gender")=="male" and i.get("overs")==20 and i.get("balls_per_over")==6 and isinstance(i.get("event"),dict) and i["event"].get("name")==SOURCES[league][0],"COMPETITION_OR_FORMAT")
    require(not i.get("missing") and not i.get("supersubs") and not i.get("bowl_out"),"INCOMPLETE_OR_UNUSUAL_MATCH")
    teams=i.get("teams")
    require(isinstance(teams,list) and len(teams)==2 and all(label(x) for x in teams) and len(set(teams))==2,"TEAM_IDENTITY")
    roster=i.get("players");reg=i.get("registry",{}).get("people")
    require(isinstance(roster,dict) and set(roster)==set(teams) and isinstance(reg,dict),"PLAYER_REGISTRY")
    players={};by_name={}
    for team,names in roster.items():
        require(isinstance(names,list) and 11<=len(names)<=20 and all(label(x) for x in names) and len(set(names))==len(names),"ROSTER_SHAPE")
        for name in names:
            pid=reg.get(name)
            require(isinstance(pid,str) and re.fullmatch(r"[a-f0-9]{8}",pid) and pid not in players and name not in by_name,"PLAYER_IDENTITY")
            players[pid]={"player_id":"cricsheet:"+pid,"name":name,"team":team,"roles":{}}
            by_name[name]=pid
    outcome=i.get("outcome")
    require(isinstance(outcome,dict) and set(outcome)=={"winner","by"} and outcome["winner"] in teams and isinstance(outcome["by"],dict) and len(outcome["by"])==1,"UNSUPPORTED_OUTCOME")
    margin_type,margin=next(iter(outcome["by"].items()))
    require(margin_type in ("runs","wickets") and integer(margin,500) and margin>0,"WIN_MARGIN")
    innings=data.get("innings")
    require(isinstance(innings,list) and len(innings)==2 and all(isinstance(x,dict) for x in innings) and {x.get("team") for x in innings}==set(teams),"REGULATION_INNINGS")
    summaries=[]
    def add(name,team,role,over,values):
        pid=by_name.get(name)
        require(pid is not None and players[pid]["team"]==team,"DELIVERY_PLAYER_TEAM")
        row=players[pid]["roles"].setdefault(role,{"totals":Counter(),"phases":{}})
        row["totals"].update(values);row["phases"].setdefault(PHASES[phase(over)],Counter()).update(values)
    for idx,inn in enumerate(innings):
        team=inn["team"];other=teams[1-teams.index(team)]
        require(not any(inn.get(k) for k in ("super_over","penalty_runs","declared","forfeited","miscounted_overs","absent_hurt")),"UNSUPPORTED_INNINGS")
        if "target" in inn:
            target=inn["target"]
            require(idx==1 and isinstance(target,dict) and target.get("overs")==20 and target.get("runs")==summaries[0]["runs"]+1,"REVISED_TARGET")
        overs=inn.get("overs")
        require(isinstance(overs,list) and 1<=len(overs)<=20,"OVER_COUNT")
        totals=Counter();dismissed=set()
        for n,o in enumerate(overs):
            require(isinstance(o,dict) and type(o.get("over")) is int and o["over"]==n,"OVER_SEQUENCE")
            deliveries=o.get("deliveries")
            require(isinstance(deliveries,list) and 1<=len(deliveries)<=30,"DELIVERY_COUNT")
            legal_over=0
            for d in deliveries:
                require(isinstance(d,dict),"DELIVERY_SHAPE")
                require(legal_over<6 and (idx==0 or totals["runs"]<=summaries[0]["runs"]),"DELIVERY_AFTER_COMPLETION")
                batter,bowler,non=(d.get(k) for k in ("batter","bowler","non_striker"))
                require(all(label(x) and x in by_name for x in (batter,bowler,non)) and batter!=non and players[by_name[non]]["team"]==team and batter not in dismissed and non not in dismissed,"DELIVERY_IDENTITY")
                runs=d.get("runs")
                require(isinstance(runs,dict) and all(integer(runs.get(k),36) for k in ("batter","extras","total")) and runs["batter"]+runs["extras"]==runs["total"] and ("non_boundary" not in runs or type(runs["non_boundary"]) is bool),"DELIVERY_RUNS")
                e=d.get("extras",{})
                require(isinstance(e,dict) and set(e)<=EXTRAS and all(integer(v,36) and v>0 for v in e.values()) and sum(e.values())==runs["extras"] and not ("wides" in e and "noballs" in e) and "penalty" not in e,"DELIVERY_EXTRAS")
                legal=int(not ("wides" in e or "noballs" in e));legal_over+=legal
                require(legal_over<=6 and totals["wickets"]<10,"ILLEGAL_DELIVERY_SEQUENCE")
                wickets=d.get("wickets",[])
                require(isinstance(wickets,list) and len(wickets)<=1,"UNUSUAL_WICKET_SEQUENCE")
                credited=0
                for wicket in wickets:
                    require(isinstance(wicket,dict),"WICKET_SHAPE")
                    kind,out=wicket.get("kind"),wicket.get("player_out")
                    require(kind in CREDITED|OTHER and out in (batter,non) and out not in dismissed,"UNSUPPORTED_DISMISSAL")
                    require(kind not in CREDITED or (out==batter and "noballs" not in e and ("wides" not in e or kind in ("stumped","hit wicket"))),"WICKET_ATTRIBUTION")
                    dismissed.add(out);totals["wickets"]+=1;credited+=int(kind in CREDITED)
                b=runs["batter"];boundary=not runs.get("non_boundary",False)
                add(batter,team,"batting",n,dict(batting_delivery_events=1,batter_runs=b,boundary_fours=int(b==4 and boundary),boundary_sixes=int(b==6 and boundary)))
                add(bowler,other,"bowling",n,dict(bowling_delivery_events=1,legal_deliveries=legal,bowler_wickets=credited))
                totals.update(runs=runs["total"],batter_runs=b,extras=runs["extras"],delivery_events=1,legal_deliveries=legal,bowler_wickets=credited)
            require(legal_over==6 or n==len(overs)-1,"INCOMPLETE_NONFINAL_OVER")
        require(totals["runs"]==totals["batter_runs"]+totals["extras"] and totals["legal_deliveries"]<=120 and totals["wickets"]<=10,"INNINGS_TOTALS")
        # First innings and failed chases require normal completion.
        if idx==0 or outcome["winner"]!=team:
            require(totals["legal_deliveries"]==120 or totals["wickets"]==10,"INCOMPLETE_INNINGS")
        summaries.append({"team":team,**{k:totals[k] for k in ("runs","batter_runs","extras","delivery_events","legal_deliveries","wickets","bowler_wickets")}})
    a,b=summaries
    require((margin_type=="runs" and outcome["winner"]==a["team"] and a["runs"]-b["runs"]==margin) or
            (margin_type=="wickets" and outcome["winner"]==b["team"] and b["runs"]>a["runs"] and 10-b["wickets"]==margin),"FINAL_RESULT_MISMATCH")
    rows=[]
    for p in players.values():
        if not p["roles"]:continue
        for role,r in p["roles"].items():
            expected=set(BAT if role=="batting" else BOWL)
            require(set(r["totals"])==expected and all(sum(v[k] for v in r["phases"].values())==r["totals"][k] for k in expected),"PHASE_TOTAL_MISMATCH")
        rows.append(p)
    for inn in summaries:
        b=[p["roles"]["batting"]["totals"] for p in rows if p["team"]==inn["team"] and "batting" in p["roles"]]
        a=[p["roles"]["bowling"]["totals"] for p in rows if p["team"]!=inn["team"] and "bowling" in p["roles"]]
        require(sum(x["batter_runs"] for x in b)==inn["batter_runs"] and sum(x["batting_delivery_events"] for x in b)==inn["delivery_events"] and sum(x["bowling_delivery_events"] for x in a)==inn["delivery_events"] and sum(x["legal_deliveries"] for x in a)==inn["legal_deliveries"] and sum(x["bowler_wickets"] for x in a)==inn["bowler_wickets"],"PLAYER_TOTAL_MISMATCH")
    return {"game_id":"cricsheet:"+gid,"league":league,"date":day.isoformat(),"source_revision":meta["revision"],
            "winner":outcome["winner"],"innings":summaries,"players":sorted(rows,key=lambda p:p["player_id"])}

def preview(raw,league,cutoff,today,on_match=None):
    stream=archive(raw);metadata=next(stream);counts=Counter();people=set();metrics=Counter();hashes=[];latest=None;size=0;seen=set()
    for gid,data,checksum in stream:
        require(gid not in seen,"DUPLICATE_MATCH");seen.add(gid)
        try:match=normalize(gid,data,league,cutoff,today)
        except Reject as exc:counts["quarantine:"+str(exc)]+=1;continue
        if match is None:counts["outside_retention"]+=1;continue
        counts["accepted_games"]+=1;counts["player_game_rows"]+=len(match["players"])
        latest=max(latest or "",match["date"]);size+=len(w.stable(match).encode())
        hashes.append([gid,checksum,w.digest(match)])
        if on_match is not None:on_match(match,checksum)
        for p in match["players"]:
            people.add(p["player_id"])
            for role,r in p["roles"].items():
                counts[role+"_role_rows"]+=1
                metrics.update(r["totals"].keys())
                counts[role+"_observed_phase_rows"]+=len(r["phases"])
    return {**metadata,"archive_sha256":sha(raw),"archive_bytes":len(raw),"quality":dict(counts),
            "unique_observed_players":len(people),"metric_observations":dict(metrics),"latest_accepted_date":latest,
            "normalized_payload_bytes":size,"evaluation_digest":w.digest(sorted(hashes))}
def main():
    report={"version":VERSION,"result":"STOPPED","mode":"SOURCE_PREVIEW_ONLY","source":"https://cricsheet.org/","license":LICENSE,
            "attribution":ATTRIBUTION,"persisted_rows":0,"live_feed":False,"model_authorized":False,"forecast_authorized":False,
            "independent_result_verification":False,"role_basis":"OBSERVED_DELIVERY_EVENTS_ONLY"}
    try:
        days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"));require(days in (365,730),"RETENTION")
        today=dt.datetime.now(dt.timezone.utc).date();cutoff=today-dt.timedelta(days=days-1)
        report.update(cutoff=cutoff.isoformat(),before=today.isoformat(),sources={})
        for league,(_,url) in SOURCES.items():
            report["sources"][league]={"url":url,**preview(download(url),league,cutoff,today)}
        require(all(x["quality"].get("accepted_games",0)>0 for x in report["sources"].values()),"NO_ACCEPTED_GAMES")
        report["result"]="SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        Path("cricsheet-preview.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
