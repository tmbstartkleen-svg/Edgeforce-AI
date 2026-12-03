"""V221: bounded multisport warehouse capacity evidence, no writes.

Daily inventory/payload measurement, weekly or release source sizing.
Source sizing is a stress scenario, not an allocation forecast or capacity guarantee.
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import nflverse_warehouse as w
import nflverse_player_timelines as nt
import retrosheet_history_preview as r
import retrosheet_warehouse as m
import retrosheet_inning_preview as it
import warehouse_capacity as c
import openfootball_warehouse as soccer
import cricsheet_warehouse as cricket

VERSION="multisport-capacity-v232-sport-summary-v1"
SCAN_LIMIT=12000
GAME_LIMIT=5000
LANES={
    "nfl_full":("nflverse_player_games","stats",{"nflverse_games"},
        "SELECT game_date,player_count AS declared_rows FROM nflverse_games WHERE verification='VERIFIED'"),
    "nfl_clock":("nflverse_player_timeline","metrics",{"nflverse_timeline_games","nflverse_games"},
        """SELECT t.game_date,t.row_count AS declared_rows FROM nflverse_timeline_games t
        JOIN nflverse_games g ON t.game_id=g.game_id AND t.weekly_snapshot_hash=g.snapshot_hash AND t.game_date=g.game_date
        WHERE t.verification='VERIFIED' AND g.verification='VERIFIED'"""),
    "mlb_full":("retrosheet_player_revisions","stats",{"retrosheet_active_games","retrosheet_game_revisions"},
        """SELECT g.game_date,g.player_count AS declared_rows FROM retrosheet_active_games a
        JOIN retrosheet_game_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date
        WHERE g.verification='VERIFIED'"""),
    "mlb_innings":("retrosheet_inning_player_revisions","metrics",{"retrosheet_active_games","retrosheet_game_revisions","retrosheet_active_innings","retrosheet_inning_revisions"},
        """SELECT i.game_date,i.row_count AS declared_rows FROM retrosheet_active_innings v
        JOIN retrosheet_active_games a ON v.game_id=a.game_id AND v.parent_snapshot_hash=a.snapshot_hash
        JOIN retrosheet_game_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date
        JOIN retrosheet_inning_revisions i ON v.game_id=i.game_id AND v.parent_snapshot_hash=i.parent_snapshot_hash AND v.timeline_hash=i.timeline_hash AND i.game_date=a.game_date
        WHERE i.verification='VERIFIED' AND g.verification='VERIFIED' AND i.version='retrosheet-innings-v1'"""),
    "soccer_matches":("openfootball_match_revisions","match_json",{"openfootball_active_matches","openfootball_match_revisions"},
        """SELECT g.game_date,0 AS declared_rows FROM openfootball_active_matches a
        JOIN openfootball_match_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date
        WHERE g.verification='VERIFIED'"""),
    "cricket_matches":("cricsheet_match_revisions","game_json",{"cricsheet_active_matches","cricsheet_match_revisions"},
        """SELECT g.game_date,0 AS declared_rows FROM cricsheet_active_matches a
        JOIN cricsheet_match_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date
        WHERE g.verification='VERIFIED'"""),
    "cricket_players":("cricsheet_player_revisions","roles",{"cricsheet_active_matches","cricsheet_match_revisions"},
        """SELECT g.game_date,g.player_count AS declared_rows FROM cricsheet_active_matches a
        JOIN cricsheet_match_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date
        WHERE g.verification='VERIFIED'"""),
}
MATCH_LANES={"soccer_matches","cricket_matches"}
FACTORS=(1,2,3)
WINDOWS=(365,730)

def nonnegative(v):return type(v) is int and v>=0
def bytes_of(v):return len(w.stable(v).encode("utf-8"))
def status(pilot,account):
    if not nonnegative(pilot) or not nonnegative(account) or pilot>account:raise ValueError("INVALID_INVENTORY")
    return "STOP" if pilot>=400_000_000 or account>=4_000_000_000 else "WARN" if pilot>=350_000_000 or account>=3_500_000_000 else "OK"

def measure(db,tables):
    out={}
    for key,(table,column,parents,coverage_sql) in LANES.items():
        lane={"table":table,"payload_column":column,"row_unit":"MATCH_HEADER" if key in MATCH_LANES else "PLAYER_GAME_OR_TIMELINE","physical_status":"MISSING_TABLE","physical_rows":None,
              "physical_rows_at_least":None,"json_payload_bytes":None,"json_payload_bytes_at_least":None,
              "active_coverage_status":"MISSING_TABLES","active_verified_games":None,"active_declared_player_rows":None}
        if table in tables:
            # Includes superseded, pending and out-of-window payloads.
            # A limited scan is a measured lower bound, never a full count.
            row=c.read(db,f"SELECT count(*) AS n,coalesce(sum(length(CAST({column} AS BLOB))),0) AS bytes FROM (SELECT {column} FROM {table} LIMIT {SCAN_LIMIT+1})")[0]
            n,b=row["n"],row["bytes"]
            if not nonnegative(n) or not nonnegative(b) or n>SCAN_LIMIT+1:raise ValueError("INVALID_PAYLOAD_MEASUREMENT")
            complete=n<=SCAN_LIMIT
            lane.update(physical_status="MEASURED" if complete else "BOUNDED_LOWER_BOUND",
                        physical_rows=n if complete else None,physical_rows_at_least=n,
                        json_payload_bytes=b if complete else None,json_payload_bytes_at_least=b)
        if parents|{table}<=tables:
            row=c.read(db,"SELECT count(*) AS n,coalesce(sum(declared_rows),0) AS rows,min(game_date) AS oldest,max(game_date) AS newest FROM ("+coverage_sql+f" LIMIT {GAME_LIMIT+1})")[0]
            if not nonnegative(row["n"]) or not nonnegative(row["rows"]) or row["n"]>GAME_LIMIT+1:raise ValueError("INVALID_ACTIVE_COVERAGE")
            complete=row["n"]<=GAME_LIMIT
            lane.update(active_coverage_status="VERIFIED_PARENT_METADATA" if complete else "BOUNDED_PARENT_LOWER_BOUND",
                        active_verified_games=row["n"] if complete else None,
                        active_declared_player_rows=row["rows"] if complete else None,
                        active_verified_games_at_least=row["n"],active_declared_player_rows_at_least=row["rows"],
                        oldest_active_game=row["oldest"] if complete else None,newest_active_game=row["newest"] if complete else None)
        out[key]=lane
    return out

SPORT_LANES = {
    "nfl": ("nfl_full", "nfl_clock"),
    "mlb": ("mlb_full", "mlb_innings"),
    "soccer": ("soccer_matches",),
    "cricket": ("cricket_matches", "cricket_players"),
    "nba": (),
    "cbb": (),
    "cfb": (),
    "tennis": (),
    "nhl": (),
}

def sport_summary(lanes, targets=None):
    """Aggregate disjoint physical payloads without treating missing data as zero."""
    if set(lanes) != set(LANES):
        raise ValueError("SUMMARY_LANES_MISSING")
    if targets is not None and (set(targets) != set(WINDOWS) or
                                any(set(targets[d]) != set(LANES) for d in WINDOWS)):
        raise ValueError("SUMMARY_TARGETS_MISSING")
    out = {}
    for sport, keys in SPORT_LANES.items():
        complete = bool(keys) and all(lanes[k]["physical_status"] == "MEASURED" for k in keys)
        observed = [lanes[k]["json_payload_bytes_at_least"] for k in keys
                    if lanes[k]["json_payload_bytes_at_least"] is not None]
        known = sum(observed) if observed else None
        entry = {
            "lanes": list(keys),
            "measurement_status": ("MEASURED" if complete else "PARTIAL_OR_MISSING"
                                   if keys else "NOT_IN_AUDIT_SCOPE"),
            "json_payload_bytes": known if complete else None,
            "json_payload_bytes_at_least": known,
            "source_windows": None,
            "allocated_bytes_known": False,
        }
        if targets is not None and keys:
            entry["source_windows"] = {
                days: {
                    "source_json_payload_bytes": sum(targets[days][k]["source_json_payload_bytes"] for k in keys),
                    "source_player_rows": sum(targets[days][k]["source_player_rows"] for k in keys),
                    "source_games_by_lane": {k: targets[days][k]["source_games"] for k in keys},
                }
                for days in WINDOWS
            }
        out[sport] = entry
    return out

# Mirrors the daily scoreboard collector catalog, not a source approval list.
SCOREBOARD_LEAGUES = (
    "nba", "nfl", "ncaab", "ncaaf", "wnba", "mlb", "nhl", "soccer-epl",
    "soccer-laliga", "soccer-bundesliga", "soccer-serie-a", "soccer-ligue-1",
    "soccer-mls", "soccer-nwsl", "soccer-ucl", "soccer-uel",
)
SCOREBOARD_SCAN_LIMIT = 2000

def scoreboard_coverage(db, tables, today):
    """Bounded parent metadata only; not independently verified child rows."""
    out = {}
    start = (today-dt.timedelta(days=729)).isoformat()
    recent = (today-dt.timedelta(days=364)).isoformat()
    for league in SCOREBOARD_LEAGUES:
        entry = {"status":"MISSING_TABLE", "windows":None}
        if "warehouse_game_evidence" not in tables:
            out[league] = entry
            continue
        # Leave room for existing audit work; the shared adapter also enforces
        # its own actual reported read budget.
        if db.reads > 150000:
            out[league] = {"status":"READ_BUDGET_RESERVED", "windows":None}
            continue
        sql = """SELECT count(*) AS n,
            coalesce(sum(CASE WHEN completed=1 THEN 1 ELSE 0 END),0) AS finals,
            coalesce(sum(CASE WHEN completed=1 AND stats_state='COMPLETE' AND player_count>0 THEN 1 ELSE 0 END),0) AS complete_games,
            coalesce(sum(CASE WHEN completed=1 AND stats_state='COMPLETE' AND player_count>0 THEN player_count ELSE 0 END),0) AS declared_rows,
            coalesce(sum(CASE WHEN game_date>=? THEN 1 ELSE 0 END),0) AS recent_n,
            coalesce(sum(CASE WHEN game_date>=? AND completed=1 THEN 1 ELSE 0 END),0) AS recent_finals,
            coalesce(sum(CASE WHEN game_date>=? AND completed=1 AND stats_state='COMPLETE' AND player_count>0 THEN 1 ELSE 0 END),0) AS recent_complete,
            coalesce(sum(CASE WHEN game_date>=? AND completed=1 AND stats_state='COMPLETE' AND player_count>0 THEN player_count ELSE 0 END),0) AS recent_rows
            FROM (SELECT game_date,completed,stats_state,player_count FROM warehouse_game_evidence
                  WHERE league=? AND game_date>=? AND game_date<=? LIMIT ?)"""
        row = c.read(db,sql,[recent]*4+[league,start,today.isoformat(),SCOREBOARD_SCAN_LIMIT+1])[0]
        if not all(nonnegative(v) for v in row.values()) or not 0<=row["complete_games"]<=row["finals"]<=row["n"]<=SCOREBOARD_SCAN_LIMIT+1 or not 0<=row["recent_complete"]<=row["recent_finals"]<=row["recent_n"]<=row["n"]:
            raise ValueError("INVALID_SCOREBOARD_COVERAGE")
        if row["n"]>SCOREBOARD_SCAN_LIMIT:
            out[league] = {"status":"BOUNDED_LOWER_BOUND","windows":None,"game_records_at_least":row["n"]}
            continue
        def window(n, finals, complete, declared):
            return {"stored_games":n,"completed_games":finals,
                    "player_stats_complete_games":complete,"declared_player_rows":declared,
                    "completed_games_without_complete_player_stats":finals-complete}
        out[league] = {"status":"MEASURED_PARENT_METADATA","windows":{
            365:window(row["recent_n"],row["recent_finals"],row["recent_complete"],row["recent_rows"]),
            730:window(row["n"],row["finals"],row["complete_games"],row["declared_rows"])}}
    out["tennis"] = {"status":"NOT_IN_SCOREBOARD_CATALOG","windows":None}
    return {"basis":"STORED_SCOREBOARD_PARENT_METADATA_NOT_SOURCE_COMPLETENESS",
            "child_rows_reverified":False,"leagues":out}

def empty_targets():
    return {days:{lane:{"source_games":0,"source_player_rows":0,"source_json_payload_bytes":0} for lane in LANES} for days in WINDOWS}

def add_game(targets,lane,day,rows,field,today):
    date=w.date_value(day)
    if date is None or date>=today:raise ValueError("SOURCE_DATE_INVALID")
    if not rows:return
    n=0 if lane in MATCH_LANES else len(rows);size=sum(bytes_of(p[field]) for p in rows)
    if lane in MATCH_LANES and len(rows)!=1:raise ValueError("MATCH_PAYLOAD_COUNT")
    for days in WINDOWS:
        if date>=today-dt.timedelta(days=days-1):
            result=targets[days][lane]
            result["source_games"]+=1
            result["source_player_rows"]+=n
            result["source_json_payload_bytes"]+=size

def source_targets(today):
    """Measure exact normalized JSON payload bytes in the available sources.
    Excludes keys, row headers, indexes, and historical revisions.
    """
    targets=empty_targets();assets=[];quality={}
    cutoff=today-dt.timedelta(days=729);end=today-dt.timedelta(days=1)
    raw,sha=w.download(w.SCHEDULE_URL)
    assets.append({"url":w.SCHEDULE_URL,"sha256":sha,"bytes":len(raw)})
    games=w.schedule_index(w.csv_rows(raw,{"game_id","gameday","season","week","home_team","away_team","home_score","away_score"}),cutoff,end)
    nfl_quality=[]
    for season in sorted({g["season"] for g in games.values()}):
        subset={gid:g for gid,g in games.items() if g["season"]==season}
        url=w.asset_url(season);raw,sha=w.download(url);assets.append({"url":url,"sha256":sha,"bytes":len(raw)})
        players,pq=w.normalize_players(w.csv_rows(raw,{"game_id","player_id","season","week","team","opponent_team","player_display_name"}),subset)
        for gid,ps in players.items():add_game(targets,"nfl_full",subset[gid]["game_date"],ps,"stats",today)
        url=nt.pbp_url(season);raw,sha=w.download(url);assets.append({"url":url,"sha256":sha,"bytes":len(raw)})
        histories,tq=nt.reconcile(nt.pbp_rows(raw),subset,players)
        for gid,item in histories.items():add_game(targets,"nfl_clock",subset[gid]["game_date"],item["rows"],"metrics",today)
        nfl_quality.append({"season":season,"weekly_quality":pq,"timeline_quality":tq})
    quality["nfl"]=nfl_quality
    if not targets[730]["nfl_full"]["source_games"] or not targets[730]["nfl_clock"]["source_games"]:
        raise ValueError("NFL_SOURCE_SCOPE_EMPTY")
    raw=r.download();assets.append({"url":r.URL,"sha256":hashlib.sha256(raw).hexdigest(),"bytes":len(raw)})
    full,mq=r.reconcile(r.archive_members(raw),cutoff,end)
    parents=[m.normalize(g,ps) for g,ps in full]
    for g,ps,_ in parents:add_game(targets,"mlb_full",g["game_date"],ps,"stats",today)
    innings,iq=it.reconcile(parents,it.plays(raw))
    for item in innings:add_game(targets,"mlb_innings",item["game_date"],item["players"],"metrics",today)
    quality["mlb"]={"source_season":r.SEASON,"full_game_quality":mq,"inning_quality":iq,
                    "current_season_feed":False,"available_source_only":True}
    if parents and not innings:raise ValueError("MLB_INNING_SOURCE_SCOPE_EMPTY")
    extend_sources(today,targets,assets,quality)
    return targets,assets,quality

def extend_sources(today,targets,assets,quality):
    """Match headers and player-role JSON are disjoint measured payloads."""
    cutoff=today-dt.timedelta(days=729)
    seen=set();soccer_quality=[]
    for year in soccer.seasons(cutoff,today):
        for league in soccer.LEAGUES:
            raw,sha,size=soccer.download(year,league)
            matches,q=soccer.normalize(raw,year,league,cutoff,today)
            url=soccer.source_url(year,league)
            assets.append({"url":url,"sha256":sha,"bytes":size})
            soccer_quality.append(q)
            for match,_ in matches:
                gid=match["game_id"]
                if gid in seen:raise ValueError("DUPLICATE_SOCCER_MATCH")
                seen.add(gid)
                add_game(targets,"soccer_matches",match["game_date"],[{"match_json":match}],"match_json",today)
    if not seen:raise ValueError("SOCCER_SOURCE_SCOPE_EMPTY")
    quality["soccer"]={"classification":"HISTORICAL_TEAM_RESULTS_ONLY","assets":soccer_quality}
    items,reports=cricket.load_sources(cutoff,today)
    for league,r in reports.items():
        assets.append({"url":r["url"],"sha256":r["archive_sha256"],"bytes":r["archive_bytes"]})
    for game,players,_,_ in items:
        add_game(targets,"cricket_matches",game["date"],[{"game_json":game}],"game_json",today)
        add_game(targets,"cricket_players",game["date"],players,"roles",today)
    if not items:raise ValueError("CRICKET_SOURCE_SCOPE_EMPTY")
    quality["cricket"]={"classification":"HISTORICAL_OBSERVED_ROLES_ONLY","assets":reports}

def scenarios(pilot,account,targets):
    status(pilot,account);out=[]
    for days in WINDOWS:
        lanes=targets[days]
        if set(lanes)!=set(LANES):raise ValueError("SOURCE_LANES_MISSING")
        for lane in lanes.values():
            if set(lane)!={"source_games","source_player_rows","source_json_payload_bytes"} or not all(nonnegative(v) for v in lane.values()):
                raise ValueError("INVALID_SOURCE_TARGET")
        payload=sum(x["source_json_payload_bytes"] for x in lanes.values())
        for factor in FACTORS:
            additional=payload*factor
            projected=pilot+additional
            total=account+additional
            out.append({"days":days,"hypothetical_payload_multiplier":factor,
                        "source_json_payload_bytes":payload,"additional_bytes_scenario":additional,
                        "pilot_bytes_scenario":projected,"account_bytes_scenario":total,
                        "planning_status":status(projected,total)})
    return out

def main():
    report={"version":VERSION,"checked_at":w.utcnow(),"result":"STOPPED","deletion_authorized":False,
            "archive_destination_verified":False,"forecast_authorized":False}
    try:
        mode=os.environ.get("WAREHOUSE_CAPACITY_MODE","measure")
        retention=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
        if mode not in ("measure","source") or retention not in WINDOWS:raise ValueError("INVALID_CONFIG")
        report.update(mode=mode,retention_days=retention)
        db=w.D1();inv=db.capacity(enforce_guardrail=False)
        report.update(inv,planning_limits=c.PLANNING_LIMITS,status=status(inv["pilot_bytes"],inv["account_bytes"]))
        report["pilot_guardrail_headroom"]=max(0,400_000_000-inv["pilot_bytes"])
        if report["status"]=="STOP":
            report["result"]="CAPACITY_STOP";return
        tables={x["name"] for x in c.read(db,"SELECT name FROM sqlite_master WHERE type='table'")}
        lanes=measure(db,tables)
        known_bytes=sum(x["json_payload_bytes_at_least"] or 0 for x in lanes.values())
        report.update(lanes=lanes,sports=sport_summary(lanes),observed_json_payload_bytes_at_least=known_bytes,
                      all_payload_scans_complete=all(x["physical_status"]=="MEASURED" for x in lanes.values()),
                      inventory_payload_comparison="ALLOCATED_FILE_SIZE_IS_API_REPORTED_AND_CAN_LAG; PAYLOAD_MEASUREMENT_IS_NOT_FILE_ALLOCATION")
        report["archive_test"]=c.sample_archive(db,tables)
        report["scoreboard_coverage"]=scoreboard_coverage(db,tables,w.today_et())
        if mode=="source":
            targets,assets,quality=source_targets(w.today_et())
            report.update(source_targets=targets,source_assets=assets,source_quality=quality,
                          sports=sport_summary(lanes,targets),
                          scenarios=scenarios(inv["pilot_bytes"],inv["account_bytes"],targets),
                          scenario_basis="CURRENT_ALLOCATED_BYTES_PLUS_ALL_AVAILABLE_SOURCE_JSON_TIMES_ASSUMED_MULTIPLIER; NO_CREDIT_FOR_EXISTING_ROWS",
                          scenario_is_upper_bound=False,scenario_includes_unknown_future_sources=False,
                          scenario_excluded_payloads=["other match headers","indexes and row overhead","calibration receipts","prospective ledgers","future source additions","superseded revisions"])
        report.update(reads=db.reads,writes=db.writes,result="AUDITED")
        if db.writes:raise ValueError("READ_ONLY_VIOLATION")
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        Path("warehouse-capacity.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
