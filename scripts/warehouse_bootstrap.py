"""V205: one-time pilot activation and measured capacity receipt.
Uses already validated V202-V204 collectors, no independent write credentials.
"""
import json
import os
import subprocess
import sys
from pathlib import Path
import nflverse_warehouse as w

def counts(db):
    tables={r["name"] for r in db.sql([("SELECT name FROM sqlite_master WHERE type='table'",[])])[0]["results"]}
    queries={
        "nfl_games":("nflverse_games","SELECT count(*) AS n FROM nflverse_games WHERE verification='VERIFIED'"),
        "nfl_player_rows":("nflverse_games nflverse_player_games","SELECT count(*) AS n FROM nflverse_player_games p JOIN nflverse_games g ON p.game_id=g.game_id WHERE g.verification='VERIFIED'"),
        "nfl_timeline_games":("nflverse_games nflverse_timeline_games","SELECT count(*) AS n FROM nflverse_timeline_games t JOIN nflverse_games g ON t.game_id=g.game_id AND t.weekly_snapshot_hash=g.snapshot_hash WHERE t.verification='VERIFIED' AND g.verification='VERIFIED'"),
        "nfl_timeline_rows":("nflverse_games nflverse_timeline_games nflverse_player_timeline","SELECT count(*) AS n FROM nflverse_player_timeline p JOIN nflverse_timeline_games t ON p.game_id=t.game_id JOIN nflverse_games g ON t.game_id=g.game_id AND t.weekly_snapshot_hash=g.snapshot_hash WHERE t.verification='VERIFIED' AND g.verification='VERIFIED'"),
        "nba_games":("warehouse_game_evidence","SELECT count(*) AS n FROM warehouse_game_evidence WHERE league='nba'"),
    }
    result={}
    for k,(required,sql) in queries.items():
        if not set(required.split())<=tables:
            result[k]=0
            continue
        n=db.sql([(sql,[])])[0]["results"][0]["n"]
        if type(n) is not int or n<0:
            raise ValueError("UNVERIFIED_COUNT:"+k)
        result[k]=n
    return result

def run(script,env):
    subprocess.run([sys.executable,script] if script.endswith(".py") else ["node",script],check=True,timeout=600,env={**os.environ,**env})

def main():
    if os.environ.get("GITHUB_REF")!="refs/heads/main" or os.environ.get("WAREHOUSE_BOOTSTRAP")!="true":
        raise ValueError("MAIN_ONLY_ACTIVATION")
    db=w.D1()
    receipt={"database":w.PILOT_DB,"started_at":w.utcnow(),"model_authorized":False,"before_capacity":db.capacity(),"before":counts(db),"runs":[]}
    try:
        if not receipt["before"]["nfl_games"]:
            run("scripts/nflverse_warehouse.py",{"NFLVERSE_MODE":"collect"})
            receipt["runs"].append("nflverse_warehouse")
        midway=counts(db)
        if not midway["nfl_games"] or not midway["nfl_player_rows"]:
            raise ValueError("NFL_WAREHOUSE_NOT_POPULATED")
        if not midway["nfl_timeline_games"]:
            run("scripts/nflverse_player_timelines.py",{"NFL_TIMELINE_MODE":"collect"})
            receipt["runs"].append("nflverse_player_timelines")
        if not midway["nba_games"]:
            run("scripts/daily-sports-warehouse.mjs",{"WAREHOUSE_MODE":"collect","WAREHOUSE_LEAGUE":"nba","WAREHOUSE_FROM":"","WAREHOUSE_TO":""})
            receipt["runs"].append("nba_scoreboard")
        receipt["after"]=counts(db)
        receipt["after_capacity"]=db.capacity()
        a=receipt["after"];b=receipt["before"]
        receipt["delta"]={k:a[k]-b[k] for k in a}
        receipt["storage_delta_bytes"]=receipt["after_capacity"]["pilot_bytes"]-receipt["before_capacity"]["pilot_bytes"]
        if any(a[k]<=0 for k in ("nfl_games","nfl_player_rows","nfl_timeline_games","nfl_timeline_rows","nba_games")):
            raise ValueError("FIRST_RUN_COVERAGE_INCOMPLETE")
        if any(v<0 for v in receipt["delta"].values()):
            raise ValueError("COVERAGE_REGRESSION")
        receipt["result"]="VERIFIED_PILOT_POPULATED"
    except Exception as exc:
        receipt["result"]="STOPPED"
        receipt["error"]=str(exc)[:200]
        raise
    finally:
        receipt["finished_at"]=w.utcnow()
        Path("warehouse-bootstrap-receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
        print(json.dumps(receipt))

if __name__=="__main__":
    main()
