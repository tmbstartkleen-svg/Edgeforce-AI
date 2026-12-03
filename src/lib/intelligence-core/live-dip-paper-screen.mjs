import {canonicalMarketIdentity} from './market-identity-and-movement.mjs';
import {impliedProbability} from './market-opportunity-engine.mjs';

const present=value=>typeof value==='string'&&value.trim().length>0;
const probability=value=>Number.isFinite(value)&&value>0&&value<1;
const price=value=>Number.isSafeInteger(value)&&Math.abs(value)>=100;

export function livePaperContractKey(row){
 const identity=canonicalMarketIdentity(row);
 return identity.ok&&present(row.sport)&&present(row.currency)
  ?JSON.stringify([row.sport,row.currency,identity.identity,row.selection]):null;
}

export function livePaperQuoteCost(row){
 if(row.marketStatus!=='OPEN'||row.eventStatus!=='LIVE'||!Number.isFinite(row.size)||row.size<=0||
  !Number.isFinite(row.feesPerPayoutDollar)||row.feesPerPayoutDollar<0)return null;
 const cost=row.venueType==='PREDICTION_MARKET'?row.askPerPayoutDollar:
  row.venueType==='SPORTSBOOK'&&price(row.odds)?impliedProbability(row.odds):null;
 return probability(cost)&&probability(cost+row.feesPerPayoutDollar)?{cost,allIn:cost+row.feesPerPayoutDollar}:null;
}

// Supplied event-time evidence only. A snapshot never constitutes a fill.
export function screenLivePaperDips(quotes,forecasts,{
 now=Date.now(),quoteAgeMs=1500,lookbackMs=10000,stateAgeMs=5000,minDrop=0.02,minRoi=0.02
}={}){
 if(!Array.isArray(quotes)||!Array.isArray(forecasts)||![now,quoteAgeMs,lookbackMs,stateAgeMs,minDrop,minRoi].every(Number.isFinite)||
  quoteAgeMs<=0||lookbackMs<quoteAgeMs||stateAgeMs<=0||minDrop<=0||minRoi<0)throw new TypeError('INVALID_PAPER_DIP_SCAN');
 const simulations=new Map();
 for(const forecast of forecasts){
  const key=livePaperContractKey(forecast);
  if(!key||!probability(forecast.probability)||!present(forecast.pregameRevision)||
   !['INDEPENDENT','CALIBRATED'].includes(forecast.modelType)||!Number.isFinite(forecast.asOf)||
   !Number.isFinite(forecast.stateObservedAt)||forecast.stateObservedAt>forecast.asOf||
   forecast.asOf>now||now-forecast.stateObservedAt>stateAgeMs)continue;
  const saved=simulations.get(key);
  if(!saved||forecast.asOf>saved.forecast.asOf)simulations.set(key,{forecast,conflict:false});
  else if(forecast.asOf===saved.forecast.asOf&&
   (forecast.probability!==saved.forecast.probability||forecast.pregameRevision!==saved.forecast.pregameRevision||
    forecast.stateObservedAt!==saved.forecast.stateObservedAt))saved.conflict=true;
 }

 const books=new Map();
 for(const row of quotes){
  const key=livePaperContractKey(row);
  if(!simulations.has(key)||!present(row.venue)||!present(row.upstreamId)||
   !Number.isFinite(row.observedAt)||row.observedAt>now||now-row.observedAt>lookbackMs)continue;
  const bookKey=JSON.stringify([key,row.venue.trim().toLowerCase()]);
  const rows=books.get(bookKey)||[];
  rows.push(row);
  books.set(bookKey,rows);
 }

 const opportunities=new Map();
 for(const [bookKey,rows] of books){
  const [key,venue]=JSON.parse(bookKey);
  const sorted=rows.sort((a,b)=>b.observedAt-a.observedAt||a.upstreamId.localeCompare(b.upstreamId));
  const current=sorted[0],currentCost=livePaperQuoteCost(current);
  if(!currentCost||now-current.observedAt>quoteAgeMs)continue;
  const previous=sorted.find(row=>row.observedAt<current.observedAt);
  const previousCost=previous&&livePaperQuoteCost(previous);
  if(!previousCost||previous.upstreamId!==current.upstreamId||previous.venueType!==current.venueType)continue;
  const conflicting=(quote,cost)=>{
   return sorted.some(row=>{
    if(row.observedAt!==quote.observedAt)return false;
    const otherCost=livePaperQuoteCost(row);
    return otherCost?.allIn!==cost.allIn||otherCost?.cost!==cost.cost||row.size!==quote.size;
   });
  };
  if(conflicting(current,currentCost)||conflicting(previous,previousCost))continue;
  const drop=previousCost.cost-currentCost.cost;
  if(drop<minDrop)continue;
  const {forecast,conflict}=simulations.get(key);
  if(conflict||forecast.asOf>current.observedAt)continue;
  const expectedRoiToSettlement=forecast.probability/currentCost.allIn-1;
  if(expectedRoiToSettlement<minRoi)continue;
  const offers=opportunities.get(key)||[];
  offers.push({
   venue,venueType:current.venueType,upstreamId:current.upstreamId,observedAt:current.observedAt,
   previousObservedAt:previous.observedAt,availableSize:current.size,dropPercentagePoints:drop*100,
   breakEvenProbability:currentCost.allIn,modelProbability:forecast.probability,expectedRoiToSettlement,
   stateObservedAt:forecast.stateObservedAt,pregameRevision:forecast.pregameRevision
  });
  opportunities.set(key,offers);
 }

 return {
  mode:'LIVE_DIP_PAPER_SCREEN',ordersPlaced:0,externalRequests:0,
  opportunities:[...opportunities].map(([key,offers])=>{
   const [sport,currency,identity,selection]=JSON.parse(key);
   offers.sort((a,b)=>b.expectedRoiToSettlement-a.expectedRoiToSettlement||b.observedAt-a.observedAt||a.venue.localeCompare(b.venue));
   return {signalKey:key,sport,currency,identity,selection,best:offers[0],alternatives:offers.slice(1)};
  }).sort((a,b)=>b.best.expectedRoiToSettlement-a.best.expectedRoiToSettlement||a.identity.localeCompare(b.identity)||a.selection.localeCompare(b.selection))
 };
}
