import {
 livePaperContractKey,
 livePaperQuoteCost,
 screenLivePaperDips
} from './live-dip-paper-screen.mjs';

const validTime=value=>Number.isSafeInteger(value)&&value>=0;
const venueKey=quote=>quote.venue.trim().toLowerCase();
const offerKey=offer=>JSON.stringify([offer.venue,offer.venueType,offer.upstreamId,offer.observedAt]);

function gameStateIndex(rows){
 if(!Array.isArray(rows))throw new TypeError('INVALID_PAPER_GAME_STATES');
 const index=new Map();
 for(const row of rows){
  if(typeof row?.stateEvidenceId!=='string'||!row.stateEvidenceId.trim()||
   typeof row.eventId!=='string'||!validTime(row.receivedAt)||index.has(row.stateEvidenceId)){
   throw new TypeError('INVALID_PAPER_GAME_STATE');
  }
  index.set(row.stateEvidenceId,row);
 }
 return index;
}

function confirmQuote(quotes,start,offer,detectedAt,{delayMs,windowMs,size,quoteAgeMs}){
 const eligibleAt=detectedAt+delayMs;
 const deadline=detectedAt+windowMs;
 let observedAt=offer.observedAt;
 for(let i=start;i<quotes.length&&quotes[i].receivedAt<=deadline;){
  const {receivedAt}=quotes[i];
  const batch=[];
  while(i<quotes.length&&quotes[i].receivedAt===receivedAt){
   const quote=quotes[i++];
   if(venueKey(quote)===offer.venue&&quote.observedAt>=observedAt)batch.push(quote);
  }
  if(!batch.length)continue;
  observedAt=batch.reduce((latest,quote)=>Math.max(latest,quote.observedAt),observedAt);
  if(batch.some(quote=>{
   const cost=livePaperQuoteCost(quote);
   return !cost||quote.venueType!==offer.venueType||quote.upstreamId!==offer.upstreamId||
    quote.size<size||cost.allIn>offer.breakEvenProbability+1e-12;
  }))return {status:'QUOTE_LOST',receivedAt,observedAt};
  if(observedAt>=eligibleAt&&receivedAt-observedAt<=quoteAgeMs){
   return {status:'QUOTE_CONFIRMED',receivedAt,observedAt};
  }
 }
 return {status:'INSUFFICIENT_OBSERVATIONS'};
}

