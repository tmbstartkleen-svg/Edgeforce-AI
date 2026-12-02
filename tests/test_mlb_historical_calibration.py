import copy
import datetime as dt
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import mlb_historical_calibration as c
import retrosheet_inning_preview as t
from test_retrosheet_inning_preview import data,plays

START=dt.date(2025,6,1)
def row(day,game,value,player="retrosheet:testa001",pa=4,inning=True):
    return {"game_id":game,"game_date":day.isoformat(),"player_id":player,
            "stats":{"b_pa":pa,"b_h":value,"b_total_bases":value,"b_hr":0,"b_k":0},
            "timed":{"b_h":{"bins":[value]+[0]*9,"total":value}} if inning else {}}
def history():
    by_day={}
    for i in range(12):
        d=START+dt.timedelta(days=i)
        by_day[d]=[row(d,"game"+str(i),i%2)]
    return by_day

class CalibrationTests(unittest.TestCase):
    def test_same_date_doubleheaders_share_strictly_prior_history(self):
        by_day=history();day=START+dt.timedelta(days=12)
        by_day[day]=[row(day,"double1",9),row(day,"double2",0)]
        next_day=day+dt.timedelta(days=1)
        by_day[next_day]=[row(next_day,"next",1)]
        with patch.object(c,"MIN_POOL",10):
            cases,skips,cohort=c.walk_forward(by_day,holdout=day)
        hits=cases["hits_full"]
        self.assertEqual(len(hits),3)
        self.assertEqual(hits[0]["prior_n"],12)
        self.assertEqual(hits[1]["prior_n"],12)
        self.assertEqual(hits[0]["population_prior_n"],12)
        self.assertEqual(hits[1]["population_prior_n"],12)
        self.assertEqual(hits[0]["empirical"],.5)
        self.assertEqual(hits[0]["population_shrunk"],hits[1]["population_shrunk"])
        self.assertEqual(hits[0]["outcome"],1)
        self.assertEqual(hits[1]["outcome"],0)
        self.assertEqual(hits[2]["prior_n"],14)
        self.assertTrue(all(x["prior_through"]<x["game_date"] for x in hits))
        result=c.summarize("hits_full",hits,skips["hits_full"],cohort["hits_full"])
        self.assertEqual(result["holdout_recorded_rows"],3)
        self.assertEqual(result["models"]["neutral"]["brier"],.25)
        self.assertEqual(result["status"],"INSUFFICIENT_RESEARCH_SAMPLE")
        self.assertEqual(result["evaluation_coverage_of_observed_targets"],1)
        self.assertEqual(len(result["models"]["population"]["bins"]),10)
    def test_missing_metric_and_role_are_never_zero_imputed(self):
        by_day=history();day=START+dt.timedelta(days=12)
        a=row(day,"missing_timeline",2,inning=False)
        b=row(day,"no_plate_appearance",0,pa=0)
        missing=row(day,"missing_target",0)
        del missing["stats"]["b_h"];missing["timed"]={}
        by_day[day]=[a,b,missing]
        with patch.object(c,"MIN_POOL",10):
            cases,skips,cohort=c.walk_forward(by_day,holdout=day)
        self.assertEqual(len(cases["hits_full"]),1)
        self.assertEqual(cases["hits_first3"],[])
        self.assertEqual(skips["hits_full"]["ROLE_NOT_OBSERVED"],1)
        self.assertEqual(skips["hits_full"]["TARGET_MISSING"],1)
        self.assertEqual(skips["hits_first3"]["TARGET_MISSING"],2)
        result=c.summarize("hits_first3",[],skips["hits_first3"],cohort["hits_first3"])
        self.assertIsNone(result["models"]["population"]["brier"])
        self.assertIsNone(result["evaluation_coverage_of_observed_targets"])
        self.assertEqual(result["holdout_role_eligible_rows"],2)
    def test_population_baseline_excludes_current_day_and_has_minimum(self):
        by_day=history();day=START+dt.timedelta(days=12)
        by_day[day]=[row(day,"target",0)]
        cases,skips,_=c.walk_forward(by_day,holdout=day)
        self.assertEqual(cases["hits_full"],[])
        self.assertEqual(skips["hits_full"]["INSUFFICIENT_POPULATION_HISTORY"],1)
        with patch.object(c,"MIN_POOL",10):
            cases,_,_=c.walk_forward(by_day,holdout=day)
        self.assertEqual(cases["hits_full"][0]["population"],.5)
        self.assertEqual(cases["hits_full"][0]["population_prior_n"],12)
    def test_population_shrinkage_formula_and_missing_prior_coverage(self):
        d=START.isoformat();target={"game_id":"g","game_date":"2025-07-01","player_id":"p"}
        case,_=c.probability_case([(d,1)]*10,[200,49],0,.5,target)
        pop=50/202
        self.assertAlmostEqual(case["population"],pop)
        self.assertAlmostEqual(case["population_shrunk"],(10+10*pop)/20)
        case,reason=c.probability_case([(d,1)]*10+[(d,None)]*5,[200,49],0,.5,target)
        self.assertIsNone(case)
        self.assertEqual(reason,"INSUFFICIENT_PLAYER_HISTORY")
        with self.assertRaisesRegex(ValueError,"TEMPORAL_LEAKAGE"):
            c.probability_case([("2025-07-01",1)]*10,[200,49],0,.5,target)
    def test_source_lineage_and_real_fixture_timeline(self):
        parents=data();timelines,_=t.reconcile(parents,plays())
        start=dt.date(2025,1,1);end=dt.date(2026,1,1)
        observed=c.observations(parents,timelines,start,end)
        rows=list(observed.values())[0]
        self.assertEqual(len(rows),3)
        batter=next(x for x in rows if x["player_id"]=="retrosheet:testa001")
        self.assertEqual(c.observed(batter,"b_h",3),(True,2))
        self.assertEqual(c.observed(batter,"p_k",3),(True,2))
        broken=copy.deepcopy(timelines);broken[0]["parent_snapshot_hash"]="f"*64
        with self.assertRaisesRegex(ValueError,"INNING_PARENT_MISMATCH"):c.observations(parents,broken,start,end)
        broken=copy.deepcopy(batter);broken["timed"]["b_h"]["bins"][0]+=1
        with self.assertRaisesRegex(ValueError,"INVALID_RECONCILED_TIMELINE"):c.observed(broken,"b_h",3)
if __name__=="__main__":unittest.main()
