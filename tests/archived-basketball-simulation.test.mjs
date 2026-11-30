import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {buildFixtureIdentityEvidence,buildBasketballScoreEvidence} from '../src/lib/intelligence-core/archived-fixture-evidence.mjs';
import {runArchivedBasketballResearch as run} from '../src/lib/intelligence-core/archived-basketball-simulation.mjs';
const sport='nba',source_id='espn-scoreboard-nba',upstream_id='site.api.espn.com',registrations=[{source_id,upstream_id,enabled:1}],now=Date.parse('2026-11-30T20:00:00Z'),iso=x=>new Date(x).toISOString();
const pack=(event,observed)=>{
 const payload=JSON.stringify({fixtureIdentityEvidence:buildFixtureIdentityEvidence(event,sport),basketballScoreEvidence:buildBasketballScoreEvidence(event,sport)});
 return {source_id,upstream_id,event_id:event.id,observation_kind:'score',observed_at:iso(observed),payload,payload_hash:createHash('sha256').update(payload).digest('hex')};
};
function event(id,start,final,score=100){return {id,date:iso(start),status:{type:{name:final?'STATUS_FINAL':'STATUS_SCHEDULED',completed:final}},competitions:[{neutralSite:false,competitors:[{homeAway:'away',team:{id:'away'},score:'95'},{homeAway:'home',team:{id:'home'},score:String(score)}]}]};}
const target=pack(event('target',now+3600000,false),now-1000);
const history=Array.from({length:32},(_,i)=>{const start=now-(i+1)*86400000;return pack(event('past'+i,start,true,100+i%4),start+10800000);});
const go=(patch={})=>run({sport,targetRow:target,historyRows:history,registrations,asOf:iso(now),trials:1000,...patch});
test('source-shaped final observations enter independent research with explicit orientation',()=>{
 const r=go();assert.equal(r.status,'ARCHIVED_BASKETBALL_RESEARCH_ONLY',r.reason);assert.equal(r.acceptedFinalEvents,32);assert.equal(r.research.completedTrials,1000);assert.equal(r.completionTimeBasis,'EARLIEST_OBSERVED_FINAL_UPPER_BOUND');assert.equal(r.modelProbability,null);assert.equal(r.executionEligible,false);
});
test('legacy, unapproved, tampered, stale and final targets fail closed',()=>{
 for(const patch of [{registrations:[]},{targetRow:{...target,payload:target.payload+' '}},{targetRow:pack(event('target',now+3600000,false),now-3600001)},{targetRow:history[0]}])assert.equal(go(patch).status,'BLOCKED');
 assert.equal(go({historyRows:history.slice(0,5)}).reason,'INSUFFICIENT_SCORE_HISTORY');
});
test('duplicate final captures deduplicated, conflicting scores excluded, future evidence rejected',()=>{
 const start=now-86400000,duplicate=pack(event('past0',start,true,100),start+14400000),conflict=pack(event('past1',now-2*86400000,true,120),now-2*86400000+14400000),future=pack(event('other',start,true),now+1);
 const r=go({historyRows:[...history,duplicate,conflict,future]});assert.equal(r.acceptedFinalEvents,31);assert.equal(r.conflictingEvents,1);assert.equal(r.rejectedRows,1);
});
test('missing explicit completion or contradictory status never becomes final evidence',()=>{
 const e=event('x',now-86400000,true);delete e.status.type.completed;
 assert.equal(buildBasketballScoreEvidence(e,sport),null);
 assert.equal(buildBasketballScoreEvidence(event('x',now,true),'nfl'),null);
});
