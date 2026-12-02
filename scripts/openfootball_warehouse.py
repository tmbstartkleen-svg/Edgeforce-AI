"""V224: openfootball historical league results, source-separated pilot.
CC0 source; no player data, live feed, official result certification or forecasts.
"""
import datetime as dt
import hashlib
import json
import os
import re
import urllib.request
from collections import Counter
from pathlib import Path
import nflverse_warehouse as w

VERSION="openfootball-results-v1"
BASE="https://raw.githubusercontent.com/openfootball/football.json/master/"
LICENSE="https://creativecommons.org/publicdomain/zero/1.0/"
LEAGUES={
    "en.1":("EPL","English Premier League",20),
    "de.1":("BUNDESLIGA","Deutsche Bundesliga",18),
    "es.1":("LALIGA","Spain Primera División",20),
    "it.1":("SERIE_A","Italian Serie A",20),
    "fr.1":("LIGUE_1","French Ligue 1",18),
}
MAX_BODY=400000
MAX_GAMES=80
MAX_ACTIVE=6000
MAX_ESTIMATED_WRITES=5000
SCHEMA=[
 """CREATE TABLE IF NOT EXISTS openfootball_match_revisions(
 game_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,league TEXT NOT NULL,season TEXT NOT NULL,
 game_date TEXT NOT NULL,match_json TEXT NOT NULL CHECK(json_valid(match_json)),
 source_url TEXT NOT NULL,source_sha TEXT NOT NULL,collected_at TEXT NOT NULL,
 verification TEXT NOT NULL CHECK(verification IN ('PENDING','VERIFIED')),
 PRIMARY KEY(game_id,snapshot_hash))""",
 """CREATE TABLE IF NOT EXISTS openfootball_active_matches(
 game_id TEXT PRIMARY KEY,snapshot_hash TEXT NOT NULL,game_date TEXT NOT NULL,published_at TEXT NOT NULL)""",
 "CREATE INDEX IF NOT EXISTS openfootball_active_date_idx ON openfootball_active_matches(game_date,game_id)",
 "CREATE INDEX IF NOT EXISTS openfootball_league_date_idx ON openfootball_match_revisions(league,game_date)",
]
ACTIVE_READ="""SELECT a.game_id,a.snapshot_hash,a.game_date,g.verification FROM openfootball_active_matches a
 LEFT JOIN openfootball_match_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date
 ORDER BY a.game_date,a.game_id LIMIT 6001"""
READ="""SELECT game_id,snapshot_hash,league,season,game_date,match_json,source_url,source_sha,collected_at,verification
 FROM openfootball_match_revisions WHERE game_id=? AND snapshot_hash=?"""
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):raise ValueError("SOURCE_REDIRECT_FORBIDDEN")

def sha(v):return isinstance(v,str) and re.fullmatch(r"[a-f0-9]{64}",v) is not None
def label(v):return isinstance(v,str) and 1<=len(v)<=120 and v==v.strip() and not any(ord(c)<32 for c in v)
def season_name(year):return f"{year}-{(year+1)%100:02d}"
def source_url(year,league):
    if league not in LEAGUES or type(year) is not int or not 2020<=year<=2100:raise ValueError("SOURCE_SCOPE_INVALID")
    return BASE+season_name(year)+"/"+league+".json"
def seasons(cutoff,today):
    start=cutoff.year-(cutoff.month<7);end=today.year-(today.month<7)
    if not 0<=end-start<=2:raise ValueError("SOURCE_SEASON_LIMIT")
    return range(start,end+1)
def download(year,league):
    url=source_url(year,league)
    req=urllib.request.Request(url,headers={"Accept":"application/json","User-Agent":"EdgeForce-Historical-Results/224"})
    with urllib.request.build_opener(NoRedirect()).open(req,timeout=35) as res:
        if res.status!=200 or res.geturl()!=url:raise ValueError("SOURCE_ENDPOINT_INVALID")
        raw=res.read(MAX_BODY+1)
    if not raw or len(raw)>MAX_BODY:raise ValueError("SOURCE_SIZE_LIMIT")
    return json.loads(raw),hashlib.sha256(raw).hexdigest(),len(raw)
def pair(v):return isinstance(v,list) and len(v)==2 and all(type(x) is int and 0<=x<=30 for x in v)
def identity(league,season,home,away):
    return "openfootball:"+w.digest([league,season,home,away])
