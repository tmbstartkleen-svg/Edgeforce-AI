import './flat-unit-paper-accounting.test.mjs';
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

const dateRow=(n,week,patch={})=>{
 const start=Date.UTC(2026,0,5,14)+week*7*86400000;
 const t=h=>new Date(start+h*3600000).toISOString();
 return row(n,{scheduledStart:t(0),trainedThrough:t(-26),lockedAt:t(-2),benchmarkObservedAt:t(-3),resultObservedAt:t(4),...patch});
};
const weeklyRows=()=>Array.from({length:200},(_,i)=>dateRow(i,Math.floor(i/10),{modelProbability:Math.floor(i/10)%2===0?.7:.3,benchmarkProbability:.5}));
test('whole-week resampling is deterministic, paired, and descriptive only',()=>{
 const rows=weeklyRows(),a=score(rows),b=score([...rows].reverse());
 const u=a.pairedBrierUncertainty;
 assert.equal(u.status,'DESCRIPTIVE_INTERVAL_ONLY');assert.equal(u.observedWeeks,20);
 assert.equal(u.replicates,2000);assert.equal(u.maxWeekShare,.05);
 assert.ok(Math.abs(a.pairedBrierImprovement+.04)<1e-12);
 assert.ok(u.interval.lower<a.pairedBrierImprovement&&u.interval.upper>a.pairedBrierImprovement);
 assert.ok(u.interval.lower<0&&u.interval.upper>0);
 assert.deepEqual(u,b.pairedBrierUncertainty);
 assert.equal(a.modelAuthorized,false);assert.equal(a.profitabilityCertified,false);
});
test('many predictions on few dates do not manufacture an interval',()=>{
 const rows=Array.from({length:200},(_,i)=>row(i));
 const u=score(rows).pairedBrierUncertainty;
 assert.equal(u.observedWeeks,1);assert.equal(u.status,'INSUFFICIENT_BLOCK_SAMPLE');assert.equal(u.interval,null);
});
test('one dominant week and degenerate weekly differences withhold the interval',()=>{
 const rows=Array.from({length:400},(_,i)=>dateRow(i,i<210?0:1+Math.floor((i-210)/10)));
 const u=score(rows).pairedBrierUncertainty;
 assert.equal(u.observedWeeks,20);assert.equal(u.status,'CONCENTRATED_BLOCK_SAMPLE');assert.equal(u.interval,null);
 const constant=weeklyRows().map(r=>({...r,modelProbability:.6}));
 assert.equal(score(constant).pairedBrierUncertainty.status,'DEGENERATE_BLOCK_VARIATION');
});
test('same event cannot be split into different temporal blocks by changing its start',()=>{
 const rows=[dateRow(1,0),dateRow(2,1,{eventId:'e1',selectionId:'s2'})];
 assert.throws(()=>score(rows),/CONFLICTING_EVENT_START/);
});

test('equal-event benchmark reports separate paired estimand without market-count domination',()=>{
 const rows=[row(1,{modelProbability:.9,benchmarkProbability:.5}),
  ...Array.from({length:9},(_,i)=>row(i+2,{eventId:'shared',selectionId:'s'+i,modelProbability:.1,benchmarkProbability:.5}))];
 const r=score(rows),e=r.eventBalancedComparison;
 assert.equal(e.events,2);assert.equal(e.pairedSelections,10);
 assert.equal(e.maxEventShare,.9);
 assert.ok(Math.abs(e.model.brier-.41)<1e-12);
 assert.ok(Math.abs(e.benchmark.brier-.25)<1e-12);
 assert.ok(Math.abs(e.brierImprovement+.16)<1e-12);
 assert.ok(r.pairedBrierImprovement<e.brierImprovement);
 assert.equal(e.status,'INSUFFICIENT_PAIRED_SAMPLE');
 assert.equal(e.independenceCertified,false);assert.equal(e.interval,null);
 assert.deepEqual(e,score([...rows].reverse()).eventBalancedComparison);
});
test('event-balanced comparison excludes missing benchmarks and unsettled outcomes',()=>{
 const r=score([row(1),row(2,{benchmarkProbability:null,benchmarkObservedAt:null,benchmarkDigest:null}),
  row(3,{result:'VOID'}),row(4,{result:'PENDING',resultObservedAt:null,resultDigest:null})]);
 assert.equal(r.eventBalancedComparison.events,1);
 assert.equal(r.eventBalancedComparison.pairedSelections,1);
 const e=score([]).eventBalancedComparison;
 assert.equal(e.model,null);assert.equal(e.benchmark,null);assert.equal(e.brierSkill,null);
});

test('daily cohorts preserve scheduled dates, late outcomes, and missing benchmark coverage',()=>{
 const rows=[dateRow(1,0),dateRow(2,0,{result:'LOSS',modelProbability:.2,benchmarkProbability:null,benchmarkDigest:null,benchmarkObservedAt:null}),
  dateRow(3,1,{result:'PENDING',resultObservedAt:null,resultDigest:null}),dateRow(4,1,{result:'VOID'})];
 const r=score(rows),days=r.daily.days;
 assert.equal(r.daily.cohortDateBasis,'SCHEDULED_EVENT_DATE_UTC');
 assert.equal(days.length,2);
 assert.equal(days[0].day,'2026-01-05');
 assert.equal(days[0].wins,1);assert.equal(days[0].losses,1);
 assert.equal(days[0].benchmarkCoverage,.5);
 assert.ok(Math.abs(days[0].modelAll.brier-.065)<1e-12);
 assert.equal(days[1].pending,1);assert.equal(days[1].voided,1);
 assert.equal(days[1].modelAll,null);assert.equal(days[1].flatUnitNetRoi,null);
 assert.equal(days[1].status,'PENDING_RESULTS');
 assert.equal(r.daily.immutableDailyHistoryCertified,false);
 assert.deepEqual(r.daily,score([...rows].reverse()).daily);
});
test('daily late result updates the original scheduled cohort, not receipt date',()=>{
 const pending=dateRow(1,0,{result:'PENDING',resultObservedAt:null,resultDigest:null});
 const settled={...pending,result:'WIN',resultDigest:digest,resultObservedAt:'2026-01-07T12:00:00Z'};
 const before=score([pending]).daily.days[0],after=score([settled]).daily.days[0];
 assert.equal(before.day,after.day);
 assert.equal(before.settled,0);assert.equal(after.settled,1);
 assert.equal(after.status,'DECLARED_COHORT_SETTLED');
 assert.equal(after.flatUnitNetRoi,null);
 assert.deepEqual(score([]).daily.days,[]);
});
