import copy
import datetime as dt
import json
import math
import sqlite3
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import prospective_nfl_research as p

NOW=dt.datetime(2026,12,2,13,tzinfo=p.UTC)
def source_row(day,week=1,home="KC",away="BUF",score=None,time="13:00",location="Home"):
    h,a=score if score is not None else (None,None)
    return {"game_id":f"2026_{week:02d}_{away}_{home}","season":"2026","week":str(week),"game_type":"REG",
            "gameday":day,"gametime":time,"home_team":home,"away_team":away,"location":location,
            "home_score":"" if h is None else str(h),"away_score":"" if a is None else str(a),
            "result":"" if h is None else str(h-a),"total":"" if h is None else str(h+a)}
def schedule():
    return [source_row("2026-11-22",11,score=(28,10)),
            source_row("2026-11-29",12,home="BUF",away="KC",score=(17,17)),
            source_row("2026-12-06",13)]
class LocalDB:
    def __init__(self):
        self.db=sqlite3.connect(":memory:");self.db.row_factory=sqlite3.Row
        self.reads=0;self.writes=0
    def capacity(self,**kwargs):return {"pilot_bytes":1000,"account_bytes":2000}
    def sql(self,batch,estimate=0):
        out=[]
        with self.db:
            for sql,params in batch:
                c=self.db.execute(sql,params);rows=[dict(r) for r in c.fetchall()] if c.description else []
                self.reads+=len(rows);self.writes+=max(0,c.rowcount);out.append({"results":rows})
        return out
    def close(self):self.db.close()

def estimates(games,at):
    with patch.object(p,"MIN_HISTORY",2),patch.object(p,"MIN_TEAM_GAMES",2):
        return p.candidates(games,"a"*64,p.iso(at))[0]

def dynamic_payload():
    now=dt.datetime.now(p.UTC)
    past=(now.astimezone(p.ET).date()-dt.timedelta(days=8)).isoformat()
    past2=(now.astimezone(p.ET).date()-dt.timedelta(days=7)).isoformat()
    future=(now.astimezone(p.ET).date()+dt.timedelta(days=3)).isoformat()
    rows=[source_row(past,11,score=(28,10)),source_row(past2,12,home="BUF",away="KC",score=(17,17)),source_row(future,13)]
    games,_=p.normalize(rows,now)
    return games,estimates(games,now)[0]

