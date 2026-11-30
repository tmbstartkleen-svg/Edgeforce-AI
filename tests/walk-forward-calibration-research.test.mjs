import test from 'node:test';import assert from 'node:assert/strict';
import {appendChronologicalRecord as append,emptyChronologicalLedgerHead as empty} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {evaluateWalkForwardCalibration as evaluate} from '../src/lib/intelligence-core/walk-forward-calibration-research.mjs';
const base=Date.parse('2026-01-01T00:00:00Z'),day=86400000,h='a'.repeat(64),now=base+100*day;
const iso=(d,hour=0)=>new Date(base+d*day+hour*3600000).toISOString();
const windows=[{trainFrom:iso(0),fitAt:iso(25),testUntil:iso(40)}];
function make({testReverse=false,late=false,three=false}={}){
 const entries=[];let head=empty,anchor;
 const add=r=>{const a=append(entries,r,{now,expectedHeadHash:head});assert.equal(a.ok,true,a.reason);entries.push(a.entry);head=a.headHash;return head;};
 let deferred=null;
 for(let d=0;d<40;d++){
  const outcomes=three?['HOME','DRAW','AWAY']:['HOME','AWAY'];
  const probabilities=three?[.9,.05,.05]:[.95,.05];
  const contract={providerId:'p',sport:'s',leagueId:'l',eventId:'e'+d,marketId:'ml',scope:'FULL',rulesFingerprint:h,outcomes};
  const forecastHash=add({kind:'FORECAST',contract,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:iso(d,0),issuedAt:iso(d,1),startAt:iso(d,2),probabilities,trainingEvidence:[{providerId:'p',sport:'s',leagueId:'l',eventId:'prior',completedAt:iso(-2),observedAt:iso(-1),evidenceSha256:h}]});
  anchor??=forecastHash;
  const outcome=outcomes[(d+(testReverse&&d>=25?1:0))%outcomes.length];
  const s={kind:'SETTLEMENT',forecastHash,contract,completedAt:iso(d,3),observedAt:iso(d,4),final:true,disposition:'RESULT',outcome,resultEvidenceSha256:h,reviewId:'r'+d};
  if(late&&d===24)deferred={...s,observedAt:iso(25,5)};else add(s);
  if(deferred&&d===25){add(deferred);deferred=null;}
 }
 return {entries,expectedHeadHash:head,groupAnchorHash:anchor};
}
const run=(x,patch={})=>evaluate(x.entries,{now,expectedHeadHash:x.expectedHeadHash,groupAnchorHash:x.groupAnchorHash,windows,minTrainEvents:20,minTestEvents:10,...patch});
test('fit uses earlier outcomes and evaluates later disjoint events',()=>{
 const r=run(make()),f=r.folds[0];
 assert.equal(f.coverage.trainScored,25);assert.equal(f.coverage.testScored,15);
 assert.equal(f.fitted.temperature,4);assert.ok(f.logLossDifference<0);
 assert.ok(f.brierDifference<0);assert.equal(r.aggregate.qualifyingTestEvents,15);
 assert.equal(f.trainingForecastHashes.some(x=>f.testForecastHashes.includes(x)),false);
 assert.equal(r.calibrationEligible,false);assert.equal(r.baseModelRetrained,false);
});
test('holdout outcome changes cannot change fitted temperature or training score',()=>{
 const a=run(make()).folds[0],b=run(make({testReverse:true})).folds[0];
 assert.deepEqual(a.fitted,b.fitted);assert.notEqual(a.raw.logLoss,b.raw.logLoss);
});
test('training label observed after fit cutoff is excluded',()=>{
 const f=run(make({late:true})).folds[0];
 assert.equal(f.coverage.trainCandidates,25);assert.equal(f.coverage.trainScored,24);assert.equal(f.coverage.trainNotAvailableAtFit,1);
});
test('insufficient evidence does not produce fitted or aggregate promotion metrics',()=>{
 const r=run(make(),{minTrainEvents:200,minTestEvents:100});
 assert.equal(r.folds[0].fitted,null);assert.equal(r.folds[0].calibrated,null);
 assert.equal(r.aggregate.raw.brierScore,null);assert.equal(r.aggregate.calibrated.logLoss,null);
});
test('three-class calibration and multiclass Brier remain separate',()=>{
 const r=run(make({three:true}));assert.equal(r.brierDefinition,'MULTICLASS_SUM_SQUARED_ERROR');
 assert.equal(r.folds[0].coverage.trainClassCounts.length,3);assert.ok(r.folds[0].logLossDifference<0);
});
test('overlapping tests and invalid heads are rejected',()=>{
 const x=make();
 assert.equal(run(x,{windows:[...windows,{trainFrom:iso(5),fitAt:iso(30),testUntil:iso(45)}]}).reason,'INVALID_OR_OVERLAPPING_WINDOWS');
 assert.equal(run(x,{expectedHeadHash:empty}).status,'BLOCKED');
 assert.equal(run(x,{groupAnchorHash:h}).reason,'GROUP_ANCHOR_NOT_FOUND');
});
