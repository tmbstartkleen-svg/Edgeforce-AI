"""Aggregate chronological replay of reconciled NBA scoring timelines only.
No live probabilities, data persistence, market lines or model authorization.
"""
import datetime as dt
import math
from collections import Counter, defaultdict

VERSION="nba-scoring-replay-v3"
TARGETS={"full_points_gt_14_5":(0,17,15),**{f"q{q}_points_gt_5_5":((q-1)*4,q*4,6) for q in range(1,5)}}
MIN_PLAYER=10
MIN_POPULATION=200
SHRINK=10
RECENT_HALF_LIFE_DAYS=14
RECENT_PRIOR_WEIGHT=5
MAX_ROWS=30000
# Frozen after the Dec 2 v1/v2 descriptive replay, not a prospective result.
SHADOW_START=dt.date(2026,12,2)
CHAMPIONS={target:("population_shrunk" if target.startswith(("q2_","q4_")) else "personal_smoothed") for target in TARGETS}
CHALLENGERS=("recent_smoothed","recent_population_shrunk","prior_recent_blend")
RECENT_BLEND_WEIGHT=.25

def decay_history(state,day):
    if state is None:return 0.,0.
    last,n,w=state
    elapsed=(day-last).days
    if elapsed<0:raise ValueError('RECENT_HISTORY_ORDER')
    factor=2**(-elapsed/RECENT_HALF_LIFE_DAYS)
    return n*factor,w*factor

