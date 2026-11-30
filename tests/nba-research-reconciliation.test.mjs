import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {captureBasketballHistory} from '../src/lib/intelligence-core/basketball-history-capture.mjs';
import {probeBasketballSource} from '../src/lib/intelligence-core/basketball-source-probe.mjs';
import {reconcileNbaResearch as reconcile} from '../src/lib/intelligence-core/nba-research-reconciliation.mjs';
const issued=Date.parse('2026-11-30T15:00:00Z'),publication=issued+1000,final=Date.parse('2026-12-01T02:00:00Z');
const json=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
function event(date,id,complete=true,home='H'){
 const day=date.slice(0,4)+'-'+date.slice(4,6)+'-'+date.slice(6,8);
 return {id,date:day+'T22:00:00Z',status:{type:{name:complete?'STATUS_FINAL':'STATUS_SCHEDULED',completed:complete}},competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:home},score:'110'},{homeAway:'away',team:{id:'A'},score:'105'}]}]};
}
async function fixture(){
 const archive=await captureBasketballHistory({days:8,clock:()=>issued,fetchImpl:async url=>{
  const date=new URL(url).searchParams.get('dates');
  return json({events:date==='20261130'?[event(date,'target',false)]:Array.from({length:5},(_,i)=>event(date,date+'-'+i))});
 }});
 assert.equal(archive.scoreResearchCandidates.length,1);
 const resultRows=(await probeBasketballSource({requestedDate:'20261130',clock:()=>final,fetchImpl:async()=>json({events:[event('20261130','target')]})})).rows;
 return {archive,resultRows,publishedAt:new Date(publication).toISOString(),now:final};
}
test('reproduced prestart score candidate receives exploratory Brier and MAE only',async()=>{
 const x=await fixture(),r=reconcile(x);assert.equal(r.scored,1);assert.equal(r.rejected,0);
 const c=x.archive.scoreResearchCandidates[0];assert.ok(Math.abs(r.brier-(1-c.scoreOutcomeFrequencies.HOME)**2)<1e-12);
 assert.equal(r.roi,null);assert.equal(r.calibrationEligible,false);
});
test('missing final stays pending; late publication, changed candidate and wrong fixture reject',async()=>{
 const x=await fixture();
 const pending=reconcile({...x,resultRows:[]});assert.equal(pending.pending,1);assert.equal(pending.brier,null);
 assert.equal(reconcile({...x,publishedAt:new Date(final-1).toISOString()}).rejected,1);
 const c=x.archive.scoreResearchCandidates[0];c.projectedHomeScore++;
 assert.equal(reconcile(x).results[0].reason,'CANDIDATE_INTEGRITY_OR_SCOPE');
 const {candidateSha256,...body}=c;c.candidateSha256=createHash('sha256').update(JSON.stringify(body)).digest('hex');
 assert.equal(reconcile(x).results[0].reason,'REPRODUCTION_MISMATCH');
 const y=await fixture();y.resultRows=(await probeBasketballSource({requestedDate:'20261130',clock:()=>final,fetchImpl:async()=>json({events:[event('20261130','target',true,'OTHER')]})})).rows;
 assert.equal(reconcile(y).results[0].reason,'RESULT_FIXTURE_MISMATCH');
});
