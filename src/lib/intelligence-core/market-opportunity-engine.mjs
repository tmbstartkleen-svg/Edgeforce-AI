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
export function scanArbitrage(quotes,{now=Date.now(),maxAgeMs=1200000,maxMarkets=1000,bankroll=100,includeLowHold=false,includeOddsScreen=false}={}){
 if(!Array.isArray(quotes)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||
  !Number.isInteger(maxMarkets)||maxMarkets<0||maxMarkets>5000||!Number.isFinite(bankroll)||bankroll<=0||typeof includeLowHold!=='boolean'||typeof includeOddsScreen!=='boolean')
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
 const opportunities=[],lowHold=[],blocked=[],oddsRows=[];
 const bookIdentity=q=>q.bookmaker.trim().toLowerCase();
 const provenanceOrder=(a,b)=>JSON.stringify([bookIdentity(a),a.bookmaker,a.providerId,a.upstreamId,a.archivePayloadSha256??null])
  .localeCompare(JSON.stringify([bookIdentity(b),b.bookmaker,b.providerId,b.upstreamId,b.archivePayloadSha256??null]));
 for(const [groupKey,group] of [...groups].sort(([a],[b])=>a.localeCompare(b)).slice(0,maxMarkets)){
  const required=[...group[0].outcomes].sort();
  const latestByBookSelection=new Map();
  for(const q of group){
   const key=JSON.stringify([bookIdentity(q),q.selection]);
   const previous=latestByBookSelection.get(key);
   if(!previous||q.observedAt>previous[0].observedAt)latestByBookSelection.set(key,[q]);
   else if(q.observedAt===previous[0].observedAt)previous.push(q);
  }
  const current=[],withheld=[];
  for(const [,latest] of [...latestByBookSelection].sort(([a],[b])=>a.localeCompare(b))){
   const representative=[...latest].sort(provenanceOrder)[0];
   // An old favorable price cannot replace a newer observation. If equally
   // current observations disagree, exclude this book/selection, not the other
   // unambiguous books in the same contract. Identical duplicates remain valid.
   if(latest.some(q=>q.odds!==representative.odds)){
    blocked.push({eventId:representative.eventId,marketKey:representative.marketKey,
     marketIdentity:representative.marketIdentity,sport:representative.sport??null,
     currency:representative.currency,venueType:representative.venueType,side:representative.side,
     bookmaker:bookIdentity(representative),selection:representative.selection,
     observedAt:representative.observedAt,reason:'CONFLICTING_LATEST_BOOKMAKER_QUOTES'});
    if(includeOddsScreen)withheld.push(representative);
    continue;
   }
   current.push(representative);
  }
  if(includeOddsScreen&&group[0].venueType==='SPORTSBOOK'&&group[0].side==='BACK'){
   const first=group[0];
   for(const selection of required){
    const cells=[...current.filter(q=>q.selection===selection).map(q=>({bookKey:bookIdentity(q),bookmaker:q.bookmaker,
      odds:q.observedAt>now?null:q.odds,observedAt:q.observedAt,providerId:q.providerId,upstreamId:q.upstreamId,
      status:q.observedAt>now?'FUTURE_TIMESTAMP_WITHHELD':'ARCHIVED_PRICE'})),
     ...withheld.filter(q=>q.selection===selection).map(q=>({bookKey:bookIdentity(q),bookmaker:q.bookmaker,
      odds:null,observedAt:q.observedAt,providerId:null,upstreamId:null,status:'CONFLICT_WITHHELD'}))]
     .sort((a,b)=>a.bookKey.localeCompare(b.bookKey));
    if(!cells.length)continue;
    oddsRows.push({key:JSON.stringify([groupKey,selection]),eventId:first.eventId,marketKey:first.marketKey,
     marketIdentity:first.marketIdentity,settlementKey:first.settlementKey,sport:first.sport??null,currency:first.currency,
     lineKey:first.lineKey??null,periodKey:first.periodKey??null,playerId:first.playerId??null,statKey:first.statKey??null,
     selection,outcomes:required,cells});
   }
  }
  const top=[];
  for(const selection of required){
   const best=current.filter(q=>q.selection===selection&&q.observedAt<=now)
    .sort((a,b)=>b.decimalOdds-a.decimalOdds||b.observedAt-a.observedAt||provenanceOrder(a,b))[0];
   if(best)top.push(best);
  }
  if(top.length!==required.length){blocked.push({marketKey:group[0].marketKey,reason:'INCOMPLETE_OUTCOME_COVERAGE'});continue;}
  if(new Set(top.map(bookIdentity)).size<2){blocked.push({marketKey:group[0].marketKey,reason:'ONE_VENUE_NOT_ARBITRAGE'});continue;}
  const inverseSum=top.reduce((sum,q)=>sum+1/q.decimalOdds,0);
  if(inverseSum>=1&&(!includeLowHold||inverseSum>1.02))continue;
  const stakes=top.map(q=>({selection:q.selection,bookmaker:q.bookmaker,providerId:q.providerId,upstreamId:q.upstreamId,
    ...(typeof q.archivePayloadSha256==='string'&&/^[a-f0-9]{64}$/.test(q.archivePayloadSha256)?{archivePayloadSha256:q.archivePayloadSha256}:{}),
    odds:q.odds,observedAt:q.observedAt,stake:bankroll*(1/q.decimalOdds)/inverseSum}));
  const payout=bankroll/inverseSum;
  const independentlyOwnedUpstreams=new Set(top.map(q=>q.upstreamId)).size;
  const blockers=[];
  if(independentlyOwnedUpstreams<2)blockers.push('INDEPENDENT_UPSTREAM_PROVENANCE_UNVERIFIED');
  if(top.some(q=>q.bookmaker==='DraftKings'&&q.venueType!=='SPORTSBOOK'))blockers.push('BOOKMAKER_VENUE_MISMATCH');
  const startTimes=new Set(group.map(q=>Number.isFinite(q.eventStartTime)&&q.eventStartTime>0?q.eventStartTime:null));
  const eventStartTime=startTimes.size===1?[...startTimes][0]:null;
  const comparison={eventId:top[0].eventId,marketKey:top[0].marketKey,settlementKey:top[0].settlementKey,
   marketIdentity:top[0].marketIdentity,sport:top[0].sport??null,eventStartTime,
   outcomes:required,lineKey:top[0].lineKey??null,periodKey:top[0].periodKey??null,
   playerId:top[0].playerId??null,statKey:top[0].statKey??null,
   currency:top[0].currency,venueType:top[0].venueType,impliedProbabilitySum:inverseSum,
   theoreticalProfit: payout-bankroll,theoreticalRoiPct:(1/inverseSum-1)*100,
   independentlyOwnedUpstreams,stakes,blockers,crossProviderFixtureCertified:false,
   status:inverseSum>=1?'LOW_HOLD_REVIEW':blockers.length?'UNVERIFIED_OPPORTUNITY':'THEORETICAL_ARBITRAGE',
   notes:['Not executable verification: limits, suspensions, slippage, fees, liquidity, stake rounding and settlement differences require venue-specific checks.']};
  if(inverseSum>=1)lowHold.push(comparison);else opportunities.push(comparison);
 }
 return {mode:'SOURCE_QUOTE_ANALYSIS_ONLY',evaluatedGroups:groups.size,opportunities:opportunities.sort((a,b)=>b.theoreticalRoiPct-a.theoreticalRoiPct),lowHold:lowHold.sort((a,b)=>b.theoreticalRoiPct-a.theoreticalRoiPct),blocked,rejectedCount:rejected.length,
  ...(includeOddsScreen?{oddsScreen:{mode:'ARCHIVED_BOOK_COMPARISON',asOfMs:now,
   rows:oddsRows,groupLimitReached:groups.size>maxMarkets,inputLimitReached:quotes.length>10000,
   exhaustiveCoverage:false,executable:false,externalRequests:0}}:{}),externalRequests:0,ordersPlaced:0};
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
