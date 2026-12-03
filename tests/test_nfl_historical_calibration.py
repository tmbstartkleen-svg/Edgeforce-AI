import datetime as dt
import sys
import unittest
from unittest.mock import patch
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nflverse_warehouse as w
import nfl_historical_calibration as c

PID="00-0000001"
D=dt.date(2026,10,1)
END=D+dt.timedelta(days=30)
def game(n,day=None,pid=PID,stat=None,position="QB"):
    date=day or D+dt.timedelta(days=n)
    gid=f"2026_{n:02d}_KC_BUF"
    g={"game_id":gid,"game_date":date.isoformat(),"home_team":"BUF","away_team":"KC"}
    r={"game_id":gid,"player_id":pid,"player_name":"Fixture Player","team":"BUF","opponent":"KC","position":position,"game_date":date.isoformat(),"stats":{"passing_yards":n*10} if stat is None else stat}
    r["row_hash"]=w.digest(r)
    return g,r
def fixture(n=12):
    games={};players={}
    for i in range(n):
        g,r=game(i)
        games[g["game_id"]]=g;players[g["game_id"]]=[r]
    return games,players

class CalibrationTests(unittest.TestCase):
    def test_walk_forward_uses_only_earlier_games(self):
        g,p=fixture()
        cases,skips=c.walk_forward(g,p,D,END)
        rows=cases["passing_yards"]
        self.assertEqual(len(rows),2)
        a=rows[0]
        self.assertEqual(a["n"],10)
        self.assertEqual(a["mean"],45)
        self.assertEqual(a["last"],90)
        self.assertEqual(a["benchmark"],45.5)
        self.assertEqual(a["actual"],100)
        self.assertEqual(a["empirical"],.5)
        self.assertEqual(a["smoothed"],.5)
        self.assertLess(a["prior_through"],a["game_date"])
        self.assertEqual(skips["passing_yards"]["INSUFFICIENT_HISTORY"],9)
        self.assertEqual(skips["passing_yards"]["PRIOR_ROLE_NOT_ELIGIBLE"],1)
    def test_future_changes_cannot_change_earlier_case(self):
        g,p=fixture()
        before=c.walk_forward(g,p,D,END)[0]["passing_yards"][0]
        _,r=game(11,stat={"passing_yards":999})
        p[r["game_id"]]=[r]
        after=c.walk_forward(g,p,D,END)[0]["passing_yards"][0]
        self.assertEqual(before,after)
    def test_missing_values_and_zero_are_distinct(self):
        g,p=fixture(13)
        _,r=game(2,stat={});p[r["game_id"]]=[r]
        _,r=game(11,stat={});p[r["game_id"]]=[r]
        _,r=game(12,stat={"passing_yards":0});p[r["game_id"]]=[r]
        cases,skips=c.walk_forward(g,p,D,END)
        a=cases["passing_yards"]
        self.assertEqual(len(a),1)
        self.assertEqual(a[0]["actual"],0)
        self.assertEqual(a[0]["n"],10)
        self.assertEqual(a[0]["recorded_window"],12)
        self.assertEqual(skips["passing_yards"]["TARGET_METRIC_MISSING"],1)
    def test_coverage_and_prior_role(self):
        prior=[game(i)[1] for i in range(20)]
        for i in range(5):
            prior[i]=game(i,stat={})[1]
        r=game(20)[1]
        self.assertEqual(c.one_case(r,"passing_yards",prior)[1],"INSUFFICIENT_HISTORY")
        prior=[game(i)[1] for i in range(10)]
        r=game(10,position="WR")[1]
        self.assertIsNotNone(c.one_case(r,"passing_yards",prior)[0])
        prior[-1]=game(9,position="WR")[1]
        self.assertEqual(c.one_case(r,"passing_yards",prior)[1],"PRIOR_ROLE_NOT_ELIGIBLE")
    def test_integrity_and_same_day_guards(self):
        g,p=fixture()
        row=p["2026_00_KC_BUF"][0]
        p["2026_00_KC_BUF"].append(row)
        with self.assertRaisesRegex(ValueError,"INVALID_PLAYER_GAME"):
            c.walk_forward(g,p,D,END)
        g,p=fixture()
        g2,r=game(12,day=D+dt.timedelta(days=11));g[g2["game_id"]]=g2;p[r["game_id"]]=[r]
        with self.assertRaisesRegex(ValueError,"MULTIPLE_PLAYER_GAMES_SAME_DAY"):
            c.walk_forward(g,p,D,END)
        g,p=fixture()
        p["2026_00_KC_BUF"][0]["stats"]["passing_yards"]=999
        with self.assertRaisesRegex(ValueError,"WEEKLY_ROW_HASH"):
            c.walk_forward(g,p,D,END)
    def test_scoring_and_reliability(self):
        rows=[{"empirical":.8,"outcome":1},{"empirical":.2,"outcome":0}]
        s=c.probability_summary(rows,"empirical")
        self.assertAlmostEqual(s["brier"],.04)
        self.assertAlmostEqual(s["log_loss"],-__import__("math").log(.8))
        self.assertAlmostEqual(s["ece"],.2)
        self.assertEqual(sum(b["n"] for b in s["bins"]),2)
        self.assertEqual(c.probability_summary(rows,"neutral")["brier"],.25)
        self.assertIsNone(c.probability_summary([],"neutral")["brier"])
        self.assertTrue(c.probability_summary([{"empirical":0,"outcome":1}],"empirical")["log_loss"]<20)
        g,p=fixture()
        cases,skips=c.walk_forward(g,p,D,END)
        summary=c.summarize(cases["passing_yards"],skips["passing_yards"])
        self.assertEqual(summary["status"],"INSUFFICIENT_RESEARCH_SAMPLE")
        self.assertEqual(summary["distinct_games"],2)
        self.assertEqual(summary["nominal_80pct_interval_coverage"],0)
        self.assertGreater(summary["mean_absolute_error"],summary["last_observation_mae"])

    def test_recent_window_comparison_uses_same_prior_threshold(self):
        g,p=fixture()
        cases,skips=c.walk_forward(g,p,D,END)
        a=cases["passing_yards"][0]
        self.assertAlmostEqual(a["last5_smoothed"],6/7)
        self.assertAlmostEqual(a["last10_smoothed"],.5)
        self.assertAlmostEqual(a["recent_window_blend"],.5*.5+.25*6/7+.25*.5)
        with patch.object(c,"SHADOW_START",D+dt.timedelta(days=10)):
            s=c.recent_window_shadow(cases["passing_yards"])
        self.assertEqual(s["evaluations"],2)
        self.assertEqual(s["distinct_games"],2)
        self.assertEqual(s["status"],"INSUFFICIENT_NEW_DATE_EVIDENCE")
        self.assertFalse(s["automatic_promotion"])
        self.assertFalse(s["point_in_time_certified"])
        self.assertIsNotNone(s["scores"]["last5_smoothed"]["brier"])
    def test_missing_recent_stat_cannot_be_replaced_by_older_game(self):
        prior=[game(i)[1] for i in range(12)]
        prior[-1]=game(11,stat={})[1]
        a,reason=c.one_case(game(12)[1],"passing_yards",prior)
        self.assertIsNone(reason)
        self.assertIsNone(a["last5_smoothed"])
        self.assertIsNone(a["last10_smoothed"])
        self.assertIsNone(a["recent_window_blend"])
        with patch.object(c,"SHADOW_START",D):
            s=c.recent_window_shadow([a])
        self.assertEqual(s["evaluations"],0)
        self.assertEqual(s["excluded_missing_recent_history"],1)
        self.assertIsNone(s["scores"]["smoothed"]["brier"])
    def test_shadow_excludes_pre_registration_history(self):
        g,p=fixture()
        rows=c.walk_forward(g,p,D,END)[0]["passing_yards"]
        s=c.recent_window_shadow(rows)
        self.assertEqual(s["evaluations"],0)
        self.assertIsNone(s["brier_skill_vs_smoothed"]["last5_smoothed"])

if __name__=="__main__":unittest.main()
