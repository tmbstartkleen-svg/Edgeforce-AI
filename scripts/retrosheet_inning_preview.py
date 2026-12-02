"""V217: Retrosheet inning-level history, verified source preview only."""
import csv
import datetime as dt
import hashlib
import io
import json
import zipfile
from collections import Counter,defaultdict
from pathlib import Path
import nflverse_warehouse as w
import retrosheet_history_preview as r
import retrosheet_warehouse as m

VERSION="retrosheet-innings-v1"
# Innings 1-9 individually, combined extra innings. Values are increments,
# not exposure or individual playing time. Unsupported fields stay absent.
BAT={"b_pa":"pa","b_ab":"ab","b_d":"double","b_t":"triple","b_hr":"hr","b_w":"walk","b_k":"k","b_rbi":"rbi"}
PITCH={"p_bfp":"pa","p_hr":"hr","p_w":"walk","p_k":"k","p_hbp":"hbp"}
METRICS=set(BAT)|set(PITCH)|{"b_h","b_total_bases","p_h"}
FLAGS={"pa","ab","single","double","triple","hr","walk","k","hbp","sh","sf","xi","roe","fc","othout","noout"}
OUTCOMES=FLAGS-{"pa","ab"}
REQUIRED={"gid","pn","inning","vis_home","batteam","pitteam","batter","pitcher","date","gametype","pbp","runs","rbi",*FLAGS}
MAX_ROWS=500000

