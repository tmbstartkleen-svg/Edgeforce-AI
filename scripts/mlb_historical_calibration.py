"""V222: retrospective MLB full-game and inning-target calibration.

Fixed statistical benchmarks, no market prices or wagering outputs.
All predictions use strictly earlier calendar dates in corrected source data.
"""
import datetime as dt
import hashlib
import json
import math
import os
import statistics
from collections import Counter,defaultdict,deque
from pathlib import Path
import nflverse_warehouse as w
import nfl_historical_calibration as nfl
import retrosheet_history_preview as r
import retrosheet_warehouse as m
import retrosheet_inning_preview as t
import retrosheet_inning_warehouse as iw

VERSION="mlb-walk-forward-v1"
WINDOW=20
MIN_PLAYER_SAMPLES=10
MIN_PLAYER_COVERAGE=.8
MIN_POOL=200
POOL_STRENGTH=10
HOLDOUT=dt.date(2025,7,1)
MIN_EVALUATIONS=200
MIN_GAMES=50
# (source metric, number of regulation innings or None for full game,
#  fixed half-integer statistical benchmark, independent of market prices).
TARGETS={
    "hits_full":("b_h",None,.5),
    "homers_full":("b_hr",None,.5),
    "total_bases_full":("b_total_bases",None,1.5),
    "batter_strikeouts_full":("b_k",None,.5),
    "pitcher_strikeouts_full":("p_k",None,3.5),
    "pitcher_hits_allowed_full":("p_h",None,2.5),
    "pitcher_walks_full":("p_w",None,.5),
    "hits_first3":("b_h",3,.5),
    "total_bases_first6":("b_total_bases",6,.5),
    "pitcher_strikeouts_first3":("p_k",3,1.5),
}
MODELS=("empirical","smoothed","population","population_shrunk","neutral")

def observed(row,metric,innings):
    stats=row["stats"]
    if metric.startswith("b_"):
        exposure=stats.get("b_pa")
    else:exposure=stats.get("p_bfp")
    # The retrospective target cohort is conditioned on observed role.
    # We do not estimate whether a player appears, bats or pitches.
    if type(exposure) is not int or exposure<=0:return False,None
    total=stats.get(metric)
    if type(total) is not int or total<0:return True,None
    if innings is None:return True,total
    item=row["timed"].get(metric)
    if item is None:return True,None
    if not isinstance(item,dict) or set(item)!={"bins","total"} or item["total"]!=total or not isinstance(item["bins"],list) or len(item["bins"])!=10 or any(type(x) is not int or x<0 for x in item["bins"]) or sum(item["bins"])!=total:
        raise ValueError("INVALID_RECONCILED_TIMELINE")
    return True,sum(item["bins"][:innings])

def observations(parents,timelines,cutoff,end):
    parent_index={g["game_id"]:(g,ps,h) for g,ps,h in parents}
    if len(parent_index)!=len(parents):raise ValueError("DUPLICATE_PARENT")
    timed={}
    for item in timelines:
        gid=item["game_id"]
        if gid not in parent_index or gid in timed:raise ValueError("INVALID_TIMELINE_PARENT")
        rows,_=iw.validate(item,parent_index[gid])
        timed[gid]={row["player_id"]:row["metrics"] for row in rows}
    by_day=defaultdict(list);seen=set()
    for gid,(game,ps,h) in parent_index.items():
        day=w.date_value(game["game_date"])
        if not day or not cutoff<=day<end:raise ValueError("INVALID_SOURCE_DATE")
        raw={**game,"game_id":gid.removeprefix("retrosheet:")}
        if m.normalize(raw,ps)[2]!=h:raise ValueError("INVALID_PARENT_HASH")
        for p in ps:
            pid=p["player_id"]
            if (gid,pid) in seen:raise ValueError("DUPLICATE_PLAYER_GAME")
            seen.add((gid,pid))
            by_day[day].append({"game_id":gid,"game_date":day.isoformat(),"player_id":pid,
                               "stats":p["stats"],"timed":timed.get(gid,{}).get(pid,{})})
    return by_day

