import csv
import datetime as dt
import io
import sys
import unittest
import zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import retrosheet_history_preview as r
import nflverse_warehouse as w

DAY=dt.date(2025,5,1)
GID="BOS202505010"
def stats(fields,**updates):
    return {**{k:"0" for k in fields},**{k:str(v) for k,v in updates.items()}}
def fixture():
    home=stats(r.BAT,b_pa=4,b_ab=4,b_r=1,b_h=2,b_hr=1,b_rbi=1,b_k=1)
    away=stats(r.BAT,b_pa=3,b_ab=3,b_k=2)
    hp=stats(r.PITCH,p_ipouts=3,p_bfp=3,p_k=2)
    ap=stats(r.PITCH,p_ipouts=3,p_bfp=4,p_h=2,p_hr=1,p_r=1,p_er=1,p_k=1)
    return {
        "gameinfo.csv":[{"gid":GID,"date":"20250501","season":"2025","visteam":"NYA","hometeam":"BOS","vruns":"0","hruns":"1","wteam":"BOS","lteam":"NYA","gametype":"regular","forfeit":"","suspend":""}],
        "batting.csv":[{"gid":GID,"team":"BOS","id":"testa001","stattype":"value",**home},{"gid":GID,"team":"NYA","id":"testb001","stattype":"value",**away}],
        "pitching.csv":[{"gid":GID,"team":"BOS","id":"testa001","stattype":"value",**hp},{"gid":GID,"team":"NYA","id":"testb002","stattype":"value",**ap}],
        "teamstats.csv":[{"gid":GID,"team":"BOS","stattype":"value",**home,**hp},{"gid":GID,"team":"NYA","stattype":"value",**away,**ap}]
    }
def derive(data):return r.reconcile(data,DAY,DAY)

class HistoryTest(unittest.TestCase):
    def test_reconciles_batters_pitchers_and_two_way_players(self):
        out,q=derive(fixture())
        self.assertEqual(q["verified_games"],1)
        rows=out[0][1]
        self.assertEqual(len(rows),3)
        self.assertEqual(rows[0]["stats"]["b_total_bases"],5)
        self.assertEqual(rows[0]["stats"]["p_k"],2)
        self.assertNotIn("b_h",rows[2]["stats"])
        self.assertEqual(rows[0]["row_hash"],w.digest({k:v for k,v in rows[0].items() if k!="row_hash"}))
    def test_missing_and_mismatched_totals_quarantine(self):
        d=fixture();d["batting.csv"][0]["b_h"]=""
        self.assertIn("MISSING_OR_INVALID_STAT",derive(d)[1]["rejection_reasons"])
        d=fixture();d["pitching.csv"][0]["p_k"]="1"
        self.assertIn("PLAYER_TOTAL_MISMATCH",derive(d)[1]["rejection_reasons"])
        d=fixture();d["teamstats.csv"][0]["b_r"]="2"
        self.assertIn("TEAM_SCORE_OR_OPPONENT_MISMATCH",derive(d)[1]["rejection_reasons"])
    def test_identity_and_doubleheaders(self):
        d=fixture();d["batting.csv"][0]["team"]="LAA"
        self.assertIn("TEAM_IDENTITY",derive(d)[1]["rejection_reasons"])
        d=fixture();d["gameinfo.csv"][0]["suspend"]="20250502"
        self.assertEqual(derive(d)[1]["excluded_games"]["FINAL_UNVERIFIED"],1)
        d=fixture();d["gameinfo.csv"][0]["gametype"]="exhibition"
        self.assertEqual(derive(d)[1]["excluded_games"]["GAME_TYPE"],1)
        d=fixture()
        for name in d:
            d[name].extend([{**x,"gid":"BOS202505012"} for x in d[name]])
        self.assertEqual(derive(d)[1]["verified_games"],2)
    def test_observed_postseason_types_and_allstar_exclusion(self):
        for kind in ("wildcard","divisionseries","lcs","worldseries"):
            d=fixture();d["gameinfo.csv"][0]["gametype"]=kind
            self.assertEqual(derive(d)[1]["verified_games"],1,kind)
        d=fixture();d["gameinfo.csv"][0]["gametype"]="allstar"
        self.assertEqual(derive(d)[1]["excluded_games"]["GAME_TYPE"],1)
    def test_duplicate_and_alternative_stats(self):
        d=fixture();d["batting.csv"].append(dict(d["batting.csv"][0]))
        self.assertEqual(derive(d)[1]["verified_games"],1)
        d["batting.csv"].append({**d["batting.csv"][0],"b_h":"3"})
        self.assertIn("CONFLICTING_STAT",derive(d)[1]["rejection_reasons"])
        d=fixture();d["batting.csv"].append({**d["batting.csv"][0],"stattype":"official"})
        self.assertIn("SOURCE_ALTERNATIVE_STAT",derive(d)[1]["rejection_reasons"])
    def test_zip_contract_and_simplified_files(self):
        d=fixture();raw=io.BytesIO()
        with zipfile.ZipFile(raw,"w",zipfile.ZIP_DEFLATED) as z:
            for name,rows in d.items():
                s=io.StringIO()
                fields=sorted(r.SCHEMAS[name])
                writer=csv.DictWriter(s,fieldnames=fields,extrasaction="ignore")
                writer.writeheader();writer.writerows(rows)
                z.writestr("2025/"+name,s.getvalue())
        self.assertEqual(derive(r.archive_members(raw.getvalue()))[1]["verified_games"],1)
        with self.assertRaises(ValueError):r.archive_members(b"")
if __name__=="__main__":unittest.main()
