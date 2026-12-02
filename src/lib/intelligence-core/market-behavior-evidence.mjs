import {observedIdentity,observedProbability,observedTradeSize,observedTimestamp} from './prediction-observation-evidence.mjs';

const id=x=>typeof x==='string'&&x.length<=200&&observedIdentity(x)===x;
const time=x=>observedTimestamp(x)?Date.parse(x):null;
const same=(a,b)=>a?.venue===b.venue&&a?.marketId===b.marketId&&a?.outcomeId===b.outcomeId;
const sum=(rows,f)=>rows.reduce((n,x)=>n+f(x),0);
const emptyFlow=()=>({trades:0,contracts:0,notional:0,buyContracts:0,sellContracts:0,netContracts:0});
function flow(rows){
 return {trades:rows.length,contracts:sum(rows,x=>x.quantity),notional:sum(rows,x=>x.price*x.quantity),
  buyContracts:sum(rows,x=>x.side==='BUY'?x.quantity:0),sellContracts:sum(rows,x=>x.side==='SELL'?x.quantity:0),
  netContracts:sum(rows,x=>x.side==='BUY'?x.quantity:-x.quantity)};
}
function distinct(rows,key,signature){
 const seen=new Map(),conflicts=new Set();
 for(const row of rows){
  const k=key(row),s=signature(row),previous=seen.get(k);
  if(previous&&previous.signature!==s)conflicts.add(k);
  else if(!previous)seen.set(k,{row,signature:s});
 }
 return {rows:[...seen.entries()].filter(([k])=>!conflicts.has(k)).map(([,v])=>v.row),conflicts:conflicts.size};
}
/**
 * As-of research features for one explicitly reviewed market and game.
 * Inputs must be supplied by authorized collectors. Approval flags are assertions
 * by those collectors, NOT independent source certification.
 * Public cohort matches are a subset of the market tape; unmatched prints
 * remain unattributed. No private identity reconstruction or order execution.
 */
