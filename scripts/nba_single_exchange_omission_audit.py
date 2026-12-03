"""Research counterfactuals; never repair or authorize source substitutions."""
from collections import Counter

from nba_substitution_direction import (
    MAX_TEAM_CLOCK_EXCHANGES, max_box_delta, run_hypothesis, scoring_is_consistent,
)

DIRECTION = "ATHLETE_1_IN"
STAGES = ("legal_transition", "scoring_consistent", "box_within_60s")


def omit_one_exchange(events, failure, pair):
    """Remove one occurrence only, preserving all other teams and clocks."""
    period_events = events[failure.period]
    group = period_events[failure.clock]
    subs = list(group["subs"])
    subs.remove((failure.team, *pair))
    return {**events, failure.period: {
        **period_events, failure.clock: {**group, "subs": subs},
    }}


class SingleExchangeOmissionAudit:
    VERSION = "nba-single-exchange-omission-audit-v1"
    SCOPE = "ONE_OCCURRENCE_FROM_FIRST_FAILED_TEAM_AND_CLOCK_ONLY"
    MAX_CANDIDATES = MAX_TEAM_CLOCK_EXCHANGES

    def omission_candidates(self, events, failure):
        return [(failure.clock, pair) for pair in sorted(set(failure.changes))]

    def adjusted_events(self, events, failure, candidate):
        clock, pair = candidate
        return omit_one_exchange(events, failure._replace(clock=clock), pair)

    def observe_candidate(self, original_failure, outcome, reason, retry_failure, comparable_boxes):
        """Optional aggregate evidence observer; never chooses a candidate."""

    def __init__(self):
        self.counts = Counter(dict.fromkeys((
            "observed_games", "baseline_scoring_consistent_games", "unresolved_games",
            "attempted_games", "candidate_hypotheses", "box_comparable_games",
        ), 0))
        self.exclusions = Counter()
        self.histograms = {stage: Counter() for stage in STAGES}
        self.by_cause = Counter()
        self.rejections = Counter()

    def observe(self, _date, players, starters, events, periods, comparable_boxes):
        periods = tuple(periods)
        self.counts["observed_games"] += 1
        failures = []
        outcome, reason = run_hypothesis(
            players, starters, events, periods, DIRECTION,
            on_exchange_failure=failures.append, closed_loop_trial=Counter(),
        )
        if not reason and scoring_is_consistent(outcome):
            self.counts["baseline_scoring_consistent_games"] += 1
            return
        self.counts["unresolved_games"] += 1
        if not failures:
            self.exclusions[reason or "SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
            return
        failure = failures[0]
        if len(failure.changes) > MAX_TEAM_CLOCK_EXCHANGES:
            self.exclusions["BATCH_LIMIT"] += 1
            return
        candidates = self.omission_candidates(events, failure)
        if len(candidates) > self.MAX_CANDIDATES:
            self.exclusions["CANDIDATE_LIMIT"] += 1
            return
        self.counts["attempted_games"] += 1
        self.by_cause[failure.cause] += 1
        passing = Counter(dict.fromkeys(STAGES, 0))
        # Identical pairs produce the same adjusted input when one occurrence
        # is omitted. Count that hypothesis once; never infer record identity.
        for candidate in candidates:
            self.counts["candidate_hypotheses"] += 1
            adjusted = self.adjusted_events(events, failure, candidate)
            retry_failures = []
            trial, retry_reason = run_hypothesis(
                players, starters, adjusted, periods, DIRECTION, closed_loop_trial=Counter(),
                on_exchange_failure=retry_failures.append,
            )
            self.observe_candidate(
                failure, trial, retry_reason, retry_failures[0] if retry_failures else None,
                comparable_boxes,
            )
            if retry_reason:
                self.rejections[retry_reason] += 1
                continue
            passing["legal_transition"] += 1
            if not scoring_is_consistent(trial):
                self.rejections["SCORER_NOT_ACTIVE_OR_NO_CHECKS"] += 1
                continue
            passing["scoring_consistent"] += 1
            if comparable_boxes is not None and max_box_delta(trial["totals"], comparable_boxes) <= 60:
                passing["box_within_60s"] += 1
        if comparable_boxes is not None:
            self.counts["box_comparable_games"] += 1
        for stage in STAGES:
            if stage != "box_within_60s" or comparable_boxes is not None:
                self.histograms[stage][passing[stage]] += 1

    def report(self):
        n = self.counts["attempted_games"]
        legal = sum(k * v for k, v in self.histograms["legal_transition"].items())
        scoring = sum(k * v for k, v in self.histograms["scoring_consistent"].items())
        boxed = sum(k * v for k, v in self.histograms["box_within_60s"].items())
        if (
            self.counts["baseline_scoring_consistent_games"] + self.counts["unresolved_games"]
            != self.counts["observed_games"]
            or n + sum(self.exclusions.values()) != self.counts["unresolved_games"]
            or sum(self.by_cause.values()) != n
            or sum(self.histograms["legal_transition"].values()) != n
            or sum(self.histograms["scoring_consistent"].values()) != n
            or sum(self.histograms["box_within_60s"].values()) != self.counts["box_comparable_games"]
            or not 0 <= boxed <= scoring <= legal <= self.counts["candidate_hypotheses"]
            or scoring + sum(self.rejections.values()) != self.counts["candidate_hypotheses"]
            or self.counts["candidate_hypotheses"] > self.MAX_CANDIDATES * n
        ):
            raise ValueError("SINGLE_OMISSION_ACCOUNTING")
        return {
            "version": self.VERSION,
            "cohort": "SCORING_RECONCILED_GAMES_ONLY",
            "direction": DIRECTION,
            "scope": self.SCOPE,
            "candidate_unit": "DISTINCT_ADJUSTED_INPUT_NOT_SOURCE_RECORD_IDENTITY",
            "maximum_candidates_per_game": self.MAX_CANDIDATES,
            "legal_closed_loops_allowed_in_audit": True,
            "research_only": True,
            "source_corrections_authorized": False,
            "persisted_rows": 0,
            "counts": self.counts,
            "baseline_failure_causes": self.by_cause,
            "excluded_games": self.exclusions,
            "candidate_rejections": self.rejections,
            "games_by_passing_candidate_count": {
                stage: [
                    {"passing_candidates": k, "games": v}
                    for k, v in sorted(histogram.items())
                ]
                for stage, histogram in self.histograms.items()
            },
        }