def validate(match):
    fields={"game_id","league","season","game_date","round","home_team","away_team","full_time","half_time","second_half"}
    if set(match)!=fields or match["league"] not in {x[0] for x in LEAGUES.values()} or not re.fullmatch(r"\d{4}-\d{2}",match["season"]):
        raise ValueError("MATCH_SCHEMA")
    year=int(match["season"][:4]);day=w.date_value(match["game_date"])
    if match["season"]!=season_name(year) or not day or not dt.date(year,7,1)<=day<dt.date(year+1,7,1):
        raise ValueError("MATCH_DATE_SCOPE")
    home,away=match["home_team"],match["away_team"]
    if not label(home) or not label(away) or home==away or match["game_id"]!=identity(match["league"],match["season"],home,away):
        raise ValueError("MATCH_IDENTITY")
    round_=match["round"]
    if not isinstance(round_,str) or not re.fullmatch(r"Matchday [1-9]\d?",round_):raise ValueError("MATCH_ROUND")
    ft,ht,second=match["full_time"],match["half_time"],match["second_half"]
    if not pair(ft):raise ValueError("FINAL_SCORE")
    if ht is None:
        if second is not None:raise ValueError("HALF_MISSING_NOT_ZERO")
    elif not pair(ht) or any(h>f for h,f in zip(ht,ft)) or second!=[f-h for h,f in zip(ht,ft)]:
        raise ValueError("HALF_SCORE_MISMATCH")
    return w.digest({"version":VERSION,"match":match})

def normalize(data,year,league,cutoff,today):
    code,name,team_count=LEAGUES[league];season=season_name(year)
    if not isinstance(data,dict) or data.get("name")!=f"{name} {year}/{(year+1)%100:02d}" or not isinstance(data.get("matches"),list):
        raise ValueError("SOURCE_LEAGUE_OR_SCHEMA")
    rows=data["matches"]
    if not 1<=len(rows)<=team_count*(team_count-1):raise ValueError("SOURCE_MATCH_LIMIT")
    pairs=Counter((x.get("team1"),x.get("team2")) for x in rows if isinstance(x,dict) and label(x.get("team1")) and label(x.get("team2")))
    out=[];q=Counter()
    for row in rows:
        if not isinstance(row,dict):q["INVALID_ROW"]+=1;continue
        day=w.date_value(row.get("date"));home=row.get("team1");away=row.get("team2")
        if not day or not dt.date(year,7,1)<=day<dt.date(year+1,7,1) or not label(home) or not label(away) or home==away:
            q["INVALID_IDENTITY_OR_DATE"]+=1;continue
        if pairs[(home,away)]!=1:
            q["AMBIGUOUS_FIXTURE_IDENTITY"]+=1;continue
        if day<cutoff:q["OUTSIDE_RETENTION"]+=1;continue
        score=row.get("score")
        if day>=today:
            q["NOT_COMPLETED_DATE"]+=1;continue
        # The source also contains absent, empty and array-shaped scores.
        # Only explicit score.ft has final-score evidence; never infer it.
        if not isinstance(score,dict) or "ft" not in score:
            q["PAST_FIXTURE_WITHOUT_EXPLICIT_FINAL_SCORE"]+=1;continue
        if set(score)-{"ft","ht"}:
            q["UNSUPPORTED_SCORE_KIND"]+=1;continue
        ft=score["ft"];ht=score.get("ht")
        if not pair(ft) or (ht is not None and (not pair(ht) or any(h>f for h,f in zip(ht,ft)))):
            q["INVALID_SCORE"]+=1;continue
        match={"game_id":identity(code,season,home,away),"league":code,"season":season,"game_date":day.isoformat(),
               "round":row.get("round"),"home_team":home,"away_team":away,
               "full_time":ft,"half_time":ht,"second_half":[f-h for h,f in zip(ht,ft)] if ht is not None else None}
        try:digest=validate(match)
        except ValueError:q["INVALID_NORMALIZED_MATCH"]+=1;continue
        out.append((match,digest));q["ACCEPTED"]+=1
        if ht is not None:q["ACCEPTED_HALF_TIME"]+=1
    newest=max((x[0]["game_date"] for x in out),default=None)
    return out,{"league":code,"season":season,"fixture_rows":len(rows),"quality":dict(q),"latest_scored_date":newest,
                "source_age_days":(today-w.date_value(newest)).days if newest else None}

def active_index(rows):
    if len(rows)>MAX_ACTIVE:raise ValueError("ACTIVE_INVENTORY_LIMIT")
    result={}
    for row in rows:
        gid=row["game_id"]
        if not isinstance(gid,str) or not gid.startswith("openfootball:") or not sha(gid.removeprefix("openfootball:")) or gid in result or not sha(row["snapshot_hash"]) or row["verification"]!="VERIFIED":
            raise ValueError("ACTIVE_POINTER_INVALID")
        result[gid]=row["snapshot_hash"]
    return result

