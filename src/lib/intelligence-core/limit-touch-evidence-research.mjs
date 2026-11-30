/** Historical print observations and explicit counterfactual queue arithmetic. No order engine. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const whole=x=>Number.isSafeInteger(x)&&x>=0&&x<=100000000;
const key=c=>c&&['kalshi','polymarket_us','polymarket_global'].includes(c.venue)&&[c.sourceId,c.eventId,c.marketId,c.outcomeId].every(id)&&hash(c.rulesFingerprint)&&c.currency==='USD'&&c.quantityUnit==='WHOLE_CONTRACTS'&&Number.isSafeInteger(c.tickMicros)&&c.tickMicros>0&&1000000%c.tickMicros===0?JSON.stringify([c.venue,c.sourceId,c.eventId,c.marketId,c.outcomeId,c.rulesFingerprint,c.currency,c.quantityUnit,c.tickMicros]):null;
const price=(p,tick)=>Number.isSafeInteger(p)&&p>0&&p<1000000&&p%tick===0;
const fail=reason=>({status:'BLOCKED',reason,observedTouch:null,actualFilledQuantity:null,fillProbability:null,executionEligible:false});
export function evaluateLimitTouchEvidence({contract,order,prints,asOf,coverage,queueScenarios=[],maxReceiptLagMs=30000}={}){
 const k=key(contract),now=time(asOf),issued=time(order?.declaredAt),active=time(order?.activeAt),expires=time(order?.expiresAt);
 if(!k||!id(order?.orderId)||!hash(order?.decisionEvidenceSha256)||!['BUY','SELL'].includes(order?.side)||!price(order?.limitMicros,contract.tickMicros)||!whole(order?.quantity)||order.quantity===0||![now,issued,active,expires].every(Number.isFinite)||!(issued<=active&&active<expires&&expires<=now)||!Array.isArray(prints)||prints.length>50000||!Array.isArray(queueScenarios)||queueScenarios.length>10||!queueScenarios.every(whole)||new Set(queueScenarios).size!==queueScenarios.length||!Number.isFinite(maxReceiptLagMs)||maxReceiptLagMs<=0)return fail('INVALID_REPLAY_CONFIGURATION');
 const coverageDeclared=key(coverage?.contract)===k&&hash(coverage?.evidenceSha256)&&coverage?.providerDeclaredComplete===true&&Number.isFinite(time(coverage?.from))&&Number.isFinite(time(coverage?.until))&&time(coverage.from)<=active&&time(coverage.until)>=expires&&time(coverage.until)<=now;
 const seen=new Map(),conflicts=new Set();let rejected=0,duplicates=0,boundary=0,outside=0;
 for(const p of prints){
  if(key(p?.contract)!==k||!id(p?.tradeId)){rejected++;continue;}
  const source=time(p.sourceAt),receipt=time(p.receivedAt);
  if(![source,receipt].every(Number.isFinite)||source>receipt||receipt>now||receipt-source>maxReceiptLagMs||!hash(p.evidenceSha256)||!price(p.priceMicros,contract.tickMicros)||!whole(p.quantity)||p.quantity===0||!['BUY','SELL','UNKNOWN'].includes(p.aggressorSide)||p.sideBasis!==(p.aggressorSide==='UNKNOWN'?'UNREPORTED':'PROVIDER_REPORTED_AGGRESSOR')){
   rejected++;conflicts.add(p.tradeId);continue;
  }
  const sig=JSON.stringify([source,p.priceMicros,p.quantity,p.aggressorSide]);
  const prior=seen.get(p.tradeId),r={tradeId:p.tradeId,source,receipt,priceMicros:p.priceMicros,quantity:p.quantity,aggressorSide:p.aggressorSide,evidenceSha256:p.evidenceSha256};
  if(prior){
   if(prior.sig!==sig){conflicts.add(p.tradeId);rejected++;}
   else{duplicates++;if(receipt<prior.r.receipt)seen.set(p.tradeId,{sig,r});}
  }else seen.set(p.tradeId,{sig,r});
 }
 const rows=[...seen.values()].map(x=>x.r).filter(r=>!conflicts.has(r.tradeId)).sort((a,b)=>a.source-b.source||a.tradeId.localeCompare(b.tradeId));
 const within=[];
 for(const r of rows){
  if(r.source===active||r.source===expires){boundary++;continue;}
  if(r.source<active||r.source>expires){outside++;continue;}
  within.push(r);
 }
 const touch=within.filter(r=>order.side==='BUY'?r.priceMicros<=order.limitMicros:r.priceMicros>=order.limitMicros);
 const opposing=order.side==='BUY'?'SELL':'BUY';
 // Only exactly-at-limit, provider-reported opposite-side aggressor prints enter the
 // simplified queue arithmetic. Better-price prints never imply execution at this level.
 const exactOpposing=touch.filter(r=>r.priceMicros===order.limitMicros&&r.aggressorSide===opposing);
 const exactUnknown=touch.filter(r=>r.priceMicros===order.limitMicros&&r.aggressorSide==='UNKNOWN');
 const quantity=rs=>rs.reduce((s,r)=>s+r.quantity,0);
 const volume=quantity(exactOpposing);
 const scenarioReady=coverageDeclared&&rejected===0&&conflicts.size===0&&boundary===0&&exactUnknown.length===0;
 const scenarios=scenarioReady?queueScenarios.map(assumedQueueAhead=>{
  const remaining=Math.max(0,volume-assumedQueueAhead),allocated=Math.min(order.quantity,remaining);
  return {assumedQueueAhead,reportedOpposingAtLimitQuantity:volume,counterfactualAllocatedQuantity:allocated,counterfactualUnallocatedQuantity:order.quantity-allocated,allocationStatus:allocated===0?'NONE_IN_SCENARIO':allocated===order.quantity?'FULL_IN_SCENARIO':'PARTIAL_IN_SCENARIO'};
 }):[];
 return {status:'HISTORICAL_TOUCH_RESEARCH_ONLY',orderId:order.orderId,contract,orderSide:order.side,limitMicros:order.limitMicros,requestedQuantity:order.quantity,coverage:{inputRows:prints.length,uniqueValidPrints:rows.length,inWindowPrints:within.length,rejectedRows:rejected,duplicateRows:duplicates,conflictingTradeIds:conflicts.size,excludedBoundaryPrints:boundary,excludedOutsideWindow:outside,providerCoverageDeclared:coverageDeclared,completeHistoryIndependentlyVerified:false},observedTouch:touch.length?true:null,touchStatus:touch.length?'OBSERVED_PRICE_TOUCH':'NO_TOUCH_IN_RETURNED_SAMPLE',firstObservedTouchAt:touch.length?new Date(touch[0].source).toISOString():null,touchPrints:touch.length,observedTouchQuantity:quantity(touch),reportedOpposingAtLimitQuantity:volume,unknownDirectionAtLimitQuantity:quantity(exactUnknown),scenarioStatus:!queueScenarios.length?'NOT_REQUESTED':scenarioReady?'CONDITIONAL_QUEUE_ARITHMETIC_ONLY':'WITHHELD_INSUFFICIENT_OR_AMBIGUOUS_EVIDENCE',scenarios,assumptions:scenarioReady&&scenarios.length?['FIXED_ASSUMED_INITIAL_QUEUE','ALL_REPORTED_OPPOSING_AT_LIMIT_VOLUME_CONSUMES_SINGLE_QUEUE','NO_QUEUE_INSERTIONS_CANCELLATIONS_OR_HIDDEN_LIQUIDITY','HYPOTHETICAL_ORDER_PRESENT_THROUGHOUT_WINDOW']:[],decisionProspectivelyVerified:false,sourceAuthenticityCertified:false,queuePositionVerified:false,actualFilledQuantity:null,fillProbability:null,actualFillsVerified:false,executionEligible:false};
}
