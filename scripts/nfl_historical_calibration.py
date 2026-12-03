"""V210: retrospective, walk-forward NFL statistical reliability research.

Current corrected nflverse snapshots are not point-in-time pregame records.
No market prices, betting outputs, writes, model fitting or promotion.
"""
import datetime as dt
import json
import math
import os
import statistics
from collections import defaultdict, Counter
from pathlib import Path
import nflverse_warehouse as w
import nfl_player_profiles as p

VERSION="nfl-walk-forward-v2"
SHADOW_START=dt.date(2026,12,3)
WINDOW=20
MIN_SAMPLE=10
MIN_COVERAGE=.8
MIN_EVALUATIONS=200
MIN_GAMES=50
ROLES={
    "passing_yards":{"QB"},
    "passing_tds":{"QB"},
    "rushing_yards":{"RB","FB","QB"},
    "rushing_tds":{"RB","FB","QB"},
    "receiving_yards":{"WR","TE","RB","FB"},
    "receptions":{"WR","TE","RB","FB"},
    "receiving_tds":{"WR","TE","RB","FB"},
}

def observations(games,players,cutoff,end):
    if set(players)-set(games):
        raise ValueError("ORPHAN_GAME")
    by_day=defaultdict(list);seen=set()
    for gid,group in players.items():
        g=games[gid];day=w.date_value(g["game_date"])
        if not day or not cutoff<=day<end or not w.GAME_ID.fullmatch(gid):
            raise ValueError("INVALID_GAME_SCOPE")
        for raw in group:
            r=p.validated_weekly(raw);pid=r["player_id"]
            if not w.PLAYER_ID.fullmatch(pid) or r["game_id"]!=gid or r["game_date"]!=g["game_date"] or {r["team"],r["opponent"]}!={g["home_team"],g["away_team"]} or r["team"]==r["opponent"] or (gid,pid) in seen:
                raise ValueError("INVALID_PLAYER_GAME")
            seen.add((gid,pid));by_day[day].append(r)
    return by_day

def one_case(row,metric,prior):
    # The current game is never included in prior. Role comes from the last
    # recorded game, not from the evaluated game's observed workload.
    if not prior or prior[-1]["position"] not in ROLES[metric]:
        return None,"PRIOR_ROLE_NOT_ELIGIBLE"
    window=prior[-WINDOW:]
    vals=[r["stats"][metric] for r in window if type(r["stats"].get(metric)) is int]
    if len(vals)<MIN_SAMPLE or len(vals)/len(window)<MIN_COVERAGE:
        return None,"INSUFFICIENT_HISTORY"
    y=row["stats"].get(metric)
    if type(y) is not int:
        return None,"TARGET_METRIC_MISSING"
    ordered=sorted(vals)
    # Fixed historical benchmark rule, NOT a sportsbook line. Defined
    # entirely from earlier observations; half-integer avoids pushes.
    benchmark=math.floor(statistics.median(ordered))+.5
    n=len(vals);above=sum(x>benchmark for x in vals)
    lo=p.quantile(ordered,.1);hi=p.quantile(ordered,.9)
    # Keep incomplete recent appearances in their original slots.
    recent=[r["stats"].get(metric) for r in window[-10:]]
    last10=(sum(x>benchmark for x in recent)+1)/12 if len(recent)==10 and all(type(x) is int for x in recent) else None
    last5=(sum(x>benchmark for x in recent[-5:])+1)/7 if len(recent)>=5 and all(type(x) is int for x in recent[-5:]) else None
    blend=.5*((above+1)/(n+2))+.25*last5+.25*last10 if last5 is not None and last10 is not None else None
    return {"game_id":row["game_id"],"player_id":row["player_id"],"game_date":row["game_date"],
            "prior_through":window[-1]["game_date"],"prior_role":prior[-1]["position"],
            "n":n,"recorded_window":len(window),"mean":statistics.fmean(vals),"last":vals[-1],
            "p10":lo,"p90":hi,"benchmark":benchmark,"actual":y,
            "outcome":int(y>benchmark),"empirical":above/n,
            "smoothed":(above+1)/(n+2),"last5_smoothed":last5,"last10_smoothed":last10,"recent_window_blend":blend},None

