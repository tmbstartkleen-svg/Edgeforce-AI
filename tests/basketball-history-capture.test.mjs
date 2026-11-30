import test from 'node:test';import assert from 'node:assert/strict';
import {captureBasketballHistory as capture} from '../src/lib/intelligence-core/basketball-history-capture.mjs';
import {completedEasternDates,probeBasketballSource} from '../src/lib/intelligence-core/basketball-source-probe.mjs';
const now=Date.parse('2026-11-30T15:00:00Z'),clock=()=>now;
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
function event(date,id,completed=true){
 const day=date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8);
 return {id,date:day+'T22:00:00Z',status:{type:{name:completed?'STATUS_FINAL':'STATUS_SCHEDULED',completed}},competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:'H'},score:'110'},{homeAway:'away',team:{id:'A'},score:'105'}]}]};
}
test('completed dates are Eastern calendar dates and limited to fourteen',()=>{
 assert.deepEqual(completedEasternDates(Date.parse('2026-11-02T04:59:00Z'),2),['20261031','20261030']);
 assert.deepEqual(completedEasternDates(now,2),['20261129','20261128']);
 assert.throws(()=>completedEasternDates(now,15));
});
test('backfill preserves actual receipt times, explicit finals, bounded request count and no writes',async()=>{
 const calls=[];
 const r=await capture({days:2,clock,fetchImpl:async url=>{
  const date=new URL(url).searchParams.get('dates');calls.push(date);
  return json({events:date==='20261130'?[event(date,'target',false)]:[event(date,'final-'+date),event(date,'unfinished-'+date,false)]});
 }});
 assert.deepEqual(calls,['20261129','20261128','20261130']);assert.equal(r.externalRequestAttempts,3);
 assert.equal(r.distinctFinalEvents,2);assert.ok(r.historyRows.every(x=>x.observed_at===new Date(now).toISOString()));
 assert.equal(r.simulations[0].reason,'INSUFFICIENT_SCORE_HISTORY');assert.equal(r.databaseWrites,0);assert.equal(r.historicalBacktestEligible,false);
});
test('throttle halts immediately and never requests current-day target',async()=>{
 let calls=0;const r=await capture({clock,fetchImpl:async()=>{calls++;return new Response('',{status:429});}});
 assert.equal(calls,1);assert.equal(r.stoppedReason,'HTTP_429');assert.equal(r.current,null);assert.equal(r.status,'BLOCKED');
});
test('out-of-window direct requests cannot reach network',async()=>{
 const r=await probeBasketballSource({clock,requestedDate:'20261001',fetchImpl:async()=>{throw Error('unexpected');}});
 assert.equal(r.externalRequestAttempts,0);assert.equal(r.reason,'DATE_OUTSIDE_BOUNDED_WINDOW');
});
