/** Read-only daily performance projection over the validated local receipt spool. */
import {inspectProspectiveStore} from './prospective-forecast-store.mjs';
import {evaluateChronologicalReturns} from './chronological-return-research.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
function day(t){const p=Object.fromEntries(fmt.formatToParts(new Date(t)).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day;}
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const fail=reason=>({status:'BLOCKED',reason,actualProfit:null,calibrationEligible:false,executionEligible:false});
export function buildDailyPerformanceReport(dir,{date,expectedLedgerHead,expectedReceiptHead,returnInputs}={}){
 const now=Date.now();
 if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date||date>day(now)||!hash(expectedLedgerHead)||!hash(expectedReceiptHead))return fail('INVALID_DATE_OR_HEADS');
 const state=inspectProspectiveStore(dir,{expectedLedgerHead,expectedReceiptHead});
 if(!state.ok)return fail(state.reason);
 const prefix=state.receipts.filter(r=>day(r.receivedAt)<=date);
 const entries=prefix.map(r=>r.entry),prefixHead=entries.at(-1)?.entryHash??'0'.repeat(64);
 const forecasts=new Map(),settled=new Set(),today=new Map(),groups=new Map();
 let receivedToday=0,pushes=0,voids=0;
 for(const r of prefix){
  const e=r.entry,v=e.record;
  if(v.kind==='FORECAST'){forecasts.set(e.entryHash,v);if(day(r.receivedAt)===date)receivedToday++;continue;}
  settled.add(v.forecastHash);
  if(day(r.receivedAt)!==date)continue;
  today.set(v.forecastHash,v);
  if(v.disposition==='PUSH')pushes++;
  if(v.disposition==='VOID')voids++;
 }
 for(const [ref,s] of today){
  if(s.disposition!=='RESULT')continue;
  const f=forecasts.get(ref),c=f.contract,n=c.outcomes.length;
  const key=JSON.stringify([c.providerId,c.sport,c.leagueId,f.modelId,f.modelVersion,f.modelArtifactSha256,c.scope,c.rulesFingerprint,c.statKey,c.line,c.outcomes]);
  if(!groups.has(key))groups.set(key,{identity:{providerId:c.providerId,sport:c.sport,leagueId:c.leagueId,modelId:f.modelId,modelVersion:f.modelVersion,modelArtifactSha256:f.modelArtifactSha256,scope:c.scope,rulesFingerprint:c.rulesFingerprint,statKey:c.statKey,line:c.line,outcomes:c.outcomes},scores:[],logs:[],events:new Set()});
  const g=groups.get(key),i=c.outcomes.indexOf(s.outcome);
  g.scores.push(f.probabilities.reduce((a,p,j)=>a+(p-Number(j===i))**2,0)/(n===2?2:1));
  g.logs.push(-Math.log(Math.max(1e-15,f.probabilities[i])));
  g.events.add(c.eventId);
 }
 const scoring=[...groups.values()].map(g=>({identity:g.identity,scored:g.scores.length,distinctEvents:g.events.size,brierDefinition:g.identity.outcomes.length===2?'BINARY_MEAN_SQUARED_ERROR':'MULTICLASS_SUM_SQUARED_ERROR',brier:mean(g.scores),logLoss:mean(g.logs)}));
 let returns={status:'NOT_SUPPLIED',resolvedSelections:0,netUnitProfit:null,netRoi:null,actualProfit:null};
 if(returnInputs!==undefined){
  if(!returnInputs||!Array.isArray(returnInputs.decisions)||returnInputs.decisions.length>5000||!Array.isArray(returnInputs.closingQuotes??[])||(returnInputs.closingQuotes??[]).length>10000)return fail('INVALID_RETURN_INPUTS');
  const candidateRefs=new Set(returnInputs.decisions.filter(d=>today.has(d?.forecastHash)).map(d=>d.forecastHash));
  const r=evaluateChronologicalReturns(entries,{now,expectedHeadHash:prefixHead,decisions:returnInputs.decisions.filter(d=>today.has(d?.forecastHash)),closingQuotes:(returnInputs.closingQuotes??[]).filter(q=>candidateRefs.has(q?.forecastHash)),costScenario:returnInputs.costScenario});
  if(r.status==='BLOCKED')return fail(r.reason);
  const details=r.details.filter(d=>d.netUnitReturn!==null),n=details.length;
  returns={status:'HYPOTHETICAL_RETURNS_ONLY',resolvedSelections:n,settledForecastsToday:today.size,coverage:today.size?n/today.size:null,rejectedDecisions:r.rejectedDecisions,wins:details.filter(d=>d.disposition==='WIN').length,losses:details.filter(d=>d.disposition==='LOSS').length,pushes:details.filter(d=>d.disposition==='PUSH').length,voids:details.filter(d=>d.disposition==='VOID').length,stakeUnits:n,netUnitProfit:n?details.reduce((a,d)=>a+d.netUnitReturn,0):null,netRoi:mean(details.map(d=>d.netUnitReturn)),nearStartPaired:details.filter(d=>d.closingStatus==='NEAR_START_PROXY').length,meanNoVigChange:mean(details.filter(d=>d.closingStatus==='NEAR_START_PROXY').map(d=>d.noVigProbabilityChange)),actualProfit:null,costScenario:r.costScenario,prospectiveDecisionCertified:false};
 }
 return {status:'DAILY_PERFORMANCE_RESEARCH_ONLY',date,timeZone:'America/New_York',dayComplete:date<day(now),basis:'LOCAL_SETTLEMENT_RECEIPT_DATE',ledgerHead:prefixHead,receiptHead:prefix.at(-1)?.receiptHash??'0'.repeat(64),forecastsReceivedToday:receivedToday,settlementsReceivedToday:today.size,pendingAtCutoff:forecasts.size-settled.size,pushes,voids,scored:today.size-pushes-voids,scoring,returns,actualProfit:null,sourceAuthenticityCertified:false,prospectiveTimestampCertified:false,calibrationEligible:false,executionEligible:false};
}
