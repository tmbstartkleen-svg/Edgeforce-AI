"""V226: historical soccer team-result calibration, isolated research only."""
import datetime as dt
import json
import math
import os
import statistics
from collections import Counter,defaultdict,deque
from pathlib import Path
import nflverse_warehouse as w
import openfootball_warehouse as s

VERSION="soccer-walk-forward-v1"
HOLDOUT=dt.date(2025,8,1)
WINDOW=20
MIN_TEAM=8
MIN_COVERAGE=.8
MIN_LEAGUE=100
MIN_STATE=20
PRIOR_GAMES=8
MAX_GOALS=128
LABELS=("home","draw","away")
MODELS=("team_goals","league_goals","league_frequency","neutral")
TARGETS=("full_time","half_time","second_half","halftime_conditional_full_time")
PERIODS=("full_time","half_time","second_half")
def check(ok,reason):
    if not ok:raise ValueError(reason)
def result(score):
    return "home" if score[0]>score[1] else "away" if score[0]<score[1] else "draw"
def state(score):
    return max(-2,min(2,score[0]-score[1]))
def distribution(mu):
    check(type(mu) in (int,float) and math.isfinite(mu) and 0<mu<=30,"GOAL_RATE_INVALID")
    probs=[math.exp(-mu)]
    for k in range(1,MAX_GOALS+1):probs.append(probs[-1]*mu/k)
    total=math.fsum(probs)
    check(abs(total-1)<1e-10,"POISSON_TAIL_TOO_LARGE")
    return [p/total for p in probs]
def goal_probabilities(home_rate,away_rate,offset=0):
    hp=distribution(home_rate);ap=distribution(away_rate)
    cumulative=[0.]
    for a in ap:cumulative.append(cumulative[-1]+a)
    # An offset is an observed halftime goal difference only in the
    # explicitly halftime-conditional research target.
    home=math.fsum(p*cumulative[max(0,min(len(ap),h+offset))] for h,p in enumerate(hp))
    draw=math.fsum(p*ap[h+offset] for h,p in enumerate(hp) if 0<=h+offset<len(ap))
    away=max(0.,1-home-draw)
    total=home+draw+away
    return {"home":home/total,"draw":draw/total,"away":away/total}
def frequency(pool):
    n=sum(pool.values())
    return {k:(pool[k]+1)/(n+3) for k in LABELS}
def observed_history(rows):
    samples=[x for x in rows if x is not None]
    if len(samples)<MIN_TEAM or len(samples)/len(rows)<MIN_COVERAGE:return None
    return samples
def league_rates(pool):
    n=pool["n"]
    return [(pool[k]+.5)/(n+1) for k in ("home_goals","away_goals")]
def team_rates(home,away,rates):
    # Venue-specific observed team goals for/against. Shrink both
    # components toward league means, then average attack and defense.
    h,a=rates
    smooth=lambda xs,idx,prior:(sum(x[idx] for x in xs)+PRIOR_GAMES*prior)/(len(xs)+PRIOR_GAMES)
    return [(smooth(home,0,h)+smooth(away,0,h))/2,(smooth(home,1,a)+smooth(away,1,a))/2]
def validate_items(items):
    by_day=defaultdict(list);seen=set()
    for match,digest in items:
        check(s.validate(match)==digest,"SOURCE_SNAPSHOT_MISMATCH")
        gid=match["game_id"];check(gid not in seen,"DUPLICATE_MATCH")
        seen.add(gid);day=w.date_value(match["game_date"])
        check(day is not None,"MATCH_DATE_INVALID")
        by_day[day].append(match)
    return by_day
