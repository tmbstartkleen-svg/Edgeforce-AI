import copy
import datetime as dt
import io
import json
import sys
import unittest
import zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import cricsheet_t20_preview as c

TODAY=dt.date(2026,12,2);CUTOFF=TODAY-dt.timedelta(days=729)
def delivery(batter,non,bowler,run=0,extras=None,wickets=None,non_boundary=False):
    e=extras or {}
    d={"batter":batter,"non_striker":non,"bowler":bowler,"runs":{"batter":run,"extras":sum(e.values()),"total":run+sum(e.values())}}
    if e:d["extras"]=e
    if wickets:d["wickets"]=wickets
    if non_boundary:d["runs"]["non_boundary"]=True
    return d
def fixture():
    a=["A"+str(x) for x in range(11)];b=["B"+str(x) for x in range(11)]
    reg={name:f"{n+1:08x}" for n,name in enumerate(a+b)}
    overs=[{"over":n,"deliveries":[delivery(a[0],a[1],b[2+n%5]) for _ in range(6)]} for n in range(20)]
    # One run in first innings, one wide plus a legal run in the chase.
    overs[0]["deliveries"][0]=delivery(a[0],a[1],b[2],1)
    return {"meta":{"data_version":"1.3.0","revision":1},
        "info":{"dates":["2026-05-01"],"match_type":"T20","team_type":"club","gender":"male","overs":20,"balls_per_over":6,
            "event":{"name":"Indian Premier League"},"teams":["A","B"],"players":{"A":a,"B":b},"registry":{"people":reg},
            "outcome":{"winner":"B","by":{"wickets":10}}},
        "innings":[{"team":"A","overs":overs},{"team":"B","target":{"overs":20,"runs":2},
            "overs":[{"over":0,"deliveries":[delivery(b[0],b[1],a[2],extras={"wides":1}),delivery(b[0],b[1],a[2],1)]}]}]}
def norm(f):return c.normalize("12345",f,"IPL",CUTOFF,TODAY)
def archive(f,extra=None):
    out=io.BytesIO()
    with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED) as z:
        z.writestr("README.txt","Source fixture notice")
        z.writestr("12345.json",json.dumps(f))
        if extra:z.writestr(extra,"unexpected")
    return out.getvalue()
class Tests(unittest.TestCase):
    def test_roles_and_phases(self):
        m=norm(fixture())
        self.assertEqual(m["innings"][0]["legal_deliveries"],120)
        self.assertEqual(m["innings"][1]["legal_deliveries"],1)
        self.assertEqual(m["innings"][1]["delivery_events"],2)
        p={x["name"]:x for x in m["players"]}
        self.assertEqual(p["A0"]["roles"]["batting"]["totals"]["batter_runs"],1)
        self.assertEqual(len(p["A0"]["roles"]["batting"]["phases"]),3)
        self.assertNotIn("A1",p)
        self.assertEqual(p["A2"]["roles"]["bowling"]["totals"]["legal_deliveries"],1)
        self.assertEqual(p["B0"]["roles"]["batting"]["totals"]["batting_delivery_events"],2)
        self.assertEqual(set(p["B0"]["roles"]["batting"]["phases"]),{"overs_1_6"})
    def test_boundary_and_dismissal_attribution(self):
        f=fixture()
        o=f["innings"][0]["overs"][0]["deliveries"]
        o[0]=delivery("A0","A1","B2",4,non_boundary=True)
        o[1]=delivery("A0","A1","B2",wickets=[{"kind":"run out","player_out":"A1"}])
        # Replace dismissed nonstriker in all subsequent deliveries.
        for over in f["innings"][0]["overs"]:
            for d in over["deliveries"]:
                if d is not o[1]:d["non_striker"]="A3"
        f["innings"][1]["target"]["runs"]=5
        f["innings"][1]["overs"][0]["deliveries"]=[delivery("B0","B1","A2",6)]
        m=norm(f)
        p={x["name"]:x for x in m["players"]}
        self.assertEqual(p["A0"]["roles"]["batting"]["totals"]["boundary_fours"],0)
        self.assertEqual(m["innings"][0]["wickets"],1)
        self.assertEqual(m["innings"][0]["bowler_wickets"],0)
    def test_quarantine_and_missing_dates(self):
        for reason,mutate in [
            ("PLAYER_IDENTITY",lambda f:f["info"]["registry"]["people"].update(A0="invalid")),
            ("FINAL_RESULT_MISMATCH",lambda f:f["info"]["outcome"]["by"].update(wickets=9)),
            ("DELIVERY_RUNS",lambda f:f["innings"][0]["overs"][0]["deliveries"][0]["runs"].update(total=10)),
            ("REVISED_TARGET",lambda f:f["innings"][1]["target"].update(overs=10)),
            ("DELIVERY_AFTER_COMPLETION",lambda f:f["innings"][1]["overs"][0]["deliveries"].append(delivery("B0","B1","A2",1))),
            ("UNSUPPORTED_OUTCOME",lambda f:f["info"]["outcome"].update(method="D/L")),
        ]:
            f=fixture();mutate(f)
            with self.subTest(reason=reason),self.assertRaisesRegex(c.Reject,reason):norm(f)
        f=fixture();f["info"]["dates"]=[TODAY.isoformat()]
        self.assertIsNone(norm(f))
    def test_archive_scope_and_receipt(self):
        r=c.preview(archive(fixture()),"IPL",CUTOFF,TODAY)
        self.assertEqual(r["quality"]["accepted_games"],1)
        self.assertEqual(r["quality"]["player_game_rows"],8)
        self.assertEqual(r["notices"][0]["name"],"README.txt")
        self.assertEqual(len(r["evaluation_digest"]),64)
        with self.assertRaisesRegex(c.Reject,"UNEXPECTED_ARCHIVE_MEMBER"):
            c.preview(archive(fixture(),"../other.json"),"IPL",CUTOFF,TODAY)
if __name__=="__main__":unittest.main()
