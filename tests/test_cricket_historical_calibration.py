import copy
import datetime as dt
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import cricket_historical_calibration as c
import cricsheet_warehouse as cw
from test_cricsheet_warehouse import item
from test_cricsheet_t20_preview import fixture,norm

DAY=dt.date(2026,5,10)
def row(day,gid,league="IPL",phase="overs_1_6",runs=0,role="batting"):
    stats={"batter_runs":runs,"boundary_fours":0,"boundary_sixes":0,"batting_delivery_events":3} if role=="batting" else {"bowler_wickets":0,"bowling_delivery_events":6,"legal_deliveries":6}
    return {"game_id":gid,"game_date":day.isoformat(),"player_id":"cricsheet:1234abcd","league":league,"roles":{role:{"totals":stats,"phases":{phase:stats}}}}
def history():
    return {DAY-dt.timedelta(days=2):[row(DAY-dt.timedelta(days=2),"a",runs=25)],
            DAY-dt.timedelta(days=1):[row(DAY-dt.timedelta(days=1),"b",runs=0)],
            DAY:[row(DAY,"c",runs=30),row(DAY,"d",runs=0)]}
class Tests(unittest.TestCase):
    def replay(self,rows):
        with patch.multiple(c,MIN_PLAYER=2,MIN_POOL=2):
            return c.walk_forward(rows,DAY)
    def test_prior_dates_and_competitions_isolated(self):
        rows=history();cases,skips,cohort=self.replay(rows)
        selected=cases[("IPL","runs_full")]
        self.assertEqual(len(selected),2)
        self.assertEqual([r["prior_n"] for r in selected],[2,2])
        self.assertEqual([r["empirical"] for r in selected],[.5,.5])
        self.assertEqual([r["pool_n"] for r in selected],[2,2])
        rows[DAY][1]["league"]="MLC"
        cases,skips,cohort=self.replay(rows)
        self.assertEqual(len(cases[("IPL","runs_full")]),1)
        self.assertEqual(skips[("MLC","runs_full")]["INSUFFICIENT_PLAYER_HISTORY"],1)
    def test_missing_phase_not_zero_and_role_exclusion(self):
        rows=history()
        rows[DAY][0]=row(DAY,"c",phase="overs_7_15",runs=0)
        rows[DAY][1]=row(DAY,"d",role="bowling")
        cases,skips,cohort=self.replay(rows)
        self.assertEqual(skips[("IPL","runs_powerplay")]["PHASE_NOT_OBSERVED"],1)
        self.assertEqual(skips[("IPL","runs_powerplay")]["ROLE_NOT_OBSERVED"],1)
        self.assertEqual(cases[("IPL","runs_full")][0]["actual"],0)
        result=c.all_summaries(cases,skips,cohort)
        self.assertIsNone(result["runs_powerplay"]["overall"]["models"]["empirical"]["brier"])
        self.assertEqual(result["runs_powerplay"]["overall"]["holdout_role_eligible_rows"],1)
    def test_coverage_threshold_and_duplicate(self):
        rows=history()
        rows[DAY-dt.timedelta(days=3)]=[row(DAY-dt.timedelta(days=3),"e",phase="overs_7_15")]
        cases,skips,_=self.replay(rows)
        self.assertEqual(skips[("IPL","runs_powerplay")]["INSUFFICIENT_PLAYER_HISTORY"],2)
        rows=history();rows[DAY].append(rows[DAY][0])
        with self.assertRaisesRegex(ValueError,"DUPLICATE"):self.replay(rows)
    def test_verified_source_hash_and_evidence(self):
        g,ps,h,e=item()
        by=c.observations([(g,ps,h,e)],dt.date(2025,1,1),dt.date(2026,12,2))
        self.assertEqual(sum(map(len,by.values())),len(ps))
        with self.assertRaisesRegex(ValueError,"SOURCE_SNAPSHOT_MISMATCH"):
            c.observations([(g,ps,"f"*64,e)],dt.date(2025,1,1),dt.date(2026,12,2))
        with self.assertRaisesRegex(ValueError,"SOURCE_SCOPE"):
            c.observations([(g,ps,h,e),(g,ps,h,e)],dt.date(2025,1,1),dt.date(2026,12,2))
    def test_scores_account_for_same_cases(self):
        cases,skips,cohort=self.replay(history())
        result=c.all_summaries(cases,skips,cohort)["runs_full"]["overall"]
        self.assertEqual(result["evaluated_player_games"],2)
        self.assertEqual(result["models"]["empirical"]["brier"],.25)
        self.assertEqual(sum(x["n"] for x in result["models"]["empirical"]["bins"]),2)
        self.assertEqual(result["status"],"INSUFFICIENT_RESEARCH_SAMPLE")
if __name__=="__main__":unittest.main()
