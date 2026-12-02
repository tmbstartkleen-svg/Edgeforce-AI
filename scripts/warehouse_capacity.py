"""V211 read-only capacity audit and explicit scenario estimates."""
import json
import math
from pathlib import Path
import nflverse_warehouse as w

def projection(size, rows, target):
    if any(type(x) is not int or x<0 for x in (size,rows,target)) or target<rows:
        raise ValueError("INVALID_CAPACITY_INPUT")
    if not rows:return None
    # Whole-file size divided by records is a blended proxy, not marginal cost.
    return math.ceil(size*target/rows)

def assess(size,account,rows):
    if any(type(x) is not int or x<0 for x in (size,account,rows)) or size>account:
        raise ValueError("INVALID_INVENTORY")
    fraction=max(size/500_000_000,account/5_000_000_000)
    return {"pilot_bytes":size,"account_bytes":account,"utilization":fraction,
            "status":"STOP" if fraction>=.8 else "WARN" if fraction>=.7 else "OK",
            "pilot_guardrail_headroom":max(0,400_000_000-size),
            "blended_bytes_per_weekly_record":size/rows if rows else None,
            "scenarios":[{"weekly_records":n,"blended_file_bytes":projection(size,rows,n)} for n in (35000,70000,100000,250000) if n>=rows],
            "projection_basis":"WHOLE_FILE_BLENDED_RATIO_NOT_MARGINAL_COST",
            "deletion_authorized":False,"archive_verified":False}

def main():
    db=w.D1()
    inventory=db.capacity()
    tables={r["name"] for r in db.sql([("SELECT name FROM sqlite_master WHERE type='table'",[])])[0]["results"]}
    counts={}
    for table,column in (("nflverse_player_games","stats"),("nflverse_player_timeline","metrics")):
        if table not in tables:
            counts[table]={"status":"MISSING","rows":0,"payload_bytes":0}
            continue
        # Limit scan size. A truncated count is never used for extrapolation.
        sql=f"SELECT count(*) AS n,coalesce(sum(length(CAST({column} AS BLOB))),0) AS bytes FROM (SELECT {column} FROM {table} LIMIT 50001)"
        r=db.sql([(sql,[])])[0]["results"][0]
        if r["n"]>50000:raise ValueError("AUDIT_SCAN_LIMIT")
        counts[table]={"status":"MEASURED","rows":r["n"],"payload_bytes":r["bytes"]}
    report=assess(inventory["pilot_bytes"],inventory["account_bytes"],counts["nflverse_player_games"]["rows"])
    report.update(checked_at=w.utcnow(),tables=counts,reads=db.reads,writes=db.writes,retention_days=730)
    if db.writes:raise ValueError("READ_ONLY_VIOLATION")
    Path("warehouse-capacity.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report))
if __name__=="__main__":main()
