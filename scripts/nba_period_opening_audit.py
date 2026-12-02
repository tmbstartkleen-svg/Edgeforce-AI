"""Study NBA period starts from substitutions and validate against other fields."""
from collections import Counter, defaultdict
from datetime import date
from itertools import combinations

from nba_substitution_direction import (
    exchange_structure,
    max_box_delta,
    reconcile_exchanges,
    run_hypothesis,
    scoring_is_consistent,
)

FORWARD_START = date(2026, 12, 3)
MAX_OPENINGS = 128


def replay_team(opening, batches):
    if opening is None:
        return None
    active = opening
    for changes in batches:
        active, cause = reconcile_exchanges(active, changes, study_closed_loops=True)
        if cause:
            return None
    return active


def infer_opening(roster, batches):
    """Find a unique five before any exchanges logged at the opening clock."""
    if not batches:
        return None, "NO_SUBSTITUTION_EVIDENCE"

    required, excluded = set(), set()
    last_membership = {}
    for changes in batches:
        structure, cause = exchange_structure(changes)
        if cause:
            return None, cause
        incoming, outgoing, _ = structure
        for players, leaves in ((incoming, False), (outgoing, True)):
            for player in players:
                if player in last_membership:
                    if last_membership[player] != leaves:
                        return None, "NO_FEASIBLE_LINEUP"
                else:
                    (required if leaves else excluded).add(player)
                last_membership[player] = not leaves

    # First net exits must start on court and first net entries must start off
    # court. The choices left are players never observed changing membership.
    # Replay each candidate to check every recorded exchange, including loops.
    unknown = sorted(roster - required - excluded)
    slots = 5 - len(required)
    if not 0 <= slots <= len(unknown):
        return None, "NO_FEASIBLE_LINEUP"
    candidate = None
    for index, extras in enumerate(combinations(unknown, slots)):
        if index == MAX_OPENINGS:
            return None, "SEARCH_LIMIT"
        opening = required | set(extras)
        if replay_team(opening, batches) is not None:
            if candidate is not None:
                return None, "MULTIPLE_FEASIBLE_LINEUPS"
            candidate = opening
    return (candidate, "UNIQUE_LINEUP") if candidate is not None else (None, "NO_FEASIBLE_LINEUP")


def team_batches(period_events):
    """Collect chronologically ordered exchanges, grouped by team and clock."""
    batches = defaultdict(list)
    for _, group in sorted(period_events.items(), reverse=True):
        simultaneous = defaultdict(list)
        for team, entrant, exiting in group["subs"]:
            simultaneous[team].append((entrant, exiting))
        for team, changes in simultaneous.items():
            batches[team].append(changes)
    return batches


class PeriodOpeningAudit:
    """Collect aggregate evidence on the existing validated-game cohort."""

    def __init__(self):
        self.cohorts = {
            label: {
                "counts": Counter(dict.fromkeys((
                    "games", "team_periods", "periods_with_two_unique_lineups",
                    "periods_scoring_consistent", "full_games_scoring_consistent",
                    "full_games_box_comparable", "full_games_box_within_60s",
                ), 0)),
                "opening_evidence": Counter(),
                "carry_evidence": Counter(),
                "carry_by_period": defaultdict(Counter),
                "scoring_rejections": Counter(),
            }
            for label in ("historical", "forward")
        }

    def observe(self, game_date, players, starters, events, periods, comparable_boxes):
        cohort = self.cohorts["forward" if game_date >= FORWARD_START else "historical"]
        counts = cohort["counts"]
        counts["games"] += 1
        rosters = defaultdict(set)
        for player, team in players.items():
            rosters[team].add(player)
        carry = {team: set(lineup) for team, lineup in starters.items()}
        validated = {}
        # Substitution direction was fixed before this study. Scoring events
        # and minute totals do not select lineups or supply carry evidence.
        for period in periods:
            batches = team_batches(events.get(period, {}))
            inferred = {}
            for team, roster in rosters.items():
                carried_end = replay_team(carry[team], batches[team])
                if period > 1:
                    opening, evidence = infer_opening(roster, batches[team])
                    counts["team_periods"] += 1
                    cohort["opening_evidence"][evidence] += 1
                    if evidence not in {"UNIQUE_LINEUP", "MULTIPLE_FEASIBLE_LINEUPS"}:
                        verdict = "EVIDENCE_UNAVAILABLE"
                    elif carry[team] is None:
                        verdict = "CARRIED_LINEUP_UNAVAILABLE"
                    elif carried_end is None:
                        verdict = "CARRY_CONTRADICTED"
                    elif opening is None:
                        verdict = "CARRY_COMPATIBLE_BUT_UNCERTAIN"
                    else:
                        if opening != carry[team]:
                            raise ValueError("PERIOD_OPENING_CARRY_ACCOUNTING")
                        verdict = "CARRY_CONFIRMED"
                    cohort["carry_evidence"][verdict] += 1
                    bucket = str(period) if period <= 4 else "OT"
                    cohort["carry_by_period"][bucket][verdict] += 1
                    if opening is not None:
                        inferred[team] = opening
                carry[team] = carried_end

            if period > 1 and len(inferred) == len(rosters):
                counts["periods_with_two_unique_lineups"] += 1
                outcome, reason = run_hypothesis(
                    players, inferred, events, [period], "ATHLETE_1_IN", closed_loop_trial=Counter()
                )
                if reason or not scoring_is_consistent(outcome):
                    cohort["scoring_rejections"][reason or "SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
                else:
                    counts["periods_scoring_consistent"] += 1
                    validated[period] = outcome["totals"]

        # Validate minutes only with both teams uniquely inferred in every
        # later period and all scoring validated. Q1 uses its reported starters.
        if len(validated) != len(periods) - 1:
            return
        q1, reason = run_hypothesis(
            players, starters, events, [1], "ATHLETE_1_IN", closed_loop_trial=Counter()
        )
        if reason or not scoring_is_consistent(q1):
            return
        counts["full_games_scoring_consistent"] += 1
        if comparable_boxes is not None:
            counts["full_games_box_comparable"] += 1
            totals = {
                player: q1["totals"][player] + sum(seconds[player] for seconds in validated.values())
                for player in players
            }
            if max_box_delta(totals, comparable_boxes) <= 60:
                counts["full_games_box_within_60s"] += 1

    def report(self):
        for cohort in self.cohorts.values():
            counts = cohort["counts"]
            if (sum(cohort["opening_evidence"].values()) != counts["team_periods"]
                or sum(cohort["carry_evidence"].values()) != counts["team_periods"]
                or counts["periods_scoring_consistent"] + sum(cohort["scoring_rejections"].values())
                != counts["periods_with_two_unique_lineups"]):
                raise ValueError("PERIOD_OPENING_EVIDENCE_ACCOUNTING")
        return {
            "version": "nba-period-opening-audit-v1",
            "cohort": "SCORING_RECONCILED_GAMES_ONLY",
            "direction": "ATHLETE_1_IN",
            "forward_start_date_eastern": FORWARD_START.isoformat(),
            "max_openings_per_team_period": MAX_OPENINGS,
            "box_minute_tolerance_seconds": 60,
            "research_only": True,
            "persisted_rows": 0,
            "cohorts": self.cohorts,
        }