def walk_forward(items,holdout=HOLDOUT):
    by_day=validate_items(items)
    history=defaultdict(lambda:deque(maxlen=WINDOW))
    goal_pools=defaultdict(Counter)
    outcome_pools=defaultdict(Counter)
    state_pools=defaultdict(Counter)
    cases={k:[] for k in TARGETS}
    skipped={k:defaultdict(Counter) for k in TARGETS}
    coverage={k:defaultdict(Counter) for k in TARGETS}
    for day in sorted(by_day):
        matches=sorted(by_day[day],key=lambda m:m["game_id"])
        used=set()
        for m in matches:
            league=m["league"]
            # No team can have two accepted fixtures on the same league date.
            for team in (m["home_team"],m["away_team"]):
                key=(league,team)
                check(key not in used,"SAME_DAY_TEAM_CONFLICT")
                used.add(key)
        for m in matches:
            if day<holdout:continue
            league=m["league"];home=m["home_team"];away=m["away_team"]
            for target in TARGETS:
                cov=coverage[target][league];skip=skipped[target][league]
                cov["holdout_matches"]+=1
                conditional=target=="halftime_conditional_full_time"
                period="second_half" if conditional else target
                actual=m["full_time"] if conditional else m[period]
                if actual is None or (conditional and m["half_time"] is None):
                    skip["TARGET_MISSING"]+=1;continue
                cov["observed_targets"]+=1
                pool=goal_pools[(league,period)]
                baseline=state_pools[(league,state(m["half_time"]))] if conditional else outcome_pools[(league,period)]
                if pool["n"]<MIN_LEAGUE or (conditional and sum(baseline.values())<MIN_STATE):
                    skip["INSUFFICIENT_LEAGUE_OR_STATE_HISTORY"]+=1;continue
                hs=observed_history(history[(league,period,home,"home")])
                as_=observed_history(history[(league,period,away,"away")])
                if hs is None or as_ is None:
                    skip["INSUFFICIENT_VENUE_TEAM_HISTORY"]+=1;continue
                rates=league_rates(pool);personal=team_rates(hs,as_,rates)
                offset=m["half_time"][0]-m["half_time"][1] if conditional else 0
                start=m["half_time"] if conditional else [0,0]
                # At halftime, the final goal-count estimate includes the
                # observed halftime score, never any second-half information.
                c={"game_id":m["game_id"],"game_date":m["game_date"],"league":league,"actual":actual,"outcome":result(actual),
                   "team_goals":goal_probabilities(*personal,offset),"league_goals":goal_probabilities(*rates,offset),
                   "league_frequency":frequency(baseline),"neutral":{k:1/3 for k in LABELS},
                   "team_goal_mean":[start[0]+personal[0],start[1]+personal[1]],
                   "league_goal_mean":[start[0]+rates[0],start[1]+rates[1]],
                   "league_prior_matches":pool["n"],"baseline_prior_matches":sum(baseline.values()),
                   "prior_home_venue_games":len(hs),"prior_away_venue_games":len(as_)}
                if conditional:c["observed_half_time"]=m["half_time"]
                cases[target].append(c)
        # Strictly earlier calendar dates for both goal rates and baseline
        # frequencies. No same-day fixture enters another fixture's features.
        for m in matches:
            league=m["league"]
            for period in PERIODS:
                score=m[period]
                history[(league,period,m["home_team"],"home")].append(score)
                history[(league,period,m["away_team"],"away")].append(score)
                if score is not None:
                    pool=goal_pools[(league,period)]
                    pool["n"]+=1;pool["home_goals"]+=score[0];pool["away_goals"]+=score[1]
                    outcome_pools[(league,period)][result(score)]+=1
            if m["half_time"] is not None:
                state_pools[(league,state(m["half_time"]))][result(m["full_time"])]+=1
    return cases,skipped,coverage
def model_summary(cases,key):
    n=len(cases)
    if not n:return {"multiclass_brier":None,"log_loss":None,"classwise_ece":None,"classes":{}}
    brier=[];loss=[];bins={k:[[] for _ in range(10)] for k in LABELS}
    for c in cases:
        p=c[key];y=c["outcome"]
        check(set(p)==set(LABELS) and all(type(v) in (int,float) and math.isfinite(v) and 0<=v<=1 for v in p.values()) and abs(sum(p.values())-1)<1e-9,"PROBABILITY_VECTOR")
        brier.append(sum((p[k]-int(y==k))**2 for k in LABELS))
        loss.append(-math.log(max(1e-9,p[y])))
        for k in LABELS:bins[k][min(9,int(p[k]*10))].append((p[k],int(y==k)))
    classes={}
    for k in LABELS:
        observed=sum(c["outcome"]==k for c in cases)
        compact=[];ece=0.
        for i,rows in enumerate(bins[k]):
            if rows:
                mean=statistics.fmean(x[0] for x in rows);rate=statistics.fmean(x[1] for x in rows)
                ece+=len(rows)/n*abs(mean-rate)
            else:mean=rate=None
            compact.append({"lower":i/10,"upper":(i+1)/10,"n":len(rows),"mean_probability":mean,"observed_rate":rate})
        classes[k]={"observed_rate":observed/n,"mean_probability":statistics.fmean(c[key][k] for c in cases),"ece":ece,"bins":compact}
    return {"multiclass_brier":statistics.fmean(brier),"log_loss":statistics.fmean(loss),
            "classwise_ece":statistics.fmean(x["ece"] for x in classes.values()),"classes":classes}
