import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {appendChronologicalRecord as append} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {buildDailyPerformanceReport as report} from '../src/lib/intelligence-core/daily-performance-research.mjs';
const zero='0'.repeat(64),h='a'.repeat(64),digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function fixture(t,empty=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ef-perf-'));fs.chmodSync(dir,0o700);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const entries=[],decisions=[];let ledger=zero,receipt=zero;
 function write(raw,receivedAt){
  const a=append(entries,raw,{now:Date.parse(receivedAt),expectedHeadHash:ledger});assert.equal(a.ok,true,a.reason);entries.push(a.entry);
  const schema='PROSPECTIVE_LOCAL_V1',previousReceiptHash=receipt;receipt=digest([schema,previousReceiptHash,receivedAt,a.entry]);ledger=a.headHash;
  fs.writeFileSync(path.join(dir,String(entries.length).padStart(6,'0')+'.json'),JSON.stringify({schema,previousReceiptHash,receivedAt,entry:a.entry,receiptHash:receipt}),{mode:0o600});return ledger;
 }
 if(!empty){
  const refs=[];
  for(let i=0;i<3;i++){
   const contract={providerId:'p',sport:'nba',leagueId:'nba',eventId:'e'+i,marketId:'ml'+i,scope:'FULL',rulesFingerprint:h,outcomes:['HOME','AWAY']};
   const issuedAt='2026-01-01T22:00:00.000Z',startAt='2026-01-02T04:00:00.000Z';
   const forecastHash=write({kind:'FORECAST',contract,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:'2026-01-01T20:00:00Z',issuedAt,startAt,probabilities:[.6,.4],trainingEvidence:[{providerId:'p',sport:'nba',leagueId:'nba',eventId:'old',completedAt:'2025-12-31T20:00:00Z',observedAt:'2025-12-31T21:00:00Z',evidenceSha256:h}]},issuedAt);
   refs.push({contract,forecastHash});decisions.push({forecastHash,decisionId:'d'+i,decisionEvidenceSha256:h,decisionAt:issuedAt,selection:'HOME',entryQuote:{contract,venue:'v',sourceId:'s',observedAt:issuedAt,decimalOdds:[2,2],evidenceSha256:h}});
  }
  for(let i=0;i<3;i++)write({kind:'SETTLEMENT',...refs[i],completedAt:'2026-01-02T06:00:00Z',observedAt:'2026-01-02T07:00:00Z',final:true,disposition:i===1?'PUSH':'RESULT',outcome:i===1?null:i===0?'HOME':'AWAY',resultEvidenceSha256:h,reviewId:'r'+i},i===2?'2026-01-03T07:00:00.000Z':'2026-01-02T07:00:00.000Z');
 }
 return {dir,heads:{expectedLedgerHead:ledger,expectedReceiptHead:receipt},returnInputs:{decisions,costScenario:{flatCostPerUnit:.02,winningProfitFeeRate:0,chargeFlatOnRefund:false}}};
}
test('daily settlement receipt cutoff and explicit hypothetical $1 outcomes',t=>{
 const x=fixture(t),r=report(x.dir,{...x.heads,date:'2026-01-02',returnInputs:x.returnInputs});
 assert.equal(r.scored,1);assert.equal(r.pushes,1);assert.equal(r.pendingAtCutoff,1);assert.equal(r.scoring[0].distinctEvents,1);assert.ok(Math.abs(r.scoring[0].brier-.16)<1e-12);
 assert.equal(r.returns.resolvedSelections,2);assert.equal(r.returns.netUnitProfit,.98);assert.equal(r.returns.netRoi,.49);assert.equal(r.actualProfit,null);
 const next=report(x.dir,{...x.heads,date:'2026-01-03',returnInputs:x.returnInputs});assert.equal(next.pendingAtCutoff,0);assert.equal(next.returns.netUnitProfit,-1.02);
});
test('empty and missing return evidence are not zero ROI',t=>{
 const x=fixture(t,true),r=report(x.dir,{...x.heads,date:'2026-01-02',returnInputs:x.returnInputs});assert.equal(r.scored,0);assert.deepEqual(r.scoring,[]);assert.equal(r.returns.netRoi,null);
 assert.equal(report(x.dir,{...x.heads,date:'2026-01-02'}).returns.status,'NOT_SUPPLIED');
});
test('invalid date, wrong chain heads, invalid cost inputs blocked',t=>{
 const x=fixture(t);for(const patch of [{date:'2026-02-30'},{expectedLedgerHead:h},{returnInputs:{decisions:[]}}])assert.equal(report(x.dir,{...x.heads,date:'2026-01-02',...patch}).status,'BLOCKED');
});
