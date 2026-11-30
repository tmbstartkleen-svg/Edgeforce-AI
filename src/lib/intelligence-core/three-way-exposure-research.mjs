/** Offline hypothetical position accounting. No orders, fill inference, or profit certification. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const SCALE=1000000,OUTCOMES=['HOME','DRAW','AWAY'];
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const integer=(x,max)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const fail=reason=>({status:'BLOCKED',reason,actualProfit:null,settlementEquivalenceVerified:false,executionEligible:false});
function legValid(l,fixture,at){
 return l&&OUTCOMES.includes(l.outcome)&&['kalshi','polymarket_us','polymarket_global'].includes(l.venue)&&[l.marketId,l.outcomeId,l.reviewId].every(id)&&l.eventId===fixture.eventId&&l.leagueId===fixture.leagueId&&l.homeId===fixture.homeId&&l.awayId===fixture.awayId&&l.scope===fixture.scope&&l.currency==='USD'&&l.payoutMicros===SCALE&&hash(l.rulesEvidenceSha256)&&hash(l.fixtureEvidenceSha256)&&Number.isFinite(time(l.reviewedAt))&&time(l.reviewedAt)<=at&&integer(l.entryMicros,SCALE-1)&&l.entryMicros>0&&integer(l.requestedQuantity,1000000)&&l.requestedQuantity>0&&integer(l.assumedAllocatedQuantity,l.requestedQuantity)&&integer(l.entryFeeMicrosPerContract,SCALE)&&integer(l.winnerFeeMicrosPerContract,SCALE)&&integer(l.flatEntryFeeMicros,1000000000)&&typeof l.refundEntryFeesOnVoid==='boolean';
}
const usd=x=>x/SCALE;
function paid(l,q){return q*(l.entryMicros+l.entryFeeMicrosPerContract)+(q?l.flatEntryFeeMicros:0);}
function payout(l,q,winner,voided){
 if(voided)return q*l.entryMicros+(l.refundEntryFeesOnVoid&&q?q*l.entryFeeMicrosPerContract+l.flatEntryFeeMicros:0);
 return l.outcome===winner?q*(SCALE-l.winnerFeeMicrosPerContract):0;
}
function pnl(l,q,winner,voided){return payout(l,q,winner,voided)-paid(l,q);}
function scenario(legs,winner,mask){
 const voids=legs.map((l,i)=>Boolean(mask&(1<<i)));
 const allocatedCost=legs.reduce((n,l)=>n+paid(l,l.assumedAllocatedQuantity),0);
 const allocatedPayout=legs.reduce((n,l,i)=>n+payout(l,l.assumedAllocatedQuantity,winner,voids[i]),0);
 // Each allocation varies independently from zero through requested quantity.
 // Piecewise affine accounting with one fixed fee: extrema at zero, one, or maximum.
 const extrema=legs.map((l,i)=>{
  const qs=[...new Set([0,1,l.requestedQuantity])];
  const candidates=qs.map(q=>({q,pnl:pnl(l,q,winner,voids[i])}));
  return {min:candidates.reduce((a,b)=>b.pnl<a.pnl?b:a),max:candidates.reduce((a,b)=>b.pnl>a.pnl?b:a)};
 });
 return {winner:mask===7?null:winner,voidedOutcomes:legs.filter((_,i)=>voids[i]).map(l=>l.outcome),allocatedCostUsd:usd(allocatedCost),allocatedNetPayoutUsd:usd(allocatedPayout),allocatedNetPnlUsd:usd(allocatedPayout-allocatedCost),minConditionalPnlUsd:usd(extrema.reduce((n,e)=>n+e.min.pnl,0)),maxConditionalPnlUsd:usd(extrema.reduce((n,e)=>n+e.max.pnl,0)),worstAllocation:Object.fromEntries(legs.map((l,i)=>[l.outcome,extrema[i].min.q]))};
}
export function analyzeThreeWayExposure({fixture,legs,asOf,budgetMicros}={}){
 const at=time(asOf);
 if(!fixture||![fixture.eventId,fixture.leagueId,fixture.homeId,fixture.awayId].every(id)||fixture.homeId===fixture.awayId||fixture.scope!=='REGULATION_INCLUDING_STOPPAGE'||!Number.isFinite(at)||!integer(budgetMicros,10000000000000)||!Array.isArray(legs)||legs.length!==3||!legs.every(l=>legValid(l,fixture,at))||new Set(legs.map(l=>l.outcome)).size!==3||new Set(legs.map(l=>JSON.stringify([l.venue,l.marketId,l.outcomeId]))).size!==3)return fail('INVALID_FIXTURE_POSITION_OR_COST_ASSUMPTIONS');
 const ordered=OUTCOMES.map(o=>legs.find(l=>l.outcome===o));
 const intendedCost=ordered.reduce((s,l)=>s+paid(l,l.requestedQuantity),0);
 const allocatedCost=ordered.reduce((s,l)=>s+paid(l,l.assumedAllocatedQuantity),0);
 const normal=OUTCOMES.map(w=>scenario(ordered,w,0));
 const allVoid=scenario(ordered,null,7),mixed=[];
 for(let mask=1;mask<7;mask++)for(const w of OUTCOMES)mixed.push(scenario(ordered,w,mask));
 const stress=[...normal,allVoid,...mixed];
 const worst=stress.reduce((a,b)=>b.minConditionalPnlUsd<a.minConditionalPnlUsd?b:a);
 const assumedWorst=stress.reduce((a,b)=>b.allocatedNetPnlUsd<a.allocatedNetPnlUsd?b:a);
 const completeSets=Math.min(...ordered.map(l=>l.assumedAllocatedQuantity));
 return {status:'HYPOTHETICAL_EXPOSURE_RESEARCH_ONLY',fixture,asOf:new Date(at).toISOString(),budgetUsd:usd(budgetMicros),maxAssumedCapitalCommitmentUsd:usd(intendedCost),assumedAllocatedCapitalUsd:usd(allocatedCost),unallocatedCommitmentDifferenceUsd:usd(intendedCost-allocatedCost),budgetExceededInScenario:intendedCost>budgetMicros,completeSetsInAssumedAllocation:completeSets,unmatchedAssumedQuantity:Object.fromEntries(ordered.map(l=>[l.outcome,l.assumedAllocatedQuantity-completeSets])),normalOutcomes:normal,allVoid,mixedVoidStress:mixed,worstAssumedAllocationPnlUsd:assumedWorst.allocatedNetPnlUsd,worstIndependentAllocationPnlUsd:worst.minConditionalPnlUsd,worstIndependentAllocationScenario:worst,assumptions:['MUTUALLY_EXCLUSIVE_EXHAUSTIVE_REGULATION_OUTCOMES','ONE_DOLLAR_WINNING_PAYOUT','EXPLICIT_HYPOTHETICAL_COSTS','INDEPENDENT_ALLOCATION_RANGES','EXPLICIT_VOID_REFUND_ASSUMPTIONS'],sourceAuthenticityCertified:false,settlementEquivalenceVerified:false,feesVerified:false,actualAllocationVerified:false,actualProfit:null,guaranteedProfit:false,executionEligible:false};
}
