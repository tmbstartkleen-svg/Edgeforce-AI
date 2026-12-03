import datetime as dt
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nba_scoring_replay as r

D=dt.date(2026,11,1)
def row(g,p,d,q1=6,q2=2,q3=2,q4=2,ot=0):
    bins=[q1,0,0,0,q2,0,0,0,q3,0,0,0,q4,0,0,0,ot]
    return {"game_id":g,"player_id":p,"game_date":d.isoformat(),"metrics":{"points":{"bins":bins,"total":sum(bins)}}}
class ReplayTests(unittest.TestCase):
    def run_small(self,rows,before=D+dt.timedelta(days=10)):
        with patch.object(r,"MIN_PLAYER",1),patch.object(r,"MIN_POPULATION",1):
            return r.replay(rows,before)
    def test_prior_date_only_and_same_cohort(self):
        rows=[row(1,1,D),row(1,2,D,q1=0),row(2,1,D+dt.timedelta(days=1)),row(2,2,D+dt.timedelta(days=1),q1=0)]
        out=self.run_small(rows);q=out["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],2);self.assertEqual(q["excluded"],{"POPULATION_WARMUP":2})
        self.assertAlmostEqual(q["scores"]["population"]["brier"],.25)
        self.assertAlmostEqual(q["scores"]["personal_smoothed"]["brier"],1/9)
        self.assertEqual(q["observed_rate"],.5)
        self.assertEqual(out,self.run_small(list(reversed(rows))))
        self.assertFalse(out["model_authorized"]);self.assertFalse(out["point_in_time_certified"])
    def test_same_day_rows_never_train_each_other_and_future_excluded(self):
        rows=[row(1,1,D),row(2,1,D,q1=0),row(3,1,D+dt.timedelta(days=1))]
        out=self.run_small(rows,D+dt.timedelta(days=1))
        q=out["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],0);self.assertEqual(q["excluded"],{"POPULATION_WARMUP":2})
        self.assertIsNone(q["scores"]["population"]["brier"])
        self.assertEqual(out["date_excluded_rows"],1)
    def test_overtime_in_full_game_only_and_zero_period_observed(self):
        rows=[row(1,1,D,q1=0,q2=0,q3=0,q4=0),row(2,1,D+dt.timedelta(days=1),q1=0,q2=0,q3=0,q4=0,ot=15)]
        t=self.run_small(rows)["targets"]
        self.assertEqual(t["full_points_gt_14_5"]["observed_rate"],1)
        self.assertEqual(t["q4_points_gt_5_5"]["observed_rate"],0)
    def test_invalid_rows_and_duplicate_identity_rejected(self):
        a=row(1,1,D)
        with self.assertRaisesRegex(ValueError,"IDENTITY"):self.run_small([a,a])
        with self.assertRaisesRegex(ValueError,"IDENTITY"):self.run_small([a,row(1,2,D+dt.timedelta(days=1))])
        a["metrics"]["points"]["total"]+=1
        with self.assertRaisesRegex(ValueError,"POINTS"):self.run_small([a])
    def test_player_warmup_distinct_from_population(self):
        rows=[row(1,1,D),row(2,2,D+dt.timedelta(days=1))]
        q=self.run_small(rows)["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["excluded"],{"PLAYER_WARMUP":1,"POPULATION_WARMUP":1})
    def test_recent_history_decay_and_same_cohort(self):
        before=D+dt.timedelta(days=60)
        rows=[row(1,1,D,q1=0),row(2,1,D+dt.timedelta(days=14),q1=6),row(3,1,D+dt.timedelta(days=28),q1=6)]
        with patch.object(r,"MIN_PLAYER",2),patch.object(r,"MIN_POPULATION",2):
            a=r.replay(rows,before)
            self.assertEqual(a,r.replay(list(reversed(rows)),before))
        q=a["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],1)
        self.assertAlmostEqual(q["mean_recent_effective_games"],.75)
        self.assertAlmostEqual(q["scores"]["recent_smoothed"]["mean_probability"],1.5/2.75)
        self.assertAlmostEqual(q["scores"]["personal_smoothed"]["mean_probability"],.5)
        self.assertGreater(q["recent_skill_vs_personal"]["recent_smoothed"],0)
        self.assertAlmostEqual(q["scores"]["recent_population_shrunk"]["mean_probability"],3/5.75)
        self.assertAlmostEqual(q["scores"]["recent_smoothed"]["brier"],(1.5/2.75-1)**2)
    def test_recent_same_date_no_leakage_and_long_absence(self):
        rows=[row(1,1,D,q1=0),row(2,1,D+dt.timedelta(days=14),q1=6),row(3,1,D+dt.timedelta(days=14),q1=0)]
        out=self.run_small(rows,D+dt.timedelta(days=15))
        q=out["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],2)
        self.assertAlmostEqual(q["scores"]["recent_smoothed"]["mean_probability"],1/2.5)
        self.assertAlmostEqual(q["mean_recent_effective_games"],.5)
        self.assertEqual(r.decay_history((D,8.,4.),D+dt.timedelta(days=42)),(1.,.5))
        self.assertEqual(r.decay_history(None,D),(0.,0.))
        with self.assertRaisesRegex(ValueError,"RECENT_HISTORY_ORDER"):r.decay_history((D,1.,1.),D-dt.timedelta(days=1))
    def test_missing_replay_has_null_recent_metrics(self):
        q=self.run_small([row(1,1,D)])["targets"]["q1_points_gt_5_5"]
        self.assertIsNone(q["mean_recent_effective_games"])
        self.assertIsNone(q["scores"]["recent_smoothed"]["brier"])
        self.assertIsNone(q["recent_skill_vs_personal"]["recent_smoothed"])
    def test_frozen_champion_and_new_date_shadow(self):
        rows=[row(1,1,D,q1=0),row(2,1,D+dt.timedelta(days=14),q1=6),row(3,1,D+dt.timedelta(days=28),q1=6)]
        with patch.object(r,"MIN_PLAYER",2),patch.object(r,"MIN_POPULATION",2),patch.object(r,"SHADOW_START",D+dt.timedelta(days=28)):
            t=r.replay(rows,D+dt.timedelta(days=29))["targets"]
        q=t["q1_points_gt_5_5"]
        self.assertEqual(q["shadow"]["champion"],"personal_smoothed")
        self.assertEqual(q["shadow"]["evaluations"],1)
        self.assertEqual(t["q2_points_gt_5_5"]["shadow"]["champion"],"population_shrunk")
        self.assertAlmostEqual(q["scores"]["prior_recent_blend"]["mean_probability"],.75*.5+.25*3/5.75)
        self.assertAlmostEqual(q["shadow"]["scores"]["prior_recent_blend"]["brier"],q["scores"]["prior_recent_blend"]["brier"])
        self.assertFalse(q["shadow"]["automatic_promotion"])
        self.assertFalse(q["shadow"]["point_in_time_certified"])
        self.assertEqual(q["shadow"]["status"],"INSUFFICIENT_NEW_DATE_EVIDENCE")
    def test_shadow_ignores_selection_history_but_retains_training(self):
        rows=[row(1,1,D),row(2,1,D+dt.timedelta(days=1)),row(3,1,D+dt.timedelta(days=2),q1=0)]
        with patch.object(r,"SHADOW_START",D+dt.timedelta(days=2)):
            q=self.run_small(rows)["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],2)
        self.assertEqual(q["shadow"]["evaluations"],1)
        self.assertEqual(q["shadow"]["observed_rate"],0)
        self.assertAlmostEqual(q["shadow"]["scores"]["personal_smoothed"]["brier"],.75**2)
    def test_shadow_empty_does_not_promote_or_fabricate_scores(self):
        q=self.run_small([row(1,1,D),row(2,1,D+dt.timedelta(days=1))])["targets"]["q1_points_gt_5_5"]
        self.assertEqual(q["evaluations"],1)
        self.assertEqual(q["shadow"]["evaluations"],0)
        self.assertIsNone(q["shadow"]["scores"]["personal_smoothed"]["brier"])
        self.assertTrue(all(v is None for v in q["shadow"]["brier_skill_vs_champion"].values()))
    def test_recent_window_challengers_use_ten_strictly_prior_appearances(self):
        rows=[row(i+1,1,D+dt.timedelta(days=i),q1=0 if i<5 else 6) for i in range(11)]
        with patch.object(r,"MIN_PLAYER",1),patch.object(r,"MIN_POPULATION",1),patch.object(r,"SHADOW_START",D+dt.timedelta(days=10)):
            out=r.replay(rows,D+dt.timedelta(days=11))
            self.assertEqual(out,r.replay(list(reversed(rows)),D+dt.timedelta(days=11)))
        w=out["targets"]["q1_points_gt_5_5"]["recent_window_shadow"]
        self.assertEqual(w["evaluations"],1)
        self.assertAlmostEqual(w["scores"]["last5_smoothed"]["brier"],(6/7-1)**2)
        self.assertAlmostEqual(w["scores"]["last10_smoothed"]["brier"],(.5-1)**2)
        self.assertAlmostEqual(w["scores"]["recent_window_blend"]["brier"],(.5*.5+.25*6/7+.25*.5-1)**2)
        self.assertFalse(w["automatic_promotion"])
        self.assertFalse(w["point_in_time_certified"])
    def test_recent_window_skips_ambiguous_same_day_prior(self):
        rows=[row(i+1,1,D+dt.timedelta(days=i//2)) for i in range(10)]
        rows.append(row(11,1,D+dt.timedelta(days=6)))
        with patch.object(r,"MIN_PLAYER",1),patch.object(r,"MIN_POPULATION",1),patch.object(r,"SHADOW_START",D+dt.timedelta(days=6)):
            w=r.replay(rows,D+dt.timedelta(days=7))["targets"]["q1_points_gt_5_5"]["recent_window_shadow"]
        self.assertEqual(w["evaluations"],0)
        self.assertEqual(w["excluded"],{"AMBIGUOUS_PRIOR_DATE_ORDER":1})
        self.assertIsNone(w["scores"]["last5_smoothed"]["brier"])
    def test_recent_window_missing_history_has_no_scores(self):
        rows=[row(1,1,D),row(2,1,D+dt.timedelta(days=1))]
        with patch.object(r,"SHADOW_START",D+dt.timedelta(days=1)):
            w=self.run_small(rows)["targets"]["q1_points_gt_5_5"]["recent_window_shadow"]
        self.assertEqual(w["evaluations"],0)
        self.assertEqual(w["excluded"],{"FEWER_THAN_TEN_PRIOR_APPEARANCES":1})
        self.assertIsNone(w["scores"]["last10_smoothed"]["brier"])
if __name__=="__main__":unittest.main()
