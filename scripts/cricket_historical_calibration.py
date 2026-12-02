"""V233: prior-date-only, role-conditioned historical cricket calibration."""
import datetime as dt
import json
import os
import statistics
from collections import Counter,defaultdict,deque
from pathlib import Path
import cricsheet_warehouse as cw
import cricsheet_t20_preview as c
import nflverse_warehouse as w
import nfl_historical_calibration as n

VERSION="cricket-walk-forward-v1"
HOLDOUT=dt.date(2026,1,1)
WINDOW=20
MIN_PLAYER=5
MIN_COVERAGE=.8
MIN_POOL=100
SHRINK=10
MIN_EVALUATIONS=100
MIN_GAMES=20
TARGETS={
 "runs_full":("batting","batter_runs",None,19.5),
 "fours_full":("batting","boundary_fours",None,1.5),
 "sixes_full":("batting","boundary_sixes",None,.5),
 "wickets_full":("bowling","bowler_wickets",None,.5),
 "runs_powerplay":("batting","batter_runs","overs_1_6",9.5),
 "runs_middle":("batting","batter_runs","overs_7_15",9.5),
 "runs_death":("batting","batter_runs","overs_16_20",9.5),
 "wickets_powerplay":("bowling","bowler_wickets","overs_1_6",.5),
 "wickets_middle":("bowling","bowler_wickets","overs_7_15",.5),
 "wickets_death":("bowling","bowler_wickets","overs_16_20",.5),
}
MODELS=("empirical","smoothed","population","population_shrunk","neutral")
def check(ok,reason):
    if not ok:raise ValueError(reason)
def observed(row,target):
    role,metric,phase,_=target
    stats=row["roles"].get(role)
    if stats is None:return False,None
    block=stats["totals"] if phase is None else stats["phases"].get(phase)
    return True,None if block is None else block[metric]
def observations(items,cutoff,today):
    by_day=defaultdict(list);seen=set()
    for game,players,digest,evidence in items:
        gid=game["game_id"];day=w.date_value(game["date"])
        check(gid not in seen and day is not None and cutoff<=day<today,"SOURCE_SCOPE")
        seen.add(gid);cw.check_evidence(evidence,game)
        reconstructed={**game,"players":[{k:p[k] for k in ("player_id","name","team","roles")} for p in players]}
        check(cw.normalize(reconstructed)==(game,players,digest),"SOURCE_SNAPSHOT_MISMATCH")
        for p in players:by_day[day].append({**p,"league":game["league"]})
    return by_day
def walk_forward(by_day,holdout=HOLDOUT):
    history=defaultdict(lambda:deque(maxlen=WINDOW))
    pools=defaultdict(lambda:[0,0])
    cases=defaultdict(list);skips=defaultdict(Counter);cohort=defaultdict(Counter)
    seen=set()
    for day in sorted(by_day):
        updates=[]
        for row in sorted(by_day[day],key=lambda x:(x["game_id"],x["player_id"])):
            gid,pid,league=row["game_id"],row["player_id"],row["league"]
            check((gid,pid) not in seen and row["game_date"]==day.isoformat() and league in c.SOURCES,"DUPLICATE_OR_INVALID_OBSERVATION")
            seen.add((gid,pid))
            for key,target in TARGETS.items():
                scope=(league,key);individual=(league,key,pid)
                eligible,y=observed(row,target);line=target[3]
                if day>=holdout:
                    counts=cohort[scope];counts["recorded"]+=1
                    counts["role_eligible"]+=int(eligible);counts["observed"]+=int(eligible and y is not None)
                    prior=history[individual]
                    values=[v for _,v in prior if v is not None]
                    total,above=pools[scope]
                    if not eligible:skips[scope]["ROLE_NOT_OBSERVED"]+=1
                    elif y is None:skips[scope]["PHASE_NOT_OBSERVED"]+=1
                    elif len(values)<MIN_PLAYER or len(values)/len(prior)<MIN_COVERAGE:skips[scope]["INSUFFICIENT_PLAYER_HISTORY"]+=1
                    elif total<MIN_POOL:skips[scope]["INSUFFICIENT_POPULATION_HISTORY"]+=1
                    else:
                        check(all(d<day for d,_ in prior),"TEMPORAL_LEAKAGE")
                        k=sum(v>line for v in values);size=len(values);population=(above+1)/(total+2)
                        cases[scope].append({"game_id":gid,"player_id":pid,"game_date":day.isoformat(),"league":league,"actual":y,"outcome":int(y>line),
                            "prior_n":size,"prior_role_games":len(prior),"prior_through":prior[-1][0].isoformat(),"pool_n":total,
                            "empirical":k/size,"smoothed":(k+1)/(size+2),"population":population,
                            "population_shrunk":(k+SHRINK*population)/(size+SHRINK),"mean":statistics.fmean(values)})
                if eligible:updates.append((scope,individual,day,y,line))
        # Same-day games never train each other. Absent phase consumes a
        # role-window slot but never becomes a zero or a population outcome.
        for scope,individual,day,y,line in updates:
            history[individual].append((day,y))
            if y is not None:pools[scope][0]+=1;pools[scope][1]+=int(y>line)
    return cases,skips,cohort
