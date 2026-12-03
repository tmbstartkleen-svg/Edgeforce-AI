import {scoreForwardResearch} from './forward-research-scorecard.mjs';

// Offline paper accounting only. Caller must independently authenticate the
// forecast, paper receipt, costs and final result. Never submits real orders.
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const cents=x=>Number.isSafeInteger(x)&&x>=0&&x<=1000000;
const utc=x=>{
 if(typeof x!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{3})?Z$/.test(x))return NaN;
 const d=new Date(x);
 return Number.isFinite(d.getTime())&&d.toISOString()===(x.length===20?x.slice(0,-1)+'.000Z':x)?d.getTime():NaN;
};
export function reconcileFlatUnitPaper({scope,asOf,expectedLocks,rows,paperRows}={}){
 const scored=scoreForwardResearch({scope,asOf,expectedLocks,rows});
 if(!Array.isArray(paperRows)||paperRows.length!==expectedLocks)throw Error('INCOMPLETE_PAPER_INVENTORY');
 const lookup=new Map(rows.map(r=>[r.predictionId,r])),seen=new Set(),receiptIds=new Set(),days=new Map();
 const fresh=()=>({accepted:0,pending:0,voided:0,settled:0,wins:0,losses:0,settledStakeCents:0,grossReturnCents:0,feeCents:0});
 const total=fresh();
 for(const p of paperRows){
  const f=lookup.get(p?.predictionId);
  if(!f||seen.has(p.predictionId)||typeof p.receiptId!=='string'||!p.receiptId.trim()||receiptIds.has(p.receiptId)||
     p.eventId!==f.eventId||p.selectionId!==f.selectionId||p.lockDigest!==f.lockDigest||
     p.mode!=='PAPER_ONLY'||p.currency!=='USD'||p.stakeCents!==100||
     !sha(p.receiptDigest)||!sha(p.quoteDigest)||!Number.isSafeInteger(p.americanOdds)||
     Math.abs(p.americanOdds)<100||Math.abs(p.americanOdds)>100000)throw Error('INVALID_PAPER_IDENTITY');
  seen.add(p.predictionId);receiptIds.add(p.receiptId);
  const accepted=utc(p.acceptedAt),quote=utc(p.quoteObservedAt);
  if(!Number.isFinite(accepted)||!Number.isFinite(quote)||quote>accepted||
     accepted<utc(f.lockedAt)||accepted>=utc(f.scheduledStart)||accepted>utc(asOf))throw Error('INVALID_PAPER_TIME_ORDER');
  if(p.result!==f.result||p.resultDigest!==f.resultDigest)throw Error('PAPER_RESULT_MISMATCH');
  const day=f.scheduledStart.slice(0,10),group=days.get(day)||fresh();days.set(day,group);
  for(const g of [total,group])g.accepted++;
  if(f.result==='PENDING'){
   if(p.grossReturnCents!==null||p.feeCents!==null||p.settledAt!==null||p.costDigest!==null)throw Error('PENDING_PAPER_CASH_FLOW');
   for(const g of [total,group])g.pending++;
   continue;
  }
  const settledAt=utc(p.settledAt);
  if(!Number.isFinite(settledAt)||settledAt<utc(f.resultObservedAt)||settledAt>utc(asOf)||
     !cents(p.grossReturnCents)||!cents(p.feeCents)||!sha(p.costDigest))throw Error('INVALID_PAPER_SETTLEMENT');
  // USD cents, nearest-cent rounding; returns include the original stake.
  const expected=f.result==='VOID'?100:f.result==='LOSS'?0:
    100+Math.round(p.americanOdds>0?p.americanOdds:10000/Math.abs(p.americanOdds));
  if(p.grossReturnCents!==expected)throw Error('PAPER_RETURN_MISMATCH');
  for(const g of [total,group]){
   g.settled++;g.settledStakeCents+=100;g.grossReturnCents+=expected;g.feeCents+=p.feeCents;
   if(f.result==='VOID')g.voided++;else if(f.result==='WIN')g.wins++;else g.losses++;
  }
 }
 const summarize=g=>{
  const net=g.grossReturnCents-g.settledStakeCents-g.feeCents;
  return {...g,pendingStakeCents:g.pending*100,netProfitCents:g.settled?net:null,
   settledNetRoi:g.settledStakeCents?net/g.settledStakeCents:null};
 };
 return {mode:'PAPER_ACCOUNTING_RESEARCH_ONLY',scope:scored.scope,asOf,
  cohortDateBasis:'SCHEDULED_EVENT_DATE_UTC',rounding:'NEAREST_US_CENT',voidStakeIncludedInRoiDenominator:true,
  totals:summarize(total),days:[...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,g])=>({day,...summarize(g)})),
  sourceAuthenticated:false,acceptedPaperReceiptsIndependentlyVerified:false,
  realExecutionCertified:false,profitabilityCertified:false,ordersPlaced:0};
}
