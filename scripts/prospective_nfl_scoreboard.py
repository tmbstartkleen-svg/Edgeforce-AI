"""Read-only research cross-check of source-reported NFL outcomes.
No source certification, new upstream calls, persistence, or forecast authorization.
"""
import datetime as dt
import json
import re
from collections import Counter, defaultdict

VERSION="nfl-scoreboard-reconciliation-v1"
MAX_GAMES=2000
BATCH=50
TEAM_NAMES={
 "ARI":"Arizona Cardinals","ATL":"Atlanta Falcons","BAL":"Baltimore Ravens","BUF":"Buffalo Bills",
 "CAR":"Carolina Panthers","CHI":"Chicago Bears","CIN":"Cincinnati Bengals","CLE":"Cleveland Browns",
 "DAL":"Dallas Cowboys","DEN":"Denver Broncos","DET":"Detroit Lions","GB":"Green Bay Packers",
 "HOU":"Houston Texans","IND":"Indianapolis Colts","JAX":"Jacksonville Jaguars","KC":"Kansas City Chiefs",
 "LA":"Los Angeles Rams","LAC":"Los Angeles Chargers","LV":"Las Vegas Raiders","MIA":"Miami Dolphins",
 "MIN":"Minnesota Vikings","NE":"New England Patriots","NO":"New Orleans Saints","NYG":"New York Giants",
 "NYJ":"New York Jets","PHI":"Philadelphia Eagles","PIT":"Pittsburgh Steelers","SEA":"Seattle Seahawks",
 "SF":"San Francisco 49ers","TB":"Tampa Bay Buccaneers","TEN":"Tennessee Titans","WAS":"Washington Commanders"
}
# Exact provider event key; no name search, fuzzy join, or unscoped query.
QUERY="""SELECT g.event_id,g.source_event_id,g.source_id,g.league,g.game_date,g.observed_at,
 g.completed,g.home_score,g.away_score,e.start_time,e.status,e.league AS event_league,
 e.provider_event_id,h.name AS home_name,a.name AS away_name
 FROM warehouse_game_evidence g
 LEFT JOIN events e ON e.id=g.event_id
 LEFT JOIN teams h ON h.id=e.home_team_id LEFT JOIN teams a ON a.id=e.away_team_id
 WHERE g.event_id IN (SELECT value FROM json_each(?))
 LIMIT 51"""
def reference(v):
    return v if isinstance(v,str) and re.fullmatch(r"[1-9][0-9]{0,29}",v) else None
def timestamp(v):
    if not isinstance(v,str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z",v):raise ValueError("TIME")
    return dt.datetime.fromisoformat(v.replace("Z","+00:00"))
def event_key(ref):return "espn:nfl:event:"+ref
def classify(g,rows,as_of):
    if not rows:return "SCOREBOARD_NOT_FOUND"
    if len(rows)!=1:return "AMBIGUOUS_SCOREBOARD"
    r=rows[0];ref=g["espn_reference"]
    if r.get("event_id")!=event_key(ref) or r.get("source_event_id")!=ref or r.get("source_id")!="espn-scoreboard-nfl" or r.get("league")!="nfl" or r.get("event_league")!="nfl" or r.get("provider_event_id")!=event_key(ref):
        return "IDENTITY_DISAGREEMENT"
    home=TEAM_NAMES.get(g.get("home_team"));away=TEAM_NAMES.get(g.get("away_team"))
    if not home or not away:return "UNMAPPED_TEAM"
    if r.get("home_name")!=home or r.get("away_name")!=away or r.get("game_date")!=g.get("game_date"):return "IDENTITY_DISAGREEMENT"
    try:
        kickoff=timestamp(g.get("kickoff"))
        if timestamp(r.get("start_time"))!=kickoff:return "IDENTITY_DISAGREEMENT"
    except (ValueError,TypeError):return "INVALID_SCHEDULE_TIMESTAMP"
    if r.get("completed")!=1 or r.get("status")!="STATUS_FINAL":return "SCOREBOARD_NOT_FINAL"
    try:
        observed=timestamp(r.get("observed_at"))
        if not kickoff<observed<=as_of:return "INVALID_RESULT_TIMESTAMP"
    except (ValueError,TypeError):return "INVALID_RESULT_TIMESTAMP"
    scores=[r.get("home_score"),r.get("away_score")]
    if not all(type(x) is int and 0<=x<=100 for x in scores):return "INVALID_SCOREBOARD_SCORE"
    return "AGREED" if scores==g.get("score") else "SCORE_DISAGREEMENT"
def audit(db,evaluated,all_games,now=None):
    if not isinstance(evaluated,list) or len(evaluated)>MAX_GAMES or not isinstance(all_games,list) or len(all_games)>MAX_GAMES:
        return {"version":VERSION,"status":"AUDIT_SCOPE_LIMIT","eligible":len(evaluated) if isinstance(evaluated,list) else None,"matched":0,"counts":{},"independent_result_certification":False},set()
    base={"version":VERSION,"eligible":len(evaluated),"matched":0,"counts":{},"independent_result_certification":False}
    if not evaluated:return {**base,"status":"NO_EVALUATED_OUTCOMES"},set()
    refs=Counter(reference(g.get("espn_reference")) for g in all_games)
    counts=Counter();eligible={}
    for g in evaluated:
        ref=reference(g.get("espn_reference"))
        if ref is None:counts["MISSING_REFERENCE"]+=1
        elif refs[ref]!=1:counts["AMBIGUOUS_REFERENCE"]+=1
        else:eligible[event_key(ref)]=g
    try:
        keys=sorted(eligible);observations=defaultdict(list)
        for i in range(0,len(keys),BATCH):
            chunk=keys[i:i+BATCH]
            response=db.sql([(QUERY,[json.dumps(chunk,separators=(",",":"))])])[0]["results"]
            if not isinstance(response,list) or len(response)>len(chunk) or any(not isinstance(r,dict) or r.get("event_id") not in chunk for r in response):raise ValueError("UNVERIFIED_SCOREBOARD_QUERY")
            for r in response:observations[r["event_id"]].append(r)
        as_of=now or dt.datetime.now(dt.timezone.utc)
        matched=set()
        for key,g in eligible.items():
            result=classify(g,observations[key],as_of)
            counts[result]+=1
            if result=="AGREED":matched.add(g["game_id"])
        if sum(counts.values())!=len(evaluated) or counts["AGREED"]!=len(matched):raise ValueError("AUDIT_ACCOUNTING")
        return {**base,"status":"RECONCILED_ALL" if len(matched)==len(evaluated) else "RECONCILIATION_PARTIAL","matched":len(matched),"counts":dict(sorted(counts.items())),"checked_at":as_of.isoformat()},matched
    except Exception:
        # The primary ledger is valid separately. Never publish partial audit
        # results as successful or expose upstream/database exception contents.
        return {**base,"status":"AUDIT_UNAVAILABLE"},set()