def probability_case(prior,pool,y,line,game):
    n=len(prior)
    values=[v for _,v in prior if v is not None]
    if len(values)<MIN_PLAYER_SAMPLES or not n or len(values)/n<MIN_PLAYER_COVERAGE:
        return None,"INSUFFICIENT_PLAYER_HISTORY"
    total_pool,pool_above=pool
    if total_pool<MIN_POOL:return None,"INSUFFICIENT_POPULATION_HISTORY"
    if any(day>=game["game_date"] for day,_ in prior):raise ValueError("TEMPORAL_LEAKAGE")
    k=sum(v>line for v in values);n_obs=len(values)
    population=(pool_above+1)/(total_pool+2)
    ordered=sorted(values)
    return {"game_id":game["game_id"],"game_date":game["game_date"],"player_id":game["player_id"],
            "prior_through":prior[-1][0],"prior_n":n_obs,"prior_recorded_role_games":n,
            "population_prior_n":total_pool,"threshold":line,"actual":y,"outcome":int(y>line),
            "empirical":k/n_obs,"smoothed":(k+1)/(n_obs+2),"population":population,
            "population_shrunk":(k+POOL_STRENGTH*population)/(n_obs+POOL_STRENGTH),
            "mean":statistics.fmean(values),"last":values[-1],
            "p10":quantile(ordered,.1),"p90":quantile(ordered,.9)},None

def quantile(ordered,f):
    index=(len(ordered)-1)*f;lo=math.floor(index);hi=math.ceil(index)
    return ordered[lo]+(ordered[hi]-ordered[lo])*(index-lo)

def walk_forward(by_day,holdout=HOLDOUT):
    history={key:defaultdict(lambda:deque(maxlen=WINDOW)) for key in TARGETS}
    pools={key:[0,0] for key in TARGETS}
    cases={key:[] for key in TARGETS};skips={key:Counter() for key in TARGETS}
    cohort={key:Counter() for key in TARGETS};seen=set()
    for day in sorted(by_day):
        rows=sorted(by_day[day],key=lambda row:(row["game_id"],row["player_id"]))
        updates=[]
        for row in rows:
            gid,pid=row["game_id"],row["player_id"]
            if row["game_date"]!=day.isoformat() or (gid,pid) in seen:raise ValueError("INVALID_DAY_OR_DUPLICATE")
            seen.add((gid,pid))
            for key,(metric,innings,line) in TARGETS.items():
                eligible,y=observed(row,metric,innings)
                if day>=holdout:
                    cohort[key]["recorded_rows"]+=1
                    if eligible:cohort[key]["role_eligible_rows"]+=1
                    if eligible and y is not None:cohort[key]["observed_target_rows"]+=1
                    if not eligible:skips[key]["ROLE_NOT_OBSERVED"]+=1
                    elif y is None:skips[key]["TARGET_MISSING"]+=1
                    else:
                        case,reason=probability_case(list(history[key][pid]),pools[key],y,line,row)
                        if case is None:skips[key][reason]+=1
                        else:cases[key].append(case)
                if eligible:updates.append((key,pid,y,line,row["game_date"]))
        # Doubleheaders and games on the same date never inform each other.
        # Stable game-ID order only determines earlier-day history-window ties.
        for key,pid,y,line,date in updates:
            history[key][pid].append((date,y))
            if y is not None:
                pools[key][0]+=1;pools[key][1]+=int(y>line)
    return cases,skips,cohort

