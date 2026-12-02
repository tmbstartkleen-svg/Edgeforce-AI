"""Aggregate audit of optional NBA box minutes and substitution fields.
No reconstructed lineup, certified minutes, raw persistence or model authorization.
"""
import re
from collections import Counter, defaultdict
from decimal import Decimal, InvalidOperation
import math

VERSION="nba-exposure-source-audit-v1"
MAX_ROWS=30000

def minutes_seconds(value):
    if type(value) is bool or value is None:return None,"MISSING_OR_INVALID"
    if isinstance(value,str):
        token=value.strip()
        if len(token)>32:return None,"MISSING_OR_INVALID"
        m=re.fullmatch(r"(\d{1,3}):([0-5]\d(?:\.\d{1,3})?)",token)
        if m:return Decimal(m[1])*60+Decimal(m[2]),"CLOCK_MINUTE_SECOND"
        if not re.fullmatch(r"\d{1,3}(?:\.\d{1,12})?",token):return None,"MISSING_OR_INVALID"
    elif type(value) in (int,float):
        if type(value) is float and not math.isfinite(value):return None,"MISSING_OR_INVALID"
        token=str(value)
    elif isinstance(value,Decimal):
        if not value.is_finite():return None,"MISSING_OR_INVALID"
        token=str(value)
    else:return None,"MISSING_OR_INVALID"
    try: m=Decimal(token)
    except InvalidOperation:return None,"MISSING_OR_INVALID"
    if not m.is_finite() or not 0<=m<=128:return None,"MISSING_OR_INVALID"
    return m*60,"WHOLE_MINUTES" if m==m.to_integral_value() else "DECIMAL_MINUTES"

