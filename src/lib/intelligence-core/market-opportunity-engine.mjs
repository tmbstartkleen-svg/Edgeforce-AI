/** EdgeForce first-party market intelligence: observation-backed only, no polling or synthetic odds. */
import {evaluateVerifiedEdge} from './sports-network-engine.mjs';
import {canonicalMarketIdentity} from './market-identity-and-movement.mjs';

const validPrice=(n)=>Number.isFinite(n)&&Number.isInteger(n)&&(n<=-100||n>=100);
export function decimalOdds(american){
 if(!validPrice(american))throw new TypeError('INVALID_AMERICAN_ODDS');
 return american>0?1+american/100:1+100/(-american);
}
export function impliedProbability(american){return 1/decimalOdds(american);}

/** Quote eligibility is separate from ingestion and requires documented observation evidence. */
export function validatedQuote(quote,{now=Date.now(),maxAgeMs=1200000}={}){
 if(!quote||typeof quote!=='object'||!validPrice(quote.odds)||
  !['SPORTSBOOK','PREDICTION_MARKET'].includes(quote.venueType)||
  !['BACK','YES'].includes(quote.side)||
  !['TWO_WAY','THREE_WAY'].includes(quote.outcomeSetType)||
  !Array.isArray(quote.outcomes)||![2,3].includes(quote.outcomes.length)||
  !quote.outcomes.every(x=>typeof x==='string'&&x.trim())||quote.outcomes.length!==(quote.outcomeSetType==='TWO_WAY'?2:3)||
  new Set(quote.outcomes).size!==quote.outcomes.length||!quote.outcomes.includes(quote.selection)||
  ![quote.eventId,quote.marketKey,quote.selection,quote.bookmaker,quote.upstreamId,quote.providerId,
    quote.settlementKey,quote.currency].every(x=>typeof x==='string'&&x.trim())||
  !Number.isFinite(quote.observedAt)||quote.observedAt>now+60000||now-quote.observedAt>maxAgeMs)
  return {ok:false,reason:'INVALID_STALE_OR_UNMATCHED_QUOTE'};
 const identity=canonicalMarketIdentity(quote);
 if(!identity.ok)return {ok:false,reason:identity.reason};
 return {ok:true,quote:{...quote,marketIdentity:identity.identity,decimalOdds:decimalOdds(quote.odds),impliedProbability:impliedProbability(quote.odds)}};
}

