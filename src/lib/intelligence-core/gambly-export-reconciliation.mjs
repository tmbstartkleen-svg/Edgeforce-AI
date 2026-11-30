/** Compare export contents and stage explicit review mappings; never import or mutate a ledger. */
import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {inspectChronologicalLedger,appendChronologicalRecord} from './chronological-forecast-ledger.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const fail=reason=>({status:'BLOCKED',reason,remoteWritesPerformed:0,admittedRecords:0,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false});
const digest=x=>createHash('sha256').update(x,'utf8').digest('hex');
function canonical(x,depth=0){
 if(depth>24)throw Error('JSON_DEPTH_LIMIT');
 if(x===null||typeof x==='string'||typeof x==='boolean')return JSON.stringify(x);
 if(typeof x==='number'&&Number.isFinite(x))return JSON.stringify(x);
 if(Array.isArray(x))return '['+x.map(v=>canonical(v,depth+1)).join(',')+']';
 if(obj(x)&&[Object.prototype,null].includes(Object.getPrototypeOf(x)))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k],depth+1)).join(',')+'}';
 throw Error('INVALID_JSON_VALUE');
}
function readExport(value){
 if(obj(value)&&Object.keys(value).length===1&&typeof value.text==='string'){
  if(Buffer.byteLength(value.text,'utf8')>16*1024*1024)throw Error('EXPORT_SIZE_LIMIT');
  value=JSON.parse(value.text);
 }
 if(!obj(value)||value.schema!=='monte-market-ledger/1'||!Array.isArray(value.records)||value.records.length>20000)throw Error('INVALID_EXPORT_SCHEMA');
 let bytes=0;const counts=new Map();
 for(const row of value.records){
  if(!obj(row))throw Error('INVALID_EXPORT_ROW');
  const serialized=canonical(row);bytes+=Buffer.byteLength(serialized,'utf8');
  if(bytes>16*1024*1024)throw Error('EXPORT_SIZE_LIMIT');
  const d=digest(serialized);counts.set(d,(counts.get(d)||0)+1);
 }
 const inventory=[...counts].sort((a,b)=>a[0].localeCompare(b[0])).map(([recordDigest,occurrences])=>({recordDigest,occurrences}));
 return {count:value.records.length,counts,inventory,contentDigest:digest(canonical({schema:value.schema,inventory}))};
}
export function reconcileGamblyExports({previousExport,currentExport,previousCapturedAt,currentCapturedAt,asOf,maxAgeMs=3600000}={}){
 const prior=time(previousCapturedAt),current=time(currentCapturedAt),now=time(asOf);
 if(![prior,current,now].every(Number.isFinite)||!(prior<current&&current<=now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||now-current>maxAgeMs)return fail('INVALID_OR_STALE_CAPTURE_CHRONOLOGY');
 try{
  const a=readExport(previousExport),b=readExport(currentExport);
  const added=[],removed=[],unchanged=[];
  for(const k of [...new Set([...a.counts.keys(),...b.counts.keys()])].sort()){
   const before=a.counts.get(k)||0,after=b.counts.get(k)||0;
   if(after>before)added.push({recordDigest:k,occurrences:after-before});
   if(before>after)removed.push({recordDigest:k,occurrences:before-after});
   if(Math.min(before,after)>0)unchanged.push({recordDigest:k,occurrences:Math.min(before,after)});
  }
  return {status:'EXPORT_CONTENT_RECONCILED_REVIEW_ONLY',previousContentDigest:a.contentDigest,currentContentDigest:b.contentDigest,previousRecordCount:a.count,currentRecordCount:b.count,added,removed,unchanged,duplicateContentGroups:b.inventory.filter(r=>r.occurrences>1).length,recordIdentityReconciled:false,mutationsInferred:false,sourceAuthenticityCertified:false,remoteWritesPerformed:0,admittedRecords:0,calibrationEligible:false,executionEligible:false};
 }catch(e){return fail(e.message);}
}
export function reviewGamblyMappingProposals({exportLedger,capturedAt,asOf,expectedExportDigest,proposals,ledgerEntries,expectedLedgerHead,maxAgeMs=3600000}={}){
 const capture=time(capturedAt),now=time(asOf);
 if(![capture,now].every(Number.isFinite)||capture>now||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||now-capture>maxAgeMs||!hash(expectedExportDigest)||!hash(expectedLedgerHead)||!Array.isArray(proposals)||proposals.length>100)return fail('INVALID_REVIEW_CONFIGURATION');
 let ex;try{ex=readExport(exportLedger);}catch(e){return fail(e.message);}
 if(ex.contentDigest!==expectedExportDigest)return fail('EXPORT_DIGEST_MISMATCH');
 const ledger=inspectChronologicalLedger(ledgerEntries,{now,expectedHeadHash:expectedLedgerHead});
 if(!ledger.ok)return fail(ledger.reason);
 const frequencies=new Map();for(const p of proposals)if(hash(p?.recordDigest))frequencies.set(p.recordDigest,(frequencies.get(p.recordDigest)||0)+1);
 const proposed=[],withheld=[];
 for(let index=0;index<proposals.length;index++){
  const p=proposals[index],d=p?.recordDigest;
  let reason=null;
  if(!hash(d)||ex.counts.get(d)!==1||frequencies.get(d)!==1)reason='MISSING_OR_AMBIGUOUS_EXPORT_CONTENT';
  else if(!hash(p.mappingEvidenceSha256)||typeof p.reviewId!=='string'||!p.reviewId.trim()||p.reviewId.length>256||!Number.isFinite(time(p.reviewedAt))||time(p.reviewedAt)<capture||time(p.reviewedAt)>now)reason='EXPLICIT_MAPPING_REVIEW_REQUIRED';
  else if(!obj(p.candidate)||!['FORECAST','SETTLEMENT'].includes(p.candidate.kind))reason='EXPLICIT_CANONICAL_CANDIDATE_REQUIRED';
  else{
   // The supplied candidate is tested against the existing ledger only.
   // Preview hashes never become a new ledger head or authorize an append.
   const check=appendChronologicalRecord(ledgerEntries,p.candidate,{now,expectedHeadHash:expectedLedgerHead});
   if(!check.ok)reason=check.reason;
   else if(p.candidate.kind==='FORECAST'&&(time(p.candidate.issuedAt)>capture||now>=time(p.candidate.startAt)||now-time(p.candidate.issuedAt)>300000))reason='FORECAST_NOT_ELIGIBLE_FOR_CURRENT_LOCAL_RECEIPT';
   else if(p.candidate.kind==='SETTLEMENT'&&time(p.candidate.observedAt)>capture)reason='SETTLEMENT_AFTER_EXPORT_CAPTURE';
   else proposed.push({index,recordDigest:d,kind:p.candidate.kind,structuralValidationPassed:true,status:'REVIEW_REQUIRED_NOT_ADMITTED'});
  }
  if(reason)withheld.push({index,recordDigest:hash(d)?d:null,reason});
 }
 return {status:'MAPPING_PROPOSALS_REVIEW_ONLY',exportContentDigest:ex.contentDigest,exportRecordCount:ex.count,expectedLedgerHead,proposals:proposed,withheld,sourceRecordSchemaVerified:false,sourceToCandidateMappingVerified:false,crossProposalConflictsChecked:false,sourceAuthenticityCertified:false,remoteWritesPerformed:0,admittedRecords:0,calibrationEligible:false,executionEligible:false};
}
