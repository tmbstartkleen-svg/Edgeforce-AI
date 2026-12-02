import datetime as dt
import io
import json
import sys
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
import college_source_contract as c

DAY=dt.date(2026,12,2)
START="2026-12-01T20:00:00Z"
def schedule(product):
    row={"id":123,"season":2026,"seasonType":"regular","startDate":START,"homeTeam":"Fixture Home","awayTeam":"Fixture Away","homePoints":21,"awayPoints":14}
    return [{**row,"homeId":1,"awayId":2,"week":13,"completed":True,"startTimeTBD":False}] if product=="cfb" else [{**row,"homeTeamId":1,"awayTeamId":2,"status":"final","startTimeTbd":False}]
def cfb_boxes():
    return [{"id":123,"teams":[{"team":"Fixture Home","points":21,"homeAway":"home","categories":[{"name":"passing","types":[{"name":"YDS","athletes":[{"id":"10","name":"Fixture QB","stat":"200"}]}]},{"name":"rushing","types":[{"name":"YDS","athletes":[{"id":"10","name":"Fixture QB","stat":"-3"}]}]}]},
          {"team":"Fixture Away","points":14,"homeAway":"away","categories":[{"name":"receiving","types":[{"name":"REC","athletes":[{"id":"20","name":"Fixture WR","stat":"0"}]}]}]}]}]
def cbb_boxes():
    return [{"gameId":123,"season":2026,"seasonType":"regular","startDate":START,"startTimeTbd":False,"teamId":i,"opponentId":3-i,
             "team":"Fixture Home" if i==1 else "Fixture Away","opponent":"Fixture Away" if i==1 else "Fixture Home","isHome":i==1,
             "gameMinutes":40,"players":[{"athleteId":i*10,"name":"Fixture Player "+str(i),"points":21 if i==1 else 14,
              "minutes":30.5,"rebounds":{"total":3,"offensive":1,"defensive":2},"assists":0,
              "fieldGoals":{"made":7,"attempted":10},"twoPointFieldGoals":{"made":0 if i==1 else 7,"attempted":7},
              "threePointFieldGoals":{"made":7 if i==1 else 0,"attempted":7},"freeThrows":{"made":0,"attempted":0}}]} for i in (1,2)]
def index(product):
    return c.game_index(product,schedule(product),DAY-dt.timedelta(days=3),DAY-dt.timedelta(days=1))[0]
def info(balance=1000):
    return {"monthlyLimit":1000,"remainingCalls":balance,"resetAt":"2027-01-01T00:00:00Z","sharedPool":True,"products":["cfb","cbb"]}
class Response(io.BytesIO):
    status=200
    def __init__(self,url,data):
        super().__init__(json.dumps(data).encode());self.url=url
    def geturl(self):return self.url
class Opener:
    def __init__(self,product,answers):
        self.product=product;self.answers=iter(answers);self.urls=[]
    def open(self,req,timeout):
        assert req.full_url.startswith(c.HOSTS[self.product]+"/")
        assert req.get_header("Authorization")=="Bearer fixture-secret"
        assert timeout==35
        self.urls.append(req.full_url)
        return Response(req.full_url,next(self.answers))