/** Finds only matched exhaustive outcome sets, using distinct actual venues; no fabricated market availability. */
export function scanArbitrage(quotes,{now=Date.now(),maxAgeMs=1200000,maxMarkets=1000,bankroll=100}={}){
 if(!Array.isArray(quotes)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||
  !Number.isInteger(maxMarkets)||maxMarkets<0||maxMarkets>5000||!Number.isFinite(bankroll)||bankroll<=0)
  throw new TypeError('INVALID_ARBITRAGE_SCAN');
 const rejected=[],groups=new Map();
 for(const raw of quotes.slice(0,10000)){
  const checked=validatedQuote(raw,{now,maxAgeMs});
  if(!checked.ok){rejected.push(checked.reason);continue;}
  const q=checked.quote;
  // Different sports, settlement rules, venue products, sides, lines or currencies MUST NOT be combined.
  const key=JSON.stringify([q.marketIdentity,q.sport??null,q.currency,q.venueType,q.side,q.outcomeSetType,[...q.outcomes].sort()]);
  if(!groups.has(key))groups.set(key,[]);groups.get(key).push(q);
 }
 const opportunities=[],blocked=[];
 const bookIdentity=q=>q.bookmaker.trim().toLowerCase();
 const provenanceOrder=(a,b)=>JSON.stringify([bookIdentity(a),a.bookmaker,a.providerId,a.upstreamId])
  .localeCompare(JSON.stringify([bookIdentity(b),b.bookmaker,b.providerId,b.upstreamId]));
 for(const [,group] of [...groups].sort(([a],[b])=>a.localeCompare(b)).slice(0,maxMarkets)){
  const required=[...group[0].outcomes].sort();
  const latestByBookSelection=new Map();
  for(const q of group){
   const key=JSON.stringify([bookIdentity(q),q.selection]);
   const previous=latestByBookSelection.get(key);
   if(!previous||q.observedAt>previous[0].observedAt)latestByBookSelection.set(key,[q]);
   else if(q.observedAt===previous[0].observedAt)previous.push(q);
  }
  const current=[];
  for(const [,latest] of [...latestByBookSelection].sort(([a],[b])=>a.localeCompare(b))){
   const representative=[...latest].sort(provenanceOrder)[0];
   // An old favorable price cannot replace a newer observation. If equally
   // current observations disagree, exclude this book/selection, not the other
   // unambiguous books in the same contract. Identical duplicates remain valid.
   if(latest.some(q=>q.odds!==representative.odds||q.marketStatus!==representative.marketStatus||q.eventStatus!==representative.eventStatus)){ 
    blocked.push({eventId:representative.eventId,marketKey:representative.marketKey,
     marketIdentity:representative.marketIdentity,sport:representative.sport??null,
     currency:representative.currency,venueType:representative.venueType,side:representative.side,
     bookmaker:bookIdentity(representative),selection:representative.selection,
     observedAt:representative.observedAt,reason:'CONFLICTING_LATEST_BOOKMAKER_QUOTES'});
    continue;
   }
   // A closed or suspended latest observation supersedes an older open quote.
   if((representative.marketStatus!=null&&representative.marketStatus!=='OPEN')||
      (representative.eventStatus!=null&&!['UPCOMING','LIVE'].includes(representative.eventStatus))||
      representative.observedAt>now){
    blocked.push({eventId:representative.eventId,marketKey:representative.marketKey,
     bookmaker:bookIdentity(representative),selection:representative.selection,
     observedAt:representative.observedAt,reason:'LATEST_QUOTE_NOT_OPEN_OR_TIME_VALID'});
    continue;
   }
   current.push(representative);
  }
  const top=[];
  for(const selection of required){
   const best=current.filter(q=>q.selection===selection)
    .sort((a,b)=>b.decimalOdds-a.decimalOdds||b.observedAt-a.observedAt||provenanceOrder(a,b))[0];
   if(best)top.push(best);
  }
  if(top.length!==required.length){blocked.push({marketKey:group[0].marketKey,reason:'INCOMPLETE_OUTCOME_COVERAGE'});continue;}
  if(new Set(top.map(bookIdentity)).size<2){blocked.push({marketKey:group[0].marketKey,reason:'ONE_VENUE_NOT_ARBITRAGE'});continue;}
  const inverseSum=top.reduce((sum,q)=>sum+1/q.decimalOdds,0);
  if(inverseSum>=1)continue;
  const stakes=top.map(q=>({selection:q.selection,bookmaker:q.bookmaker,upstreamId:q.upstreamId,
    odds:q.odds,observedAt:q.observedAt,stake:bankroll*(1/q.decimalOdds)/inverseSum}));
  const payout=bankroll/inverseSum;
  const independentlyOwnedUpstreams=new Set(top.map(q=>q.upstreamId)).size;
  const blockers=[];
  if(independentlyOwnedUpstreams<2)blockers.push('INDEPENDENT_UPSTREAM_PROVENANCE_UNVERIFIED');
  if(top.some(q=>q.bookmaker==='DraftKings'&&q.venueType!=='SPORTSBOOK'))blockers.push('BOOKMAKER_VENUE_MISMATCH');
  const observedTimes=top.map(q=>q.observedAt);
  const skewMs=Math.max(...observedTimes)-Math.min(...observedTimes);
  const oldestAgeMs=now-Math.min(...observedTimes);
  const live=top.some(q=>q.eventStatus==='LIVE');
  const timeEvidence=top.every(q=>q.marketStatus==='OPEN'&&['LIVE','UPCOMING'].includes(q.eventStatus)&&
   Number.isFinite(Date.parse(q.eventStartsAt??''))&&
   (q.eventStatus==='LIVE'?Date.parse(q.eventStartsAt)<=now:Date.parse(q.eventStartsAt)>now));
  const sameState=new Set(top.map(q=>q.eventStatus)).size===1;
  const sameStart=new Set(top.map(q=>Date.parse(q.eventStartsAt??''))).size===1;
  const auditReasons=[];
  if(!timeEvidence||!sameState||!sameStart)auditReasons.push('EVENT_OR_MARKET_STATE_UNVERIFIED');
  if(skewMs>(live?2000:30000)||oldestAgeMs>(live?15000:120000))auditReasons.push('OBSERVATIONS_NOT_SYNCHRONIZED');
  // These are supplied quote records, not verified venue fee schedules,
  // settlement contracts, order-book depth or accepted tickets.
  auditReasons.push('VENUE_FEES_AND_EXECUTION_UNVERIFIED','SETTLEMENT_EQUIVALENCE_NOT_AUTHENTICATED');
  const observationAudit={status:'RESEARCH_ONLY',skewMs,oldestAgeMs,
   maximumSkewMs:live?2000:30000,maximumAgeMs:live?15000:120000,
   blockers:auditReasons,netProfitCertified:false,executionCertified:false};
  opportunities.push({observationAudit,eventId:top[0].eventId,marketKey:top[0].marketKey,settlementKey:top[0].settlementKey,
   currency:top[0].currency,venueType:top[0].venueType,impliedProbabilitySum:inverseSum,
   theoreticalProfit: payout-bankroll,theoreticalRoiPct:(1/inverseSum-1)*100,
   independentlyOwnedUpstreams,stakes,blockers,
   status:blockers.length?'UNVERIFIED_OPPORTUNITY':'THEORETICAL_ARBITRAGE',
   notes:['Not executable verification: limits, suspensions, slippage, fees, liquidity, stake rounding and settlement differences require venue-specific checks.']});
 }
 return {mode:'SOURCE_QUOTE_ANALYSIS_ONLY',evaluatedGroups:groups.size,opportunities:opportunities.sort((a,b)=>b.theoreticalRoiPct-a.theoreticalRoiPct),blocked,rejectedCount:rejected.length,externalRequests:0,ordersPlaced:0};
}

