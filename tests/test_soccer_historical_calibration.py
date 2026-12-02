import copy
import datetime as dt
import math
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import soccer_historical_calibration as c
import openfootball_warehouse as s

DAY=dt.date(2025,9,10)
def item(day,home,away,ft,ht,league="EPL"):
    match={"league":league,"season":"2025-26","game_date":day.isoformat(),"round":"Matchday 1",
           "home_team":home,"away_team":away,"full_time":ft,"half_time":ht,
           "second_half":[a-b for a,b in zip(ft,ht)] if ht is not None else None}
    match["game_id"]=s.identity(league,match["season"],home,away)
    return match,s.validate(match)
def fixture():
    return [
        item(DAY-dt.timedelta(days=3),"Home FC","One FC",[2,1],[1,0]),
        item(DAY-dt.timedelta(days=3),"Two FC","Away FC",[3,1],[1,0]),
        item(DAY-dt.timedelta(days=2),"Home FC","Three FC",[1,0],[1,0]),
        item(DAY-dt.timedelta(days=2),"Four FC","Away FC",[2,2],[1,1]),
        item(DAY,"Home FC","Away FC",[2,2],[1,0]),
        item(DAY,"Other FC","Another FC",[5,0],[2,0]),
    ]
def replay(rows):
    with patch.multiple(c,MIN_TEAM=2,MIN_LEAGUE=2,MIN_STATE=1):
        return c.walk_forward(rows,holdout=DAY)

class SoccerCalibrationTests(unittest.TestCase):
    def test_goal_probabilities_are_normalized_and_offset_changes_outcome(self):
        equal=c.goal_probabilities(1.2,1.2)
        self.assertAlmostEqual(equal["home"],equal["away"],places=12)
        self.assertAlmostEqual(sum(equal.values()),1)
        self.assertGreater(equal["draw"],0)
        lead=c.goal_probabilities(1.2,1.2,1)
        self.assertGreater(lead["home"],equal["home"])
        self.assertLess(lead["away"],equal["away"])
        self.assertAlmostEqual(sum(c.goal_probabilities(30,30).values()),1)
        with self.assertRaisesRegex(ValueError,"GOAL_RATE_INVALID"):c.goal_probabilities(0,1)
    def test_earlier_dates_only_and_same_day_leakage(self):
        rows=fixture();cases,skips,coverage=replay(rows)
        for target in c.TARGETS:
            self.assertEqual(len(cases[target]),1)
            case=cases[target][0]
            self.assertEqual(case["league_prior_matches"],4)
            self.assertEqual(case["prior_home_venue_games"],2)
            self.assertEqual(case["prior_away_venue_games"],2)
        rows[-1]=item(DAY,"Other FC","Another FC",[0,8],[0,4])
        altered,_,_=replay(rows)
        for target in c.TARGETS:self.assertEqual(cases[target],altered[target])
        self.assertEqual(cases["full_time"][0]["outcome"],"draw")
        self.assertEqual(cases["half_time"][0]["outcome"],"home")
        self.assertEqual(cases["second_half"][0]["outcome"],"away")
        self.assertEqual(cases["halftime_conditional_full_time"][0]["observed_half_time"],[1,0])
        self.assertGreater(cases["halftime_conditional_full_time"][0]["league_goals"]["home"],cases["second_half"][0]["league_goals"]["home"])
        summary=c.all_summaries(cases,skips,coverage)
        self.assertEqual(summary["full_time"]["overall"]["evaluated_matches"],1)
        self.assertEqual(summary["full_time"]["overall"]["observed_targets"],2)
        self.assertEqual(summary["full_time"]["overall"]["evaluation_coverage"],.5)
        self.assertEqual(summary["full_time"]["by_league"]["BUNDESLIGA"]["evaluated_matches"],0)
        self.assertEqual(summary["halftime_conditional_full_time"]["timing"],"CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME")
    def test_missing_halves_not_imputed_and_coverage_gate(self):
        rows=fixture()
        rows[4]=item(DAY,"Home FC","Away FC",[0,0],None)
        cases,skip,cov=replay(rows)
        self.assertEqual(len(cases["full_time"]),1)
        for target in ("half_time","second_half","halftime_conditional_full_time"):
            self.assertEqual(len(cases[target]),0)
            self.assertEqual(skip[target]["EPL"]["TARGET_MISSING"],1)
        rows=fixture();rows[0]=item(DAY-dt.timedelta(days=3),"Home FC","One FC",[2,1],None)
        cases,skip,_=replay(rows)
        self.assertEqual(len(cases["full_time"]),1)
        self.assertEqual(len(cases["half_time"]),0)
        self.assertGreaterEqual(skip["half_time"]["EPL"]["INSUFFICIENT_VENUE_TEAM_HISTORY"],1)
    def test_observed_halftime_is_only_used_in_conditional_target(self):
        rows=fixture();before,_,_=replay(rows)
        rows[4]=item(DAY,"Home FC","Away FC",[2,2],[1,1])
        after,_,_=replay(rows)
        for target in ("full_time","half_time","second_half"):
            for model in c.MODELS:
                self.assertEqual(before[target][0][model],after[target][0][model])
        self.assertNotEqual(before["halftime_conditional_full_time"][0]["team_goals"],after["halftime_conditional_full_time"][0]["team_goals"])
    def test_duplicate_and_lineage_guards(self):
        rows=fixture()
        with self.assertRaisesRegex(ValueError,"DUPLICATE_MATCH"):replay(rows+[rows[0]])
        bad=copy.deepcopy(rows);bad[0][0]["full_time"]=[10,0]
        with self.assertRaises(ValueError):replay(bad)
        rows.append(item(DAY,"Home FC","Conflict FC",[1,0],[0,0]))
        with self.assertRaisesRegex(ValueError,"SAME_DAY_TEAM_CONFLICT"):replay(rows)
    def test_multiclass_scoring_and_missing_evidence(self):
        case={"outcome":"home","test":{"home":.5,"draw":.25,"away":.25}}
        summary=c.model_summary([case],"test")
        self.assertAlmostEqual(summary["multiclass_brier"],.375)
        self.assertAlmostEqual(summary["log_loss"],math.log(2))
        self.assertEqual(len(summary["classes"]["home"]["bins"]),10)
        self.assertEqual(sum(x["n"] for x in summary["classes"]["home"]["bins"]),1)
        self.assertIsNone(c.model_summary([],"test")["multiclass_brier"])
if __name__=="__main__":unittest.main()
