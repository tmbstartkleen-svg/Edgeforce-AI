import io
import csv
import sys
import unittest
import zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import retrosheet_inning_preview as t
import retrosheet_warehouse as m
import retrosheet_history_preview as r
from test_retrosheet_history_preview import fixture,DAY,GID

def data():
    games,_=r.reconcile(fixture(),DAY,DAY)
    return [m.normalize(*games[0])]
def play(n,side,outcome,inning=1,runs=0,rbi=0):
    return {**{k:"0" for k in t.FLAGS},
            "gid":GID,"pn":str(n),"inning":str(inning),"vis_home":str(side),
            "batteam":"NYA" if side==0 else "BOS","pitteam":"BOS" if side==0 else "NYA",
            "batter":"testb001" if side==0 else "testa001","pitcher":"testa001" if side==0 else "testb002",
            "date":"20250501","gametype":"regular","pbp":"full","runs":str(runs),"rbi":str(rbi),
            outcome:"1","pa":"1","ab":"1"}
def plays():
    return [play(1,0,"k"),play(2,0,"k"),play(3,0,"othout"),
            play(4,1,"single"),play(5,1,"hr",runs=1,rbi=1),play(6,1,"k"),play(7,1,"othout")]
class InningTests(unittest.TestCase):
    def test_exact_role_and_metric_lineage(self):
        items=data();out,q=t.reconcile(items,plays())
        self.assertEqual(q["timeline_games"],1)
        self.assertEqual(q["quarantined_games"],0)
        self.assertEqual(q["metric_mismatches"],{})
        self.assertEqual(out[0]["parent_snapshot_hash"],items[0][2])
        rows={x["player_id"]:x["metrics"] for x in out[0]["players"]}
        both=rows["retrosheet:testa001"]
        self.assertEqual(both["b_total_bases"]["bins"],[5]+[0]*9)
        self.assertEqual(both["p_k"]["total"],2)
        self.assertNotIn("b_h",rows["retrosheet:testb002"])
        self.assertEqual(rows["retrosheet:testb002"]["p_h"]["total"],2)
    def test_extra_innings_not_regulation(self):
        rows=plays();rows[4]["inning"]="10"
        out,q=t.reconcile(data(),rows)
        result=out[0]["players"][0]["metrics"]["b_hr"]
        self.assertEqual(result["bins"],[0]*9+[1])
    def test_structural_rejections(self):
        rows=plays();rows.append(rows[-1].copy())
        self.assertIn("DUPLICATE_PLAY_NUMBER",t.reconcile(data(),rows)[1]["rejection_reasons"])
        rows=plays();rows[0]["batteam"]="BOS"
        self.assertIn("PLAY_TEAM_INVALID",t.reconcile(data(),rows)[1]["rejection_reasons"])
        rows=plays();rows[4]["runs"]="0";rows[4]["rbi"]="0"
        self.assertIn("FINAL_SCORE_MISMATCH",t.reconcile(data(),rows)[1]["rejection_reasons"])
        rows=plays();rows.pop(1)
        self.assertIn("PLAY_SEQUENCE_GAP",t.reconcile(data(),rows)[1]["rejection_reasons"])
    def test_metric_mismatches_excluded_not_imputed(self):
        rows=plays();rows[0]["k"]="0";rows[0]["othout"]="1"
        out,q=t.reconcile(data(),rows)
        self.assertEqual(q["metric_mismatches"]["p_k"],1)
        self.assertEqual(q["metric_mismatches"]["b_k"],1)
        self.assertNotIn("p_k",out[0]["players"][0]["metrics"])
        self.assertEqual(q["timeline_games"],1)
    def test_streamed_season_archive(self):
        raw=io.BytesIO();stream=io.StringIO()
        writer=csv.DictWriter(stream,fieldnames=sorted(t.REQUIRED))
        writer.writeheader();writer.writerows(plays())
        with zipfile.ZipFile(raw,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("2025plays.csv",stream.getvalue())
        self.assertEqual(t.reconcile(data(),t.plays(raw.getvalue()))[1]["timeline_games"],1)
    def test_empty_roles_are_not_fabricated(self):
        items=data();g,players,h=items[0]
        extra={"game_id":g["game_id"],"game_date":g["game_date"],"team":g["home_team"],"player_id":"retrosheet:testr001","stats":{"b_pa":0,"b_h":0}}
        extra["row_hash"]=t.w.digest(extra)
        items=[m.normalize({**g,"game_id":GID},players+[extra])]
        out,q=t.reconcile(items,plays())
        self.assertEqual(q["metrics_without_observed_role"],2)
        self.assertNotIn(extra["player_id"],{row["player_id"] for row in out[0]["players"]})
if __name__=="__main__":unittest.main()