/** Screen for EV only when independent model probability and target bookmaker quote both exist. */
export function screenValueEdges(quotes,forecasts,{now=Date.now(),targetBook='DraftKings',maxAgeMs=1200000}={}){
 if(!Array.isArray(quotes)||!Array.isArray(forecasts)||!Number.isFinite(now)||
  !Number.isFinite(maxAgeMs)||maxAgeMs<=0||typeof targetBook!=='string'||!targetBook.trim())
  throw new TypeError('INVALID_VALUE_SCAN');
 // Consensus must refer to the same settlement, player, line, period, currency
 // and exhaustive outcome set. Invalid quotes cannot supply corroboration.
 const groups=new Map();
 const keyFor=q=>JSON.stringify([q.marketIdentity,q.sport??null,q.selection,q.currency,q.side,
  q.outcomeSetType,[...q.outcomes].sort()]);
 for(const raw of quotes.slice(0,10000)){
  const checked=validatedQuote(raw,{now,maxAgeMs});
  if(!checked.ok||checked.quote.venueType!=='SPORTSBOOK')continue;
  const q=checked.quote,key=keyFor(q);
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(q);
 }
 const results=[];
 for(const forecast of forecasts.slice(0,5000)){
  if(!forecast||!['INDEPENDENT','CALIBRATED'].includes(forecast.modelType)||
   typeof forecast.eventId!=='string'||typeof forecast.marketKey!=='string'||typeof forecast.selection!=='string')continue;
  const identity=canonicalMarketIdentity(forecast);
  if(!identity.ok)continue;
  // Forecasts must name the same contract currency and outcome set as the quote.
  if(typeof forecast.currency!=='string'||!Array.isArray(forecast.outcomes))continue;
  const group=groups.get(keyFor({...forecast,marketIdentity:identity.identity}));
  if(!group)continue;
  const targets=group.filter(q=>q.bookmaker.toLowerCase()===targetBook.toLowerCase())
   .sort((a,b)=>b.observedAt-a.observedAt);
  const target=targets[0];
  if(!target)continue;
  const result={eventId:forecast.eventId,marketKey:forecast.marketKey,selection:forecast.selection,
   marketIdentity:identity.identity,currency:target.currency,
   targetBook,sourceObservedAt:target.observedAt,odds:target.odds,
   sourceAuthenticityCertified:false,productionBetRecommendationAuthorized:false};
  // A timestamp tie cannot choose a price by database or array order. Keep the
  // conflict visible, but do not calculate an edge from either disputed quote.
  if(targets.some(q=>q.observedAt===target.observedAt&&q.odds!==target.odds)){
   results.push({...result,odds:null,status:'NOT_ACTIONABLE',blockers:['CONFLICTING_LATEST_TARGET_QUOTES'],
    breakEvenProbability:null,modelProbability:forecast.probability,edgePercentagePoints:null,expectedRoi:null,
    simulationCountVerified:0,execution:'NONE'});
   continue;
  }
  const edge=evaluateVerifiedEdge({americanOdds:target.odds,modelProbability:forecast.probability,
   modelCalibrated:forecast.modelType==='CALIBRATED'&&forecast.outOfSampleVerified===true,
   sourceAudited:forecast.sourceAudited===true,
   independentUpstreams:new Set(group.map(q=>q.upstreamId)).size,targetBookObserved:true});
  results.push({...result,...edge});
 }
 return {mode:'VERIFIED_PRICE_MODEL_SCREEN',results:results.sort((a,b)=>(b.expectedRoi??-Infinity)-(a.expectedRoi??-Infinity)),
  pricesInvented:0,modelProbabilitiesInvented:0,networkRequests:0};
}