class ProspectiveTests(unittest.TestCase):
    def test_eastern_schedule_and_strict_previous_day_history(self):
        rows=schedule()
        rows.append(source_row("2026-12-02",14,home="NYJ",away="NE",score=(10,14)))
        rows.append(source_row("2026-12-03",15,home="ATL",away="NO",score=(10,7)))
        g,q=p.normalize(rows,NOW)
        self.assertEqual(len(g),3)
        self.assertEqual(q["SAME_DAY_OR_FUTURE_SCORE_EXCLUDED"],2)
        self.assertEqual(g["2026_13_BUF_KC"]["kickoff"],"2026-12-06T18:00:00Z")
        self.assertEqual(p.outcome([17,17]),"tie")
        es=estimates(g,NOW)
        self.assertEqual(len(es),1)
        e=es[0]
        self.assertEqual(e["history_games"],2)
        self.assertEqual(e["history_through"],"2026-11-29")
        self.assertAlmostEqual(sum(e["model"].values()),1)
        self.assertAlmostEqual(sum(e["baseline"].values()),1)
        self.assertGreater(e["model"]["tie"],0)
        self.assertTrue(e["research_only"])
    def test_quarantine_duplicate_partial_score_and_lead_time(self):
        rows=schedule();rows.append(copy.deepcopy(rows[-1]))
        g,q=p.normalize(rows,NOW)
        self.assertNotIn("2026_13_BUF_KC",g)
        self.assertEqual(q["DUPLICATE_FIXTURE"],1)
        rows=schedule();rows[0]["total"]="999"
        g,q=p.normalize(rows,NOW)
        self.assertEqual(q["SCORE_RECONCILIATION"],1)
        g,_=p.normalize(schedule(),NOW)
        near=dt.datetime(2026,12,6,17,tzinfo=p.UTC)
        self.assertEqual(estimates(g,near),[])
    def test_server_lock_and_first_estimate_immutable(self):
        db=LocalDB()
        try:
            games,e=dynamic_payload()
            db.sql([(s,[]) for s in p.SCHEMA])
            first=p.estimate_row(db,e)
            self.assertIsNotNone(first)
            self.assertEqual(p.validate_estimate(first),e)
            changed={**e,"source_sha":"b"*64}
            self.assertEqual(p.estimate_row(db,changed),first)
            late={**e,"game_id":"2026_14_NE_NYJ","kickoff":p.iso(dt.datetime.now(p.UTC)-dt.timedelta(minutes=1))}
            self.assertIsNone(p.estimate_row(db,late))
            self.assertEqual(db.db.execute("SELECT count(*) FROM prospective_nfl_estimates").fetchone()[0],1)
            tampered={**first,"payload":json.dumps(changed)}
            with self.assertRaisesRegex(ValueError,"ESTIMATE_HASH"):p.validate_estimate(tampered)
        finally:db.close()
    def test_settlement_corrections_and_schedule_change(self):
        db=LocalDB()
        try:
            db.sql([(s,[]) for s in p.SCHEMA])
            games,_=p.normalize(schedule(),NOW)
            e=estimates(games,NOW)[0]
            # Seed a historical locked row; production insertion uses DB clock.
            g={**games[e["game_id"]],"score":[24,14]}
            now=dt.datetime.now(p.UTC)
            kickoff=now-dt.timedelta(days=2)
            e={**e,"kickoff":p.iso(kickoff),"game_date":kickoff.astimezone(p.ET).date().isoformat(),
               "source_fetched_at":p.iso(kickoff-dt.timedelta(days=2)),
               "history_through":(kickoff-dt.timedelta(days=3)).astimezone(p.ET).date().isoformat()}
            g={**g,"kickoff":e["kickoff"],"game_date":e["game_date"]}
            locked=p.iso(p.parse_time(e["source_fetched_at"])+dt.timedelta(minutes=1))
            row={"game_id":e["game_id"],"version":p.VERSION,"kickoff":e["kickoff"],"locked_at":locked,"payload_sha":p.w.digest(e),"payload":p.w.stable(e)}
            db.db.execute("INSERT INTO prospective_nfl_estimates VALUES(?,?,?,?,?,?)",tuple(row[k] for k in ("game_id","version","kickoff","locked_at","payload_sha","payload")));db.db.commit()
            out=p.outcome_payload(row,g,"b"*64)
            first=p.publish_outcome(db,out)
            same=p.publish_outcome(db,{**out,"source_sha":"c"*64})
            self.assertEqual(first,same)
            revised=p.outcome_payload(row,{**g,"score":[14,24]},"d"*64)
            p.publish_outcome(db,revised)
            self.assertEqual(db.db.execute("SELECT count(*) FROM prospective_nfl_outcomes").fetchone()[0],2)
            self.assertIsNone(p.outcome_payload(row,{**g,"kickoff":p.iso(now)},"e"*64))
            bad={**first,"payload":p.w.stable({**out,"source_sha":"f"*64})}
            with self.assertRaisesRegex(ValueError,"OUTCOME_HASH"):p.validate_outcome(bad)
            receipt={};p.collect(db,{e["game_id"]:{**g,"score":[14,24]}},[],"d"*64,receipt)
            self.assertEqual(receipt["accuracy"]["evaluated_games"],1)
            self.assertEqual(receipt["accuracy"]["outcomes"],{"away":1})
            self.assertEqual(receipt["new_outcomes"],0)
            changed={};p.collect(db,{e["game_id"]:{**g,"location":"Neutral"}},[],"d"*64,changed)
            self.assertEqual(changed["accuracy"]["evaluated_games"],0)
            self.assertEqual(changed["unscored"],{"SCHEDULE_IDENTITY_CHANGED":1})
        finally:db.close()
    def test_three_way_accuracy_and_no_synthetic_results(self):
        e={"model":{"home":.6,"away":.35,"tie":.05},"baseline":{"home":.45,"away":.5,"tie":.05}}
        result=p.summarize([(e,"home"),(e,"tie")])
        expected=((.6-1)**2+.35**2+.05**2+.6**2+.35**2+(.05-1)**2)/2
        self.assertAlmostEqual(result["model"]["multiclass_brier"],expected)
        self.assertAlmostEqual(result["model"]["log_loss"],-(math.log(.6)+math.log(.05))/2)
        self.assertIsNone(p.summarize([])["model"]["multiclass_brier"])
        self.assertEqual(result["status"],"INSUFFICIENT_PROSPECTIVE_SAMPLE")
    def test_main_only_and_source_download_precedes_lock(self):
        with patch.dict(p.os.environ,{"PROSPECTIVE_NFL_MODE":"collect","GITHUB_REF":"refs/pull/1/merge"}),patch.object(p.Path,"write_text"),patch.object(p.w,"download") as download:
            with self.assertRaisesRegex(ValueError,"MAIN_ONLY_COLLECTION"):p.main()
            download.assert_not_called()

if __name__=="__main__":unittest.main()
