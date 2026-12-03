"""Compare candidate exposure outcomes and rejection locations without source repairs."""
from collections import Counter

from nba_residual_two_exchange_audit import ResidualTwoExchangeAudit
from nba_substitution_direction import max_box_delta, scoring_is_consistent

STAGES = ('scoring_consistent', 'box_within_60s')


def rejection_location(original, retry):
    if retry is None:
        return 'NON_EXCHANGE_REJECTION'
    if retry.period < original.period or (retry.period == original.period and retry.clock > original.clock):
        return 'BEFORE_ORIGINAL_CLOCK'
    if retry.period == original.period and retry.clock == original.clock:
        return 'ORIGINAL_TEAM_AND_CLOCK' if retry.team == original.team else 'OTHER_TEAM_AT_ORIGINAL_CLOCK'
    return 'AFTER_ORIGINAL_CLOCK'


class ResidualEvidenceAudit(ResidualTwoExchangeAudit):
    def __init__(self):
        super().__init__()
        self.rejection_locations = Counter()
        self.rejection_causes = Counter()
        self.outcome_histograms = {stage: Counter() for stage in STAGES}
        self.unexplained_counts = Counter(games=0, candidate_hypotheses=0)
        self.unexplained_locations = Counter()
        self.unexplained_causes = Counter()
        self._game_locations = self._game_causes = None
        self._exposures = None
        self._passing = None

    def observe(self, game_date, players, starters, events, periods, comparable_boxes):
        self._exposures = {stage: set() for stage in STAGES}
        self._passing = Counter()
        self._game_locations, self._game_causes = Counter(), Counter()
        previous = self.counts['attempted_games']
        try:
            super().observe(game_date, players, starters, events, periods, comparable_boxes)
            if self.counts['attempted_games'] != previous:
                if not self._passing['scoring_consistent']:
                    self.unexplained_counts['games'] += 1
                    self.unexplained_counts['candidate_hypotheses'] += sum(self._game_causes.values())
                    self.unexplained_locations.update(self._game_locations)
                    self.unexplained_causes.update(self._game_causes)
                for stage in STAGES:
                    if stage == 'box_within_60s' and comparable_boxes is None:
                        continue
                    key = (self._passing[stage], len(self._exposures[stage]))
                    self.outcome_histograms[stage][key] += 1
        finally:
            # Player identifiers and candidate totals are only used in memory
            # for this game and are never included in the aggregate report.
            self._exposures = self._passing = None
            self._game_locations = self._game_causes = None

    def observe_candidate(self, original_failure, outcome, reason, retry_failure, comparable_boxes):
        if reason or not scoring_is_consistent(outcome):
            location = rejection_location(original_failure, retry_failure)
            cause = reason or 'SCORER_NOT_ACTIVE_OR_NO_CHECKS'
            self.rejection_locations[location] += 1
            self.rejection_causes[cause] += 1
            self._game_locations[location] += 1
            self._game_causes[cause] += 1
            return
        signature = tuple(sorted(outcome['totals'].items()))
        self._passing['scoring_consistent'] += 1
        self._exposures['scoring_consistent'].add(signature)
        if comparable_boxes is not None and max_box_delta(outcome['totals'], comparable_boxes) <= 60:
            self._passing['box_within_60s'] += 1
            self._exposures['box_within_60s'].add(signature)

    def report(self):
        baseline = super().report()
        expected_rejections = sum(self.rejections.values())
        if (sum(self.rejection_locations.values()) != expected_rejections
                or self.rejection_causes != self.rejections
                or sum(self.unexplained_locations.values()) != self.unexplained_counts['candidate_hypotheses']
                or sum(self.unexplained_causes.values()) != self.unexplained_counts['candidate_hypotheses']
                or self.unexplained_counts['games'] != self.histograms['scoring_consistent'][0]):
            raise ValueError('RESIDUAL_EVIDENCE_ACCOUNTING')
        for stage in STAGES:
            expected_games = (self.counts['box_comparable_games'] if stage == 'box_within_60s'
                              else self.counts['attempted_games'])
            histogram = self.outcome_histograms[stage]
            if (sum(histogram.values()) != expected_games
                    or any(not 0 <= distinct <= passing or (passing > 0 and distinct == 0)
                           for passing, distinct in histogram)
                    or sum(passing * games for (passing, _), games in histogram.items())
                    != sum(passing * games for passing, games in self.histograms[stage].items())):
                raise ValueError('RESIDUAL_EVIDENCE_ACCOUNTING')
        return {
            'version': 'nba-residual-evidence-audit-v1',
            'cohort': baseline['cohort'],
            'scope': self.SCOPE,
            'research_only': True,
            'independent_source_validation': False,
            'source_corrections_authorized': False,
            'persisted_rows': 0,
            'counts': self.counts,
            'selection_counts': self.selection,
            'rejected_candidate_locations': self.rejection_locations,
            'rejected_candidate_causes': self.rejection_causes,
            'games_without_scoring_explanation': {
                'counts': self.unexplained_counts,
                'rejection_locations': self.unexplained_locations,
                'rejection_causes': self.unexplained_causes,
            },
            'exposure_equivalence': 'EXACT_TOTAL_SECONDS_FOR_EVERY_PARTICIPANT_ONLY_NOT_LINEUP_HISTORY',
            'games_by_candidate_and_exposure_count': {
                stage: [
                    {'passing_candidates': passing, 'distinct_exposure_outcomes': distinct, 'games': games}
                    for (passing, distinct), games in sorted(histogram.items())
                ] for stage, histogram in self.outcome_histograms.items()
            },
        }
