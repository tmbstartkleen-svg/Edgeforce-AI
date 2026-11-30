import test from 'node:test';import assert from 'node:assert/strict';
import {evaluateSampledDipHoldout as evaluate} from '../src/lib/intelligence-core/sampled-dip-holdout-research.mjs';
const h='a'.repeat(64),base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString();
const lane={venue:'kalshi',sourceId:'feed',sport:'soccer',leagueId:'eng.1',scope:'REGULATION',outcomeRole:'HOME',rulesFingerprint:h,priceKind:'REFERENCE_PRICE'};
const plan={lane,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingManifestSha256:h,planEvidenceSha256:h,fitAt:iso(-120),declaredAt:iso(-100),testFrom:iso(0),testUntil:iso(100),phase:'IN_GAME',sampleIntervalMs:10000,horizonMs:30000,maxReceiptLagMs:2000,dipThreshold:.1,recoveryThreshold:.05};
const trainingEvents=Array.from({length:20},(_,i)=>({sport:'soccer',leagueId:'eng.1',eventId:'train'+i,completedAt:iso(-1000),receivedAt:iso(-900),evidenceSha256:h}));
const event=i=>({contract:{...lane,eventId:'e'+i,marketId:'m'+i,outcomeId:'yes'},gameStart:iso(-30),gameEnd:iso(300),fixtureEvidenceSha256:h});
const observation=(c,s,price)=>({contract:c,sourceAt:iso(s),receivedAt:iso(s+1),price,evidenceSha256:h});
function forecast(e,prices=[.4,.42,.46]){
 const c=e.contract;
 return {contract:c,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingManifestSha256:h,planEvidenceSha256:h,forecastEvidenceSha256:h,issuedAt:iso(10),dipProbability:.8,jointRecoveryProbability:.6,predictedRecoveryMs:20000,baseline:observation(c,8,.6),observations:prices.map((p,i)=>observation(c,19+10*i,p))};
}
const run=(holdoutEvents,forecasts,patch={})=>evaluate({plan,trainingEvents,holdoutEvents,forecasts,asOf:iso(200),minTrainEvents:20,minTestEvents:20,...patch});
test('fixed sampled dip and joint recovery targets; conditional time separately graded',()=>{
 const events=[event(1),event(2),event(3)];
 const r=run(events,[forecast(events[0]),forecast(events[1],[.4,.41,.42]),forecast(events[2],[.6,.59,.58])]);
 assert.deepEqual(r.rows.map(x=>x.label),['SAMPLED_DIP_AND_RECOVERY','SAMPLED_DIP_NO_RECOVERY','NO_SAMPLED_DIP']);
 assert.equal(r.metrics.observedRecoveryConditionalOnDip,.5);assert.equal(r.metrics.meanObservedRecoveryMs,20000);assert.equal(r.metrics.conditionalRecoveryTimeMaeMs,0);
 assert.ok(Math.abs(r.metrics.dipBrier-(.04+.04+.64)/3)<1e-12);assert.equal(r.calibrationEligible,false);
});
test('missing slots, invalid timestamps, mixed contract and duplicate forecasts withheld',()=>{
 const es=Array.from({length:5},(_,i)=>event(i)),fs=es.map(e=>forecast(e));
 fs[0].observations.pop();fs[1].observations[0].receivedAt=iso(30);fs[2].observations[0].contract={...es[2].contract,outcomeId:'no'};fs.push(fs[3]);
 const r=run(es,fs);assert.equal(r.scoredDistinctEvents,1);assert.equal(r.coverage,.2);
 assert.deepEqual(r.withheld.map(x=>x.reason),['INCOMPLETE_SAMPLE_HORIZON','INVALID_OR_MIXED_OBSERVATION','INVALID_OR_MIXED_OBSERVATION','DUPLICATE_FORECAST_EVENT']);
});
test('training overlap, future training evidence and premature holdout evaluation blocked',()=>{
 const e=event(1),f=forecast(e);
 assert.equal(run([e],[f],{trainingEvents:[...trainingEvents,{...trainingEvents[0],eventId:e.contract.eventId}]}).status,'BLOCKED');
 assert.equal(run([e],[f],{trainingEvents:[{...trainingEvents[0],receivedAt:iso(-10)}]}).status,'BLOCKED');
 assert.equal(run([e],[f],{asOf:iso(120)}).status,'BLOCKED');
});
test('missing forecasts count against coverage, sufficient declared sample never certifies model',()=>{
 const es=Array.from({length:20},(_,i)=>event(i)),fs=es.map(e=>forecast(e));
 const r=run(es,fs);assert.equal(r.minimumResearchSampleMet,true);assert.equal(r.calibrationEligible,false);assert.equal(r.scoredDistinctEvents,20);
 const q=run(es,fs.slice(0,19));assert.equal(q.minimumResearchSampleMet,false);assert.equal(q.withheld[0].reason,'MISSING_FORECAST');
});
test('invalid joint probability, future baseline and phase crossing withheld',()=>{
 const es=[event(1),event(2),{...event(3),gameEnd:iso(30)}],fs=es.map(e=>forecast(e));
 fs[0].jointRecoveryProbability=.9;fs[1].baseline=observation(es[1].contract,10,.6);
 const r=run(es,fs);assert.equal(r.metrics.n,0);assert.equal(r.metrics.dipBrier,null);assert.equal(r.coverage,0);
});
test('same source conflicts and receipt reversal withheld',()=>{
 const es=[event(1),event(2)],fs=es.map(e=>forecast(e));
 fs[0].observations.push(observation(es[0].contract,19,.2));
 fs[1].observations=[observation(es[1].contract,20,.4),observation(es[1].contract,21,.42),observation(es[1].contract,39,.46)];
 fs[1].observations[0].receivedAt=iso(22);fs[1].observations[1].receivedAt=iso(22);
 const r=run(es,fs);assert.deepEqual(r.withheld.map(x=>x.reason),['CONFLICTING_SAMPLE','NONCHRONOLOGICAL_SAMPLE_RECEIPTS']);
});