// Replay a supplied tape using collector receipt times. The quote check is a
// hypothetical entry condition. It supplies no execution or settlement evidence.
export function replayLivePaperDips(tape,{
 delayMs=250,windowMs=1500,size=1,quoteAgeMs=1500,lookbackMs=10000,stateAgeMs=5000,minDrop,minRoi
}={}){
 if(!['SYNTHETIC','RECORDED'].includes(tape?.evidence)||!Array.isArray(tape.quotes)||!Array.isArray(tape.forecasts)||
  !validTime(delayMs)||delayMs===0||!validTime(windowMs)||windowMs<delayMs||
  !Number.isFinite(size)||size<=0)throw new TypeError('INVALID_PAPER_DIP_REPLAY');
 const scanOptions={quoteAgeMs,lookbackMs,stateAgeMs,minDrop,minRoi};
 screenLivePaperDips([],[],{...scanOptions,now:0});

 const gameStates=tape.gameStates===undefined?null:gameStateIndex(tape.gameStates);
 let unlinkedForecasts=0;
 const contracts=new Map();
 const games=new Set();
 const venueGames=new Map();
 for(const type of ['quotes','forecasts']){
  for(const row of tape[type]){
   const key=livePaperContractKey(row);
   const sourceTime=type==='quotes'?row?.observedAt:row?.asOf;
   if(!key||!validTime(row.receivedAt)||!validTime(sourceTime)||sourceTime>row.receivedAt){
    throw new TypeError('INVALID_PAPER_DIP_REPLAY_OBSERVATION');
   }
   if(type==='quotes'){
    if(typeof row.venue!=='string'||!venueKey(row)||typeof row.upstreamId!=='string'||!row.upstreamId.trim()){
     throw new TypeError('INVALID_PAPER_DIP_REPLAY_VENUE');
    }
    const gameKey=JSON.stringify([row.sport,row.eventId]);
    const venue=venueKey(row);
    if(!venueGames.has(venue))venueGames.set(venue,new Set());
    venueGames.get(venue).add(gameKey);
    games.add(gameKey);
   }else if(gameStates){
    const state=gameStates.get(row.stateEvidenceId);
    const lastPlayAt=state?.lastPlay?.lastPlayAt;
    if(state?.phase!=='LIVE'||state.eventId!==row.eventId||state.receivedAt>row.asOf||
     !validTime(lastPlayAt)||lastPlayAt>state.receivedAt||lastPlayAt!==row.stateObservedAt){
     unlinkedForecasts++;
     continue;
    }
   }
   if(!contracts.has(key))contracts.set(key,{quotes:[],forecasts:[]});
   contracts.get(key)[type].push(row);
  }
 }

 const signals=[];
 let repeatedSignals=0;
 for(const {quotes,forecasts} of contracts.values()){
  quotes.sort((a,b)=>a.receivedAt-b.receivedAt);
  forecasts.sort((a,b)=>a.receivedAt-b.receivedAt);
  let quoteStart=0,forecastStart=0,forecastEnd=0,lastQualifiedAt=-Infinity;
  for(let i=0;i<quotes.length;){
   const now=quotes[i].receivedAt;
   const arrivals=new Set();
   while(i<quotes.length&&quotes[i].receivedAt===now){
    const quote=quotes[i++];
    arrivals.add(offerKey({...quote,venue:venueKey(quote)}));
   }
   while(quotes[quoteStart].receivedAt<now-lookbackMs)quoteStart++;
   while(forecastEnd<forecasts.length&&forecasts[forecastEnd].receivedAt<=now)forecastEnd++;
   while(forecastStart<forecastEnd&&forecasts[forecastStart].receivedAt<now-stateAgeMs)forecastStart++;
   const {opportunities}=screenLivePaperDips(
    quotes.slice(quoteStart,i),forecasts.slice(forecastStart,forecastEnd),{...scanOptions,now}
   );
   const opportunity=opportunities[0];
   if(!opportunity)continue;
   const offers=[opportunity.best,...opportunity.alternatives].filter(offer=>arrivals.has(offerKey(offer)));
   if(!offers.length)continue;
   const repeated=now-lastQualifiedAt<=lookbackMs;
   lastQualifiedAt=now;
   if(repeated){
    repeatedSignals++;
    continue;
   }
   const [best,...alternatives]=offers;
   signals.push({
    ...opportunity,best,alternatives,detectedAt:now,
    quoteCheck:best.availableSize>=size
     ?confirmQuote(quotes,i,best,now,{delayMs,windowMs,size,quoteAgeMs})
     :{status:'INSUFFICIENT_INITIAL_SIZE'}
   });
  }
 }
 signals.sort((a,b)=>a.detectedAt-b.detectedAt||a.signalKey.localeCompare(b.signalKey));
 return {
  mode:'LIVE_DIP_PAPER_REPLAY',tapeEvidence:tape.evidence,ordersPlaced:0,externalRequests:0,
  gamesWithQuotes:games.size,contractsWithQuotes:[...contracts.values()].filter(x=>x.quotes.length).length,
  venueCoverage:[...venueGames].sort(([a],[b])=>a.localeCompare(b)).map(([venue,observedGames])=>({
   venue,gamesWithQuotes:observedGames.size
  })),
  quoteObservations:tape.quotes.length,forecastObservations:tape.forecasts.length,
  ...(gameStates?{gameStateObservations:gameStates.size,unlinkedForecasts}:{}),
  assumedEntry:{delayMs,windowMs,size},repeatedSignals,signals
 };
}
