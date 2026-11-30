import test from 'node:test';
import assert from 'node:assert/strict';
import {captureScoreDate,captureMultiSportScores} from '../src/lib/intelligence-core/multisport-score-capture.mjs';
const now=Date.parse('2026-11-30T15:00:00Z'),clock=()=>now;
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
function event(sport,date,id,completed=true){
 const soccer=sport==='soccer-epl';
 return {id,date:date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8)+'T22:00:00Z',season:{type:2},status:{period:completed?2:0,type:{name:completed?(soccer?'STATUS_FULL_TIME':'STATUS_FINAL'):'STATUS_SCHEDULED',completed}},competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:'H'},score:soccer?'1':'24'},{homeAway:'away',team:{id:'A'},score:soccer?'1':'17'}]}]};
}
test('EPL accepts explicit regulation draws, excludes extra time and ambiguous final',async()=>{
 const good=event('soccer-epl','20261129','good'),extra=event('soccer-epl','20261129','extra'),ambiguous=event('soccer-epl','20261129','ambiguous');
 extra.status.period=4;ambiguous.status.type.name='STATUS_FINAL';
 const r=await captureScoreDate({sport:'soccer-epl',date:'20261129',clock,fetchImpl:async url=>{assert.match(url,/soccer\/eng\.1\/scoreboard\?dates=20261129$/);return json({events:[good,extra,ambiguous]});}});
 assert.equal(r.final,1);assert.equal(r.rejected,2);assert.equal(JSON.parse(r.rows[0].payload).soccerScoreEvidence.scope,'REGULATION_INCLUDING_STOPPAGE');
});
test('college football rejects tied finals and unknown season phase',async()=>{
 const good=event('ncaaf','20261129','good'),tie=event('ncaaf','20261129','tie'),phase=event('ncaaf','20261129','phase');
 tie.competitions[0].competitors[1].score='24';phase.season.type=1;
 const r=await captureScoreDate({sport:'ncaaf',date:'20261129',clock,fetchImpl:async url=>{assert.match(url,/football\/college-football\/scoreboard/);return json({events:[good,tie,phase]});}});
 assert.equal(r.final,1);assert.equal(r.rejected,2);assert.equal(JSON.parse(r.rows[0].payload).footballScoreEvidence.scope,'FULL_GAME_INCLUDING_OVERTIME');
});
test('new group is isolated and bounded, no forecast admission',async()=>{
 let calls=0;
 const r=await captureMultiSportScores({group:'football-soccer',clock,fetchImpl:async url=>{
 calls++;const date=new URL(url).searchParams.get('dates'),sport=url.includes('soccer/eng.1')?'soccer-epl':'ncaaf';
 return json({events:[event(sport,date,date,date!=='20261130')]});
 }});
 assert.equal(calls,30);assert.deepEqual(r.lanes.map(x=>x.sport),['ncaaf','soccer-epl']);
 for(const lane of r.lanes){assert.equal(lane.distinctFinalEvents,14);assert.equal(lane.simulations[0].reason,'INSUFFICIENT_SCORE_HISTORY');assert.equal(lane.simulations[0].coverage.leagueGames,14);}
 assert.equal(r.databaseWrites,0);assert.equal(r.executionEligible,false);
});
test('throttle stops both new lanes and arbitrary groups rejected',async()=>{
 let n=0;const r=await captureMultiSportScores({group:'football-soccer',clock,fetchImpl:async()=>{n++;return new Response('',{status:429});}});
 assert.equal(n,1);assert.equal(r.lanes[1].captures.length,0);
 await assert.rejects(()=>captureMultiSportScores({group:'arbitrary',clock}),/UNAPPROVED_GROUP/);
});
