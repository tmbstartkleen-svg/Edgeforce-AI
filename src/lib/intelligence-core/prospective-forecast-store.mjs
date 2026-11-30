/** Local offline append-only research spool. Not a trusted timestamp authority. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {appendChronologicalRecord,inspectChronologicalLedger,emptyChronologicalLedgerHead} from './chronological-forecast-ledger.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const ZERO=emptyChronologicalLedgerHead,MAX_BYTES=8*1024*1024,MAX_TOTAL=64*1024*1024,MAX_ENTRIES=5000,MAX_ISSUE_LAG=300000;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const fail=reason=>({ok:false,reason,sourceAuthenticityCertified:false,prospectiveTimestampCertified:false,calibrationEligible:false});
const filename=n=>String(n).padStart(6,'0')+'.json';
function syncDirectory(dir){const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function checkDirectory(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))throw Error('ABSOLUTE_STORE_DIRECTORY_REQUIRED');
 const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink())throw Error('INVALID_STORE_DIRECTORY');
 if((st.mode&0o077)!==0)throw Error('PRIVATE_STORE_DIRECTORY_REQUIRED');
}
function readEntry(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const st=fs.fstatSync(fd);if(!st.isFile()||st.size>MAX_BYTES||st.nlink!==1)throw Error('INVALID_STORE_ENTRY_FILE');
  return {value:JSON.parse(fs.readFileSync(fd,'utf8')),size:st.size};
 }finally{fs.closeSync(fd);}
}
function load(dir,now){
 checkDirectory(dir);
 const names=fs.readdirSync(dir).filter(n=>n!=='writer.lock'&&!/^\.pending-[a-f0-9-]+$/.test(n)).sort();
 if(names.length>MAX_ENTRIES||names.some((n,i)=>n!==filename(i+1)))throw Error('STORE_SEQUENCE_OR_UNEXPECTED_FILE');
 const entries=[],receipts=[];let previous=ZERO,last=-Infinity,bytes=0;
 for(const name of names){
  const {value:r,size}=readEntry(path.join(dir,name));bytes+=size;if(bytes>MAX_TOTAL)throw Error('STORE_BYTE_LIMIT');
  const t=time(r?.receivedAt),e=r?.entry;
  if(!e||r.schema!=='PROSPECTIVE_LOCAL_V1'||r.previousReceiptHash!==previous||!hash(r.receiptHash)||digest([r.schema,r.previousReceiptHash,r.receivedAt,e])!==r.receiptHash||!Number.isFinite(t)||t<last||t>now)throw Error('STORE_RECEIPT_CHAIN_INVALID');
  const raw=e.record;
  if(raw?.kind==='FORECAST'){
   const issued=time(raw.issuedAt),start=time(raw.startAt);
   if(!(issued<=t&&t-issued<=MAX_ISSUE_LAG&&t<start))throw Error('STORED_FORECAST_NOT_PROSPECTIVE');
  }else if(raw?.kind==='SETTLEMENT'){
   if(!(time(raw.observedAt)<=t))throw Error('STORED_RESULT_RECEIPT_INVALID');
  }else throw Error('INVALID_RECORD_KIND');
  entries.push(e);receipts.push(r);previous=r.receiptHash;last=t;
 }
 const audit=inspectChronologicalLedger(entries,{now});if(!audit.ok)throw Error(audit.reason);
 return {entries,receipts,ledgerHead:audit.headHash,receiptHead:previous,bytes,last,forecasts:audit.forecasts,settlements:audit.settlements};
}
export function inspectProspectiveStore(dir,{expectedLedgerHead,expectedReceiptHead}={}){
 try{
  const state=load(dir,Date.now());
  if(expectedLedgerHead!==undefined&&expectedLedgerHead!==state.ledgerHead)return fail('EXPECTED_LEDGER_HEAD_MISMATCH');
  if(expectedReceiptHead!==undefined&&expectedReceiptHead!==state.receiptHead)return fail('EXPECTED_RECEIPT_HEAD_MISMATCH');
  return {ok:true,...state,sourceAuthenticityCertified:false,prospectiveTimestampCertified:false,calibrationEligible:false};
 }catch(e){return fail(e.code??e.message);}
}
export function appendProspectiveStore(dir,raw,{expectedLedgerHead,expectedReceiptHead}={}){
 if(!hash(expectedLedgerHead)||!hash(expectedReceiptHead))return fail('EXPECTED_HEADS_REQUIRED');
 let lock=null,temp=null,published=false,dirSync=false;
 try{
  checkDirectory(dir);
  // No timeout-based lock stealing; operator must investigate abandoned locks.
  lock=fs.openSync(path.join(dir,'writer.lock'),'wx',0o600);
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,createdAt:new Date().toISOString()}));
  fs.fsyncSync(lock);
  const state=load(dir,Date.now());
  if(state.ledgerHead!==expectedLedgerHead||state.receiptHead!==expectedReceiptHead)return fail('EXPECTED_HEAD_MISMATCH');
  if(state.entries.length>=MAX_ENTRIES)return fail('STORE_CAPACITY_REACHED');
  // Wall clock is captured by this process, never accepted from the input record.
  const now=Date.now(),receivedAt=new Date(now).toISOString();
  if(now<state.last)return fail('LOCAL_CLOCK_REGRESSION');
  if(raw?.kind==='FORECAST'){
   const issued=time(raw.issuedAt),start=time(raw.startAt);
   if(!(issued<=now&&now-issued<=MAX_ISSUE_LAG&&now<start))return fail('FORECAST_RECEIPT_NOT_PROSPECTIVE');
  }else if(raw?.kind==='SETTLEMENT'){
   if(!(time(raw.observedAt)<=now))return fail('RESULT_NOT_YET_OBSERVED');
  }else return fail('INVALID_RECORD_KIND');
  const added=appendChronologicalRecord(state.entries,raw,{now,expectedHeadHash:state.ledgerHead});
  if(!added.ok)return added;
  const entry=added.entry,schema='PROSPECTIVE_LOCAL_V1',previousReceiptHash=state.receiptHead;
  const envelope={schema,previousReceiptHash,receivedAt,entry,receiptHash:digest([schema,previousReceiptHash,receivedAt,entry])};
  const bytes=Buffer.from(JSON.stringify(envelope)+'\n','utf8');
  if(bytes.length>MAX_BYTES||state.bytes+bytes.length>MAX_TOTAL)return fail('STORE_BYTE_LIMIT');
  temp=path.join(dir,'.pending-'+randomUUID());
  const fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  // Refuse a forecast if processing crossed start or exceeded the receipt lag.
  if(raw.kind==='FORECAST'&&!(Date.now()<time(raw.startAt)&&Date.now()-time(raw.issuedAt)<=MAX_ISSUE_LAG))return fail('FORECAST_EXPIRED_BEFORE_PUBLISH');
  // Hard-link publishes atomically without replacing an existing record.
  fs.linkSync(temp,path.join(dir,filename(entry.sequence)));published=true;
  fs.unlinkSync(temp);temp=null;
  syncDirectory(dir);dirSync=true;
  return {ok:true,entry,receipt:envelope,ledgerHead:entry.entryHash,receiptHead:envelope.receiptHash,directorySynced:dirSync,sourceAuthenticityCertified:false,prospectiveTimestampCertified:false,calibrationEligible:false};
 }catch(e){
  if(published)return {...fail('PUBLISH_OUTCOME_REQUIRES_INSPECTION'),published:true,directorySynced:dirSync};
  return fail(lock===null&&e.code==='EEXIST'?'WRITER_LOCK_HELD':e.code??e.message);
 }finally{
  if(temp!==null){try{fs.unlinkSync(temp);}catch{}}
  if(lock!==null){try{fs.closeSync(lock);}catch{}try{fs.unlinkSync(path.join(dir,'writer.lock'));}catch{}}
 }
}