def summarize(cases,skipped,coverage,min_sample=200):
    n=len(cases)
    check(n+sum(skipped.values())==coverage["holdout_matches"],"HOLDOUT_ACCOUNTING_MISMATCH")
    result={"evaluated_matches":n,"holdout_matches":coverage["holdout_matches"],"observed_targets":coverage["observed_targets"],
            "evaluation_coverage":n/coverage["observed_targets"] if coverage["observed_targets"] else None,
            "skipped":dict(sorted(skipped.items())),"first_evaluation":min((x["game_date"] for x in cases),default=None),
            "last_evaluation":max((x["game_date"] for x in cases),default=None),
            "status":"RETROSPECTIVE_REVIEW_ONLY" if n>=min_sample else "INSUFFICIENT_RESEARCH_SAMPLE",
            "models":{key:model_summary(cases,key) for key in MODELS}}
    if n:
        base=result["models"]["league_frequency"]["multiclass_brier"]
        result["brier_skill_vs_league_frequency"]={key:1-m["multiclass_brier"]/base if base>0 else None for key,m in result["models"].items() if key!="league_frequency"}
        result["goal_mean_absolute_error"]={key:{"home":statistics.fmean(abs(c[key][0]-c["actual"][0]) for c in cases),
               "away":statistics.fmean(abs(c[key][1]-c["actual"][1]) for c in cases)} for key in ("team_goal_mean","league_goal_mean")}
    return result
def all_summaries(cases,skipped,coverage):
    results={}
    for target in TARGETS:
        total_skip=Counter();total_cov=Counter();by_league={}
        for code,_,_ in s.LEAGUES.values():
            total_skip.update(skipped[target][code]);total_cov.update(coverage[target][code])
            by_league[code]=summarize([c for c in cases[target] if c["league"]==code],skipped[target][code],coverage[target][code],50)
        results[target]={"timing":"CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME" if target=="halftime_conditional_full_time" else "PREGAME_HISTORICAL_REPLAY",
                         "overall":summarize(cases[target],total_skip,total_cov),"by_league":by_league}
    return results
def main():
    report={"version":VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY","result":"STOPPED","source":"openfootball/football.json","license":s.LICENSE,
            "holdout_start":HOLDOUT.isoformat(),"window_venue_games":WINDOW,"minimum_team_samples":MIN_TEAM,
            "minimum_team_coverage":MIN_COVERAGE,"minimum_prior_league_matches":MIN_LEAGUE,"minimum_prior_state_matches":MIN_STATE,
            "prior_pseudogames":PRIOR_GAMES,"brier_definition":"SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2",
            "point_in_time_certified":False,"independent_score_verification":False,"live_feed":False,"forecast_authorized":False,
            "model_authorized":False,"persisted_rows":0,
            "limitations":["Corrected source snapshots, incomplete results and stale latest dates; not a live or point-in-time feed.",
                           "Exact team-name and league identity; no cross-league or renamed-team mapping.",
                           "Independent Poisson goal assumptions, venue-specific recent history, no lineup, injury or competition-strength adjustments.",
                           "Halftime-conditioned research uses the actual observed halftime score; never compare it directly to pregame target results.",
                           "No individual player, event minute, market price, wagering or return data."]}
    try:
        days=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"));check(days in (365,730),"INVALID_RETENTION")
        today=dt.datetime.now(dt.timezone.utc).date();cutoff=today-dt.timedelta(days=days-1)
        items=[];assets=[]
        for year in s.seasons(cutoff,today):
            for league in s.LEAGUES:
                raw,sha,size=s.download(year,league)
                matches,q=s.normalize(raw,year,league,cutoff,today)
                items.extend(matches);assets.append({"url":s.source_url(year,league),"sha256":sha,"bytes":size,**q})
        check(bool(items),"SOURCE_SCOPE_EMPTY")
        cases,skipped,coverage=walk_forward(items)
        report.update(retention_days=days,cutoff=cutoff.isoformat(),before=today.isoformat(),source_assets=assets,
                      source_games=len(items),source_half_time_games=sum(m["half_time"] is not None for m,_ in items),
                      latest_source_game=max(m["game_date"] for m,_ in items),targets=all_summaries(cases,skipped,coverage),
                      evaluation_digest=w.digest({target:w.digest(rows) for target,rows in cases.items()}),
                      result="RETROSPECTIVE_EVALUATED" if any(cases.values()) else "INSUFFICIENT_RESEARCH_HISTORY")
    except Exception as exc:
        report["error"]=str(exc)[:180];raise
    finally:
        report["finished_at"]=w.utcnow()
        Path("soccer-historical-calibration.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))
if __name__=="__main__":main()
