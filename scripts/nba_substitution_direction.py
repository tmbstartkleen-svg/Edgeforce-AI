"""Research-only direction hypotheses for NBA substitutions.

Never infer the direction from a player's name, select a direction per game,
or expose individual reconstructed minutes. Period-boundary carry is a
hypothesis; scoring and box minutes are same-source consistency checks.
"""
from collections import Counter, defaultdict
from decimal import Decimal
from nba_exposure_source_audit import minutes_seconds

VERSION="nba-substitution-direction-probe-v5"
DIRECTIONS=("ATHLETE_1_IN","ATHLETE_2_IN")
MAX_ROWS=30000
MAX_EVENTS=1000000
MAX_TEAM_CLOCK_EXCHANGES = 8
EXCHANGE_REJECTION = {
    "BATCH_LIMIT": "SIMULTANEOUS_EXCHANGE_LIMIT",
    "REPEATED_PAIR": "SIMULTANEOUS_EXCHANGES_AMBIGUOUS",
    "BRANCH_OR_JOIN": "SIMULTANEOUS_EXCHANGES_AMBIGUOUS",
    "CLOSED_LOOP": "SIMULTANEOUS_EXCHANGES_AMBIGUOUS",
    "LINEUP_MEMBERSHIP_CONFLICT": "IMPOSSIBLE_LINEUP_TRANSITION",
}
ZERO=Decimal(0)

def period_length(q):
    return Decimal(720 if q<=4 else 300)

def clock_window(period, clock):
    opening = period_length(period)
    if clock == opening:
        return "PERIOD_START"
    if clock == ZERO:
        return "PERIOD_END"
    if clock >= opening - 60:
        return "OPENING_MINUTE"
    if clock <= 60:
        return "CLOSING_MINUTE"
    return "INTERIOR"


def exchange_structure(changes):
    """Identify net membership changes and closed components in one batch."""
    if len(changes) > MAX_TEAM_CLOCK_EXCHANGES:
        return None, "BATCH_LIMIT"
    pending = set(changes)
    if len(pending) != len(changes):
        return None, "REPEATED_PAIR"

    # One incoming and one outgoing edge per player at most.
    entrants = {incoming for incoming, _ in changes}
    successors = {outgoing: incoming for incoming, outgoing in changes}
    exits = successors.keys()
    if len(entrants) != len(changes) or len(exits) != len(changes):
        return None, "BRANCH_OR_JOIN"

    # A closed component has no net membership change. Strict replay
    # rejects it. In the study, every edge still needs a legal application.
    visited = set()
    for player in exits - entrants:
        while player in successors:
            visited.add(player)
            player = successors[player]
    return (entrants - exits, exits - entrants, len(visited) != len(changes)), None


def reconcile_exchanges(before, changes, *, study_closed_loops=False):
    """Resolve a team's exchanges at one clock without using feed order."""
    structure, cause = exchange_structure(changes)
    if cause:
        return None, cause
    if structure[2] and not study_closed_loops:
        return None, "CLOSED_LOOP"
    pending = set(changes)

    # An enabled exchange requires its outgoing player on court and its
    # incoming player off court. Enabled exchanges cannot share a player:
    # the two edges at a shared player require opposite membership states.
    # Applying every enabled edge therefore preserves all feasible continuations.
    after = set(before)
    while pending:
        ready = {(incoming, outgoing) for incoming, outgoing in pending
                 if outgoing in after and incoming not in after}
        if not ready:
            return None, "LINEUP_MEMBERSHIP_CONFLICT"
        after.difference_update(outgoing for _, outgoing in ready)
        after.update(incoming for incoming, _ in ready)
        pending.difference_update(ready)

    # Each directed edge is consumed once. Net entries/exits fix the final
    # lineup across all legal orders, and intermediate states earn zero time.
    return after, None