def audit(rows,boxes,plays,*,identifier,day,clock_seconds):
    if not isinstance(rows,list) or len(rows)>MAX_ROWS:raise ValueError("EXPOSURE_SCOPE_LIMIT")
    roster=defaultdict(dict);dates={}
    for r in rows:
        g=r["game_id"];p=r["player_id"];team=r["team_id"]
        if p in roster[g] or (g in dates and dates[g]!=r["game_date"]):raise ValueError("EXPOSURE_IDENTITY")
        roster[g][p]=team;dates[g]=r["game_date"]
    box=defaultdict(dict);box_conflict=set();bad_dnp=set()
    for r in boxes:
        g=identifier(r.get("game_id"))
        if g not in roster:continue
        p=identifier(r.get("athlete_id"));team=identifier(r.get("team_id"))
        if r.get("did_not_play") is True:
            if p in roster[g] or r.get("starter") is True:bad_dnp.add(g)
            continue
        if p not in roster[g] or r.get("did_not_play") is not False or team!=roster[g][p] or day(r.get("game_date")) is None or day(r.get("game_date")).isoformat()!=dates[g]:
            box_conflict.add(g);continue
        entry=(minutes_seconds(r.get("minutes")),r.get("starter"))
        if p in box[g] and box[g][p]!=entry:box_conflict.add(g)
        box[g][p]=entry
    periods=defaultdict(set);zero_clocks=defaultdict(set);bad_period=set()
    substitutions=defaultdict(dict);sub_counts=Counter();type_rows=0;typed_rows=0;typed_games=set()
    for r in plays:
        g=identifier(r.get("game_id"))
        if g not in roster:continue
        date=day(r.get("game_date"));period=identifier(r.get("period_number"))
        valid=date is not None and date.isoformat()==dates[g] and period is not None and period<=20
        if valid:
            periods[g].add(period)
            clock,_=clock_seconds(period,r.get("clock_display_value"))
            if clock==0:zero_clocks[g].add(period)
        else:
            bad_period.add(g);clock=None
        type_rows+=1
        kind=r.get("type_text")
        if not isinstance(kind,str) or not kind.strip():continue
        typed_rows+=1;typed_games.add(g)
        if kind.strip().casefold()!="substitution":continue
        sub_counts["candidate_rows"]+=1
        event=identifier(r.get("id"));p1=identifier(r.get("athlete_id_1"));p2=identifier(r.get("athlete_id_2"));team=identifier(r.get("team_id"))
        signature=(period,clock,team,p1,p2,valid)
        if not event:
            sub_counts["invalid_event_id_rows"]+=1;continue
        if event in substitutions[g]:
            sub_counts["duplicate_rows"]+=1
            if substitutions[g][event]!=signature:sub_counts["conflicting_event_rows"]+=1
            continue
        substitutions[g][event]=signature
        if valid and clock is not None and p1 and p2 and p1!=p2 and team and roster[g].get(p1)==team and roster[g].get(p2)==team:
            sub_counts["two_player_same_team_clock_candidates"]+=1
        else:sub_counts["incomplete_identity_or_clock_candidates"]+=1
    minute_reasons=Counter();starter_reasons=Counter();duration_reasons=Counter();formats=Counter();bands=Counter();deltas=[]
    minute_valid=0;starter_valid=0;minute_games=0;starter_games=0;both_games=0
    for g,players in roster.items():
        teams=set(players.values())
        periods_g=periods[g]
        last=max(periods_g,default=0)
        duration_ok=(g not in bad_period and 4<=last<=20 and periods_g==set(range(1,last+1)) and last in zero_clocks[g])
        duration=Decimal(48*60+max(0,last-4)*5*60) if duration_ok else None
        duration_reasons["OBSERVED_CONSECUTIVE_PERIODS_WITH_FINAL_ZERO_CLOCK" if duration_ok else "DURATION_EVIDENCE_INCOMPLETE"]+=1
        problems=set();starter_problems=set()
        if g in box_conflict or g in bad_dnp or set(box[g])!=set(players) or len(teams)!=2:
            problems.add("BOX_IDENTITY_OR_COVERAGE");starter_problems.add("BOX_IDENTITY_OR_COVERAGE")
        if not duration_ok:problems.add("DURATION_EVIDENCE_INCOMPLETE")
        totals=defaultdict(Decimal);starts=Counter()
        for p,team in players.items():
            (seconds,fmt),starter=box[g].get(p,((None,"MISSING_OR_INVALID"),None))
            formats[fmt]+=1
            if seconds is not None and duration is not None and 0<=seconds<=duration:
                minute_valid+=1;totals[team]+=seconds
            else:problems.add("MINUTES_MISSING_INVALID_OR_OUT_OF_RANGE")
            if type(starter) is bool:
                starter_valid+=1;starts[team]+=int(starter)
            else:starter_problems.add("STARTER_FLAG_MISSING_OR_INVALID")
        if len(teams)!=2 or any(starts[t]!=5 for t in teams):starter_problems.add("NOT_FIVE_STARTERS_PER_TEAM")
        if not problems:
            minute_games+=1
            delta=max(abs(totals[t]-5*duration) for t in teams)
            deltas.append(float(delta))
            # Descriptive observed deviation; tolerance does not certify a rounding convention.
            bands["EXACT_WITHIN_0_01_SECONDS" if delta<=Decimal(".01") else "WITHIN_60_SECONDS" if delta<=60 else "WITHIN_120_SECONDS" if delta<=120 else "OVER_120_SECONDS"]+=1
        if not starter_problems:starter_games+=1
        if not problems and not starter_problems:both_games+=1
        minute_reasons.update(problems);starter_reasons.update(starter_problems)
    if sum(bands.values())!=minute_games or sum(formats.values())!=len(rows):raise ValueError("EXPOSURE_ACCOUNTING")
    return {"version":VERSION,"scope":"SCORING_RECONCILED_GAMES_ONLY","games":len(roster),"player_rows":len(rows),"minute_format_counts":dict(sorted(formats.items())),"minute_rows_with_valid_observed_duration":minute_valid,"starter_flag_rows":starter_valid,"duration_status":dict(sorted(duration_reasons.items())),"minute_complete_games":minute_games,"starter_five_per_side_games":starter_games,"minute_and_starter_complete_games":both_games,"minute_game_issue_counts":dict(sorted(minute_reasons.items())),"starter_game_issue_counts":dict(sorted(starter_reasons.items())),"max_team_seconds_deviation_bands":dict(sorted(bands.items())),"max_observed_team_seconds_deviation":max(deltas,default=None),"substitution_field_audit":{"play_rows":type_rows,"type_text_present_rows":typed_rows,"type_text_present_games":len(typed_games),"games_with_substitution_candidates":len(substitutions),**dict(sorted(sub_counts.items())),"direction_certified":False},"minutes_independently_certified":False,"lineups_reconstructed":False,"model_authorized":False,"persisted_rows":0}
