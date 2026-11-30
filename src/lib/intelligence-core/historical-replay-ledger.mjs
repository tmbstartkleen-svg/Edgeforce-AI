/** V284 EdgeForce: chronological synthetic paper ledger, not a live order system.
 * Fixed synthetic book fixtures only. Historical samples are never promoted to fills.
 * Money in integer microdollars, time in synthetic seconds, whole contract quantities.
 */
import {accountSyntheticRoundTrip} from './scalp-paper-accounting.mjs';
const USD=1000000;
const int=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const fail=reason=>({ok:false,reason,executionEligible:false,calibrationEligible:false,fillEvidence:false,realizedRoi:null});
const base={classification:'SYNTHETIC_PAPER_REPLAY_ONLY',executionEligible:false,calibrationEligible:false,fillEvidence:false};
export function replaySyntheticLedger(input){
 if(input?.fixtureKind!=='SYNTHETIC_FIXED_TEST_V1')return fail('SYNTHETIC_FIXTURE_REQUIRED');
 const {initialCapitalMicros,feeMicros,slippageMicros,events}=input;
 if(!int(initialCapitalMicros,1,1e12)||!int(feeMicros,0,USD)||!int(slippageMicros,0,USD)||!Array.isArray(events)||events.length>10000||!events.length)return fail('INVALID_LEDGER_INPUT');
 let prior=-1;
 // Validate the entire fixture before running the chronological state machine.
 for(const e of events){
  if(!e||!int(e.at,0,1e12)||e.at<=prior)return fail('NONCHRONOLOGICAL_EVENT');
  prior=e.at;
  if(e.kind==='BOOK'){
   if(!int(e.bidMicros,0,USD)||!int(e.askMicros,0,USD)||e.bidMicros>e.askMicros||!int(e.bidDepth,0,100000)||!int(e.askDepth,0,100000))return fail('INVALID_SYNTHETIC_BOOK');
  }else if(e.kind==='ENTRY_INTENT'){
   if(!int(e.quantity,1,100000)||!int(e.limitMicros,1,USD)||!int(e.ttlSeconds,1,300))return fail('INVALID_ENTRY_INTENT');
  }else if(e.kind==='EXIT_INTENT'){
   if(!int(e.limitMicros,0,USD)||!int(e.ttlSeconds,1,300))return fail('INVALID_EXIT_INTENT');
  }else return fail('UNKNOWN_EVENT');
 }
 let cash=initialCapitalMicros,position=null,pending=null,entries=0,exits=0,entryUnfilled=0,exitUnfilled=0,rejectedIntents=0,realizedProfit=0,realizedCost=0,peakCommitted=0;
 const journal=[],roundTrips=[];
 function cancel(at,reason){
  if(pending.kind==='ENTRY_INTENT')entryUnfilled++;else exitUnfilled++;
  journal.push({at,kind:'UNFILLED_INTENT',side:pending.kind,submittedAt:pending.at,reason});pending=null;
 }
 for(const e of events){
  if(pending&&e.at>pending.at+pending.ttlSeconds)cancel(e.at,'EXPIRED_BEFORE_ELIGIBLE_BOOK');
  if(e.kind!=='BOOK'){
   if(pending||(e.kind==='ENTRY_INTENT'&&position)||(e.kind==='EXIT_INTENT'&&!position)){
    rejectedIntents++;journal.push({at:e.at,kind:'REJECTED_INTENT',reason:'PENDING_OR_POSITION_STATE',side:e.kind});continue;
   }
   pending={...e};journal.push({at:e.at,kind:'INTENT_RECORDED',side:e.kind});continue;
  }
  if(!pending)continue;
  // Intents precede the book; no same-time or backdated fill.
  if(pending.kind==='ENTRY_INTENT'){
   const q=pending.quantity,effective=e.askMicros+slippageMicros,cost=q*effective+feeMicros;
   if(effective>USD||effective>pending.limitMicros||e.askDepth<q)continue;
   if(cost<=0){cancel(e.at,'ZERO_COST_DENOMINATOR');continue;}
   if(cost>cash){cancel(e.at,'INSUFFICIENT_CAPITAL');continue;}
   cash-=cost;position={quantity:q,entryAt:e.at,entryAskMicros:e.askMicros,entryDepth:e.askDepth,capitalCommittedMicros:cost};
   peakCommitted=Math.max(peakCommitted,cost);entries++;
   journal.push({at:e.at,kind:'SYNTHETIC_ENTRY',costMicros:cost,quantity:q});pending=null;
  }else{
   const q=position.quantity,effective=e.bidMicros-slippageMicros;
   if(effective<0||effective<pending.limitMicros||e.bidDepth<q)continue;
   const r=accountSyntheticRoundTrip({fixtureKind:input.fixtureKind,quantity:q,entryAskMicros:position.entryAskMicros,exitBidMicros:e.bidMicros,entryFeeMicros:feeMicros,exitFeeMicros:feeMicros,entrySlippageMicros:slippageMicros,exitSlippageMicros:slippageMicros,entryDepth:position.entryDepth,exitDepth:e.bidDepth,entryAt:position.entryAt,exitAt:e.at});
   if(!r.ok||r.capitalCommittedMicros!==position.capitalCommittedMicros)return fail('ROUND_TRIP_ACCOUNTING_INCONSISTENT');
   // A negative exit proceeds amount consumes cash; reject rather than allow unsupported credit.
   if(cash+r.netProceedsMicros<0){cancel(e.at,'INSUFFICIENT_EXIT_FEE_CAPITAL');continue;}
   cash+=r.netProceedsMicros;realizedProfit+=r.netProfitMicros;realizedCost+=r.capitalCommittedMicros;exits++;
   roundTrips.push(r);journal.push({at:e.at,kind:'SYNTHETIC_EXIT',netProfitMicros:r.netProfitMicros,quantity:q});position=null;pending=null;
  }
 }
 if(pending)cancel(prior,'END_OF_FIXTURE_CENSORED');
 const unresolvedCost=position?.capitalCommittedMicros??0,unresolvedQuantity=position?.quantity??0;
 const lower=cash,upper=cash+unresolvedQuantity*USD;
 if(cash!==initialCapitalMicros+realizedProfit-unresolvedCost)return fail('CASH_RECONCILIATION_FAILED');
 return {ok:true,...base,initialCapitalMicros,cashMicros:cash,entries,exits,entryUnfilled,exitUnfilled,rejectedIntents,realizedProfitMicros:realizedProfit,realizedCommittedMicros:realizedCost,realizedRoi:realizedCost?realizedProfit/realizedCost:null,unresolvedPositionCount:position?1:0,unresolvedCostMicros:unresolvedCost,unresolvedQuantity,peakCommittedMicros:peakCommitted,capitalReconciles:true,terminalEquityLowerMicros:lower,terminalEquityUpperBeforeFutureFeesMicros:upper,terminalEquityBoundsKind:'THEORETICAL_CONTRACT_PAYOUT_BOUNDS_NOT_EXECUTABLE',winningRoundTrips:roundTrips.filter(r=>r.netProfitMicros>0).length,losingRoundTrips:roundTrips.filter(r=>r.netProfitMicros<0).length,roundTrips,journal};
}
/** Gate retrospective samples into reference-only research; no fake paper fills. */
export function classifyHistoricalReplayEvidence({marketArchive,accountingReport}={}){
 if(marketArchive?.schema!=='V281_PUBLIC_MARKET_HISTORY_PROBE_V1'||marketArchive.reason!=='HISTORICAL_PRICE_REFERENCE_CAPTURED'||marketArchive.executionEligible!==false||marketArchive.calibrationEligible!==false||!Array.isArray(marketArchive.observations)||accountingReport?.schema!=='V283_SCALP_ACCOUNTING_EVIDENCE_V1'||accountingReport.gate?.reason!=='MISSING_INDEPENDENT_GAMES_AND_FILL_EVIDENCE'||accountingReport.gate.executionEligible!==false)return fail('UNVERIFIED_REFERENCE_INPUT');
 let points=0,aligned=0;
 for(const s of marketArchive.observations){
  if(!Array.isArray(s.points)||s.points.length>5000||s.points.some(p=>p.executable!==false||p.fillEvidence!==false||p.eventId!==marketArchive.eventId)||!int(s.alignment?.matchedActions,0,2500))return fail('UNVERIFIED_OBSERVATION_REFERENCE');
  points+=s.points.length;aligned+=s.alignment.matchedActions;
 }
 return {...fail('HISTORICAL_BOOK_AND_FILL_EVIDENCE_MISSING'),referenceEventId:marketArchive.eventId,independentReferenceGames:1,priceSamples:points,matchedActionPricePairs:aligned,historicalPaperEntries:0,historicalPaperExits:0,historicalNetRoi:null,observedPriceMovementOnly:true};
}
