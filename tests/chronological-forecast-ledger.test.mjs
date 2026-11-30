import test from 'node:test';import assert from 'node:assert/strict';
import {appendChronologicalRecord as append,inspectChronologicalLedger as inspect,emptyChronologicalLedgerHead as empty} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
const now=Date.parse('2026-11-30T12:00:00Z'),h='a'.repeat(64);
const contract={providerId:'p',sport:'soccer-epl',leagueId:'eng.1',eventId:'e1',marketId:'moneyline',scope:'REGULATION_INCLUDING_STOPPAGE',rulesFingerprint:h,outcomes:['HOME','DRAW','AWAY']};
const raw={kind:'FORECAST',contract,modelId:'score-research',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:'2026-11-29T00:00:00Z',issuedAt:'2026-11-29T01:00:00Z',startAt:'2026-11-29T20:00:00Z',probabilities:[.5,.3,.2],trainingEvidence:[{eventId:'older',providerId:'p',sport:'soccer-epl',leagueId:'eng.1',completedAt:'2026-11-28T20:00:00Z',observedAt:'2026-11-28T21:00:00Z',evidenceSha256:h}]};
const first=()=>append([],raw,{now,expectedHeadHash:empty});
const result=(forecastHash)=>({kind:'SETTLEMENT',forecastHash,contract,completedAt:'2026-11-29T22:00:00Z',observedAt:'2026-11-29T23:00:00Z',final:true,disposition:'RESULT',outcome:'DRAW',resultEvidenceSha256:h,reviewId:'review1'});
test('append forecast and exact settlement without mutating old records',()=>{
 const a=first();assert.equal(a.ok,true);const entries=[a.entry],before=JSON.stringify(entries);
 const b=append(entries,result(a.headHash),{now,expectedHeadHash:a.headHash});
 assert.equal(b.ok,true);assert.equal(JSON.stringify(entries),before);
 const report=inspect([...entries,b.entry],{now,expectedHeadHash:b.headHash});
 assert.equal(report.forecasts,1);assert.equal(report.settlements,1);assert.equal(report.pending,0);assert.equal(report.calibrationEligible,false);
});
test('strict forecast chronology and no target/future/cross-scope training data',()=>{
 for(const patch of [{issuedAt:raw.startAt},{trainingCutoff:'2026-11-29T02:00:00Z'},{probabilities:[.5,.3,.3]},{probabilities:['.5',.3,.2]},{trainingEvidence:[{...raw.trainingEvidence[0],observedAt:raw.issuedAt}]},{trainingEvidence:[{...raw.trainingEvidence[0],eventId:'e1'}]},{trainingEvidence:[{...raw.trainingEvidence[0],sport:'nba'}]}])
  assert.equal(append([],{...raw,...patch},{now,expectedHeadHash:empty}).ok,false);
});
test('prevents overwrites and competing heads; duplicate forecast versions cannot be replaced',()=>{
 const a=first();assert.equal(a.ok,true);
 assert.equal(append([a.entry],{...raw,probabilities:[.6,.2,.2]},{now,expectedHeadHash:a.headHash}).reason,'DUPLICATE_FORECAST_IDENTITY');
 assert.equal(append([a.entry],raw,{now,expectedHeadHash:empty}).ok,false);
 assert.equal(append([],raw,{now}).ok,false);
 assert.equal(inspect([{...a.entry,record:{...a.entry.record,probabilities:[.6,.2,.2]}}],{now}).reason,'HASH_CHAIN_MISMATCH');
 assert.equal(inspect([],{now,expectedHeadHash:a.headHash}).reason,'EXPECTED_HEAD_MISMATCH');
});
test('settlement must match exact outcome set and be final after start',()=>{
 const a=first(),entries=[a.entry],s=result(a.headHash);
 for(const patch of [{contract:{...contract,outcomes:['HOME','AWAY','DRAW']}},{outcome:'WIN'},{final:false},{completedAt:raw.startAt},{observedAt:'2026-12-01T00:00:00Z'},{disposition:'VOID',outcome:'DRAW'},{forecastHash:h}])
  assert.equal(append(entries,{...s,...patch},{now,expectedHeadHash:a.headHash}).ok,false);
 const v=append(entries,{...s,disposition:'VOID',outcome:null},{now,expectedHeadHash:a.headHash});
 assert.equal(v.ok,true);assert.equal(v.entry.record.disposition,'VOID');
 assert.equal(append([...entries,v.entry],s,{now,expectedHeadHash:v.headHash}).reason,'DUPLICATE_SETTLEMENT');
});
test('binary player markets bind athlete, line, stat and scope',()=>{
 const c={...contract,sport:'nba',leagueId:'nba',marketId:'player-points',athleteId:'athlete',statKey:'points',line:25.5,scope:'FULL_GAME_INCLUDING_OVERTIME',outcomes:['OVER','UNDER']};
 const f={...raw,contract:c,probabilities:[.6,.4],trainingEvidence:raw.trainingEvidence.map(x=>({...x,sport:'nba',leagueId:'nba'}))};
 const a=append([],f,{now,expectedHeadHash:empty});assert.equal(a.ok,true);
 const s={...result(a.headHash),contract:c,outcome:'OVER'};
 assert.equal(append([a.entry],s,{now,expectedHeadHash:a.headHash}).ok,true);
 assert.equal(append([a.entry],{...s,contract:{...c,line:26.5}},{now,expectedHeadHash:a.headHash}).ok,false);
});
test('canonical chronology cannot be retroactively inserted into a later chain',()=>{
 const a=first(),b=append([a.entry],result(a.headHash),{now,expectedHeadHash:a.headHash});
 const f={...raw,modelVersion:'2'};
 assert.equal(append([a.entry,b.entry],f,{now,expectedHeadHash:b.headHash}).reason,'NON_MONOTONIC_LEDGER_TIME');
});
