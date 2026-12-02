import copy
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import nfl_archive_restore as a
import nflverse_warehouse as w
import nflverse_player_timelines as t

def fixture():
    g={"game_id":"2026_12_KC_BUF","game_date":"2026-11-29","season":2026,"week":12,"home_team":"BUF","away_team":"KC","home_score":28,"away_score":24,"espn_reference":None}
    at="2026-12-01T12:00:00+00:00";ps=[]
    for i,team,opp in [(1,"BUF","KC"),(2,"KC","BUF")]:
        row={"game_id":g["game_id"],"player_id":f"00-{i:07d}","player_name":"Fixture "+str(i),"team":team,"opponent":opp,"position":"QB","game_date":g["game_date"],"stats":{"passing_yards":i*100}}
        row["row_hash"]=w.digest(row);ps.append(row)
    snapshot=w.snapshot_hash(g,ps)
    row={"game_id":g["game_id"],"player_id":ps[0]["player_id"],"game_date":g["game_date"],"metrics":{"passing_yards":{"bins":[100]+[0]*12,"total":100}}}
    row["row_hash"]=w.digest(row)
    th=w.digest({"version":t.VERSION,"weekly":snapshot,"rows":[row["row_hash"]],"mismatch":0})
    return {"version":a.VERSION,"attribution":w.ATTRIBUTION,"license":w.LICENSE,
       "game":{**g,"source_url":w.SCHEDULE_URL,"source_sha":"a"*64,"collected_at":at,"player_count":2,"snapshot_hash":snapshot,"verification":"VERIFIED"},
       "players":[{**r,"stats":w.stable(r["stats"]),"source_url":w.asset_url(2026),"source_sha":"b"*64,"collected_at":at} for r in ps],
       "timeline_game":{"game_id":g["game_id"],"game_date":g["game_date"],"version":t.VERSION,"weekly_snapshot_hash":snapshot,"timeline_hash":th,"source_url":t.pbp_url(2026),"source_sha":"c"*64,"collected_at":at,"row_count":1,"metric_count":1,"mismatched_metrics":0,"verification":"VERIFIED"},
       "timeline_players":[{**row,"metrics":w.stable(row["metrics"])}]}

class ArchiveTests(unittest.TestCase):
    def test_exact_restore(self):
        b=fixture();raw=a.encode(b);h=a.digest(raw)
        self.assertEqual(raw,a.encode(b))
        self.assertEqual(a.restore(raw,h),{"weekly_rows":2,"timeline_rows":1,"timeline_included":True,"sqlite_restore_verified":True})
        self.assertTrue(a.archive_key(b,h).endswith(h+".json.gz"))
    def test_checksum_and_lineage(self):
        b=fixture();raw=a.encode(b)
        with self.assertRaisesRegex(ValueError,"ARCHIVE_CHECKSUM"):a.restore(raw,"f"*64)
        b["timeline_game"]["weekly_snapshot_hash"]="f"*64
        with self.assertRaisesRegex(ValueError,"TIMELINE_PROVENANCE"):a.encode(b)
    def test_missing_timeline_explicit(self):
        b=fixture();b["timeline_game"]=None
        with self.assertRaisesRegex(ValueError,"ORPHAN_TIMELINE"):a.encode(b)
        b["timeline_players"]=[]
        raw=a.encode(b);self.assertFalse(a.restore(raw,a.digest(raw))["timeline_included"])
    def test_corruption_rejected(self):
        b=fixture();b["players"][0]["stats"]='{"passing_yards":999}'
        with self.assertRaisesRegex(ValueError,"WEEKLY_ROW_HASH"):a.encode(b)
        b=fixture();b["timeline_game"]["timeline_hash"]="f"*64
        with self.assertRaisesRegex(ValueError,"TIMELINE_SNAPSHOT"):a.encode(b)
    def test_destination_fail_closed(self):
        with patch.dict(os.environ,{},clear=True):
            with self.assertRaisesRegex(ValueError,"PRIVATE_R2_DESTINATION"):a.R2()
        with patch.dict(os.environ,{"EDGEFORCE_PRIVATE_ARCHIVE_ENABLED":"true","EDGEFORCE_R2_ARCHIVE_BUCKET":"edgeforce-backups","CLOUDFLARE_ACCOUNT_ID":"a"*32},clear=True):
            with self.assertRaisesRegex(ValueError,"R2_SCOPED_CREDENTIALS"):a.R2()

if __name__=="__main__":unittest.main()