class ContractTests(unittest.TestCase):
    def test_football_score_identity_and_observations(self):
        quality=c.reconcile("cfb",index("cfb"),cfb_boxes())
        self.assertEqual(quality["accepted_games"],1)
        self.assertEqual(quality["player_game_rows"],2)
        self.assertEqual(quality["metric_observations"],{"passing_yards":1,"rushing_yards":1,"receptions":1})
        rows=c.cfb_players(index("cfb")[123],cfb_boxes()[0])
        self.assertEqual(rows[0]["stats"]["rushing_yards"],-3)
        self.assertEqual(rows[1]["stats"]["receptions"],0)
        self.assertNotIn("receiving_yards",rows[1]["stats"])
        b=cfb_boxes();b[0]["teams"][0]["points"]=22
        self.assertIn("CFB_TEAM_SCORE_MISMATCH",c.reconcile("cfb",index("cfb"),b)["quarantine_reasons"])
        b=cfb_boxes();b[0]["teams"][0]["categories"][0]["types"][0]["athletes"].append({"id":"10","name":"Fixture QB","stat":"200"})
        self.assertIn("CFB_DUPLICATE_OR_CONFLICT",c.reconcile("cfb",index("cfb"),b)["quarantine_reasons"])
    def test_basketball_reconciles_score_and_arithmetic(self):
        quality=c.reconcile("cbb",index("cbb"),cbb_boxes())
        self.assertEqual(quality["accepted_games"],1)
        self.assertEqual(quality["player_game_rows"],2)
        self.assertEqual(quality["metric_observations"]["assists"],2)
        b=cbb_boxes();b[0]["players"][0]["points"]=22
        self.assertIn("CBB_POINTS_ARITHMETIC",c.reconcile("cbb",index("cbb"),b)["quarantine_reasons"])
        b=cbb_boxes();b[0]["players"][0]["points"]=24;b[0]["players"][0]["threePointFieldGoals"]["made"]=8;b[0]["players"][0]["threePointFieldGoals"]["attempted"]=8;b[0]["players"][0]["fieldGoals"]["made"]=8
        self.assertIn("CBB_FINAL_SCORE_MISMATCH",c.reconcile("cbb",index("cbb"),b)["quarantine_reasons"])
        b=cbb_boxes();b[0]["opponentId"]=99
        self.assertIn("CBB_TEAM_IDENTITY",c.reconcile("cbb",index("cbb"),b)["quarantine_reasons"])
        b=cbb_boxes();b[0]["players"][0]["assists"]=None
        rows=c.cbb_players(index("cbb")[123],b)
        self.assertNotIn("assists",rows[0]["stats"])
    def test_final_only_duplicate_and_scope(self):
        s=schedule("cbb");s[0]["status"]="scheduled"
        self.assertEqual(c.game_index("cbb",s,DAY-dt.timedelta(days=3),DAY)[0],{})
        s=schedule("cfb");s.append(dict(s[0]))
        accepted,bad=c.game_index("cfb",s,DAY-dt.timedelta(days=3),DAY)
        self.assertEqual(accepted,{})
        self.assertEqual(bad["DUPLICATE_GAME"],1)
        with self.assertRaisesRegex(c.ContractError,"RESPONSE_SHAPE_OR_TRUNCATION"):c.reconcile("cbb",{},[{}]*1000)
    def test_quota_and_endpoint_bound(self):
        opener=Opener("cfb",[info(101)])
        cl=c.Client("cfb","fixture-secret",opener)
        with self.assertRaisesRegex(c.ContractError,"SHARED_QUOTA_RESERVED"):c.probe("cfb",cl,DAY)
        self.assertEqual(cl.requests,1)
        with self.assertRaisesRegex(c.ContractError,"ENDPOINT_NOT_ALLOWED"):cl.get("/other")
        with self.assertRaisesRegex(c.ContractError,"UNAPPROVED_REDIRECT"):c.NoRedirect().redirect_request(None,None,302,"",{},"https://example.invalid")
    def test_bounded_product_probe(self):
        for product,boxes in (("cfb",cfb_boxes()),("cbb",cbb_boxes())):
            opener=Opener(product,[info(500),schedule(product),boxes])
            cl=c.Client(product,"fixture-secret",opener)
            result=c.probe(product,cl,DAY)
            self.assertEqual(result["status"],"SOURCE_SAMPLE_ACCEPTED")
            self.assertEqual(cl.requests,3)
            self.assertEqual(cl.balance,498)
            self.assertEqual(len(cl.evidence),3)
            self.assertTrue(all(len(x["response_sha256"])==64 for x in cl.evidence))
            with self.assertRaisesRegex(c.ContractError,"REQUEST_BUDGET_REACHED"):cl.get("/info")
    def test_missing_key_is_not_a_certification(self):
        with patch.dict(c.os.environ,{"CFBD_API_KEY":"","CBBD_API_KEY":""}),patch.object(c.Path,"write_text") as write,patch("builtins.print"):
            c.main()
            receipt=json.loads(write.call_args.args[0])
        self.assertEqual(receipt["result"],"SOURCE_CERTIFICATION_INCOMPLETE")
        self.assertEqual(receipt["total_http_requests"],0)
        self.assertEqual(receipt["persisted_rows"],0)
        self.assertEqual(receipt["products"]["cfb"]["status"],"CREDENTIAL_NOT_CONFIGURED")
        self.assertFalse(receipt["model_authorized"])
if __name__=="__main__":unittest.main()
