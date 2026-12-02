"""Diagnose the first unresolved exchange in the fixed-direction research replay."""
from collections import Counter

from nba_period_opening_audit import infer_opening, team_batches
from nba_substitution_direction import (
    clock_window,
    exchange_structure,
    max_box_delta,
    run_hypothesis,
    scoring_is_consistent,
)

DIRECTION = "ATHLETE_1_IN"


def membership_conflict(failure):
    """Describe violations visible from the batch's net membership changes."""
    (entrants, exits, _), _ = exchange_structure(failure.changes)
    missing_exit = bool(exits - failure.lineup)
    active_entry = bool(entrants & failure.lineup)
    if missing_exit and active_entry:
        return "OUTGOING_OFF_COURT_AND_INCOMING_ACTIVE"
    if missing_exit:
        return "OUTGOING_OFF_COURT"
    if active_entry:
        return "INCOMING_ALREADY_ACTIVE"
    return "NET_MEMBERSHIP_FITS_BUT_SEQUENCE_BLOCKED"


def branch_conflict(changes):
    incoming, outgoing = zip(*changes)
    if len(set(incoming)) == len(changes):
        return "REUSED_OUTGOING"
    if len(set(outgoing)) == len(changes):
        return "REUSED_INCOMING"
    return "REUSED_INCOMING_AND_OUTGOING"


def collapse_failed_batch_repeats(events, failure):
    """Copy just the failing clock group for an isolated counterfactual."""
    period_events = events[failure.period]
    group = period_events[failure.clock]
    other_team = [sub for sub in group["subs"] if sub[0] != failure.team]
    target_team = dict.fromkeys(sub for sub in group["subs"] if sub[0] == failure.team)
    adjusted_group = {**group, "subs": other_team + list(target_team)}
    return {**events, failure.period: {**period_events, failure.clock: adjusted_group}}


class UnresolvedExchangeAudit:
    def __init__(self):
        self.counts = Counter(dict.fromkeys((
            "attempted_games", "scoring_consistent_games", "unresolved_games",
            "unresolved_after_legal_closed_loop_games",
        ), 0))
        self.first_failures = Counter()
        self.non_exchange_failures = Counter()
        self.membership_conflicts = Counter()
        self.membership_openings = Counter()
        self.branch_conflicts = Counter()
        self.repeat_counts = Counter(dict.fromkeys((
            "attempted_games", "scoring_consistent_games", "scoring_consistent_box_comparable_games",
            "scoring_and_box_within_60s_games",
        ), 0))
        self.repeat_failures = Counter()

    def observe(self, _game_date, players, starters, events, periods, comparable_boxes):
        self.counts["attempted_games"] += 1
        failures, loop_trial = [], Counter()
        outcome, reason = run_hypothesis(
            players, starters, events, periods, DIRECTION,
            on_exchange_failure=failures.append, closed_loop_trial=loop_trial,
        )
        if not reason and scoring_is_consistent(outcome):
            self.counts["scoring_consistent_games"] += 1
            return
        self.counts["unresolved_games"] += 1
        if loop_trial["legal_batches"]:
            self.counts["unresolved_after_legal_closed_loop_games"] += 1
        if not failures:
            self.non_exchange_failures[reason or "SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
            return

        failure = failures[0]
        key = (failure.period, clock_window(failure.period, failure.clock), failure.cause)
        self.first_failures[key] += 1
        if failure.cause == "LINEUP_MEMBERSHIP_CONFLICT":
            self.membership_conflicts[membership_conflict(failure)] += 1
            roster = {player for player, team in players.items() if team == failure.team}
            batches = team_batches(events[failure.period])[failure.team]
            _, opening_evidence = infer_opening(roster, batches)
            self.membership_openings[opening_evidence] += 1
        elif failure.cause == "BRANCH_OR_JOIN":
            self.branch_conflicts[branch_conflict(failure.changes)] += 1
        elif failure.cause == "REPEATED_PAIR":
            self.repeat_counts["attempted_games"] += 1
            adjusted = collapse_failed_batch_repeats(events, failure)
            trial, retry_reason = run_hypothesis(
                players, starters, adjusted, periods, DIRECTION, closed_loop_trial=Counter()
            )
            if retry_reason or not scoring_is_consistent(trial):
                self.repeat_failures[retry_reason or "SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
            else:
                self.repeat_counts["scoring_consistent_games"] += 1
                if comparable_boxes is not None:
                    self.repeat_counts["scoring_consistent_box_comparable_games"] += 1
                    if max_box_delta(trial["totals"], comparable_boxes) <= 60:
                        self.repeat_counts["scoring_and_box_within_60s_games"] += 1

    def report(self):
        if (self.counts["scoring_consistent_games"] + self.counts["unresolved_games"]
            != self.counts["attempted_games"]
            or sum(self.first_failures.values()) + sum(self.non_exchange_failures.values())
            != self.counts["unresolved_games"]
            or sum(self.membership_conflicts.values()) != sum(self.membership_openings.values())
            or self.repeat_counts["scoring_consistent_games"] + sum(self.repeat_failures.values())
            != self.repeat_counts["attempted_games"]):
            raise ValueError("UNRESOLVED_EXCHANGE_ACCOUNTING")
        return {
            "version": "nba-unresolved-exchange-audit-v1",
            "cohort": "SCORING_RECONCILED_GAMES_ONLY",
            "direction": DIRECTION,
            "legal_closed_loops_allowed_in_audit": True,
            "research_only": True,
            "persisted_rows": 0,
            "counts": self.counts,
            "first_exchange_failures": [
                {"period": period, "clock_window": window, "cause": cause, "games": games}
                for (period, window, cause), games in sorted(self.first_failures.items())
            ],
            "non_exchange_failures": self.non_exchange_failures,
            "membership_conflicts": self.membership_conflicts,
            "opening_evidence_for_membership_conflicts": self.membership_openings,
            "branch_conflicts": self.branch_conflicts,
            "collapse_repeats_study": {
                "scope": "FIRST_FAILED_TEAM_AND_CLOCK_ONLY",
                "counts": self.repeat_counts,
                "rejections": self.repeat_failures,
            },
        }