def plays(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        members=[i for i in z.infolist() if Path(i.filename).name.lower() in {"plays.csv",f"{r.SEASON}plays.csv"} and not i.is_dir()]
        if len(members)!=1 or members[0].file_size>120_000_000:
            raise ValueError("PLAY_MEMBER_UNVERIFIED")
        with z.open(members[0]) as f,io.TextIOWrapper(f,encoding="utf-8-sig",newline="") as stream:
            reader=csv.DictReader(stream)
            if not reader.fieldnames or len(reader.fieldnames)!=len(set(reader.fieldnames)) or not REQUIRED<=set(reader.fieldnames):
                raise ValueError("PLAY_SCHEMA_UNVERIFIED")
            for i,row in enumerate(reader):
                if i>=MAX_ROWS or None in row:raise ValueError("PLAY_ROW_LIMIT_OR_SHAPE")
                yield {k:row[k] for k in REQUIRED}

def reconcile(items,source):
    parents={g["game_id"].removeprefix("retrosheet:"):(g,ps,h) for g,ps,h in items}
    roster={gid:{p["player_id"]:p for p in ps} for gid,(_,ps,_) in parents.items()}
    seen=defaultdict(set);bad=defaultdict(set);scores=defaultdict(Counter)
    by_player=defaultdict(lambda:defaultdict(lambda:[0]*10))
    appearances=defaultdict(set);played=Counter();quality=Counter()
    for row in source:
        gid=row["gid"]
        if gid not in parents:continue
        g,_,_=parents[gid];quality["eligible_play_rows"]+=1
        seq=r.integer(row["pn"]);inning=r.integer(row["inning"])
        side=r.integer(row["vis_home"]);day=r.date_value(row["date"])
        if seq is None or inning is None or not 1<=inning<=28 or side not in (0,1) or day is None or day.isoformat()!=g["game_date"] or row["gametype"]!=g["game_type"] or row["pbp"]!="full":
            bad[gid].add("PLAY_SCOPE_INVALID");continue
        if seq in seen[gid]:
            bad[gid].add("DUPLICATE_PLAY_NUMBER");continue
        seen[gid].add(seq)
        bat,pit=(g["away_team"],g["home_team"]) if side==0 else (g["home_team"],g["away_team"])
        if row["batteam"]!=bat or row["pitteam"]!=pit:
            bad[gid].add("PLAY_TEAM_INVALID");continue
        flags={k:r.integer(row[k]) for k in FLAGS}
        runs=r.integer(row["runs"]);rbi=r.integer(row["rbi"])
        if any(v not in (0,1) for v in flags.values()) or runs is None or not 0<=runs<=4 or rbi is None or not 0<=rbi<=runs or flags["pa"]!=sum(flags[k] for k in OUTCOMES) or flags["ab"]>flags["pa"]:
            bad[gid].add("PLAY_STAT_INVALID");continue
        batter="retrosheet:"+row["batter"];pitcher="retrosheet:"+row["pitcher"]
        b=roster[gid].get(batter);p=roster[gid].get(pitcher)
        if not b or not p or b["team"]!=bat or p["team"]!=pit:
            bad[gid].add("PLAY_PLAYER_INVALID");continue
        scores[gid][bat]+=runs
        idx=min(inning,10)-1
        hits=flags["single"]+flags["double"]+flags["triple"]+flags["hr"]
        bvals={k:flags[v] if v!="rbi" else rbi for k,v in BAT.items()}
        bvals.update(b_h=hits,b_total_bases=flags["single"]+2*flags["double"]+3*flags["triple"]+4*flags["hr"])
        pvals={k:flags[v] for k,v in PITCH.items()};pvals["p_h"]=hits
        for pid,vals,role in ((batter,bvals,"bat"),(pitcher,pvals,"pitch")):
            # A genuine observed PA or pitching play supplies role evidence;
            # not an assumption that the athlete played every inning.
            if flags["pa"] or role=="pitch":
                appearances[(gid,pid)].add(role)
            for metric,value in vals.items():
                by_player[(gid,pid)][metric][idx]+=value
        played[gid]+=1
    output=[];reasons=Counter();mismatch_by_metric=Counter();accepted_by_metric=Counter();expected_by_metric=Counter()
    for gid,(g,ps,parent) in sorted(parents.items()):
        nums=seen[gid]
        if not nums or not played[gid]:bad[gid].add("NO_PLAY_EVIDENCE")
        elif min(nums) not in (0,1) or len(nums)!=max(nums)-min(nums)+1:bad[gid].add("PLAY_SEQUENCE_GAP")
        if scores[gid][g["home_team"]]!=g["home_runs"] or scores[gid][g["away_team"]]!=g["away_runs"]:
            bad[gid].add("FINAL_SCORE_MISMATCH")
        if bad[gid]:
            reasons.update(bad[gid]);continue
        rows=[]
        for player in ps:
            pid=player["player_id"];role=appearances[(gid,pid)];stats=player["stats"];metrics={}
            for metric in sorted(METRICS&set(stats)):
                expected_by_metric[metric]+=1
                if ("bat" if metric.startswith("b_") else "pitch") not in role:
                    quality["metrics_without_observed_role"]+=1;continue
                bins=by_player[(gid,pid)][metric]
                if sum(bins)!=stats[metric]:
                    mismatch_by_metric[metric]+=1;continue
                metrics[metric]={"bins":bins,"total":stats[metric]}
                accepted_by_metric[metric]+=1
            if metrics:
                record={"game_id":g["game_id"],"game_date":g["game_date"],"player_id":pid,"metrics":metrics}
                record["row_hash"]=w.digest(record);rows.append(record)
        if not rows:
            reasons["NO_RECONCILED_METRIC_ROWS"]+=1;continue
        rows.sort(key=lambda row:row["player_id"])
        timeline_hash=w.digest({"version":VERSION,"parent":parent,"rows":[row["row_hash"] for row in rows]})
        output.append({"game_id":g["game_id"],"game_date":g["game_date"],"parent_snapshot_hash":parent,"timeline_hash":timeline_hash,"players":rows})
    return output,{"parent_games":len(parents),"timeline_games":len(output),"quarantined_games":len(parents)-len(output),"rejection_reasons":dict(reasons),
                   "metric_mismatches":dict(mismatch_by_metric),"matched_metrics":dict(accepted_by_metric),
                   "metrics_in_structurally_valid_games":dict(expected_by_metric),**quality}

def main():
    today=w.today_et()
    report={"version":VERSION,"mode":"SOURCE_PREVIEW_ONLY","source":r.URL,"attribution":r.NOTICE,"source_season":r.SEASON,"model_authorized":False,"persisted_rows":0,
            "time_basis":"INNING_OF_RECORDED_PLAY_NOT_PARTICIPATION_DURATION"}
    try:
        raw=r.download();report.update(source_bytes=len(raw),source_sha=hashlib.sha256(raw).hexdigest())
        parent,quality=r.reconcile(r.archive_members(raw),today-dt.timedelta(days=729),today-dt.timedelta(days=1))
        items=[m.normalize(g,ps) for g,ps in parent]
        output,q=reconcile(items,plays(raw))
        report.update(parent_quality=quality,quality=q,player_timeline_rows=sum(len(g["players"]) for g in output),
                      reconciled_metric_values=sum(q["matched_metrics"].values()),
                      normalized_bytes=sum(len(w.stable(g).encode()) for g in output))
        if not output:raise ValueError("NO_VERIFIED_INNING_TIMELINES")
        report["result"]="SOURCE_PREVIEW_VERIFIED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        Path("retrosheet-inning-preview.json").write_text(json.dumps(report,indent=2)+"\n")
        print(json.dumps(report))
if __name__=="__main__":main()
