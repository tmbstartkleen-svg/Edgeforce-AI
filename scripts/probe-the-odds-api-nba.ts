import {normalizeOddsPayload} from '../src/lib/providers/normalizeOdds';
import {probeTheOddsApiNba} from '../src/lib/providers/theOddsApi';

async function main(){
 const args=process.argv.slice(2);
 const catalogOnly=args.length===1&&args[0]==='--catalog-only';
 if(args.length&&!catalogOnly){
  console.error('Unknown NBA odds probe option.');
  process.exitCode=2;
  return;
 }
 const result=await probeTheOddsApiNba(process.env.THE_ODDS_API_KEY||'',{catalogOnly});
 const observedAt=new Date().toISOString();
 if(catalogOnly){
  const catalog=result.diagnostics.requests.find(request=>request.endpoint==='SPORTS_CATALOG');
  console.log(JSON.stringify({
   mode:'CATALOG_ONLY',observedAt:catalog?.observedAt??observedAt,sport:'NBA',
   nbaCatalogAvailable:result.ok?true:result.diagnostics.failureKind==='NO_MARKETS'?false:null,
   catalogStatus:catalog?.httpStatus??null,
   paidRequestsAttempted:result.attempts.length,
   creditsReportedByCatalog:result.quota.last??null,
   remainingCredits:result.quota.remaining??null,
   failureKind:result.diagnostics.failureKind??null,
  },null,2));
  if(!result.ok||result.attempts.length||(result.quota.last!==undefined&&result.quota.last!==0))process.exitCode=1;
  return;
 }
 const normalized=normalizeOddsPayload(result.data,observedAt,20);
 const targetBooks=['DraftKings','FanDuel'];
 const games=new Map<string,Map<string,string[]>>();
 for(const quote of normalized.markets){
  const {sourceBook,sourceEventId,home,away,selection}=quote;
  if(!sourceEventId||!sourceBook||!targetBooks.includes(sourceBook)||quote.market!=='h2h'||
   Date.parse(quote.startTime)<=Date.parse(observedAt)||!Number.isInteger(quote.odds)||
   !home||!away||home===away||(selection!==home&&selection!==away))continue;
  const books=games.get(sourceEventId)||new Map<string,string[]>();
  const sides=books.get(sourceBook)||[];
  sides.push(selection);
  books.set(sourceBook,sides);
  games.set(sourceEventId,books);
 }
 const hasPair=(books:Map<string,string[]>,book:string)=>{
  const sides=books.get(book);
  return Boolean(sides?.length===2&&sides[0]!==sides[1]);
 };
 const pricesByBook=Object.fromEntries(targetBooks.map(book=>[
  book,[...games.values()].filter(books=>hasPair(books,book)).length
 ]));
 const matchedGames=[...games.values()].filter(books=>targetBooks.every(book=>hasPair(books,book))).length;
 console.log(JSON.stringify({
  observedAt,sport:'NBA',market:'Moneyline',catalogStatus:result.diagnostics.requests[0]?.httpStatus,
  oddsStatus:result.diagnostics.requests[1]?.httpStatus,paidRequestAttempted:result.attempts.length>0,
  creditsUsedByRequest:result.attempts[0]?.cost,remainingCredits:result.quota.remaining,
  providerEvents:result.data.length,completeUpcomingGamesByBook:pricesByBook,matchedGames,
  withheldQuotes:normalized.withheldMarkets.length,providerError:result.error??null,
  upstreamsReturningOdds:result.ok?1:0
 },null,2));
 if(!result.ok||matchedGames===0)process.exitCode=1;
}

void main().catch(()=>{
 console.error('NBA odds probe failed before producing a receipt.');
 process.exitCode=1;
});
