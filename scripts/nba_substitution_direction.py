"""Research-only direction hypotheses for NBA substitutions.

Never infer the direction from a player's name, select a direction per game,
or expose individual reconstructed minutes. Period-boundary carry is a
hypothesis; scoring and box minutes are same-source consistency checks.
"""
from collections import Counter, defaultdict
from decimal import Decimal
from nba_exposure_source_audit import minutes_seconds

VERSION="nba-substitution-direction-probe-v1"
DIRECTIONS=("ATHLETE_1_IN","ATHLETE_2_IN")
MAX_ROWS=30000
MAX_EVENTS=1000000
ZERO=Decimal(0)

def period_length(q):
    return Decimal(720 if q<=4 else 300)

def run_hypothesis(players,starters,events,periods,direction):
    """Apply simultaneous distinct exchanges; reject chains and ambiguous states."""
    teams=set(players.values())
    if len(teams)!=2 or set(starters)!=teams or any(len(starters[t])!=5 or any(players.get(p)!=t for p in starters[t]) for t in teams):
        return None,"STARTER_LINEUP_INVALID"
    if direction not in DIRECTIONS:raise ValueError("UNKNOWN_DIRECTION")
    active={t:set(starters[t]) for t in teams}
    totals={p:ZERO for p in players}
    checked=0;boundary=0;swaps=0;scoring_mismatch=0
    for q in periods:
        previous=period_length(q)
        # No assumption of a new starting five: carry end-of-period lineup.
        for clock,group in sorted(events.get(q,{}).items(),reverse=True):
            if not ZERO<=clock<=previous:return None,"CLOCK_ORDER_INVALID"
            for lineup in active.values():
                for p in lineup:totals[p]+=previous-clock
            previous=clock
            by_team=defaultdict(list)
            for team,p1,p2 in group["subs"]:
                incoming,outgoing=(p1,p2) if direction=="ATHLETE_1_IN" else (p2,p1)
                by_team[team].append((incoming,outgoing))
            for team,changes in by_team.items():
                entrants={p[0] for p in changes};exits={p[1] for p in changes}
                if len(entrants)!=len(changes) or len(exits)!=len(changes) or entrants&exits:
                    return None,"SIMULTANEOUS_EXCHANGES_AMBIGUOUS"
                if not exits<=active[team] or entrants&active[team]:
                    return None,"IMPOSSIBLE_LINEUP_TRANSITION"
                after=(active[team]-exits)|entrants
                if len(after)!=5:return None,"LINEUP_SIZE_INVALID"
                active[team]=after;swaps+=len(changes)
            for team,p in group["scoring"]:
                # Clock alone cannot order a score versus a same-team substitution.
                if team in by_team:
                    boundary+=1;continue
                checked+=1
                if p not in active[team]:scoring_mismatch+=1
        for lineup in active.values():
            for p in lineup:totals[p]+=previous
    duration=sum((period_length(q) for q in periods),ZERO)
    if any(t<0 or t>duration for t in totals.values()) or any(sum(totals[p] for p in players if players[p]==team)!=5*duration for team in teams):
        raise ValueError("EXPOSURE_CONSERVATION")
    return {"totals":totals,"swaps":swaps,"scoring_checked":checked,"scoring_boundary_excluded":boundary,"scoring_mismatches":scoring_mismatch},None

