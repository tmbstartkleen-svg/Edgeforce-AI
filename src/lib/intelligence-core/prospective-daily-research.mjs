/** Offline orchestration of explicit research records, not a live data collector. */
import {appendProspectiveStore,inspectProspectiveStore} from './prospective-forecast-store.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=reason=>({status:'BLOCKED',reason,calibrationEligible:false,executionEligible:false});
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
function day(t){
 const parts=Object.fromEntries(eastern.formatToParts(new Date(t)).map(x=>[x.type,x.value]));
 return parts.year+'-'+parts.month+'-'+parts.day;
}
const validDay=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
export function admitProspectiveBatch(dir,records,{expectedLedgerHead,expectedReceiptHead}={}){
 if(!hash(expectedLedgerHead)||!hash(expectedReceiptHead)||!Array.isArray(records)||!records.length||records.length>100)return fail('INVALID_BATCH_OR_HEADS');
 let ledgerHead=expectedLedgerHead,receiptHead=expectedReceiptHead;
 const admitted=[];
 for(let index=0;index<records.length;index++){
  const r=appendProspectiveStore(dir,records[index],{expectedLedgerHead:ledgerHead,expectedReceiptHead:receiptHead});
  if(!r.ok)return {status:'BATCH_STOPPED',reason:r.reason,failedIndex:index,unattempted:records.length-index-1,admitted,ledgerHead,receiptHead,reinspectionRequired:r.published===true,calibrationEligible:false,executionEligible:false};
  ledgerHead=r.ledgerHead;receiptHead=r.receiptHead;
  admitted.push({index,kind:r.entry.record.kind,entryHash:ledgerHead,receiptHash:receiptHead,receivedAt:r.receipt.receivedAt});
 }
 return {status:'BATCH_ADMITTED_LOCAL_RESEARCH_ONLY',admitted,ledgerHead,receiptHead,calibrationEligible:false,executionEligible:false};
}
function group(r){
 const c=r.contract;
 return JSON.stringify([r.modelId,r.modelVersion,r.modelArtifactSha256,c.providerId,c.sport,c.leagueId,c.marketId,c.scope,c.rulesFingerprint,c.athleteId,c.statKey,c.line,c.outcomes]);
}
function metrics(rows){
 if(!rows.length)return {scored:0,brierScore:null,logLoss:null};
 let brier=0,log=0;
 for(const {forecast:f,result:s} of rows){
  const i=f.contract.outcomes.indexOf(s.outcome),p=f.probabilities;
  const v=p.reduce((sum,x,k)=>sum+(x-Number(i===k))**2,0);
  brier+=p.length===2?v/2:v;
  log-=Math.log(Math.max(1e-15,Math.min(1-1e-15,p[i])));
 }
 return {scored:rows.length,brierScore:brier/rows.length,logLoss:log/rows.length};
}
export function reportProspectiveDay(dir,date,{expectedLedgerHead,expectedReceiptHead}={}){
 if(!validDay(date)||date>day(Date.now())||!hash(expectedLedgerHead)||!hash(expectedReceiptHead))return fail('INVALID_DATE_OR_HEADS');
 const state=inspectProspectiveStore(dir,{expectedLedgerHead,expectedReceiptHead});
 if(!state.ok)return fail(state.reason);
 const forecasts=new Map(),settled=new Map(),groups=new Map();
 // Receipt date, not the supplied issuance or observed date, controls admission into a daily report.
 for(const receipt of state.receipts){
  if(day(receipt.receivedAt)>date)continue;
  const entry=receipt.entry,r=entry.record,receivedDay=day(receipt.receivedAt);
  if(r.kind==='FORECAST')forecasts.set(entry.entryHash,{r,receivedDay});
  else settled.set(r.forecastHash,{r,receivedDay});
 }
 for(const [forecastHash,{r:f,receivedDay}] of forecasts){
  const k=group(f),c=f.contract;
  if(!groups.has(k))groups.set(k,{identity:{modelId:f.modelId,modelVersion:f.modelVersion,modelArtifactSha256:f.modelArtifactSha256,providerId:c.providerId,sport:c.sport,leagueId:c.leagueId,marketId:c.marketId,scope:c.scope,rulesFingerprint:c.rulesFingerprint,athleteId:c.athleteId,statKey:c.statKey,line:c.line,outcomes:c.outcomes},forecastsReceivedToday:0,settlementsReceivedToday:0,pendingAtCutoff:0,pushesToday:0,voidsToday:0,rows:[],events:new Set()});
  const g=groups.get(k),s=settled.get(forecastHash);
  if(receivedDay===date)g.forecastsReceivedToday++;
  if(!s){g.pendingAtCutoff++;continue;}
  if(s.receivedDay!==date)continue;
  g.settlementsReceivedToday++;
  if(s.r.disposition==='PUSH'){g.pushesToday++;continue;}
  if(s.r.disposition==='VOID'){g.voidsToday++;continue;}
  g.rows.push({forecast:f,result:s.r});g.events.add(JSON.stringify([c.providerId,c.sport,c.leagueId,c.eventId]));
 }
 const reports=[...groups.values()].map(({rows,events,...g})=>({...g,distinctScoredEvents:events.size,brierDefinition:g.identity.outcomes.length===2?'BINARY_MEAN_SQUARED_ERROR':'MULTICLASS_SUM_SQUARED_ERROR',...metrics(rows)}));
 const totals=Object.fromEntries(['forecastsReceivedToday','settlementsReceivedToday','pendingAtCutoff','pushesToday','voidsToday','scored'].map(k=>[k,reports.reduce((s,r)=>s+r[k],0)]));
 return {status:'DAILY_LOCAL_RESEARCH_ONLY',date,timeZone:'America/New_York',basis:'LOCAL_RECEIPT_DATE',dayComplete:date<day(Date.now()),ledgerHead:state.ledgerHead,receiptHead:state.receiptHead,totals,groups:reports,actualProfit:null,roi:null,sourceAuthenticityCertified:false,prospectiveTimestampCertified:false,calibrationEligible:false,executionEligible:false};
}