def summarize(key,cases,skips,cohort):
    metric,innings,line=TARGETS[key]
    n=len(cases);games=len({x["game_id"] for x in cases})
    coverage=n/cohort["observed_target_rows"] if cohort["observed_target_rows"] else None
    summary={"metric":metric,"regulation_innings_target":innings,"fixed_statistical_threshold":line,
             "evaluated_player_games":n,"distinct_games":games,"distinct_players":len({x["player_id"] for x in cases}),
             "holdout_recorded_rows":cohort["recorded_rows"],"holdout_role_eligible_rows":cohort["role_eligible_rows"],
             "holdout_observed_target_rows":cohort["observed_target_rows"],"evaluation_coverage_of_observed_targets":coverage,
             "first_evaluation":min((x["game_date"] for x in cases),default=None),
             "last_evaluation":max((x["game_date"] for x in cases),default=None),
             "skipped":dict(sorted(skips.items())),
             "status":"RETROSPECTIVE_REVIEW_ONLY" if n>=MIN_EVALUATIONS and games>=MIN_GAMES else "INSUFFICIENT_RESEARCH_SAMPLE"}
    if sum(skips.values())+n!=cohort["recorded_rows"]:raise ValueError("HOLDOUT_ACCOUNTING_MISMATCH")
    models={name:nfl.probability_summary(cases,name) for name in MODELS}
    summary["models"]=models
    if n:
        baseline=models["population"]["brier"]
        summary["brier_skill_vs_population"]={name:1-models[name]["brier"]/baseline if baseline>0 else None for name in MODELS if name!="population"}
        summary["prior_mean_mae"]=statistics.fmean(abs(x["mean"]-x["actual"]) for x in cases)
        summary["last_observation_mae"]=statistics.fmean(abs(x["last"]-x["actual"]) for x in cases)
        summary["prior_mean_bias"]=statistics.fmean(x["mean"]-x["actual"] for x in cases)
        summary["empirical_p10_p90_coverage"]=statistics.fmean(x["p10"]<=x["actual"]<=x["p90"] for x in cases)
        summary["mean_interval_width"]=statistics.fmean(x["p90"]-x["p10"] for x in cases)
    return summary

def main():
    report={"version":VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY","source":r.URL,"attribution":r.NOTICE,"source_season":r.SEASON,
            "started_at":w.utcnow(),"holdout_start":HOLDOUT.isoformat(),"training_window_role_games":WINDOW,
            "minimum_player_samples":MIN_PLAYER_SAMPLES,"minimum_player_metric_coverage":MIN_PLAYER_COVERAGE,
            "minimum_population_samples":MIN_POOL,"population_pseudocount_strength":POOL_STRENGTH,
            "minimum_evaluations":MIN_EVALUATIONS,"minimum_games":MIN_GAMES,"log_loss_clip":1e-6,
            "point_in_time_certified":False,"forecast_authorized":False,"model_authorized":False,"persisted_rows":0,
            "limitations":["Corrected 2025 source snapshots are not point-in-time historical releases.",
                "Evaluation conditions on recorded batting or pitching role and observed target. It does not predict participation.",
                "Inning targets are pregame historical counts accumulated in the first N innings, not conditional live forecasts. Shortened games and actual playing time are not separately modeled.",
                "Pitchers are not stratified by starter/reliever role, opponent, or workload. No injuries or current rosters are available.",
                "Fixed thresholds are statistical benchmarks, not market lines; no prices, returns, or wagering conclusions.",
                "Same-day games cannot inform one another; correlated player/game observations are descriptive, not independent confidence intervals.",
                "Population baselines and personal histories update only after all games on each date. No post-hoc winner selection or model promotion."]}
    try:
        days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
        if days not in (365,730):raise ValueError("INVALID_RETENTION")
        today=w.today_et();cutoff=today-dt.timedelta(days=days-1)
        report.update(retention_days=days,cutoff=cutoff.isoformat(),before=today.isoformat())
        raw=r.download();report.update(source_sha=hashlib.sha256(raw).hexdigest(),source_bytes=len(raw))
        full,fq=r.reconcile(r.archive_members(raw),cutoff,today-dt.timedelta(days=1))
        parents=[m.normalize(g,ps) for g,ps in full]
        timelines,tq=t.reconcile(parents,t.plays(raw))
        report.update(full_game_quality=fq,inning_quality=tq,source_games=len(parents),source_player_game_rows=sum(len(ps) for _,ps,_ in parents),
                      source_timeline_games=len(timelines),source_timeline_rows=sum(len(x["players"]) for x in timelines))
        if not parents:report["result"]="NO_ELIGIBLE_HISTORICAL_GAMES";return
        by_day=observations(parents,timelines,cutoff,today)
        cases,skips,cohort=walk_forward(by_day)
        report["metrics"]={key:summarize(key,cases[key],skips[key],cohort[key]) for key in TARGETS}
        report["evaluation_digest"]=w.digest({key:w.digest(rows) for key,rows in cases.items()})
        report["result"]="RETROSPECTIVE_EVALUATED" if any(cases.values()) else "INSUFFICIENT_RESEARCH_HISTORY"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:180];raise
    finally:
        report["finished_at"]=w.utcnow()
        Path("mlb-historical-calibration.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
