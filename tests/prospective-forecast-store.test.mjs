import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {appendProspectiveStore as append,inspectProspectiveStore as inspect} from '../src/lib/intelligence-core/prospective-forecast-store.mjs';
import {emptyChronologicalLedgerHead as zero} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
const h='a'.repeat(64);
function use(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ef-prospective-'));fs.chmodSync(dir,0o700);t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
function row(eventId='target'){
 const now=Date.now(),iso=t=>new Date(t).toISOString();
 return {kind:'FORECAST',contract:{providerId:'p',sport:'nba',leagueId:'nba',eventId,marketId:'ml',scope:'FULL',rulesFingerprint:h,outcomes:['HOME','AWAY']},modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:iso(now-120000),issuedAt:iso(now-1000),startAt:iso(now+3600000),probabilities:[.6,.4],trainingEvidence:[{providerId:'p',sport:'nba',leagueId:'nba',eventId:'prior',completedAt:iso(now-86400000),observedAt:iso(now-86300000),evidenceSha256:h}]};
}
const empty={expectedLedgerHead:zero,expectedReceiptHead:zero};
const heads=r=>({expectedLedgerHead:r.ledgerHead,expectedReceiptHead:r.receiptHead});
test('append persists across fresh reads, both heads required, no record replacement',t=>{
 const dir=use(t),a=append(dir,row(),empty);assert.equal(a.ok,true,a.reason);
 const r=inspect(dir,heads(a));assert.equal(r.ok,true);assert.equal(r.entries.length,1);assert.equal(r.forecasts,1);
 const first=fs.readFileSync(path.join(dir,'000001.json'),'utf8');
 const b=append(dir,row('target2'),heads(a));assert.equal(b.ok,true,b.reason);
 assert.equal(inspect(dir,heads(b)).entries.length,2);
 assert.equal(fs.readFileSync(path.join(dir,'000001.json'),'utf8'),first);
 assert.equal(append(dir,row('target3'),empty).reason,'EXPECTED_HEAD_MISMATCH');
 assert.equal(inspect(dir,heads(a)).ok,false);
 assert.equal(b.prospectiveTimestampCertified,false);
});
test('backdated and already-started forecasts are not accepted',t=>{
 const dir=use(t),r=row();
 assert.equal(append(dir,{...r,issuedAt:new Date(Date.now()-3600000).toISOString()},empty).reason,'FORECAST_RECEIPT_NOT_PROSPECTIVE');
 assert.equal(append(dir,{...r,startAt:new Date(Date.now()-100).toISOString()},empty).reason,'FORECAST_RECEIPT_NOT_PROSPECTIVE');
 assert.equal(inspect(dir).entries.length,0);
});
test('writer lock is not stolen or deleted by another writer',t=>{
 const dir=use(t),lock=path.join(dir,'writer.lock');fs.writeFileSync(lock,'owned');
 assert.equal(append(dir,row(),empty).reason,'WRITER_LOCK_HELD');assert.equal(fs.readFileSync(lock,'utf8'),'owned');
});
test('tampering and missing entries detected against retained heads',t=>{
 const dir=use(t),a=append(dir,row(),empty);assert.equal(a.ok,true);
 const file=path.join(dir,'000001.json'),data=JSON.parse(fs.readFileSync(file,'utf8'));data.receivedAt='2026-01-01T00:00:00Z';fs.writeFileSync(file,JSON.stringify(data));
 assert.equal(inspect(dir,heads(a)).ok,false);
 fs.unlinkSync(file);assert.equal(inspect(dir,heads(a)).reason,'EXPECTED_LEDGER_HEAD_MISMATCH');
});
test('future settlement and legacy or malformed record are withheld',t=>{
 const dir=use(t),f=row(),a=append(dir,f,empty);assert.equal(a.ok,true);
 const s={kind:'SETTLEMENT',forecastHash:a.ledgerHead,contract:f.contract,completedAt:new Date(Date.now()+7200000).toISOString(),observedAt:new Date(Date.now()+7300000).toISOString(),final:true,disposition:'RESULT',outcome:'HOME',resultEvidenceSha256:h,reviewId:'r'};
 assert.equal(append(dir,s,heads(a)).reason,'RESULT_NOT_YET_OBSERVED');
 assert.equal(append(dir,{p:.7,y:1},heads(a)).reason,'INVALID_RECORD_KIND');
 assert.equal(inspect(dir,heads(a)).entries.length,1);
});
