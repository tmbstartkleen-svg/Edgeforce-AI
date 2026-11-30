import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createHash} from 'node:crypto';
import {appendChronologicalRecord,emptyChronologicalLedgerHead as zero} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {admitProspectiveBatch as admit,reportProspectiveDay as report} from '../src/lib/intelligence-core/prospective-daily-research.mjs';
const h='a'.repeat(64),empty={expectedLedgerHead:zero,expectedReceiptHead:zero};
const hash=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
function dir(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'ef-daily-'));fs.chmodSync(d,0o700);t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
function forecast(id,issued,start){
 const i=Date.parse(issued),iso=t=>new Date(t).toISOString();
 return {kind:'FORECAST',contract:{providerId:'p',sport:'nba',leagueId:'nba',eventId:id,marketId:'ml',scope:'FULL',rulesFingerprint:h,outcomes:['HOME','AWAY']},modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:iso(i-1000),issuedAt:issued,startAt:start,probabilities:[.6,.4],trainingEvidence:[{providerId:'p',sport:'nba',leagueId:'nba',eventId:'older',completedAt:iso(i-86400000),observedAt:iso(i-86000000),evidenceSha256:h}]};
}
test('batch stops on first rejection and reports persisted prefix, not atomic rollback',t=>{
 const d=dir(t),now=Date.now(),r=forecast('e1',new Date(now-1000).toISOString(),new Date(now+3600000).toISOString());
 const b=admit(d,[r,{kind:'invalid'},{...r,contract:{...r.contract,eventId:'e2'}}],empty);
 assert.equal(b.status,'BATCH_STOPPED');assert.equal(b.admitted.length,1);assert.equal(b.failedIndex,1);assert.equal(b.unattempted,1);
 assert.equal(fs.existsSync(path.join(d,'000001.json')),true);assert.equal(fs.existsSync(path.join(d,'000002.json')),false);
 assert.equal(admit(d,[r],empty).status,'BATCH_STOPPED');
});
function fixture(d){
 // Explicit synthetic old receipts for report tests only, never admitted through the live receipt API.
 const entries=[];let ledgerHead=zero,receiptHead=zero;
 function write(raw,receivedAt){
  const a=appendChronologicalRecord(entries,raw,{now:Date.parse(receivedAt),expectedHeadHash:ledgerHead});
  assert.equal(a.ok,true,a.reason);
  const entry=a.entry,schema='PROSPECTIVE_LOCAL_V1',previousReceiptHash=receiptHead;
  receiptHead=hash([schema,previousReceiptHash,receivedAt,entry]);ledgerHead=a.headHash;entries.push(entry);
  fs.writeFileSync(path.join(d,String(entry.sequence).padStart(6,'0')+'.json'),JSON.stringify({schema,previousReceiptHash,receivedAt,entry,receiptHash:receiptHead}),{mode:0o600});
  return ledgerHead;
 }
 const issued='2026-01-02T03:00:00.000Z',start='2026-01-02T05:00:00.000Z';
 const a=forecast('e1',issued,start),b=forecast('e2',issued,start),c=forecast('e3',issued,start);
 const refs=[a,b,c].map(r=>write(r,issued));
 const settlement=(f,ref,disposition,outcome,observedAt)=>({kind:'SETTLEMENT',forecastHash:ref,contract:f.contract,completedAt:'2026-01-02T07:00:00.000Z',observedAt,final:true,disposition,outcome,resultEvidenceSha256:h,reviewId:'r'+f.contract.eventId});
 write(settlement(a,refs[0],'RESULT','HOME','2026-01-02T08:00:00.000Z'),'2026-01-02T08:00:00.000Z');
 write(settlement(b,refs[1],'PUSH',null,'2026-01-02T08:01:00.000Z'),'2026-01-02T08:01:00.000Z');
 write(settlement(c,refs[2],'RESULT','AWAY','2026-01-02T08:02:00.000Z'),'2026-01-03T08:00:00.000Z');
 return {expectedLedgerHead:ledgerHead,expectedReceiptHead:receiptHead};
}
test('Eastern day uses received time, including delayed result and pending as of cutoff',t=>{
 const d=dir(t),heads=fixture(d);
 const prior=report(d,'2026-01-01',heads),next=report(d,'2026-01-02',heads),later=report(d,'2026-01-03',heads);
 assert.equal(prior.totals.forecastsReceivedToday,3);assert.equal(prior.totals.pendingAtCutoff,3);assert.equal(prior.groups[0].brierScore,null);
 assert.equal(next.totals.settlementsReceivedToday,2);assert.equal(next.totals.pushesToday,1);assert.equal(next.totals.scored,1);assert.equal(next.totals.pendingAtCutoff,1);
 assert.ok(Math.abs(next.groups[0].brierScore-.16)<1e-12);
 assert.equal(later.totals.scored,1);assert.equal(later.totals.pendingAtCutoff,0);assert.ok(Math.abs(later.groups[0].brierScore-.36)<1e-12);
 assert.equal(later.roi,null);assert.equal(later.calibrationEligible,false);
});
test('empty report and invalid heads or impossible dates',t=>{
 const d=dir(t),r=report(d,'2026-01-01',empty);assert.equal(r.totals.scored,0);assert.deepEqual(r.groups,[]);
 assert.equal(report(d,'2026-02-30',empty).status,'BLOCKED');
 assert.equal(report(d,'2026-01-01',{...empty,expectedReceiptHead:h}).status,'BLOCKED');
});
