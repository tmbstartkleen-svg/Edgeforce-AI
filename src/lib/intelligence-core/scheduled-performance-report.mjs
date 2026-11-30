/** Explicit local scheduler entrypoint; no polling, network or notification transport. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {buildDailyPerformanceReport} from './daily-performance-research.mjs';
const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function day(t){const p=Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;}
export function previousEasternDate(now=Date.now()){
 if(!Number.isFinite(now))throw Error('INVALID_CLOCK');
 const today=day(now);return new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10);
}
const status=(state,reason,extra={})=>({status:state,reason,...extra,backgroundDelivery:false,actualProfit:null,calibrationEligible:false,executionEligible:false});
function privateDirectory(dir){
 if(typeof dir!=='string'||!path.isAbsolute(dir))throw Error('ABSOLUTE_PRIVATE_DIRECTORY_REQUIRED');
 const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||(st.mode&0o077)!==0)throw Error('PRIVATE_DIRECTORY_REQUIRED');
 return fs.realpathSync(dir);
}
function existingFile(file,bytes){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&0o077)!==0||s.nlink!==1||s.size!==bytes.length)return false;
  return fs.readFileSync(fd).equals(bytes);
 }finally{fs.closeSync(fd);}
}
export function runScheduledPerformanceReport({enabled=false,storeDir,reportDir,expectedLedgerHead,expectedReceiptHead,returnInputs}={}){
 if(enabled!==true)return status('DISABLED','EXPLICIT_OPT_IN_REQUIRED');
 let temp=null,published=false;
 try{
  if(!hash(expectedLedgerHead)||!hash(expectedReceiptHead))throw Error('EXPECTED_HEADS_REQUIRED');
  const source=privateDirectory(storeDir),dest=privateDirectory(reportDir);
  if(source===dest||source.startsWith(dest+path.sep)||dest.startsWith(source+path.sep))throw Error('SEPARATE_REPORT_DIRECTORY_REQUIRED');
  const now=Date.now(),date=previousEasternDate(now);
  const report=buildDailyPerformanceReport(source,{date,expectedLedgerHead,expectedReceiptHead,returnInputs});
  if(report.status!=='DAILY_PERFORMANCE_RESEARCH_ONLY'||report.dayComplete!==true)return status('BLOCKED','DAILY_REPORT_UNAVAILABLE');
  const bytes=Buffer.from(JSON.stringify(report,null,2)+'\n','utf8');
  if(bytes.length>16*1024*1024)throw Error('REPORT_TOO_LARGE');
  const reportDigest=createHash('sha256').update(bytes).digest('hex'),file=path.join(dest,date+'.json');
  const notice={title:'EdgeForce daily research',body:report.scored===0?'No scored forecast evidence was available for the completed reporting day.':'A local research report is available for review.',category:'OPERATIONAL_EVIDENCE_ONLY',delivery:'NOT_SENT'};
  function verifyExisting(){
   if(existingFile(file,bytes))return status('ALREADY_PUBLISHED','IDENTICAL_REPORT',{date,reportDigest,notice});
   return status('BLOCKED','EXISTING_REPORT_DIFFERS',{date});
  }
  try{return verifyExisting();}catch(e){if(e.code!=='ENOENT')throw e;}
  temp=path.join(dest,'.pending-'+randomUUID());
  const fd=fs.openSync(temp,'wx',0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.linkSync(temp,file);published=true;}
  catch(e){if(e.code==='EEXIST')return verifyExisting();throw e;}
  fs.unlinkSync(temp);temp=null;
  const d=fs.openSync(dest,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
  return status('PUBLISHED_LOCAL_RESEARCH_ONLY','REPORT_WRITTEN',{date,reportDigest,notice});
 }catch{return status('BLOCKED',published?'PUBLICATION_REQUIRES_INSPECTION':'INVALID_OR_UNAVAILABLE_REPORT_INPUT',{reinspectionRequired:published});}
 finally{if(temp!==null){try{fs.unlinkSync(temp);}catch{}}}
}
