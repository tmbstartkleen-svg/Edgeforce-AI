/** Descriptive public print diagnostics. No trader identification or trade recommendations. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const fail=reason=>({status:'BLOCKED',reason,sourceAuthenticityCertified:false,traderIdentityVerified:false,executionEligible:false});
function key(c){
 return c&&['kalshi','polymarket_us','polymarket_global'].includes(c.venue)&&[c.sourceId,c.eventId,c.marketId,c.outcomeId].every(id)&&hash(c.rulesFingerprint)&&c.currency==='USD'&&c.quantityUnit==='WHOLE_CONTRACTS'&&Number.isSafeInteger(c.tickMicros)&&c.tickMicros>0&&1000000%c.tickMicros===0?JSON.stringify([c.venue,c.sourceId,c.eventId,c.marketId,c.outcomeId,c.rulesFingerprint,c.currency,c.quantityUnit,c.tickMicros]):null;
}
function percentile(xs,q){const sorted=xs.slice().sort((a,b)=>a-b);return sorted[Math.max(0,Math.ceil(q*sorted.length)-1)];}
export function analyzeLargeTradePrints({contract,prints,windowStart,windowEnd,asOf,minBaselinePrints=50,baselineLookbackMs=3600000,maxReceiptLagMs=30000,largeQuantile=.95,minNotionalUsd=1000}={}){
 const identity=key(contract),start=time(windowStart),end=time(windowEnd),now=time(asOf);
 if(!identity||![start,end,now].every(Number.isFinite)||!(start<end&&end<=now)||!Array.isArray(prints)||prints.length>20000||!Number.isInteger(minBaselinePrints)||minBaselinePrints<20||minBaselinePrints>1000||![baselineLookbackMs,maxReceiptLagMs].every(v=>Number.isFinite(v)&&v>0)||!Number.isFinite(largeQuantile)||largeQuantile<.5||largeQuantile>=1||!Number.isFinite(minNotionalUsd)||minNotionalUsd<0)return fail('INVALID_TRADE_RESEARCH_CONFIGURATION');
 const byId=new Map(),conflicts=new Set();let rejected=0,duplicates=0;
 for(const p of prints){
  if(key(p?.contract)!==identity||!id(p?.tradeId)){rejected++;continue;}
  const source=time(p.sourceAt),receipt=time(p.receivedAt);
  const valid=[source,receipt].every(Number.isFinite)&&source>=start-baselineLookbackMs&&source<end&&source<=receipt&&receipt<=now&&receipt-source<=maxReceiptLagMs&&hash(p.evidenceSha256)&&Number.isSafeInteger(p.priceMicros)&&p.priceMicros>0&&p.priceMicros<1000000&&p.priceMicros%contract.tickMicros===0&&Number.isSafeInteger(p.quantity)&&p.quantity>0&&p.quantity<=100000000&&['BUY','SELL','UNKNOWN'].includes(p.aggressorSide)&&((p.aggressorSide==='UNKNOWN'&&p.sideBasis==='UNREPORTED')||(p.aggressorSide!=='UNKNOWN'&&p.sideBasis==='PROVIDER_REPORTED_AGGRESSOR'));
  if(!valid){rejected++;conflicts.add(p.tradeId);continue;}
  const row={tradeId:p.tradeId,source,receipt,priceMicros:p.priceMicros,quantity:p.quantity,aggressorSide:p.aggressorSide,sideBasis:p.sideBasis,notionalUsd:p.priceMicros*p.quantity/1000000,evidenceSha256:p.evidenceSha256};
  // Repeated captures of the same trade are observations, not additional volume.
  const signature=JSON.stringify([source,row.priceMicros,row.quantity,row.aggressorSide,row.sideBasis]);
  const prior=byId.get(p.tradeId);
  if(prior){
   if(prior.signature!==signature){conflicts.add(p.tradeId);rejected++;}
   else {duplicates++;if(receipt<prior.row.receipt)byId.set(p.tradeId,{row,signature});}
  }else byId.set(p.tradeId,{row,signature});
 }
 const rows=[...byId.values()].map(x=>x.row).filter(r=>!conflicts.has(r.tradeId)).sort((a,b)=>a.receipt-b.receipt||a.source-b.source||a.tradeId.localeCompare(b.tradeId));
 const window=rows.filter(r=>r.source>=start&&r.source<end),diagnostics=[];
 // Bounded baseline from previously received and strictly earlier source-time prints.
 // Same-time prints and later-arriving records cannot affect an earlier classification.
 for(const r of window){
  const prior=rows.filter(p=>p.receipt<r.receipt&&p.source<r.source&&p.source>=r.source-baselineLookbackMs).slice(-1000);
  const threshold=prior.length>=minBaselinePrints?percentile(prior.map(p=>p.notionalUsd),largeQuantile):null;
  diagnostics.push({tradeId:r.tradeId,sourceAt:new Date(r.source).toISOString(),receivedAt:new Date(r.receipt).toISOString(),price:r.priceMicros/1000000,quantity:r.quantity,notionalUsd:r.notionalUsd,aggressorSide:r.aggressorSide,evidenceSha256:r.evidenceSha256,baselineCount:prior.length,baselineQuantileUsd:threshold,classification:threshold===null?'INSUFFICIENT_PRIOR_PRINTS':r.notionalUsd>=Math.max(threshold,minNotionalUsd)?'LARGE_REPORTED_PRINT':'OTHER_REPORTED_PRINT'});
 }
 const summarize=rs=>{
  const buy=rs.filter(r=>r.aggressorSide==='BUY').reduce((s,r)=>s+r.notionalUsd,0),sell=rs.filter(r=>r.aggressorSide==='SELL').reduce((s,r)=>s+r.notionalUsd,0),unknown=rs.filter(r=>r.aggressorSide==='UNKNOWN').reduce((s,r)=>s+r.notionalUsd,0);
  return {prints:rs.length,totalNotionalUsd:buy+sell+unknown,reportedBuyNotionalUsd:buy,reportedSellNotionalUsd:sell,unknownSideNotionalUsd:unknown,knownSideNotionalFraction:buy+sell+unknown>0?(buy+sell)/(buy+sell+unknown):null,reportedSignedNotionalImbalance:buy+sell>0?(buy-sell)/(buy+sell):null};
 };
 const large=diagnostics.filter(r=>r.classification==='LARGE_REPORTED_PRINT');
 return {status:'REPORTED_TRADE_PRINT_RESEARCH_ONLY',contract,settings:{minBaselinePrints,baselineLookbackMs,maxReceiptLagMs,largeQuantile,minNotionalUsd,maxBaselinePrints:1000},coverage:{inputRows:prints.length,acceptedUniquePrints:rows.length,inWindowPrints:window.length,duplicateRows:duplicates,rejectedRows:rejected,conflictingTradeIds:conflicts.size,insufficientBaseline:diagnostics.filter(r=>r.classification==='INSUFFICIENT_PRIOR_PRINTS').length},all:summarize(diagnostics),large:summarize(large),diagnostics,completeTradeHistoryVerified:false,sourceAuthenticityCertified:false,traderIdentityVerified:false,accountProfitabilityVerified:false,causalPriceImpactVerified:false,actualFillsVerified:false,executionEligible:false};
}