def probe(rows,boxes,plays,*,identifier,day,clock_seconds):
    if not isinstance(rows,list) or len(rows)>MAX_ROWS or len(plays)>MAX_EVENTS:
        raise ValueError("DIRECTION_SCOPE_LIMIT")
    roster=defaultdict(dict);dates={}
    for r in rows:
        g,p,t=r["game_id"],r["player_id"],r["team_id"]
        d=day(r["game_date"])
        if not d or p in roster[g] or (g in dates and dates[g]!=d):raise ValueError("DIRECTION_IDENTITY")
        roster[g][p]=t;dates[g]=d
    boxes_by_game=defaultdict(dict);bad=defaultdict(set)
    for r in boxes:
        g=identifier(r.get("game_id"))
        if g not in roster:continue
        p=identifier(r.get("athlete_id"));team=identifier(r.get("team_id"))
        if r.get("did_not_play") is True:
            if p in roster[g] or r.get("starter") is True:bad[g].add("BOX_CONFLICT")
            continue
        if p not in roster[g] or team!=roster[g][p] or day(r.get("game_date"))!=dates[g] or r.get("did_not_play") is not False or type(r.get("starter")) is not bool:
            bad[g].add("BOX_IDENTITY_OR_STARTER_FLAG");continue
        m=minutes_seconds(r.get("minutes"))
        record=(m,r["starter"])
        if p in boxes_by_game[g] and boxes_by_game[g][p]!=record:bad[g].add("BOX_CONFLICT")
        boxes_by_game[g][p]=record
    events=defaultdict(lambda:defaultdict(lambda:defaultdict(lambda:{"subs":[],"scoring":[]})))
    periods=defaultdict(set);zero_periods=defaultdict(set);seen=defaultdict(dict)
    for r in plays:
        g=identifier(r.get("game_id"))
        if g not in roster:continue
        q=identifier(r.get("period_number"));d=day(r.get("game_date"));kind=r.get("type_text")
        if d!=dates[g] or q is None or q>20:
            bad[g].add("PLAY_DATE_OR_PERIOD_INVALID");continue
        periods[g].add(q)
        clock,_=clock_seconds(q,r.get("clock_display_value"))
        if clock==ZERO:zero_periods[g].add(q)
        if not isinstance(kind,str) or not kind.strip():
            bad[g].add("PLAY_TYPE_MISSING");continue
        sub=kind.strip().casefold()=="substitution"
        scoring=r.get("scoring_play") is True
        if not sub and not scoring:continue
        if sub and scoring:bad[g].add("SUBSTITUTION_SCORING_CONFLICT");continue
        team=identifier(r.get("team_id"));p1=identifier(r.get("athlete_id_1"));p2=identifier(r.get("athlete_id_2")) if sub else None
        eid=identifier(r.get("id"))
        if not eid or clock is None or not team or not p1 or roster[g].get(p1)!=team or (sub and (not p2 or p1==p2 or roster[g].get(p2)!=team)):
            bad[g].add("RELEVANT_PLAY_IDENTITY_OR_CLOCK");continue
        signature=(q,clock,team,p1,p2,sub,scoring)
        if eid in seen[g]:
            if seen[g][eid]!=signature:bad[g].add("RELEVANT_PLAY_CONFLICT")
            continue
        seen[g][eid]=signature
        if sub:events[g][q][clock]["subs"].append((team,p1,p2))
        else:events[g][q][clock]["scoring"].append((team,p1))
    stats={scope:{direction:Counter() for direction in DIRECTIONS} for scope in ("first_quarter","full_game_carry")}
    reasons={scope:{direction:Counter() for direction in DIRECTIONS} for scope in stats}
    eligibility=Counter();excluded=Counter();paired={scope:Counter() for scope in stats}
    for g,players in sorted(roster.items()):
        starts=defaultdict(set)
        for p,(_,starter) in boxes_by_game[g].items():
            if starter:starts[players[p]].add(p)
        if set(boxes_by_game[g])!=set(players):bad[g].add("BOX_COVERAGE")
        if len(set(players.values()))!=2 or set(starts)!=set(players.values()) or any(len(s)!=5 for s in starts.values()):bad[g].add("STARTER_LINEUP_INVALID")
        last=max(periods[g],default=0)
        if not 4<=last<=20 or periods[g]!=set(range(1,last+1)) or zero_periods[g]!=periods[g]:bad[g].add("PERIOD_END_EVIDENCE_INCOMPLETE")
        if bad[g]:
            excluded.update(bad[g]);continue
        eligibility["common_games"]+=1
        duration=sum((period_length(q) for q in range(1,last+1)),ZERO)
        minute_complete=all(m[0] is not None and ZERO<=m[0]<=duration for m,_ in boxes_by_game[g].values())
        if minute_complete:eligibility["full_game_box_comparable_games"]+=1
        for scope,qs in (("first_quarter",[1]),("full_game_carry",list(range(1,last+1)))):
            # Require actual substitution and scoring observations in each evaluated scope.
            relevant=[group for q in qs for group in events[g].get(q,{}).values()]
            if not any(group["subs"] for group in relevant) or not any(group["scoring"] for group in relevant):
                paired[scope]["NO_SUBSTITUTION_OR_SCORING_EVIDENCE"]+=1;continue
            verdicts={}
            for direction in DIRECTIONS:
                c=stats[scope][direction];c["attempted_games"]+=1
                out,reason=run_hypothesis(players,starts,events[g],qs,direction)
                if reason:
                    reasons[scope][direction][reason]+=1;verdicts[direction]=False;continue
                c["legal_transition_games"]+=1
                for k in ("swaps","scoring_checked","scoring_boundary_excluded","scoring_mismatches"):c[k]+=out[k]
                clean=out["scoring_checked"]>0 and out["scoring_mismatches"]==0
                if clean:c["scoring_consistent_games"]+=1
                else:reasons[scope][direction]["SCORER_NOT_ACTIVE_OR_NO_CHECKS"]+=1
                verdicts[direction]=clean
                if scope=="full_game_carry" and minute_complete:
                    c["box_comparable_legal_games"]+=1
                    delta=max(abs(out["totals"][p]-boxes_by_game[g][p][0][0]) for p in players)
                    # Whole-minute box stats have no verified rounding convention.
                    if delta<=30:c["all_players_within_30s_games"]+=1
                    if delta<=60:c["all_players_within_60s_games"]+=1
                    if clean and delta<=60:c["scoring_and_box_within_60s_games"]+=1
            label="BOTH" if all(verdicts.values()) else "ONLY_ATHLETE_1_IN" if verdicts[DIRECTIONS[0]] else "ONLY_ATHLETE_2_IN" if verdicts[DIRECTIONS[1]] else "NEITHER"
            paired[scope][label]+=1
    for scope in stats:
        if sum(paired[scope].values())!=eligibility["common_games"]:raise ValueError("DIRECTION_ACCOUNTING")
    return {"version":VERSION,"scope":"SCORING_RECONCILED_GAMES_ONLY","games":len(roster),"common_eligible_games":eligibility["common_games"],"full_game_box_comparable_games":eligibility["full_game_box_comparable_games"],"excluded_game_reasons":dict(sorted(excluded.items())),"hypotheses":{scope:{d:{"counts":dict(sorted(stats[scope][d].items())),"rejections":dict(sorted(reasons[scope][d].items()))} for d in DIRECTIONS} for scope in stats},"paired_scoring_consistency":{scope:dict(sorted(c.items())) for scope,c in paired.items()},"minute_tolerance_seconds":[30,60],"same_clock_scoring_excluded":True,"period_boundary_carry_is_hypothesis":True,"direction_certified":False,"minutes_certified":False,"model_authorized":False,"persisted_rows":0}
