/** Injected PostgreSQL client; no connections, schema changes, or remote forecast writes. */
import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {projectGamblyReadOnlyStatus} from './gambly-readonly-status.mjs';
import {reconcileGamblyExports} from './gambly-export-reconciliation.mjs';
const ZERO='0'.repeat(64),MAX=1000;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=20000;
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const fail=reason=>({status:'BLOCKED',reason,forecastAdmissions:0,remoteForecastWrites:0,calibrationEligible:false,executionEligible:false});
const readSql='SELECT sequence, previous_hash, receipt_hash, captured_at::text AS captured_at, payload FROM edgeforce_gambly_export_receipts ORDER BY sequence ASC LIMIT 1001';
const insertSql='INSERT INTO edgeforce_gambly_export_receipts (sequence, previous_hash, receipt_hash, captured_at, payload) VALUES ($1,$2,$3,$4::timestamptz,$5) ON CONFLICT DO NOTHING RETURNING receipt_hash';
function normalize(p){
 if(!p||p.schema!=='GAMBLY_EXPORT_RECEIPT_V1'||!hash(p.exportContentDigest)||!Number.isFinite(time(p.capturedAt))||!['EMPTY_EXPORT_ONLY','NONEMPTY_EXPORT_REVIEW_REQUIRED'].includes(p.sourceStatus)||![p.total,p.exported,p.prospective,p.declaredEligible,p.declaredScored,p.declaredVerifiedScored].every(count)||p.exported!==p.total||p.prospective>p.total||p.declaredEligible>p.prospective||p.declaredScored>p.declaredEligible||p.declaredVerifiedScored>p.declaredScored||(p.total===0)!==(p.sourceStatus==='EMPTY_EXPORT_ONLY'))return null;
 return {schema:p.schema,capturedAt:new Date(time(p.capturedAt)).toISOString(),exportContentDigest:p.exportContentDigest,sourceStatus:p.sourceStatus,total:p.total,exported:p.exported,prospective:p.prospective,declaredEligible:p.declaredEligible,declaredScored:p.declaredScored,declaredVerifiedScored:p.declaredVerifiedScored};
}
function inspectRows(rows,now){
 if(!Array.isArray(rows)||rows.length>MAX)return fail('RECEIPT_CAPACITY_OR_SHAPE');
 let head=ZERO,last=-Infinity,latest=null;
 for(let i=0;i<rows.length;i++){
  const r=rows[i];
  if(!r||r.sequence!==i+1||r.previous_hash!==head||!hash(r.receipt_hash)||typeof r.payload!=='string'||Buffer.byteLength(r.payload,'utf8')>8192)return fail('INVALID_RECEIPT_CHAIN');
  let p;try{p=JSON.parse(r.payload);}catch{return fail('INVALID_RECEIPT_PAYLOAD');}
  const n=normalize(p),t=time(n?.capturedAt),dbCapture=Date.parse(r.captured_at);
  if(!n||JSON.stringify(n)!==r.payload||t<=last||t>now||dbCapture!==t||digest([r.sequence,r.previous_hash,n])!==r.receipt_hash)return fail('RECEIPT_CONTENT_OR_CHRONOLOGY_MISMATCH');
  head=r.receipt_hash;last=t;latest=n;
 }
 return {status:'RECEIPT_CHAIN_RESEARCH_ONLY',head,sequence:rows.length,latest,forecastAdmissions:0,remoteForecastWrites:0,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false};
}
export function createGamblyReceiptStore(client){
 if(!client||typeof client.query!=='function')throw Error('SQL_CLIENT_REQUIRED');
 async function read(){
  try{const r=await client.query(readSql,[]);return inspectRows(r?.rows,Date.now());}
  catch{return fail('RECEIPT_READ_FAILED');}
 }
 return {read,
 async append({evaluation,exportLedger,capturedAt,expectedHead}={}){
  if(!hash(expectedHead))return fail('EXPECTED_HEAD_REQUIRED');
  const now=Date.now(),asOf=new Date(now).toISOString();
  const projected=projectGamblyReadOnlyStatus({evaluation,exportLedger,capturedAt,asOf});
  if(projected.status==='BLOCKED')return fail(projected.reason);
  // Digest the export without persisting original records. Empty previous capture
  // is an explicit local comparison reference, not claimed source history.
  const compared=reconcileGamblyExports({previousExport:{schema:'monte-market-ledger/1',records:[]},currentExport:exportLedger,previousCapturedAt:new Date(time(capturedAt)-1).toISOString(),currentCapturedAt:capturedAt,asOf});
  if(compared.status==='BLOCKED')return fail(compared.reason);
  const p=normalize({schema:'GAMBLY_EXPORT_RECEIPT_V1',capturedAt,exportContentDigest:compared.currentContentDigest,sourceStatus:projected.status,total:projected.ledger.total,exported:projected.ledger.exported,prospective:projected.ledger.prospective,declaredEligible:projected.ledger.declaredEligibleForecasts,declaredScored:projected.ledger.declaredScored,declaredVerifiedScored:projected.ledger.declaredVerifiedScored});
  if(!p)return fail('INVALID_PROJECTED_RECEIPT');
  const current=await read();if(current.status==='BLOCKED')return current;
  if(current.head!==expectedHead)return fail('EXPECTED_HEAD_MISMATCH');
  if(current.latest&&time(p.capturedAt)<=time(current.latest.capturedAt))return fail('NONINCREASING_CAPTURE');
  if(current.sequence>=MAX)return fail('RECEIPT_CAPACITY_REACHED');
  const seq=current.sequence+1,receiptHash=digest([seq,current.head,p]);
  // Competing appenders reading the same head target the same primary key.
  // The database uniqueness constraint makes at most one insert succeed.
  try{
   const r=await client.query(insertSql,[seq,current.head,receiptHash,p.capturedAt,JSON.stringify(p)]);
   if(r?.rowCount===0)return fail('APPEND_CONFLICT_REINSPECT');
   if(r?.rowCount!==1||r.rows?.length!==1||r.rows[0].receipt_hash!==receiptHash)return {...fail('APPEND_OUTCOME_REQUIRES_INSPECTION'),reinspectionRequired:true};
   return {status:'METADATA_RECEIPT_APPENDED',sequence:seq,head:receiptHash,receipt:p,metadataReceiptsWritten:1,forecastAdmissions:0,remoteForecastWrites:0,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false};
  }catch{return {...fail('APPEND_OUTCOME_REQUIRES_INSPECTION'),reinspectionRequired:true};}
 }};
}
export const emptyGamblyReceiptHead=ZERO;
