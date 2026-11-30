/** Offline, fixed-unit return scenarios. No selections generated, no simulated fills. */
import {inspectChronologicalLedger} from './chronological-forecast-ledger.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const mean=xs=>xs.length?xs.reduce((s,x)=>s+x,0)/xs.length:null;
const sum=xs=>xs.reduce((s,x)=>s+x,0);
const rate=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const axis=c=>[c?.providerId,c?.sport,c?.leagueId,c?.eventId,c?.marketId,c?.scope,c?.rulesFingerprint,c?.athleteId??null,c?.statKey??null,c?.line??null,c?.outcomes];
const match=(a,b)=>JSON.stringify(axis(a))===JSON.stringify(axis(b));
const fail=reason=>({status:'BLOCKED',reason,actualProfit:null,calibrationEligible:false,executionEligible:false});
function quote(q,f){
 if(!q||!match(q.contract,f.contract)||!id(q.venue)||!id(q.sourceId)||!hash(q.evidenceSha256)||!Array.isArray(q.decimalOdds)||q.decimalOdds.length!==f.contract.outcomes.length||!q.decimalOdds.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>1&&x<=10000))return null;
 const t=time(q.observedAt);if(!Number.isFinite(t))return null;
 const implied=q.decimalOdds.map(x=>1/x),overround=sum(implied);
 if(overround<.95||overround>1.4)return null;
 return {time:t,odds:q.decimalOdds,noVig:implied.map(x=>x/overround),venue:q.venue,sourceId:q.sourceId,evidenceSha256:q.evidenceSha256};
}
export function evaluateChronologicalReturns(entries,{now=Date.now(),expectedHeadHash,decisions=[],closingQuotes=[],costScenario,maxEntryAgeMs=3600000,maxClosingAgeMs=900000}={}){
 if(!hash(expectedHeadHash)||!Array.isArray(decisions)||decisions.length>5000||!Array.isArray(closingQuotes)||closingQuotes.length>10000||!costScenario||!rate(costScenario.flatCostPerUnit)||!rate(costScenario.winningProfitFeeRate)||typeof costScenario.chargeFlatOnRefund!=='boolean'||![maxEntryAgeMs,maxClosingAgeMs].every(x=>Number.isFinite(x)&&x>0))return fail('INVALID_RETURN_RESEARCH_CONFIGURATION');
 const audit=inspectChronologicalLedger(entries,{now,expectedHeadHash});if(!audit.ok)return fail(audit.reason);
 const forecasts=new Map(),settlements=new Map(),requested=new Map(),closings=new Map();
 for(const e of entries)if(e.record.kind==='FORECAST')forecasts.set(e.entryHash,e.record);else settlements.set(e.record.forecastHash,e.record);
 let rejected=0,orphanClosingQuotes=0;
 for(const d of decisions){
  if(!forecasts.has(d?.forecastHash)){rejected++;continue;}
  const arr=requested.get(d.forecastHash)??[];arr.push(d);requested.set(d.forecastHash,arr);
 }
 for(const q of closingQuotes){
  if(!forecasts.has(q?.forecastHash)){orphanClosingQuotes++;continue;}
  const arr=closings.get(q.forecastHash)??[];arr.push(q);closings.set(q.forecastHash,arr);
 }
 const groups=new Map(),details=[];
 for(const [forecastHash,arr] of requested){
  // One declared selection per forecast. No retrospective best-of-multiple choices.
  if(arr.length!==1){rejected+=arr.length;continue;}
  const d=arr[0],f=forecasts.get(forecastHash),c=f.contract;
  const at=time(d.decisionAt),issued=time(f.issuedAt),start=time(f.startAt),index=c.outcomes.indexOf(d.selection),entry=quote(d.entryQuote,f);
  if(!id(d.decisionId)||!hash(d.decisionEvidenceSha256)||index<0||!entry||!Number.isFinite(at)||!(issued<=at&&at<start&&at<=now)||entry.time>at||at-entry.time>maxEntryAgeMs){rejected++;continue;}
  const k=JSON.stringify([f.modelId,f.modelVersion,f.modelArtifactSha256,c.providerId,c.sport,c.leagueId,c.marketId,c.scope,c.rulesFingerprint,c.athleteId,c.statKey,c.line,c.outcomes,entry.venue,entry.sourceId]);
  if(!groups.has(k))groups.set(k,{identity:{modelId:f.modelId,modelVersion:f.modelVersion,modelArtifactSha256:f.modelArtifactSha256,sport:c.sport,leagueId:c.leagueId,marketId:c.marketId,scope:c.scope,rulesFingerprint:c.rulesFingerprint,athleteId:c.athleteId,statKey:c.statKey,line:c.line,outcomes:c.outcomes,venue:entry.venue,sourceId:entry.sourceId},rows:[]});
  const s=settlements.get(forecastHash);
  let disposition='PENDING',gross=null,cost=null,net=null;
  if(s){
   disposition=s.disposition==='RESULT'?(s.outcome===d.selection?'WIN':'LOSS'):s.disposition;
   gross=disposition==='WIN'?entry.odds[index]-1:disposition==='LOSS'?-1:0;
   const refund=['PUSH','VOID'].includes(disposition);
   cost=(refund&&!costScenario.chargeFlatOnRefund?0:costScenario.flatCostPerUnit)+Math.max(0,gross)*costScenario.winningProfitFeeRate;
   net=gross-cost;
  }
  const candidates=closings.get(forecastHash)??[];
  // Exact same provider/venue/contract, observed after entry and before start.
  const valid=candidates.map(q=>quote(q,f)).filter(q=>q&&q.venue===entry.venue&&q.sourceId===entry.sourceId&&q.time>=at&&q.time<start&&q.time<=now&&start-q.time<=maxClosingAgeMs);
  let close=null,closingStatus=candidates.length?'NO_ELIGIBLE_NEAR_START_QUOTE':'MISSING_NEAR_START_QUOTE';
  if(valid.length){
   const latest=Math.max(...valid.map(q=>q.time)),atLatest=valid.filter(q=>q.time===latest);
   if(new Set(atLatest.map(q=>JSON.stringify(q))).size===1){close=atLatest[0];closingStatus='NEAR_START_PROXY';}
   else closingStatus='CONFLICTING_NEAR_START_QUOTES';
  }
  const row={forecastHash,decisionId:d.decisionId,eventKey:JSON.stringify([c.providerId,c.sport,c.leagueId,c.eventId]),selection:d.selection,decisionAt:new Date(at).toISOString(),entryDecimalOdds:entry.odds[index],disposition,grossUnitReturn:gross,scenarioCost:cost,netUnitReturn:net,closingStatus,closingDecimalOdds:close?close.odds[index]:null,rawImpliedProbabilityChange:close?1/close.odds[index]-1/entry.odds[index]:null,noVigProbabilityChange:close?close.noVig[index]-entry.noVig[index]:null,entryPriceVsNearStart:close?entry.odds[index]/close.odds[index]-1:null};
  groups.get(k).rows.push(row);details.push(row);
 }
 const reports=[...groups.values()].map(g=>{
  const resolved=g.rows.filter(r=>r.netUnitReturn!==null),clv=g.rows.filter(r=>r.closingStatus==='NEAR_START_PROXY');
  const n=resolved.length,distinct=new Set(resolved.map(r=>r.eventKey)).size;
  return {identity:g.identity,coverage:{declaredSelections:g.rows.length,resolved:n,distinctResolvedEvents:distinct,pending:g.rows.length-n,wins:resolved.filter(r=>r.disposition==='WIN').length,losses:resolved.filter(r=>r.disposition==='LOSS').length,pushes:resolved.filter(r=>r.disposition==='PUSH').length,voids:resolved.filter(r=>r.disposition==='VOID').length,nearStartMatched:clv.length},hypotheticalStakePerSelection:1,resolvedStakeUnits:n,grossUnitProfit:n?sum(resolved.map(r=>r.grossUnitReturn)):null,totalCostUnits:n?sum(resolved.map(r=>r.scenarioCost)):null,netUnitProfit:n?sum(resolved.map(r=>r.netUnitReturn)):null,grossRoi:mean(resolved.map(r=>r.grossUnitReturn)),netRoi:mean(resolved.map(r=>r.netUnitReturn)),nearStartProxy:{pairedSelections:clv.length,meanRawImpliedProbabilityChange:mean(clv.map(r=>r.rawImpliedProbabilityChange)),meanNoVigProbabilityChange:mean(clv.map(r=>r.noVigProbabilityChange)),meanEntryPriceVsNearStart:mean(clv.map(r=>r.entryPriceVsNearStart)),trueClosingLineCertified:false}};
 });
 return {status:'HYPOTHETICAL_RETURN_DIAGNOSTICS_ONLY',ledgerHead:audit.headHash,costScenario:{flatCostPerUnit:costScenario.flatCostPerUnit,winningProfitFeeRate:costScenario.winningProfitFeeRate,chargeFlatOnRefund:costScenario.chargeFlatOnRefund},rejectedDecisions:rejected,orphanClosingQuotes,groups:reports,details,actualProfit:null,actualFillsVerified:false,prospectiveDecisionCertified:false,sourceAuthenticityCertified:false,venueSettlementVerified:false,calibrationEligible:false,executionEligible:false};
}