def replay(rows,before):
    if not isinstance(before,dt.date) or isinstance(before,dt.datetime) or not isinstance(rows,list) or len(rows)>MAX_ROWS:
        raise ValueError("REPLAY_SCOPE_INVALID")
    groups=defaultdict(list);seen=set();game_days={}
    for row in rows:
        g=row["game_id"];pid=row["player_id"]
        d=dt.date.fromisoformat(row["game_date"])
        if type(g) is not int or g<=0 or type(pid) is not int or pid<=0 or (g,pid) in seen or (g in game_days and game_days[g]!=d):
            raise ValueError("REPLAY_IDENTITY_INVALID")
        seen.add((g,pid));game_days[g]=d
        p=row["metrics"]["points"];bins=p["bins"]
        if not isinstance(bins,list) or len(bins)!=17 or any(type(x) is not int or x<0 for x in bins) or type(p["total"]) is not int or sum(bins)!=p["total"]:
            raise ValueError("REPLAY_POINTS_INVALID")
        if d<before:groups[d].append((g,pid,bins))
    results={}
    for target,(lo,hi,threshold) in TARGETS.items():
        personal=defaultdict(lambda:[0,0]);population=[0,0];recent={}
        scored=0;wins=0;games=set();players=set();excluded=Counter()
        metrics={k:[0.,0.,0.] for k in ("population","personal_smoothed","population_shrunk","recent_smoothed","recent_population_shrunk","prior_recent_blend")}
        effective_mass=0.
        champion=CHAMPIONS[target]
        shadow_models=(champion,*CHALLENGERS)
        shadow_metrics={k:[0.,0.] for k in shadow_models}
        shadow_n=0;shadow_wins=0;shadow_games=set();shadow_players=set();shadow_days=set()
        for d,group in sorted(groups.items()):
            # Date batch: no outcome from this date can affect any forecast this date.
            updates=[]
            for g,pid,bins in sorted(group):
                y=int(sum(bins[lo:hi])>=threshold);n,w=personal[pid];pn,pw=population
                updates.append((pid,y))
                if pn<MIN_POPULATION:excluded["POPULATION_WARMUP"]+=1;continue
                if n<MIN_PLAYER:excluded["PLAYER_WARMUP"]+=1;continue
                base=(pw+1)/(pn+2)
                rn,rw=decay_history(recent.get(pid),d)
                values={"population":base,"personal_smoothed":(w+1)/(n+2),"population_shrunk":(w+SHRINK*base)/(n+SHRINK),
                        "recent_smoothed":(rw+1)/(rn+2),"recent_population_shrunk":(rw+RECENT_PRIOR_WEIGHT*base)/(rn+RECENT_PRIOR_WEIGHT)}
                values["prior_recent_blend"]=(1-RECENT_BLEND_WEIGHT)*values[champion]+RECENT_BLEND_WEIGHT*values["recent_population_shrunk"]
                if d>=SHADOW_START:
                    shadow_n+=1;shadow_wins+=y;shadow_games.add(g);shadow_players.add(pid);shadow_days.add(d)
                    for key in shadow_models:
                        p=values[key];m=shadow_metrics[key]
                        m[0]+=(p-y)**2;m[1]+=-math.log(p) if y else -math.log1p(-p)
                effective_mass+=rn
                scored+=1;wins+=y;games.add(g);players.add(pid)
                for k,p in values.items():
                    m=metrics[k];m[0]+=(p-y)**2;m[1]+=-math.log(p) if y else -math.log1p(-p);m[2]+=p
            for pid,y in updates:
                personal[pid][0]+=1;personal[pid][1]+=y;population[0]+=1;population[1]+=y
                rn,rw=decay_history(recent.get(pid),d)
                recent[pid]=(d,rn+1,rw+y)
        if scored+sum(excluded.values())!=population[0]:raise ValueError("REPLAY_ACCOUNTING")
        scores={k:{"brier":v[0]/scored if scored else None,"log_loss":v[1]/scored if scored else None,"mean_probability":v[2]/scored if scored else None} for k,v in metrics.items()}
        base=scores["population"]["brier"]
        skill={k:(1-scores[k]["brier"]/base if base is not None and base>0 else None) for k in metrics if k!="population"}
        personal_base=scores["personal_smoothed"]["brier"]
        incremental={k:(1-scores[k]["brier"]/personal_base if personal_base is not None and personal_base>0 else None) for k in ("recent_smoothed","recent_population_shrunk")}
        shadow_scores={k:{"brier":m[0]/shadow_n if shadow_n else None,"log_loss":m[1]/shadow_n if shadow_n else None} for k,m in shadow_metrics.items()}
        champion_brier=shadow_scores[champion]["brier"]
        shadow_skill={k:1-shadow_scores[k]["brier"]/champion_brier if champion_brier is not None and champion_brier>0 else None for k in CHALLENGERS}
        shadow={"start_date":SHADOW_START.isoformat(),"champion":champion,"challengers":list(CHALLENGERS),"evaluations":shadow_n,"unique_games":len(shadow_games),"unique_players":len(shadow_players),"observed_dates":len(shadow_days),"observed_rate":shadow_wins/shadow_n if shadow_n else None,"scores":shadow_scores,"brier_skill_vs_champion":shadow_skill,"status":"DESCRIPTIVE_REVIEW_ONLY" if shadow_n>=200 and len(shadow_games)>=100 and len(shadow_days)>=20 else "INSUFFICIENT_NEW_DATE_EVIDENCE","automatic_promotion":False,"point_in_time_certified":False}
        results[target]={"shadow":shadow,"threshold_points":threshold-.5,"recorded_rows":population[0],"evaluations":scored,"unique_games":len(games),"unique_players":len(players),"observed_rate":wins/scored if scored else None,"excluded":dict(sorted(excluded.items())),"scores":scores,"brier_skill":skill,"recent_skill_vs_personal":incremental,"mean_recent_effective_games":effective_mass/scored if scored else None,"status":"DESCRIPTIVE_REPLAY_ONLY" if scored>=200 and len(games)>=100 else "INSUFFICIENT_REPLAY_SAMPLE"}
    return {"version":VERSION,"scope":"RECONCILED_OBSERVED_GAME_PARTICIPATION","before":before.isoformat(),"earliest":min(groups).isoformat() if groups else None,"latest":max(groups).isoformat() if groups else None,"input_rows":len(rows),"included_rows":sum(map(len,groups.values())),"date_excluded_rows":len(rows)-sum(map(len,groups.values())),"minimum_prior_player_games":MIN_PLAYER,"minimum_prior_population_rows":MIN_POPULATION,"shrinkage_prior_weight":SHRINK,"recent_half_life_days":RECENT_HALF_LIFE_DAYS,"recent_prior_weight":RECENT_PRIOR_WEIGHT,"research_policy":"FROZEN_PRIOR_CHAMPION_SHADOW_ONLY_V1","recent_blend_weight":RECENT_BLEND_WEIGHT,"targets":results,"point_in_time_certified":False,"model_authorized":False,"profitability_certified":False,"persisted_rows":0}