def run_hypothesis(
    players, starters, events, periods, direction, *, exchange_failures=None, closed_loop_trial=None,
    scoring_failures=None
):
    """Apply only defensible exchanges and check scorer and exposure evidence."""
    teams = set(players.values())
    if len(teams) != 2 or set(starters) != teams:
        return None, "STARTER_LINEUP_INVALID"
    active = {team: set(starters[team]) for team in teams}
    if any(len(starters[team]) != 5 or len(lineup) != 5 or any(players.get(p) != team for p in lineup)
           for team, lineup in active.items()):
        return None, "STARTER_LINEUP_INVALID"
    if direction not in DIRECTIONS:
        raise ValueError("UNKNOWN_DIRECTION")

    totals = {p: ZERO for p in players}
    checked = boundary = swaps = scoring_mismatch = chain_batches = 0
    first_scoring_failure = False
    for period in periods:
        prior_swap_teams = set()
        previous = period_length(period)
        # Carry the end-of-period lineup into the next period.
        for clock, group in sorted(events.get(period, {}).items(), reverse=True):
            if not ZERO <= clock <= previous:
                return None, "CLOCK_ORDER_INVALID"
            for lineup in active.values():
                for p in lineup:
                    totals[p] += previous - clock
            previous = clock

            by_team = defaultdict(list)
            for team, p1, p2 in group["subs"]:
                if team not in teams or p1 == p2 or players.get(p1) != team or players.get(p2) != team:
                    return None, "SUBSTITUTION_IDENTITY_INVALID"
                incoming, outgoing = (p1, p2) if direction == "ATHLETE_1_IN" else (p2, p1)
                by_team[team].append((incoming, outgoing))
            after = {}
            for team, changes in sorted(by_team.items()):
                lineup, cause = reconcile_exchanges(active[team], changes)
                if cause == "CLOSED_LOOP" and closed_loop_trial is not None:
                    lineup, cause = reconcile_exchanges(active[team], changes, study_closed_loops=True)
                    if cause is None:
                        closed_loop_trial["legal_batches"] += 1
                if cause:
                    reason = EXCHANGE_REJECTION[cause]
                    if exchange_failures is not None:
                        key = (period, clock_window(period, clock), reason, cause)
                        exchange_failures[key] += 1
                    return None, reason
                if len(lineup) != 5:
                    return None, "LINEUP_SIZE_INVALID"
                after[team] = lineup
                swaps += len(changes)
                entrants, exits = map(set, zip(*changes))
                if entrants & exits:
                    chain_batches += 1

            for team, p in sorted(group["scoring"]):
                if team not in teams or players.get(p) != team:
                    return None, "SCORING_IDENTITY_INVALID"
                if team in after:
                    # Require membership at a boundary, without relying on
                    # the order of the score or on a transient lineup.
                    if p not in active[team] and p not in after[team]:
                        if scoring_failures is not None and not first_scoring_failure:
                            scoring_failures[(period, clock_window(period, clock),
                                              "AFTER_PRIOR_TEAM_SWAP" if team in prior_swap_teams else "NO_PRIOR_TEAM_SWAP",
                                              "SAME_CLOCK_BOUNDARY_CONFLICT")] += 1
                        return None, "SAME_CLOCK_SCORER_NOT_ON_EITHER_BOUNDARY"
                    boundary += 1
                else:
                    checked += 1
                    if p not in active[team]:
                        scoring_mismatch += 1
                        if scoring_failures is not None and not first_scoring_failure:
                            scoring_failures[(period, clock_window(period, clock),
                                              "AFTER_PRIOR_TEAM_SWAP" if team in prior_swap_teams else "NO_PRIOR_TEAM_SWAP",
                                              "SCORER_NOT_ACTIVE")] += 1
                        first_scoring_failure = True
            active.update(after)
            prior_swap_teams.update(after)

        for lineup in active.values():
            for p in lineup:
                totals[p] += previous

    duration = sum((period_length(period) for period in periods), ZERO)
    if any(t < 0 or t > duration for t in totals.values()) or any(
        sum(totals[p] for p in players if players[p] == team) != 5 * duration for team in teams
    ):
        raise ValueError("EXPOSURE_CONSERVATION")
    return {
        "totals": totals,
        "swaps": swaps,
        "scoring_checked": checked,
        "scoring_boundary_excluded": boundary,
        "scoring_mismatches": scoring_mismatch,
        "chain_batches": chain_batches,
    }, None