def walk_forward(games,players,cutoff,end):
    by_day=observations(games,players,cutoff,end)
    history=defaultdict(list);cases={m:[] for m in ROLES};skips={m:Counter() for m in ROLES}
    # All games on a calendar date are evaluated before any result from
    # that date becomes available. No arbitrary within-day ordering.
    for day in sorted(by_day):
        rows=sorted(by_day[day],key=lambda r:(r["game_id"],r["player_id"]))
        multiplicity=Counter(r["player_id"] for r in rows)
        if any(n>1 for n in multiplicity.values()):
            raise ValueError("MULTIPLE_PLAYER_GAMES_SAME_DAY")
        for r in rows:
            prior=history[r["player_id"]]
            for metric in ROLES:
                case,reason=one_case(r,metric,prior)
                if case is None:
                    skips[metric][reason]+=1
                else:
                    if not case["prior_through"]<case["game_date"]:
                        raise ValueError("TEMPORAL_LEAKAGE")
                    cases[metric].append(case)
        for r in rows:
            history[r["player_id"]].append(r)
    return cases,{m:dict(sorted(s.items())) for m,s in skips.items()}

def probability_summary(cases,key):
    n=len(cases)
    if not n:return {"brier":None,"log_loss":None,"mean_probability":None,"observed_rate":None,"ece":None,"bins":[]}
    probs=[(r[key] if key!="neutral" else .5,r["outcome"]) for r in cases]
    # Clip only for log loss to keep infinite penalties finite, with the
    # clipping constant disclosed. Brier and calibration bins use raw values.
    eps=1e-6
    brier=statistics.fmean((a-y)**2 for a,y in probs)
    loss=statistics.fmean(-math.log(max(eps,min(1-eps,a if y else 1-a))) for a,y in probs)
    groups=[[] for _ in range(10)]
    for a,y in probs:groups[min(9,int(a*10))].append((a,y))
    bins=[];ece=0
    for i,group in enumerate(groups):
        count=len(group);pred=statistics.fmean(a for a,_ in group) if count else None;actual=statistics.fmean(y for _,y in group) if count else None
        gap=abs(pred-actual) if count else None
        if count:ece+=count/n*gap
        bins.append({"lower":i/10,"upper":(i+1)/10,"n":count,"mean_probability":pred,"observed_rate":actual,"absolute_gap":gap})
    return {"brier":brier,"log_loss":loss,"mean_probability":statistics.fmean(a for a,_ in probs),
            "observed_rate":statistics.fmean(y for _,y in probs),"ece":ece,"bins":bins}

def recent_window_shadow(cases):
    new=[r for r in cases if dt.date.fromisoformat(r["game_date"])>=SHADOW_START]
    paired=[r for r in new if all(r.get(k) is not None for k in ("last5_smoothed","last10_smoothed","recent_window_blend"))]
    keys=("smoothed","last5_smoothed","last10_smoothed","recent_window_blend")
    scores={k:probability_summary(paired,k) for k in keys}
    base=scores["smoothed"]["brier"]
    games=len({r["game_id"] for r in paired});days=len({r["game_date"] for r in paired})
    return {"start_date":SHADOW_START.isoformat(),"evaluations":len(paired),"distinct_games":games,
            "distinct_dates":days,"excluded_missing_recent_history":len(new)-len(paired),
            "scores":scores,"brier_skill_vs_smoothed":{k:1-scores[k]["brier"]/base if base is not None and base>0 else None for k in keys[1:]},
            "status":"DESCRIPTIVE_REVIEW_ONLY" if len(paired)>=MIN_EVALUATIONS and games>=MIN_GAMES and days>=10 else "INSUFFICIENT_NEW_DATE_EVIDENCE",
            "automatic_promotion":False,"point_in_time_certified":False}

