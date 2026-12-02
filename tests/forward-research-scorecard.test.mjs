import test from 'node:test';
import assert from 'node:assert/strict';
import {scoreForwardResearch} from '../scripts/lib/forward-research-scorecard.mjs';
const scope={sport:'nba',marketKey:'points',modelVersion:'research-v1',protocolId:'frozen-v1',benchmarkId:'independent-reference-v1'};
const asOf='2026-12-02T20:00:00Z';
const digest='a'.repeat(64);
const row=(n,changes={})=>({...scope,predictionId:'p'+n,eventId:'e'+n,selectionId:'s1',lockDigest:digest,trainedThrough:'2026-12-01T12:00:00Z',lockedAt:'2026-12-02T12:00:00Z',scheduledStart:'2026-12-02T14:00:00Z',modelProbability:.7,benchmarkProbability:.6,benchmarkDigest:digest,benchmarkObservedAt:'2026-12-02T11:59:00Z',result:'WIN',resultDigest:digest,resultObservedAt:'2026-12-02T17:00:00Z',...changes});
const score=rows=>scoreForwardResearch({scope,asOf,expectedLocks:rows.length,rows});
test('compares the model and benchmark on exactly the same scored rows',()=>{
 const r=score([row(1),row(2,{result:'LOSS',modelProbability:.2,benchmarkProbability:.4}),row(3,{benchmarkProbability:null,benchmarkDigest:null,benchmarkObservedAt:null,modelProbability:.1,result:'LOSS'})]);
 assert.equal(r.settled,3);assert.equal(r.paired,2);
 assert.ok(Math.abs(r.modelPaired.brier-.065)<1e-12);
 assert.ok(Math.abs(r.benchmark.brier-.16)<1e-12);
 assert.ok(Math.abs(r.pairedBrierImprovement-.095)<1e-12);
 assert.equal(r.benchmarkCoverage,2/3);
 assert.equal(r.profitabilityCertified,false);assert.equal(r.modelAuthorized,false);
});
test('pending, void and absent benchmark are not fabricated outcomes or zero metrics',()=>{
 const r=score([row(1,{result:'PENDING',resultDigest:null,resultObservedAt:null}),row(2,{result:'VOID'})]);
 assert.equal(r.pending,1);assert.equal(r.voided,1);assert.equal(r.settled,0);
 assert.equal(r.modelAll,null);assert.equal(r.benchmark,null);assert.equal(r.pairedBrierImprovement,null);
 assert.equal(r.benchmarkCoverage,null);
 assert.equal(score([]).settlementCoverage,null);
});
test('rejects future information, invalid probabilities, malformed dates, and missing digests',()=>{
 for(const patch of [
 {trainedThrough:'2026-12-02T12:00:00Z'},{lockedAt:'2026-12-02T14:00:00Z'},
 {benchmarkObservedAt:'2026-12-02T12:01:00Z'},{resultObservedAt:'2026-12-02T13:00:00Z'},
 {resultObservedAt:'2026-12-03T00:00:00Z'},{modelProbability:1},{benchmarkProbability:NaN},
 {lockedAt:'2026-02-30T12:00:00Z'},{lockDigest:'missing'},{resultDigest:null},
 {benchmarkProbability:null},{result:'UNKNOWN'},{result:'PENDING'}])assert.throws(()=>score([row(1,patch)]));
});
test('duplicates, mixed models, mixed benchmark definitions, and incomplete inventories fail closed',()=>{
 assert.throws(()=>score([row(1),row(1)]),/DUPLICATE/);
 assert.throws(()=>score([row(1),row(2,{eventId:'e1'})]),/DUPLICATE/);
 assert.throws(()=>score([row(1,{modelVersion:'v2'})]),/IDENTITY/);
 assert.throws(()=>score([row(1,{benchmarkId:'other'})]),/IDENTITY/);
 assert.throws(()=>scoreForwardResearch({scope,asOf,expectedLocks:2,rows:[row(1)]}),/COHORT/);
});
test('negative skill is preserved; many correlated selections never imply promotion',()=>{
 const rows=Array.from({length:200},(_,i)=>row(i,{eventId:'shared-event',selectionId:'s'+i,modelProbability:.1,benchmarkProbability:.8}));
 const r=score(rows);
 assert.ok(r.brierSkill<0);assert.equal(r.pairedEvents,1);assert.equal(r.sampleStatus,'INSUFFICIENT_PAIRED_SAMPLE');
 const many=score(Array.from({length:200},(_,i)=>row(i)));
 assert.equal(many.sampleStatus,'DESCRIPTIVE_REVIEW_ONLY');assert.equal(many.modelAuthorized,false);
});