export function buildMarketBehaviorEvidence(input){
 const {scope,mapping,trades=[],books=[],events=[],publicCohort=[],approvedSources,asOfMs,lookbackMs=300000}=input??{};
 const names=['mapping','trades','books','events','publicCohort'];
 if(!scope||!['kalshi','polymarket_us','polymarket_global'].includes(scope.venue)||!id(scope.marketId)||!id(scope.outcomeId)||
  !Number.isSafeInteger(asOfMs)||asOfMs<=0||asOfMs>8.64e15||
  !Number.isSafeInteger(lookbackMs)||lookbackMs<1000||lookbackMs>3600000||
  ![trades,books,events,publicCohort].every(x=>Array.isArray(x)&&x.length<=5000)||
  !approvedSources||!names.every(k=>Array.isArray(approvedSources[k])&&approvedSources[k].length<=32&&approvedSources[k].every(id)))
  throw new TypeError('INVALID_BEHAVIOR_EVIDENCE_INPUT');
 const start=asOfMs-lookbackMs;
 const evidenceTime=(row,kind,from=start)=>{
  if(!row||!approvedSources[kind].includes(row.source))return null;
  const observed=time(row.observedAt),received=time(row.receivedAt);
  return observed!==null&&received!==null&&observed>=from&&observed<=received&&received<=asOfMs?
   {observed,received}:null;
 };
 const base={scope:{venue:scope.venue,marketId:scope.marketId,outcomeId:scope.outcomeId},
  asOf:new Date(asOfMs).toISOString(),lookbackMs,executable:false,profitabilityCertified:false,
  fillVerified:false,identityInferenceUsed:false,causalityCertified:false};
 if(!mapping||!same(mapping,scope)||!id(mapping.fixtureId)||!id(mapping.sport)||
  mapping.reviewed!==true||mapping.settlementReviewed!==true||!evidenceTime(mapping,'mapping',0))
  return {...base,status:'MAPPING_REQUIRED',fixture:null,coverage:null,marketFlow:emptyFlow(),
   publicCohortFlow:emptyFlow(),unattributedFlow:emptyFlow(),bookMovement:null,gameEvents:[]};

 const rawTrades=[];
 for(const row of trades){
  const t=evidenceTime(row,'trades');
  const price=observedProbability(row?.price),quantity=observedTradeSize(row?.quantity);
  if(!t||!same(row,scope)||!id(row.tradeId)||row.directPrint!==true||
   !['BUY','SELL'].includes(row.side)||price===undefined||price<=0||price>=1||
   quantity===undefined||quantity>1e9)continue;
  rawTrades.push({tradeId:row.tradeId,price,quantity,side:row.side,...t});
 }
 const tape=distinct(rawTrades,x=>x.tradeId,x=>JSON.stringify([x.price,x.quantity,x.side,x.observed]));
 const byTrade=new Map(tape.rows.map(x=>[x.tradeId,x]));
 const cohortMatches=[];
 for(const row of publicCohort){
  const t=evidenceTime(row,'publicCohort');
  const trade=byTrade.get(row?.tradeId),qualified=time(row?.cohortQualifiedAt),qualificationReceived=time(row?.qualificationReceivedAt);
  // Explicit upstream linkage only; no fuzzy price/time/wallet attribution.
  if(!t||!same(row,scope)||!trade||row.publicActivity!==true||row.exactTradeLink!==true||
   row.cohortMethod!=='PREDECLARED_PUBLIC_PERFORMANCE_COHORT'||
   qualified===null||qualificationReceived===null||qualified>qualificationReceived||qualificationReceived>=trade.observed||t.observed<trade.observed)continue;
  cohortMatches.push(row.tradeId);
 }
 const matched=new Set(cohortMatches);
 const publicRows=tape.rows.filter(x=>matched.has(x.tradeId));
 const otherRows=tape.rows.filter(x=>!matched.has(x.tradeId));

 const rawBooks=[];
 for(const row of books){
  const t=evidenceTime(row,'books');
  const bid=observedProbability(row?.bid),ask=observedProbability(row?.ask);
  const bidDepth=observedTradeSize(row?.bidDepth),askDepth=observedTradeSize(row?.askDepth);
  if(!t||!same(row,scope)||row.directBook!==true||bid===undefined||ask===undefined||
   bid<=0||ask>=1||bid>=ask||bidDepth===undefined||askDepth===undefined||bidDepth>1e9||askDepth>1e9)continue;
  rawBooks.push({bid,ask,bidDepth,askDepth,...t});
 }
 const bookTape=distinct(rawBooks,x=>x.observed,x=>JSON.stringify([x.bid,x.ask,x.bidDepth,x.askDepth]));
 const ordered=bookTape.rows.sort((a,b)=>a.observed-b.observed);
 let bookMovement=null;
 if(ordered.length>=2&&!bookTape.conflicts){
  const first=ordered[0],last=ordered[ordered.length-1];
  bookMovement={from:new Date(first.observed).toISOString(),to:new Date(last.observed).toISOString(),
   bidChange:last.bid-first.bid,askChange:last.ask-first.ask,spread:last.ask-last.bid,
   spreadChange:(last.ask-last.bid)-(first.ask-first.bid),
   bidDepthChange:last.bidDepth-first.bidDepth,askDepthChange:last.askDepth-first.askDepth,
   depthImbalance:(last.bidDepth-last.askDepth)/(last.bidDepth+last.askDepth),
   snapshots:ordered.length};
 }

 const rawEvents=[];
 for(const row of events){
  const t=evidenceTime(row,'events');
  if(!t||row.fixtureId!==mapping.fixtureId||row.sport!==mapping.sport||!id(row.eventId)||
   !id(row.kind)||row.directGameEvent!==true)continue;
  rawEvents.push({eventId:row.eventId,kind:row.kind,...t});
 }
 const eventTape=distinct(rawEvents,x=>x.eventId,x=>JSON.stringify([x.kind,x.observed]));
 const gameEvents=eventTape.rows.sort((a,b)=>a.observed-b.observed).map(x=>({
  kind:x.kind,observedAt:new Date(x.observed).toISOString(),receivedAt:new Date(x.received).toISOString()
 }));
 const coverage={tradePrints:tape.rows.length,publicLinkedPrints:publicRows.length,
  unattributedPrints:otherRows.length,bookSnapshots:ordered.length,gameEvents:gameEvents.length,
  excludedTradeRows:trades.length-tape.rows.length,conflictingTradeIds:tape.conflicts,
  conflictingBookTimes:bookTape.conflicts,conflictingGameEventIds:eventTape.conflicts};
 const complete=tape.rows.length>0&&bookMovement!==null&&gameEvents.length>0;
 return {...base,status:complete?'ALIGNED_REFERENCE_FEATURES':'PARTIAL_REFERENCE_FEATURES',
  fixture:{sport:mapping.sport,fixtureId:mapping.fixtureId},coverage,
  marketFlow:flow(tape.rows),publicCohortFlow:flow(publicRows),unattributedFlow:flow(otherRows),
  bookMovement,gameEvents};
}