def summarize(cases,skips):
    n=len(cases);distinct=len({r["game_id"] for r in cases})
    result={"evaluated_player_games":n,"distinct_games":distinct,"distinct_players":len({r["player_id"] for r in cases}),
            "skipped":skips,"status":"RETROSPECTIVE_REVIEW_ONLY" if n>=MIN_EVALUATIONS and distinct>=MIN_GAMES else "INSUFFICIENT_RESEARCH_SAMPLE",
            "first_evaluation":min((r["game_date"] for r in cases),default=None),
            "last_evaluation":max((r["game_date"] for r in cases),default=None),
            "empirical":probability_summary(cases,"empirical"),"laplace_smoothed":probability_summary(cases,"smoothed"),
            "neutral_baseline":probability_summary(cases,"neutral"),"recent_window_shadow":recent_window_shadow(cases)}
    if n:
        result["mean_absolute_error"]=statistics.fmean(abs(r["mean"]-r["actual"]) for r in cases)
        result["last_observation_mae"]=statistics.fmean(abs(r["last"]-r["actual"]) for r in cases)
        result["mean_bias"]=statistics.fmean(r["mean"]-r["actual"] for r in cases)
        result["nominal_80pct_interval_coverage"]=statistics.fmean(r["p10"]<=r["actual"]<=r["p90"] for r in cases)
        result["mean_interval_width"]=statistics.fmean(r["p90"]-r["p10"] for r in cases)
    return result

def main():
    end=w.today_et();retention=int(os.environ.get("WAREHOUSE_RETENTION_DAYS","730"))
    if retention not in (365,730):raise ValueError("INVALID_RETENTION")
    cutoff=end-dt.timedelta(days=retention)
    report={"version":VERSION,"mode":"RETROSPECTIVE_RESEARCH_ONLY","source":"nflverse",
            "attribution":w.ATTRIBUTION,"license":w.LICENSE,"started_at":w.utcnow(),
            "cutoff":cutoff.isoformat(),"before":end.isoformat(),"retention_days":retention,
            "training_window_recorded_games":WINDOW,"minimum_metric_samples":MIN_SAMPLE,"minimum_metric_coverage":MIN_COVERAGE,
            "minimum_evaluations":MIN_EVALUATIONS,"minimum_distinct_games":MIN_GAMES,"log_loss_clip":1e-6,
            "point_in_time_certified":False,"forecast_authorized":False,"model_authorized":False,
            "limitations":["Corrected source snapshots may incorporate revisions unavailable before historical games.",
                "Missing players/games and participation are not modeled; evaluation is conditional on a recorded target row.",
                "Role is taken from the last recorded game. No injury, roster, opponent or market context is inferred.",
                "Benchmark is calculated from prior median, not a historical market quote.",
                "Repeated players and shared games are correlated; scores are descriptive, not independent confidence intervals."],
            "assets":[]}
    try:
        raw,sha=w.download(w.SCHEDULE_URL)
        report["assets"].append({"url":w.SCHEDULE_URL,"sha256":sha,"bytes":len(raw)})
        games=w.schedule_index(w.csv_rows(raw,{"game_id","gameday","season","week","home_team","away_team","home_score","away_score"}),cutoff,end-dt.timedelta(days=1))
        players={};quality=[]
        for season in sorted({g["season"] for g in games.values()}):
            url=w.asset_url(season);raw,sha=w.download(url)
            report["assets"].append({"url":url,"sha256":sha,"bytes":len(raw)})
            group,q=w.normalize_players(w.csv_rows(raw,{"game_id","player_id","season","week","team","opponent_team","player_display_name"}),{gid:g for gid,g in games.items() if g["season"]==season})
            players.update(group);quality.append({"season":season,**q})
        cases,skips=walk_forward(games,players,cutoff,end)
        report.update(eligible_schedule_games=len(games),source_games_with_stats=len(players),
                      source_player_rows=sum(map(len,players.values())),source_quality=quality,
                      metrics={m:summarize(cases[m],skips[m]) for m in ROLES},
                      evaluation_digest=w.digest(cases))
        if not any(cases.values()):raise ValueError("NO_EVALUABLE_HISTORY")
        report["result"]="RETROSPECTIVE_EVALUATED"
    except Exception as exc:
        report["result"]="STOPPED";report["error"]=str(exc)[:200];raise
    finally:
        report["finished_at"]=w.utcnow()
        Path("nfl-historical-calibration.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
        print(json.dumps(report,allow_nan=False))

if __name__=="__main__":main()
