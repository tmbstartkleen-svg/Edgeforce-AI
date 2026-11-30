import test from 'node:test';import assert from 'node:assert/strict';
import {appendChronologicalRecord as append,emptyChronologicalLedgerHead as empty} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {compareChampionChallenger as compare} from '../src/lib/intelligence-core/champion-challenger-research.mjs';
const base=Date.parse('2026-01-01T00:00:00Z'),day=86400000,h='a'.repeat(64),now=base+60*day;
const iso=(d,hour=0)=>new Date(base+d*day+hour*3600000).toISOString();
function make({missing=false,conflict=false,gap=false,three=false}={}){
 const entries=[];let head=empty,championAnchorHash,challengerAnchorHash;
 const add=r=>{const a=append(entries,r,{now,expectedHeadHash:head});assert.equal(a.ok,true,a.reason);entries.push(a.entry);head=a.headHash;return head;};
 for(let d=0;d<40;d++){
  const outcomes=three?['HOME','DRAW','AWAY']:['HOME','AWAY'];
  const contract={providerId:'p',sport:'s',leagueId:'l',eventId:'e'+d,marketId:'ml',scope:'FULL',rulesFingerprint:h,outcomes};
  const refs=[];
  for(const version of ['1','2']){
   if(missing&&d===25&&version==='2')continue;
   const champion=version==='1';
   const probabilities=three?(champion?[.9,.05,.05]:[.4,.3,.3]):champion?[.9,.1]:[.6,.4];
   const forecastHash=add({kind:'FORECAST',contract,modelId:'m',modelVersion:version,modelArtifactSha256:h,trainingCutoff:iso(d),issuedAt:iso(d,gap&&d===25&&!champion?1.5:1),startAt:iso(d,2),probabilities,trainingEvidence:[{providerId:'p',sport:'s',leagueId:'l',eventId:'prior',completedAt:iso(-2),observedAt:iso(-1),evidenceSha256:h}]});
   if(champion)championAnchorHash??=forecastHash;else challengerAnchorHash??=forecastHash;
   refs.push({forecastHash,version});
  }
  for(const ref of refs){
   const outcome=outcomes[conflict&&d===25&&ref.version==='2'?0:d<20?0:1];
   add({kind:'SETTLEMENT',forecastHash:ref.forecastHash,contract,completedAt:iso(d,3),observedAt:iso(d,4),final:true,disposition:'RESULT',outcome,resultEvidenceSha256:h,reviewId:'r'+d+ref.version});
  }
 }
 return {entries,expectedHeadHash:head,championAnchorHash,challengerAnchorHash};
}
const run=(x,patch={})=>compare(x.entries,{now,expectedHeadHash:x.expectedHeadHash,championAnchorHash:x.championAnchorHash,challengerAnchorHash:x.challengerAnchorHash,baselineFrom:iso(0),recentFrom:iso(20),recentUntil:iso(40),minPairedEvents:20,...patch});
test('paired comparisons detect deterioration without promoting a challenger',()=>{
 const r=run(make());assert.equal(r.status,'RETROSPECTIVE_MODEL_COMPARISON_ONLY');
 assert.equal(r.baseline.pairedEvents,20);assert.equal(r.recent.pairedEvents,20);
 assert.equal(r.comparison,'CHALLENGER_LOWER_PAIRED_LOSSES_REVIEW_ONLY');
 assert.equal(r.drift.champion.flag,'DEGRADATION_REVIEW');assert.ok(r.recent.brierDifference<0);
 assert.equal(r.promotionEligible,false);assert.equal(r.statisticalSignificanceEstablished,false);
});
test('missing forecasts reduce coverage and cannot inflate paired performance',()=>{
 const r=run(make({missing:true}));assert.equal(r.recent.candidateEvents,20);assert.equal(r.recent.missingForecast,1);
 assert.equal(r.recent.pairedEvents,19);assert.equal(r.comparison,'INSUFFICIENT_PAIRED_EVIDENCE');
});
test('conflicting settlement results and unequal forecast horizons withhold comparisons',()=>{
 const a=run(make({conflict:true}));assert.equal(a.recent.settlementMismatch,1);assert.equal(a.recent.pairedEvents,19);
 const b=run(make({gap:true}));assert.equal(b.recent.timingMismatch,1);assert.equal(b.comparison,'INSUFFICIENT_PAIRED_EVIDENCE');
});
test('multiclass scoring uses the full squared sum',()=>{
 const r=run(make({three:true}));assert.equal(r.brierDefinition,'MULTICLASS_SUM_SQUARED_ERROR');assert.ok(Math.abs(r.baseline.champion.brierScore-.015)<1e-12);
});
test('invalid ledger, identical model anchors and invalid windows fail closed',()=>{
 const x=make();
 assert.equal(run(x,{expectedHeadHash:empty}).status,'BLOCKED');
 assert.equal(run(x,{challengerAnchorHash:x.championAnchorHash}).reason,'MODEL_OR_SCOPE_ANCHOR_MISMATCH');
 assert.equal(run(x,{recentFrom:iso(0)}).reason,'INVALID_COMPARISON_CONFIGURATION');
});
