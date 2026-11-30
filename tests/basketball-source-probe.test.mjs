import test from 'node:test';
import assert from 'node:assert/strict';
import {probeBasketballSource,easternDate} from '../src/lib/intelligence-core/basketball-source-probe.mjs';
import {readArchivedFixtureEvidence} from '../src/lib/intelligence-core/archived-fixture-evidence.mjs';
const now=Date.parse('2026-11-30T20:00:00Z'),clock=()=>now;
function event(id,delta,completed){return {id,date:new Date(now+delta).toISOString(),status:{type:{name:completed?'STATUS_FINAL':'STATUS_SCHEDULED',completed}},competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:'H'},score:'110'},{homeAway:'away',team:{id:'A'},score:'105'}]}]};}
const events=[event('a',3600000,false),event('b',-10800000,true)];
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
test('single fixed source request produces hash-verifiable rows without writes',async()=>{
 let calls=0;
 const r=await probeBasketballSource({clock,fetchImpl:async(url,opts)=>{calls++;assert.equal(url,'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261130');assert.equal(opts.redirect,'error');assert.equal(opts.method,'GET');return json({events});}});
 assert.equal(calls,1);assert.equal(r.ok,true);assert.equal(r.scheduled,1);assert.equal(r.final,1);assert.equal(r.rows.length,2);assert.equal(r.databaseWrites,0);assert.equal(r.executionEligible,false);
 for(const row of r.rows)assert.equal(readArchivedFixtureEvidence(row,[{source_id:row.source_id,upstream_id:row.upstream_id,enabled:1}],{now}).ok,true);
});
test('empty response, duplicate, wrong date and impossible chronology cannot create evidence',async()=>{
 for(const [input,reason] of [[[], 'NO_ELIGIBLE_FIXTURE_OR_FINAL'],[[events[0],events[0]],'DUPLICATE_EVENT_ID'],[[event('x',-86400000,true)],'NO_ELIGIBLE_FIXTURE_OR_FINAL'],[[event('x',3600000,true)],'NO_ELIGIBLE_FIXTURE_OR_FINAL']]){
  const r=await probeBasketballSource({clock,fetchImpl:async()=>json({events:input})});assert.equal(r.ok,false);assert.equal(r.reason,reason);assert.deepEqual(r.rows,[]);
 }
});
test('stream byte cap, HTTP errors and content type are fail closed',async()=>{
 for(const [response,reason] of [[new Response('x'.repeat(250001),{headers:{'content-type':'application/json'}}),'RESPONSE_TOO_LARGE'],[new Response('',{status:429}),'HTTP_429'],[new Response('html',{headers:{'content-type':'text/html'}}),'UNEXPECTED_CONTENT_TYPE']]){
  const r=await probeBasketballSource({clock,fetchImpl:async()=>response});assert.equal(r.ok,false);assert.equal(r.reason,reason);assert.deepEqual(r.rows,[]);
 }
 assert.equal(easternDate(Date.parse('2026-11-30T04:59:00Z')),'20261129');
});