def collect(db,items,report):
    report["capacity_before"]=db.capacity()
    db.sql([(sql,[]) for sql in SCHEMA],estimate=100)
    active=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    changed=sorted((x for x in items if active.get(x[0]["game_id"])!=x[1]),key=lambda x:(x[0]["game_date"],x[0]["game_id"]),reverse=True)
    report.update(active_before=len(active),queued_games=len(changed),newly_published=0,correction_revisions=0,planned_writes=100)
    # One verified receipt per match. The active pointer is updated only
    # after exact content readback, with compare-and-swap correction guard.
    for match,digest,url,source_sha in changed[:MAX_GAMES]:
        if report["planned_writes"]+30>MAX_ESTIMATED_WRITES or db.writes+30>MAX_ESTIMATED_WRITES or db.reads>=180000:break
        if validate(match)!=digest or not sha(source_sha):raise ValueError("SOURCE_SNAPSHOT_HASH")
        gid=match["game_id"];at=w.utcnow();payload=w.stable(match);previous=active.get(gid)
        db.sql([("""INSERT INTO openfootball_match_revisions(game_id,snapshot_hash,league,season,game_date,match_json,source_url,source_sha,collected_at,verification)
                  VALUES(?,?,?,?,?,?,?,?,?,'PENDING') ON CONFLICT(game_id,snapshot_hash) DO NOTHING""",
                 [gid,digest,match["league"],match["season"],match["game_date"],payload,url,source_sha,at])],estimate=10)
        rows=db.sql([(READ,[gid,digest])])[0]["results"]
        if len(rows)!=1:raise ValueError("MATCH_READBACK_COUNT")
        row=rows[0]
        if row["match_json"]!=payload or row["game_id"]!=gid or row["snapshot_hash"]!=digest or row["league"]!=match["league"] or row["season"]!=match["season"] or row["game_date"]!=match["game_date"] or row["source_url"]!=url or not sha(row["source_sha"]) or row["verification"] not in ("PENDING","VERIFIED"):
            raise ValueError("MATCH_READBACK_MISMATCH")
        db.sql([
          ("UPDATE openfootball_match_revisions SET verification='VERIFIED' WHERE game_id=? AND snapshot_hash=? AND verification='PENDING'",[gid,digest]),
          ("""INSERT INTO openfootball_active_matches(game_id,snapshot_hash,game_date,published_at)
              SELECT game_id,snapshot_hash,game_date,? FROM openfootball_match_revisions
              WHERE game_id=? AND snapshot_hash=? AND verification='VERIFIED'
              ON CONFLICT(game_id) DO UPDATE SET snapshot_hash=excluded.snapshot_hash,game_date=excluded.game_date,published_at=excluded.published_at
              WHERE openfootball_active_matches.snapshot_hash=? AND openfootball_active_matches.published_at<=excluded.published_at""",
              [at,gid,digest,previous or "NO_PREVIOUS_REVISION"])
        ],estimate=10)
        actual=db.sql([("""SELECT a.snapshot_hash,g.verification FROM openfootball_active_matches a JOIN openfootball_match_revisions g
                        ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date WHERE a.game_id=?""",[gid])])[0]["results"]
        if actual!=[{"snapshot_hash":digest,"verification":"VERIFIED"}]:raise ValueError("ACTIVE_PUBLICATION_FAILED")
        report["planned_writes"]+=30;report["newly_published"]+=1;report["correction_revisions"]+=int(previous is not None)
    after=active_index(db.sql([(ACTIVE_READ,[])])[0]["results"])
    current={x[0]["game_id"]:x[1] for x in items}
    report.update(active_after=len(after),matching_current_source=sum(after.get(k)==v for k,v in current.items()),
                  remaining_source_matches=sum(after.get(k)!=v for k,v in current.items()),
                  active_absent_from_current_scope=sum(k not in current for k in after),reads=db.reads,writes=db.writes,
                  capacity_after=db.capacity(enforce_guardrail=False))
    if changed and not report["newly_published"]:raise ValueError("BACKFILL_NO_PROGRESS")

def main():
    mode=os.environ.get("OPENFOOTBALL_MODE","preview")
    days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    report={"version":VERSION,"result":"STOPPED","mode":mode,"source":"openfootball/football.json","license":LICENSE,
            "classification":"HISTORICAL_TEAM_RESULTS_ONLY","independent_score_verification":False,"live_feed":False,
            "player_records":0,"model_authorized":False,"forecast_authorized":False,"deletion_authorized":False}
    try:
        if mode not in ("preview","collect") or days not in (365,730):raise ValueError("INVALID_CONFIG")
        if mode=="collect" and os.environ.get("GITHUB_REF")!="refs/heads/main":raise ValueError("MAIN_ONLY_COLLECTION")
        today=dt.datetime.now(dt.timezone.utc).date();cutoff=today-dt.timedelta(days=days-1)
        items=[];assets=[]
        for year in seasons(cutoff,today):
            for league in LEAGUES:
                raw,source_sha,size=download(year,league)
                matches,q=normalize(raw,year,league,cutoff,today);url=source_url(year,league)
                items.extend((match,digest,url,source_sha) for match,digest in matches)
                assets.append({"url":url,"sha256":source_sha,"bytes":size,**q})
        if not items or len({x[0]["game_id"] for x in items})!=len(items):raise ValueError("SOURCE_EMPTY_OR_AMBIGUOUS")
        report.update(cutoff=cutoff.isoformat(),before=today.isoformat(),source_assets=assets,source_games=len(items),
                      source_half_time_games=sum(x[0]["half_time"] is not None for x in items),
                      normalized_json_bytes=sum(len(w.stable(x[0]).encode()) for x in items),
                      latest_source_game=max(x[0]["game_date"] for x in items))
        if mode=="collect":collect(w.D1(),items,report)
        report["result"]="COLLECTED" if mode=="collect" else "SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        Path("openfootball-warehouse-report.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