def summarize(rows,skip,cohort):
    count=len(rows);games=len({r["game_id"] for r in rows})
    check(count+sum(skip.values())==cohort["recorded"],"COHORT_ACCOUNTING")
    check(count<=cohort["observed"]<=cohort["role_eligible"]<=cohort["recorded"],"COVERAGE_ACCOUNTING")
    models={key:n.probability_summary(rows,key) for key in MODELS}
    result={"evaluated_player_games":count,"distinct_games":games,"distinct_players":len({r["player_id"] for r in rows}),
            "holdout_recorded_rows":cohort["recorded"],"holdout_role_eligible_rows":cohort["role_eligible"],
            "holdout_observed_target_rows":cohort["observed"],"evaluation_coverage":count/cohort["observed"] if cohort["observed"] else None,
            "skipped":dict(skip),"first_evaluation":min((r["game_date"] for r in rows),default=None),
            "last_evaluation":max((r["game_date"] for r in rows),default=None),
            "status":"RETROSPECTIVE_REVIEW_ONLY" if count>=MIN_EVALUATIONS and games>=MIN_GAMES else "INSUFFICIENT_RESEARCH_SAMPLE","models":models}
    if count:
        base=models["population"]["brier"]
        result["brier_skill_vs_population"]={key:1-models[key]["brier"]/base if base>0 else None for key in MODELS if key!="population"}
        result["prior_mean_mae"]=statistics.fmean(abs(r["mean"]-r["actual"]) for r in rows)
        result["prior_mean_bias"]=statistics.fmean(r["mean"]-r["actual"] for r in rows)
    return result
def all_summaries(cases,skips,cohort):
    result={}
    for key,(role,metric,phase,line) in TARGETS.items():
        rows=[];s=Counter();cov=Counter();by={}
        for league in c.SOURCES:
            scope=(league,key)
            rows.extend(cases[scope]);s.update(skips[scope]);cov.update(cohort[scope])
            by[league]=summarize(cases[scope],skips[scope],cohort[scope])
        result[key]={"role":role,"metric":metric,"phase":phase,"fixed_statistical_threshold":line,
                     "overall":summarize(rows,s,cov),"by_league":by}
    return result
def main():
    report={"version":VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY","result":"STOPPED","source":"https://cricsheet.org/",
            "license":c.LICENSE,"attribution":c.ATTRIBUTION,"holdout_start":HOLDOUT.isoformat(),"window_role_games":WINDOW,
            "min_player_observations":MIN_PLAYER,"min_phase_coverage":MIN_COVERAGE,"min_population_observations":MIN_POOL,
            "population_shrinkage":SHRINK,"point_in_time_certified":False,"forecast_authorized":False,"model_authorized":False,
            "independent_result_verification":False,"persisted_rows":0,"role_conditioned":True,
            "limitations":["Corrected historical source snapshots, not point-in-time or live data.",
                           "Same-competition history only; actual observed role and phase condition the target cohort.",
                           "No player participation, roster, lineup, opponent, venue, or market-price model."]}
    try:
        today=dt.datetime.now(dt.timezone.utc).date();cutoff=today-dt.timedelta(days=729)
        items,sources=cw.load_sources(cutoff,today)
        cases,skips,cohort=walk_forward(observations(items,cutoff,today))
        report.update(cutoff=cutoff.isoformat(),before=today.isoformat(),retention_days=730,
            sources=sources,source_games=len(items),source_player_rows=sum(len(ps) for _,ps,_,_ in items),
            latest_source_game=max(g["date"] for g,_,_,_ in items),
            evaluation_digest=w.digest({str(k):w.digest(v) for k,v in sorted(cases.items())}),
            targets=all_summaries(cases,skips,cohort),result="RETROSPECTIVE_EVALUATED" if any(cases.values()) else "INSUFFICIENT_RESEARCH_HISTORY")
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        report["finished_at"]=w.utcnow()
        Path("cricket-historical-calibration.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