def scoring_is_consistent(outcome):
    return outcome["scoring_checked"] > 0 and outcome["scoring_mismatches"] == 0


def max_box_delta(totals, box_records):
    return max(abs(total - box_records[player][0][0]) for player, total in totals.items())


def observe_closed_loop_study(players, starters, events, periods, comparable_boxes, counts, rejections):
    """Replay one strict closed-loop failure under the fixed athlete-1 direction."""
    counts["attempted_games"] += 1
    trial = Counter()
    outcome, reason = run_hypothesis(
        players, starters, events, periods, "ATHLETE_1_IN", closed_loop_trial=trial
    )
    if trial["legal_batches"]:
        counts["first_closed_loop_batch_legal_games"] += 1
    if reason:
        rejections[reason] += 1
        return
    counts["legal_transition_games"] += 1
    if not scoring_is_consistent(outcome):
        rejections["SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
        return
    counts["scoring_consistent_games"] += 1
    if comparable_boxes is not None:
        counts["scoring_consistent_box_comparable_games"] += 1
        if max_box_delta(outcome["totals"], comparable_boxes) <= 60:
            counts["scoring_and_box_within_60s_games"] += 1


def probe(rows,boxes,plays,*,identifier,day,clock_seconds,observe_game=None):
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
    exchange_failures = {scope: {direction: Counter() for direction in DIRECTIONS} for scope in stats}
    scoring_failures = {scope: {direction: Counter() for direction in DIRECTIONS} for scope in stats}
    eligibility=Counter();excluded=Counter();paired={scope:Counter() for scope in stats}
    loop_study_counts = Counter(dict.fromkeys((
        "attempted_games", "first_closed_loop_batch_legal_games", "legal_transition_games",
        "scoring_consistent_games", "scoring_consistent_box_comparable_games",
        "scoring_and_box_within_60s_games",
    ), 0))
    loop_study_rejections = Counter()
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
        comparable_boxes = boxes_by_game[g] if minute_complete else None
        if observe_game is not None:
            observe_game(dates[g], players, starts, events[g], range(1,last+1), comparable_boxes)
        for scope,qs in (("first_quarter",[1]),("full_game_carry",list(range(1,last+1)))):
            # Require actual substitution and scoring observations in each evaluated scope.
            relevant=[group for q in qs for group in events[g].get(q,{}).values()]
            if not any(group["subs"] for group in relevant) or not any(group["scoring"] for group in relevant):
                paired[scope]["NO_SUBSTITUTION_OR_SCORING_EVIDENCE"]+=1;continue
            verdicts={}
            for direction in DIRECTIONS:
                c=stats[scope][direction];c["attempted_games"]+=1
                first_failure = Counter()
                out,reason=run_hypothesis(
                    players, starts, events[g], qs, direction, exchange_failures=first_failure,
                    scoring_failures=scoring_failures[scope][direction]
                )
                if reason:
                    exchange_failures[scope][direction].update(first_failure)
                    reasons[scope][direction][reason] += 1
                    verdicts[direction] = False
                    if scope == "full_game_carry" and direction == "ATHLETE_1_IN" and any(
                        cause == "CLOSED_LOOP" for _, _, _, cause in first_failure
                    ):
                        observe_closed_loop_study(
                            players, starts, events[g], qs, comparable_boxes, loop_study_counts,
                            loop_study_rejections,
                        )
                    continue
                c["legal_transition_games"]+=1
                for k in ("swaps","scoring_checked","scoring_boundary_excluded","scoring_mismatches","chain_batches"):c[k]+=out[k]
                clean=scoring_is_consistent(out)
                if clean:
                    c["scoring_consistent_games"]+=1
                    if out["chain_batches"]:c["scoring_consistent_chain_games"]+=1
                else:reasons[scope][direction]["SCORER_NOT_ACTIVE_OR_NO_CHECKS"]+=1
                verdicts[direction]=clean
                if scope=="full_game_carry" and minute_complete:
                    c["box_comparable_legal_games"]+=1
                    delta=max_box_delta(out["totals"], boxes_by_game[g])
                    # Whole-minute box stats have no verified rounding convention.
                    if delta<=30:c["all_players_within_30s_games"]+=1
                    if delta<=60:c["all_players_within_60s_games"]+=1
                    if clean and delta<=60:c["scoring_and_box_within_60s_games"]+=1
            label="BOTH" if all(verdicts.values()) else "ONLY_ATHLETE_1_IN" if verdicts[DIRECTIONS[0]] else "ONLY_ATHLETE_2_IN" if verdicts[DIRECTIONS[1]] else "NEITHER"
            paired[scope][label]+=1
    for scope in stats:
        if sum(paired[scope].values())!=eligibility["common_games"]:raise ValueError("DIRECTION_ACCOUNTING")
    strict_loop_games = sum(
        games for (_, _, _, cause), games in exchange_failures["full_game_carry"]["ATHLETE_1_IN"].items()
        if cause == "CLOSED_LOOP"
    )
    if (loop_study_counts["attempted_games"] != strict_loop_games
            or loop_study_counts["scoring_consistent_games"] + sum(loop_study_rejections.values()) != strict_loop_games):
        raise ValueError("CLOSED_LOOP_STUDY_ACCOUNTING")
    hypotheses = {}
    for scope in stats:
        hypotheses[scope] = {}
        for direction in DIRECTIONS:
            first_failures = exchange_failures[scope][direction]
            rejections = reasons[scope][direction]
            detail_totals = Counter()
            for (_, _, reason, _), games in first_failures.items():
                detail_totals[reason] += games
            if any(detail_totals[reason] != rejections[reason] for reason in set(EXCHANGE_REJECTION.values())):
                raise ValueError("EXCHANGE_FAILURE_ACCOUNTING")
            if sum(scoring_failures[scope][direction].values()) > stats[scope][direction]["attempted_games"]:
                raise ValueError("SCORING_FAILURE_ACCOUNTING")
            hypotheses[scope][direction] = {
                "first_scoring_failures": [
                    {"period": period, "clock_window": window, "prior_team_swap": prior,
                     "cause": cause, "games": games}
                    for (period, window, prior, cause), games in sorted(scoring_failures[scope][direction].items())
                ],
                "counts": dict(sorted(stats[scope][direction].items())),
                "rejections": dict(sorted(rejections.items())),
                "first_exchange_failures": [
                    {"period": period, "clock_window": window, "rejection": reason, "cause": cause, "games": games}
                    for (period, window, reason, cause), games in sorted(first_failures.items())
                ],
            }
    return {
        "version": VERSION,
        "scope": "SCORING_RECONCILED_GAMES_ONLY",
        "games": len(roster),
        "common_eligible_games": eligibility["common_games"],
        "full_game_box_comparable_games": eligibility["full_game_box_comparable_games"],
        "excluded_game_reasons": dict(sorted(excluded.items())),
        "hypotheses": hypotheses,
        "closed_loop_study": {
            "cohort": "ATHLETE_1_IN_FULL_GAME_FIRST_FAILURE_CLOSED_LOOP",
            "research_only": True,
            "counts": dict(sorted(loop_study_counts.items())),
            "rejections": dict(sorted(loop_study_rejections.items())),
        },
        "paired_scoring_consistency": {scope: dict(sorted(c.items())) for scope, c in paired.items()},
        "minute_tolerance_seconds": [30, 60],
        "same_clock_scoring_excluded": True,
        "same_clock_scorer_requires_boundary_membership": True,
        "max_exchanges_per_team_clock": MAX_TEAM_CLOCK_EXCHANGES,
        "period_boundary_carry_is_hypothesis": True,
        "scoring_failure_audit_is_diagnostic_only": True,
        "direction_certified": False,
        "minutes_certified": False,
        "model_authorized": False,
        "persisted_rows": 0,
    }
