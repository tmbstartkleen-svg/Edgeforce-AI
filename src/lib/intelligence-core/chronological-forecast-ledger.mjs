/** Pure offline append-only research record. Hashes detect changes, not authenticity. */
import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const ZERO='0'.repeat(64);
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const iso=x=>new Date(time(x)).toISOString();
const prob=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const fail=reason=>({ok:false,reason,sourceAuthenticityCertified:false,calibrationEligible:false});
function identity(c){
 if(!c||![c.providerId,c.sport,c.leagueId,c.eventId,c.marketId,c.scope,c.rulesFingerprint].every(id)||!hash(c.rulesFingerprint)||!Array.isArray(c.outcomes)||![2,3].includes(c.outcomes.length)||!c.outcomes.every(id)||new Set(c.outcomes).size!==c.outcomes.length||c.outcomes.some(x=>['PUSH','VOID'].includes(x)))return null;
 // Exact ordered outcome set; contract identity also includes venue-independent stat and line scope.
 if(c.athleteId!==undefined&&c.athleteId!==null&&!id(c.athleteId))return null;
 if(c.statKey!==undefined&&c.statKey!==null&&!id(c.statKey))return null;
 if(c.line!==undefined&&c.line!==null&&(typeof c.line!=='number'||!Number.isFinite(c.line)||Math.abs(c.line)>10000||!Number.isInteger(c.line*2)))return null;
 if((c.athleteId!=null||c.statKey!=null)&&!(id(c.athleteId)&&id(c.statKey)&&Number.isFinite(c.line)))return null;
 return {providerId:c.providerId,sport:c.sport,leagueId:c.leagueId,eventId:c.eventId,marketId:c.marketId,scope:c.scope,rulesFingerprint:c.rulesFingerprint,athleteId:c.athleteId??null,statKey:c.statKey??null,line:c.line??null,outcomes:[...c.outcomes]};
}
function forecast(raw,now){
 const c=identity(raw?.contract),issued=time(raw?.issuedAt),start=time(raw?.startAt),cutoff=time(raw?.trainingCutoff);
 if(!c||![raw.modelId,raw.modelVersion].every(id)||!hash(raw.modelArtifactSha256)||!Array.isArray(raw.probabilities)||raw.probabilities.length!==c.outcomes.length||!raw.probabilities.every(prob)||Math.abs(raw.probabilities.reduce((s,p)=>s+p,0)-1)>1e-9)return fail('INVALID_FORECAST_IDENTITY_OR_PROBABILITIES');
 if(![issued,start,cutoff].every(Number.isFinite)||!(cutoff<=issued&&issued<start&&issued<=now))return fail('INVALID_FORECAST_CHRONOLOGY');
 if(!Array.isArray(raw.trainingEvidence)||raw.trainingEvidence.length<1||raw.trainingEvidence.length>10000)return fail('TRAINING_EVIDENCE_REQUIRED');
 const seen=new Set(),training=[];
 for(const r of raw.trainingEvidence){
  const completed=time(r?.completedAt),observed=time(r?.observedAt);
  if(!r||!id(r.eventId)||r.providerId!==c.providerId||r.sport!==c.sport||r.leagueId!==c.leagueId||r.eventId===c.eventId||seen.has(r.eventId)||!hash(r.evidenceSha256)||![completed,observed].every(Number.isFinite)||!(completed<=observed&&observed<=cutoff))return fail('INVALID_OR_LEAKED_TRAINING_EVIDENCE');
  seen.add(r.eventId);training.push({eventId:r.eventId,providerId:r.providerId,sport:r.sport,leagueId:r.leagueId,completedAt:iso(r.completedAt),observedAt:iso(r.observedAt),evidenceSha256:r.evidenceSha256});
 }
 training.sort((a,b)=>a.eventId.localeCompare(b.eventId));
 return {ok:true,value:{kind:'FORECAST',contract:c,modelId:raw.modelId,modelVersion:raw.modelVersion,modelArtifactSha256:raw.modelArtifactSha256,trainingCutoff:iso(raw.trainingCutoff),issuedAt:iso(raw.issuedAt),startAt:iso(raw.startAt),probabilities:[...raw.probabilities],trainingEvidence:training}};
}
function settlement(raw,forecasts,now){
 const linked=forecasts.get(raw?.forecastHash),c=identity(raw?.contract),completed=time(raw?.completedAt),observed=time(raw?.observedAt);
 if(!linked||!c||JSON.stringify(c)!==JSON.stringify(linked.contract))return fail('SETTLEMENT_CONTRACT_MISMATCH');
 if(![completed,observed].every(Number.isFinite)||!(time(linked.startAt)<completed&&completed<=observed&&observed<=now))return fail('INVALID_SETTLEMENT_CHRONOLOGY');
 if(raw.final!==true||!hash(raw.resultEvidenceSha256)||!id(raw.reviewId)||!['RESULT','PUSH','VOID'].includes(raw.disposition))return fail('FINAL_RESULT_EVIDENCE_REQUIRED');
 if(raw.disposition==='RESULT'?!c.outcomes.includes(raw.outcome):raw.outcome!==null)return fail('INVALID_SETTLEMENT_OUTCOME');
 return {ok:true,value:{kind:'SETTLEMENT',forecastHash:raw.forecastHash,contract:c,completedAt:iso(raw.completedAt),observedAt:iso(raw.observedAt),final:true,disposition:raw.disposition,outcome:raw.outcome,resultEvidenceSha256:raw.resultEvidenceSha256,reviewId:raw.reviewId}};
}
const key=c=>JSON.stringify([c.modelId,c.modelVersion,c.contract.providerId,c.contract.sport,c.contract.leagueId,c.contract.eventId,c.contract.marketId,c.contract.scope,c.contract.rulesFingerprint,c.contract.athleteId,c.contract.statKey,c.contract.line,[...c.contract.outcomes].sort()]);
function validate(entries,now){
 if(!Array.isArray(entries)||entries.length>5000||!Number.isFinite(now))return fail('INVALID_LEDGER');
 let prev=ZERO,lastRecordTime=-Infinity;
 const forecasts=new Map(),settled=new Set(),identities=new Set();
 for(let i=0;i<entries.length;i++){
  const e=entries[i];
  if(!e||e.sequence!==i+1||e.previousHash!==prev||!hash(e.entryHash)||!e.record||digest([e.sequence,e.previousHash,e.record])!==e.entryHash)return fail('HASH_CHAIN_MISMATCH');
  const r=e.record,checked=r.kind==='FORECAST'?forecast(r,now):r.kind==='SETTLEMENT'?settlement(r,forecasts,now):fail('UNKNOWN_RECORD_KIND');
  if(!checked.ok)return checked;
  if(JSON.stringify(checked.value)!==JSON.stringify(r))return fail('NONCANONICAL_RECORD');
  const t=time(r.kind==='FORECAST'?r.issuedAt:r.observedAt);
  if(t<lastRecordTime)return fail('NON_MONOTONIC_LEDGER_TIME');
  if(r.kind==='FORECAST'){
   const k=key(r);
   if(identities.has(k))return fail('DUPLICATE_FORECAST_IDENTITY');
   identities.add(k);forecasts.set(e.entryHash,r);
  }else{
   if(settled.has(r.forecastHash))return fail('DUPLICATE_SETTLEMENT');
   settled.add(r.forecastHash);
  }
  prev=e.entryHash;lastRecordTime=t;
 }
 return {ok:true,headHash:prev,lastRecordTime,forecasts,settled,identities};
}
export function inspectChronologicalLedger(entries,{now=Date.now(),expectedHeadHash}={}){
 const v=validate(entries,now);if(!v.ok)return v;
 if(expectedHeadHash!==undefined&&(!hash(expectedHeadHash)||expectedHeadHash!==v.headHash))return fail('EXPECTED_HEAD_MISMATCH');
 return {ok:true,headHash:v.headHash,entries:entries.length,forecasts:v.forecasts.size,settlements:v.settled.size,pending:v.forecasts.size-v.settled.size,externalHeadCompared:expectedHeadHash!==undefined,sourceAuthenticityCertified:false,calibrationEligible:false};
}
export function appendChronologicalRecord(entries,raw,{now=Date.now(),expectedHeadHash}={}){
 const v=validate(entries,now);if(!v.ok)return v;
 if(entries.length>=5000)return fail('LEDGER_CAPACITY_REACHED');
 if(!hash(expectedHeadHash)||expectedHeadHash!==v.headHash)return fail('EXPECTED_HEAD_REQUIRED_OR_MISMATCH');
 const checked=raw?.kind==='FORECAST'?forecast(raw,now):raw?.kind==='SETTLEMENT'?settlement(raw,v.forecasts,now):fail('UNKNOWN_RECORD_KIND');
 if(!checked.ok)return checked;
 const r=checked.value,t=time(r.kind==='FORECAST'?r.issuedAt:r.observedAt);
 if(t<v.lastRecordTime)return fail('NON_MONOTONIC_LEDGER_TIME');
 if(r.kind==='FORECAST'&&v.identities.has(key(r)))return fail('DUPLICATE_FORECAST_IDENTITY');
 if(r.kind==='SETTLEMENT'&&v.settled.has(r.forecastHash))return fail('DUPLICATE_SETTLEMENT');
 const sequence=entries.length+1,previousHash=v.headHash,entry={sequence,previousHash,record:r,entryHash:digest([sequence,previousHash,r])};
 return {ok:true,entry,headHash:entry.entryHash,sourceAuthenticityCertified:false,calibrationEligible:false};
}
export const emptyChronologicalLedgerHead=ZERO;
