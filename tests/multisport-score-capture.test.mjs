import test from 'node:test';import assert from 'node:assert/strict';
import {captureScoreDate,captureMultiSportScores} from '../src/lib/intelligence-core/multisport-score-capture.mjs';
const now=Date.parse('2026-11-30T15:00:00Z'),clock=()=>now;
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
function event(date,id,completed=true,seasonType=2){return {id,date:date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8)+'T22:00:00Z',season:{type:seasonType},status:{type:{name:completed?'STATUS_FINAL':'STATUS_SCHEDULED',completed}},competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:'H'},score:'24'},{homeAway:'away',team:{id:'A'},score:'17'}]}]};}
test('NFL explicitly scopes season and source; unknown phase rejected',async()=>{
 const r=await captureScoreDate({sport:'nfl',date:'20261129',clock,fetchImpl:async(url,o)=>{assert.match(url,/football\/nfl\/scoreboard\?dates=20261129$/);assert.equal(o.redirect,'error');return json({events:[event('20261129','good'),event('20261129','bad',true,1)]});}});
 assert.equal(r.final,1);assert.equal(r.rejected,1);assert.equal(JSON.parse(r.rows[0].payload).footballScoreEvidence.seasonType,'REGULAR');
});
test('two source lanes remain distinct, 44 requests max, no writes or inferred forecasts',async()=>{
 let n=0;const r=await captureMultiSportScores({clock,fetchImpl:async url=>{n++;const date=new URL(url).searchParams.get('dates');return json({events:[event(date,date,date!=='20261130')]});}});
 assert.equal(n,44);assert.equal(r.externalRequestAttempts,44);assert.equal(r.lanes.length,2);
 for(const lane of r.lanes){const expected=lane.sport==='nfl'?28:14;assert.equal(lane.distinctFinalEvents,expected);assert.equal(lane.simulations[0].reason,'INSUFFICIENT_SCORE_HISTORY');assert.equal(lane.simulations[0].coverage.leagueGames,expected);assert.ok(lane.historyRows.every(x=>x.observed_at===new Date(now).toISOString()));}
 assert.equal(r.databaseWrites,0);assert.equal(r.executionEligible,false);
});
test('upstream throttle stops all remaining lanes and oversized data fails closed',async()=>{
 let n=0;const r=await captureMultiSportScores({clock,fetchImpl:async()=>{n++;return new Response('',{status:429});}});
 assert.equal(n,1);assert.equal(r.stoppedReason,'HTTP_429');assert.equal(r.lanes[1].captures.length,0);
 const x=await captureScoreDate({sport:'ncaab',date:'20261129',clock,fetchImpl:async()=>new Response('x'.repeat(1000001),{headers:{'content-type':'application/json'}})});
 assert.equal(x.reason,'RESPONSE_TOO_LARGE');assert.deepEqual(x.rows,[]);
});
test('unsupported sport, out-of-window date and duplicate identities fail closed',async()=>{
 for(const [sport,date] of [['nba','20261129'],['nfl','20261101']])assert.equal((await captureScoreDate({sport,date,clock,fetchImpl:async()=>{throw Error('unexpected');}})).attempts,0);
 const e=event('20261129','dup');assert.equal((await captureScoreDate({sport:'ncaab',date:'20261129',clock,fetchImpl:async()=>json({events:[e,e]})})).reason,'DUPLICATE_EVENT_ID');
});

test('college-only larger bounded response preserves valid records; NFL retains existing cap',async()=>{
 const body={events:[event('20261129','valid')],padding:'x'.repeat(300000)};
 const c=await captureScoreDate({sport:'ncaab',date:'20261129',clock,fetchImpl:async()=>json(body)});
 assert.equal(c.ok,true);assert.equal(c.final,1);assert.equal(c.responseByteLimit,1000000);
 const n=await captureScoreDate({sport:'nfl',date:'20261129',clock,fetchImpl:async()=>json(body)});
 assert.equal(n.reason,'RESPONSE_TOO_LARGE');assert.equal(n.responseByteLimit,250000);
});
