import test from 'node:test';import assert from 'node:assert/strict';
import {appendChronologicalRecord as append,emptyChronologicalLedgerHead as empty} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {scoreChronologicalForecasts as score} from '../src/lib/intelligence-core/chronological-forecast-scoring.mjs';
const now=Date.parse('2026-11-30T12:00:00Z'),h='a'.repeat(64);
function make({outcomes=['HOME','DRAW','AWAY'],probabilities=[.5,.3,.2],results=['DRAW'],marketId='ml'}={}){
 const entries=[],benchmarks=[],forecasts=[];let head=empty;
 const add=raw=>{const r=append(entries,raw,{now,expectedHeadHash:head});assert.equal(r.ok,true,r.reason);entries.push(r.entry);head=r.headHash;return r;};
 for(let i=0;i<results.length;i++){
  const contract={providerId:'p',sport:'soccer-epl',leagueId:'eng.1',eventId:'e'+i,marketId,scope:'REGULATION_INCLUDING_STOPPAGE',rulesFingerprint:h,outcomes};
  const f=add({kind:'FORECAST',contract,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:'2026-11-29T00:00:00Z',issuedAt:'2026-11-29T01:00:00Z',startAt:'2026-11-29T20:00:00Z',probabilities,trainingEvidence:[{eventId:'older',providerId:'p',sport:'soccer-epl',leagueId:'eng.1',completedAt:'2026-11-28T20:00:00Z',observedAt:'2026-11-28T21:00:00Z',evidenceSha256:h}]});
  forecasts.push({contract,forecastHash:f.headHash});
  benchmarks.push({forecastHash:f.headHash,contract,sourceId:'benchmark',venue:'example',observedAt:'2026-11-29T00:45:00Z',decimalOdds:outcomes.map(()=>outcomes.length),evidenceSha256:h});
 }
 for(let i=0;i<results.length;i++){
  const result=results[i];if(result===null)continue;
  const disposition=['PUSH','VOID'].includes(result)?result:'RESULT';
  add({kind:'SETTLEMENT',...forecasts[i],completedAt:'2026-11-29T22:00:00Z',observedAt:'2026-11-29T23:00:00Z',final:true,disposition,outcome:disposition==='RESULT'?result:null,resultEvidenceSha256:h,reviewId:'review'+i});
 }
 return {entries,head,benchmarks};
}
const evaluate=(x,marketBenchmarks=x.benchmarks)=>score(x.entries,{now,expectedHeadHash:x.head,marketBenchmarks,benchmarkSourceId:'benchmark'});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,a+' != '+b);
test('three-way proper scores and paired market benchmark use identical results',()=>{
 const r=evaluate(make()),g=r.groups[0];
 near(g.model.brierScore,.78);near(g.model.logLoss,-Math.log(.3));near(g.benchmark.pairedMarket.brierScore,2/3);
 near(g.benchmark.brierSkillScore,1-.78/(2/3));
 assert.equal(g.model.brierDefinition,'MULTICLASS_SUM_SQUARED_ERROR');
 assert.equal(g.coverage.pairedEvents,1);assert.equal(r.calibrationEligible,false);
});
test('binary scores use conventional single-outcome Brier and skip pushes voids and pending',()=>{
 const g=evaluate(make({outcomes:['OVER','UNDER'],probabilities:[.6,.4],results:['OVER','PUSH','VOID',null]})).groups[0];
 near(g.model.brierScore,.16);near(g.model.logLoss,-Math.log(.6));near(g.benchmark.pairedMarket.brierScore,.25);
 assert.deepEqual(g.coverage,{forecasts:4,pending:1,pushes:1,voids:1,scored:1,distinctEvents:1,benchmarkMissing:0,benchmarkRejected:0,pairedEvents:1});
 assert.equal(g.model.reliability[0].bins.reduce((s,b)=>s+b.count,0),1);
});
test('empty or push-only results produce null metrics rather than zero error',()=>{
 const g=evaluate(make({results:['PUSH','VOID',null]})).groups[0];
 for(const v of [g.model.brierScore,g.model.logLoss,g.model.meanClasswiseCalibrationError,g.benchmark.brierSkillScore,g.benchmark.brierDifference])assert.equal(v,null);
 assert.equal(g.model.reliability[0].bins[0].observedRate,null);
 assert.equal(g.sampleStatus,'INSUFFICIENT_DISTINCT_PAIRED_EVENTS');
 const r=score([],{now,expectedHeadHash:empty});assert.equal(r.status,'OFFLINE_RELIABILITY_DIAGNOSTICS_ONLY');assert.deepEqual(r.groups,[]);
});
test('future, mismatched, partial or conflicting benchmarks never create paired evidence',()=>{
 const x=make(),b=x.benchmarks[0];
 for(const list of [[{...b,observedAt:'2026-11-29T02:00:00Z'}],[{...b,contract:{...b.contract,eventId:'wrong'}}],[{...b,decimalOdds:[2,3]}],[b,{...b,decimalOdds:[2.5,3.5,3.5]}],[{...b,sourceId:'other'}]]){
  const g=evaluate(x,list).groups[0];assert.equal(g.coverage.benchmarkRejected,1);assert.equal(g.coverage.pairedEvents,0);assert.equal(g.benchmark.brierSkillScore,null);
 }
 assert.equal(evaluate(x,[b,b]).groups[0].coverage.pairedEvents,1);
});
test('paired model benchmark excludes unmatched observations from both sides',()=>{
 const x=make({results:['HOME','AWAY']});const g=evaluate(x,x.benchmarks.slice(0,1)).groups[0];
 assert.equal(g.model.sampleSize,2);assert.equal(g.benchmark.pairedModel.sampleSize,1);assert.equal(g.benchmark.pairedMarket.sampleSize,1);assert.equal(g.coverage.benchmarkMissing,1);
});
test('tampered or unexpected ledger head is refused',()=>{
 const x=make();assert.equal(score(x.entries,{now,expectedHeadHash:empty}).status,'BLOCKED');
 assert.equal(score(x.entries,{now}).status,'BLOCKED');
 assert.equal(score([{...x.entries[0],record:{...x.entries[0].record,probabilities:[.6,.2,.2]}},...x.entries.slice(1)],{now,expectedHeadHash:x.head}).status,'BLOCKED');
});
