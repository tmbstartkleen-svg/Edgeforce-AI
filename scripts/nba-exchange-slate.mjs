import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';

const nbaDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',dateStyle:'short'});
const months=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const aliases=new Map(Object.entries({BRK:'BKN',GS:'GSW',NO:'NOP',NY:'NYK',PHO:'PHX',SA:'SAS',UTAH:'UTA',WSH:'WAS'}));
const phases=new Map([['pre','SCHEDULED'],['in','LIVE'],['post','FINAL']]);
const nbaTeams=new Set('ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' '));
const kalshiNbaSeriesUrl='https://api.elections.kalshi.com/trade-api/v2/series/KXNBAGAME';
const slug=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9_-]{0,239}$/.test(value);
const array=value=>Array.isArray(value)?value:[];
const time=value=>typeof value==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
const rateLimited=result=>result.status==='rejected'&&result.reason?.message==='PUBLIC_RATE_LIMITED';
const ruleText=value=>typeof value==='string'&&value.trim().length>0?value:null;
const feeNumber=value=>(
 typeof value==='number'||typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value)
)&&Number.isFinite(Number(value))&&Number(value)>=0?Number(value):null;

function kalshiFeeFields(type,multiplier){
 const feeType=ruleText(type),feeMultiplier=feeNumber(multiplier);
 return {feeType,feeMultiplier,status:feeType!==null&&feeMultiplier!==null?'CAPTURED':
  feeType===null&&feeMultiplier===null?'NOT_REPORTED':'INCOMPLETE'};
}

function kalshiSeriesFee(payload){
 const series=payload?.series;
 const matched=series?.ticker==='KXNBAGAME';
 const fields=kalshiFeeFields(matched?series.fee_type:null,matched?series.fee_multiplier:null);
 return {seriesTicker:'KXNBAGAME',sourceUrl:kalshiNbaSeriesUrl,...fields,
  ...(!matched?{status:payload?'IDENTITY_MISMATCH':'UNAVAILABLE'}:{})};
}

function settlementTerms(textFields,reference=null){
 const captured=Object.values(textFields).every(value=>value!==null);
 const fingerprint=Object.values(textFields).some(value=>value!==null)||reference?
  createHash('sha256').update(JSON.stringify([textFields,reference])).digest('hex'):null;
 return {status:captured?'TERMS_CAPTURED':'TERMS_INCOMPLETE',...textFields,reference,fingerprint};
}

function team(value){
 if(typeof value!=='string')return null;
 const code=value.trim().toUpperCase();
 const canonical=aliases.get(code)??code;
 return nbaTeams.has(canonical)?canonical:null;
}

function dayKey(day){
 if(typeof day!=='string'||!/^20\d{2}-\d{2}-\d{2}$/.test(day))throw Error('Use an NBA date in YYYY-MM-DD format.');
 const parsed=new Date(day+'T12:00:00Z');
 if(!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==day)throw Error('Invalid NBA calendar date.');
 return day.slice(2,4)+months[parsed.getUTCMonth()]+day.slice(8);
}

function espnGame(event,day){
 const start=time(event?.date);
 if(!Number.isFinite(start)||nbaDay.format(start)!==day||typeof event.id!=='string'||!/^\d+$/.test(event.id))return null;
 const competitors=event.competitions?.[0]?.competitors;
 if(!Array.isArray(competitors)||competitors.length!==2)return null;
 const home=team(competitors.find(row=>row?.homeAway==='home')?.team?.abbreviation);
 const away=team(competitors.find(row=>row?.homeAway==='away')?.team?.abbreviation);
 if(!home||!away||home===away)return null;
 const status=event.status?.type?.state;
 return {eventId:'espn:nba:'+event.id,home,away,startsAt:new Date(start).toISOString(),
  phase:phases.get(status)??'UNKNOWN'};
}

function kalshiMarket(event,prefix,game,{includeTerms,includeFees}){
 const eventTicker=event?.event_ticker;
 if(event?.series_ticker!=='KXNBAGAME'||typeof eventTicker!=='string'||!eventTicker.startsWith(prefix))return null;
 const choices=array(event.markets).flatMap(market=>{
  const ticker=market?.ticker;
  if(typeof ticker!=='string'||!ticker.startsWith(eventTicker+'-')||market.event_ticker!==eventTicker||
   market.status!=='active'||market.market_type!=='binary')return [];
  const code=ticker.slice(eventTicker.length+1);
  const canonical=team(code);
  return canonical?[{ticker,team:canonical,code,...(includeTerms?{terms:settlementTerms({
   primary:ruleText(market.rules_primary),secondary:ruleText(market.rules_secondary)
  })}:{})}]:[];
 });
 if(choices.length!==2)return null;
 const home=choices.find(choice=>choice.team===game.home),away=choices.find(choice=>choice.team===game.away);
 if(!home||!away||![prefix+away.code+home.code,prefix+home.code+away.code].includes(eventTicker))return null;
 return {eventTicker,tickerByTeam:{[game.away]:away.ticker,[game.home]:home.ticker},
  ...(includeTerms?{termsByTeam:{[game.away]:away.terms,[game.home]:home.terms}}:{}),
  ...(includeFees?{eventFeeOverride:kalshiFeeFields(event.fee_type_override,event.fee_multiplier_override)}:{})};
}

function polymarketUSMarkets(event,game,{includeTerms,includeFees}){
 if(!slug(event?.slug)||event.active!==true||event.closed!==false||time(event.startDate)!==time(game.startsAt))return [];
 const teams=array(event.teams).map(row=>team(row?.abbreviation));
 if(teams.length!==2||!teams.includes(game.home)||!teams.includes(game.away))return [];
 return array(event.markets).flatMap(market=>{
  if(!slug(market?.slug)||market.sportsMarketType!=='basketball_team_full_game_winner'||market.marketType!=='moneyline'||
   market.active!==true||market.closed!==false||market.status!=='MARKET_STATUS_OPEN'||time(market.gameStartTime)!==time(game.startsAt))return [];
  const choices=array(market.marketSides);
  if(choices.length!==2||choices.some(side=>side?.tradable!==true||
   !['number','string'].includes(typeof side.id)||!/^\d+$/.test(String(side.id))))return [];
  const long=choices.find(side=>side.long===true),short=choices.find(side=>side.long===false);
  const longTeam=team(long?.team?.abbreviation),shortTeam=team(short?.team?.abbreviation);
  if(!longTeam||!shortTeam||longTeam===shortTeam||!teams.includes(longTeam)||!teams.includes(shortTeam)||String(long.id)===String(short.id))return [];
  const marketCoefficient=includeFees?feeNumber(market.feeCoefficient):null;
  return [{eventSlug:event.slug,marketSlug:market.slug,
   long:{team:longTeam,outcomeId:String(long.id)},short:{team:shortTeam,outcomeId:String(short.id)},
   ...(includeTerms?{terms:settlementTerms({description:ruleText(market.description)},ruleText(market.contractTermsUrl))}:{}),
   ...(includeFees?{feeMetadata:{marketCoefficient,status:marketCoefficient===null?'NOT_REPORTED':'CAPTURED',accountFeeVerified:false}}:{})}];
 });
}

function matched(matches,source){
 if(!source)return {status:'SOURCE_UNAVAILABLE'};
 if(matches.length>1)return {status:'AMBIGUOUS'};
 if(matches.length===1)return {status:'MATCHED',...matches[0]};
 return {status:'NO_CONFIRMED_MATCH'};
}

export function buildNbaExchangeSlate(day,{espn,kalshi,polymarketUS,kalshiSeries},{includeTerms=false,includeFees=false}={}){
 const prefix='KXNBAGAME-'+dayKey(day);
 const groups=new Map(),schedule=array(espn?.events).map(event=>espnGame(event,day)).filter(Boolean);
 for(const game of schedule){
  const pair=[game.home,game.away].sort().join(':');
  groups.set(pair,(groups.get(pair)??0)+1);
 }
 const sourceStatus={
  espn:Array.isArray(espn?.events)?'AVAILABLE':'UNAVAILABLE',
  kalshi:Array.isArray(kalshi?.events)?(kalshi.cursor?'PARTIAL':'AVAILABLE'):'UNAVAILABLE',
  polymarketUS:Array.isArray(polymarketUS?.events)?'AVAILABLE':'UNAVAILABLE'
 };
 const games=schedule.map(game=>{
  const candidates=array(kalshi?.events).map(event=>kalshiMarket(event,prefix,game,{includeTerms,includeFees})).filter(Boolean);
  const pair=[game.home,game.away].sort().join(':');
  // Kalshi's occurrence/expiration timestamp can be after tipoff. Date and
  // team codes establish the candidate. A repeated matchup needs more proof.
  const kalshiMatch=groups.get(pair)>1&&candidates.length?{status:'AMBIGUOUS'}:
   matched(candidates,sourceStatus.kalshi!=='UNAVAILABLE');
  const polyMatch=matched(array(polymarketUS?.events).flatMap(event=>polymarketUSMarkets(event,game,{includeTerms,includeFees})),
   sourceStatus.polymarketUS!=='UNAVAILABLE');
  const bothMatched=kalshiMatch.status==='MATCHED'&&polyMatch.status==='MATCHED';
  const termsCaptured=includeTerms&&bothMatched&&polyMatch.terms.status==='TERMS_CAPTURED'&&
   Object.values(kalshiMatch.termsByTeam).every(terms=>terms.status==='TERMS_CAPTURED');
  return {...game,kalshi:kalshiMatch,polymarketUS:polyMatch,
   ...(includeTerms?{settlementReview:!bothMatched?'UNMATCHED_MARKETS':termsCaptured?'REVIEW_REQUIRED':'TERMS_INCOMPLETE'}:{})};
 }).sort((a,b)=>a.startsAt.localeCompare(b.startsAt)||a.eventId.localeCompare(b.eventId));
 return {
  dateEastern:day,scope:'NBA_GAME_WINNER_DISCOVERY',sourceStatus,scheduledGames:games.length,
  unmatchedScheduleRows:array(espn?.events).length-games.length,
  bothVenues:games.filter(game=>game.kalshi.status==='MATCHED'&&game.polymarketUS.status==='MATCHED').length,
  games,settlementEquivalenceVerified:false,
  ...(includeFees?{feeEvidence:{kalshiSeries:kalshiSeriesFee(kalshiSeries),feeSchedulesVerified:false}}:{}),
  ordersPlaced:0,paidOddsApiCreditsSpent:0
 };
}

async function getJSON(fetchImpl,url){
 const response=await fetchImpl(url,{method:'GET',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(10000)});
 if(!response.ok||!response.body){
  void response.body?.cancel().catch(()=>undefined);
  throw Error(response.status===429?'PUBLIC_RATE_LIMITED':'PUBLIC_READ_FAILED');
 }
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let bytes=0,body='';
 try{
  for(;;){
   const {value,done}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>8_000_000){void reader.cancel().catch(()=>undefined);throw Error('PUBLIC_RESPONSE_TOO_LARGE');}
   body+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(body+decoder.decode());
 }finally{reader.releaseLock();}
}

function pricedLevels(levels,{price,quantity,scale=1}){
 const positive=value=>['number','string'].includes(typeof value)&&/^\d+(?:\.\d+)?$/.test(String(value))&&
  Number.isFinite(Number(value))&&Number(value)>0;
 return array(levels).flatMap(row=>{
  if(!row)return [];
  const p=price(row),size=quantity(row);
  if(!positive(p)||Number(p)>=scale||!positive(size))return [];
  const ticks=Math.round(Number(p)*10000/scale);
  if(ticks<=0||ticks>=10000||Math.abs(ticks-Number(p)*10000/scale)>1e-8)return [];
  return [{price:ticks,size:Number(size)}];
 });
}

function bestLevel(levels,isAsk){
 let best=null,ambiguous=false;
 for(const level of levels){
  if(!best||(isAsk?level.price<best.price:level.price>best.price)){
   best=level;ambiguous=false;
  }else if(level.price===best.price&&level.size!==best.size)ambiguous=true;
 }
 return {level:ambiguous?null:best,ambiguous};
}

const opposite=level=>level&&{price:10000-level.price,size:level.size};
const usd=level=>level&&{pricePerPayoutDollar:level.price/10000,availableSize:level.size};
const bookStatus=(bid,ask,ambiguous)=>ambiguous||bid&&ask&&bid.price>ask.price?'INCONSISTENT_BOOK':
 bid&&ask?'TWO_SIDED_DEPTH':'INCOMPLETE_DEPTH';

async function bookReceipt(fetchImpl,url,now){
 const body=await getJSON(fetchImpl,url);
 return {body,receivedAt:new Date(now()).toISOString()};
}

async function auditBooks(game,fetchImpl,now){
 const sides=Object.entries(game.kalshi.tickerByTeam);
 const results=await Promise.allSettled([
  ...sides.map(([,ticker])=>bookReceipt(fetchImpl,'https://api.elections.kalshi.com/trade-api/v2/markets/'+encodeURIComponent(ticker)+'/orderbook',now)),
  bookReceipt(fetchImpl,'https://gateway.polymarket.us/v1/markets/'+encodeURIComponent(game.polymarketUS.marketSlug)+'/book',now)
 ]);
 const byTeam=Object.fromEntries(sides.map(([teamCode,ticker],i)=>{
  const response=results[i];
  if(response.status!=='fulfilled')return [teamCode,{ticker,status:rateLimited(response)?'RATE_LIMITED':'UNAVAILABLE'}];
  const {body,receivedAt}=response.value;
  const fp=body?.orderbook_fp,legacy=body?.orderbook;
  const level=(name)=>{
   const fixed=fp?.[name+'_dollars'];
   const rows=array(Array.isArray(fixed)?fixed:legacy?.[name]).filter(row=>Array.isArray(row)&&row.length===2);
   return pricedLevels(rows,{price:row=>row[0],quantity:row=>row[1],scale:Array.isArray(fixed)?1:100});
  };
  const yes=level('yes'),no=level('no');
  const bid=bestLevel(yes,false),oppositeBid=bestLevel(no,false);
  const ask=opposite(oppositeBid.level);
  const status=bookStatus(bid.level,ask,bid.ambiguous||oppositeBid.ambiguous);
  return [teamCode,{
   ticker,status,receivedAt,sourceBookTime:null,yesDepthLevels:yes.length,noDepthLevels:no.length,
   bestBid:status==='INCONSISTENT_BOOK'?null:usd(bid.level),
   bestAsk:status==='INCONSISTENT_BOOK'?null:usd(ask),askSource:'OPPOSITE_NO_BID'
  }];
 }));
 const polyResult=results[2];
 const receivedAt=polyResult.status==='fulfilled'?polyResult.value.receivedAt:null;
 const book=polyResult.status==='fulfilled'?polyResult.value.body?.marketData:null;
 const verified=book?.marketSlug===game.polymarketUS.marketSlug&&book?.state==='MARKET_STATE_OPEN';
 const levels=(key)=>verified?pricedLevels(book[key],{price:row=>row.px?.currency==='USD'?row.px.value:null,quantity:row=>row.qty}):[];
 const bids=levels('bids'),offers=levels('offers');
 const bestBid=bestLevel(bids,false),bestAsk=bestLevel(offers,true);
 const status=verified?bookStatus(bestBid.level,bestAsk.level,bestBid.ambiguous||bestAsk.ambiguous):
  rateLimited(polyResult)?'RATE_LIMITED':'UNAVAILABLE_OR_MISMATCHED';
 const ageMs=Date.parse(receivedAt)-time(book?.transactTime);
 const sourceBookTime=verified&&Number.isFinite(ageMs)&&ageMs>=0?book.transactTime:null;
 const outcomes=status==='INCONSISTENT_BOOK'||!verified?null:{
  long:{...game.polymarketUS.long,bestBid:usd(bestBid.level),bestAsk:usd(bestAsk.level),askSource:'LONG_OFFER'},
  short:{...game.polymarketUS.short,bestBid:usd(opposite(bestAsk.level)),bestAsk:usd(opposite(bestBid.level)),askSource:'OPPOSITE_LONG_BID'}
 };
 return {observedAt:new Date(now()).toISOString(),rateLimited:results.some(rateLimited),kalshi:byTeam,polymarketUS:{
  marketSlug:game.polymarketUS.marketSlug,status,receivedAt,
  bids:bids.length,offers:offers.length,sourceBookTime,sourceBookAgeMs:sourceBookTime?ageMs:null,outcomes
 }};
}

export async function readNbaExchangeSlate(day,{fetchImpl=fetch,includeBooks=false,includeTerms=false,includeFees=false,now=Date.now}={}){
 dayKey(day);
 const requests=[
  ['espn','https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates='+day.replaceAll('-','')],
  ['kalshi','https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXNBAGAME&status=open&with_nested_markets=true&limit=100'],
  ['polymarketUS','https://gateway.polymarket.us/v2/leagues/nba/events']
 ];
 if(includeFees)requests.push(['kalshiSeries',kalshiNbaSeriesUrl]);
 const responses=await Promise.allSettled(requests.map(([,url])=>getJSON(fetchImpl,url)));
 const data=Object.fromEntries(requests.map(([name],i)=>[name,responses[i].status==='fulfilled'?responses[i].value:null]));
 const report=buildNbaExchangeSlate(day,data,{includeTerms,includeFees});
 report.rateLimited=responses.some(rateLimited);
 let publicRequests=requests.length;
 if(includeBooks){
  const matched=report.games.filter(game=>game.kalshi.status==='MATCHED'&&game.polymarketUS.status==='MATCHED'&&game.phase!=='FINAL');
  // One NBA slate has at most 15 simultaneous team pairings. Bound the pass
  // and complete each game's independent reads before moving to the next.
  for(const game of matched.slice(0,15)){
   if(report.rateLimited)break;
   game.bookAudit=await auditBooks(game,fetchImpl,now);
   report.rateLimited=game.bookAudit.rateLimited;
   publicRequests+=3;
  }
  report.bookAuditsSkipped=matched.filter(game=>!game.bookAudit).length;
  report.gamesWithTwoSidedDepth=report.games.filter(game=>game.bookAudit?.polymarketUS.status==='TWO_SIDED_DEPTH'&&
   Object.values(game.bookAudit.kalshi).every(book=>book.status==='TWO_SIDED_DEPTH')).length;
 }
 return {...report,observedAt:new Date(now()).toISOString(),publicRequests};
}

function comparableAsks(slate){
 const entries=new Map();
 for(const game of slate.games){
  if(!['SCHEDULED','LIVE'].includes(game.phase)||!game.bookAudit)continue;
  const add=(venue,contractId,side,team,book,ask)=>{
   if(book.status!=='TWO_SIDED_DEPTH'||!ask)return;
   const id=JSON.stringify([game.eventId,game.phase,venue,contractId,side,team]);
   entries.set(id,{eventId:game.eventId,phase:game.phase,venue,contractId,side,team,
    receivedAt:book.receivedAt,sourceBookTime:book.sourceBookTime,...ask});
  };
  for(const [team,book] of Object.entries(game.bookAudit.kalshi)){
   add('Kalshi',book.ticker,'YES',team,book,book.bestAsk);
  }
  const book=game.bookAudit.polymarketUS;
  for(const [side,outcome] of Object.entries(book.outcomes??{})){
   add('Polymarket US',book.marketSlug+'/'+outcome.outcomeId,side,outcome.team,book,outcome.bestAsk);
  }
 }
 return entries;
}

export function summarizeNbaSettlementReview(samples){
 const pairs=new Map();
 for(const [index,snapshot] of samples.entries()){
  for(const game of snapshot.games){
   if(!['SCHEDULED','LIVE'].includes(game.phase))continue;
   for(const team of [game.away,game.home].filter(Boolean)){
    const key=JSON.stringify([game.eventId,team]);
    if(!pairs.has(key))pairs.set(key,{eventId:game.eventId,team,evidence:[]});
    const ticker=game.kalshi.tickerByTeam?.[team];
    const kalshiTerms=game.kalshi.termsByTeam?.[team];
    const poly=game.polymarketUS;
    const side=poly.long?.team===team?'long':poly.short?.team===team?'short':null;
    const outcomeId=side?poly[side].outcomeId:null;
    const identity={kalshiTicker:ticker??null,polymarketMarketSlug:poly.marketSlug??null,
     polymarketOutcomeId:outcomeId,polymarketSide:side};
    const kalshiFingerprint=ticker&&kalshiTerms?.status==='TERMS_CAPTURED'?kalshiTerms.fingerprint:null;
    const polymarketFingerprint=poly.marketSlug&&outcomeId&&poly.terms?.status==='TERMS_CAPTURED'?poly.terms.fingerprint:null;
    pairs.get(key).evidence.push({sample:index+1,observedAt:snapshot.observedAt??null,identity,
     kalshiFingerprint,polymarketFingerprint});
   }
  }
 }

 return [...pairs.values()].map(pair=>{
  const kalshiIds=new Set(pair.evidence.map(row=>row.identity.kalshiTicker).filter(Boolean));
  const polyIds=new Set(pair.evidence.filter(row=>row.identity.polymarketMarketSlug&&row.identity.polymarketOutcomeId)
   .map(({identity:i})=>JSON.stringify([i.polymarketMarketSlug,i.polymarketOutcomeId,i.polymarketSide])));
  const identityChanged=kalshiIds.size>1||polyIds.size>1;
  const complete=pair.evidence.filter(row=>row.kalshiFingerprint&&row.polymarketFingerprint);
  const changedVenues=[
   [kalshiIds,new Set(pair.evidence.map(row=>row.kalshiFingerprint).filter(Boolean)),'Kalshi'],
   [polyIds,new Set(pair.evidence.map(row=>row.polymarketFingerprint).filter(Boolean)),'Polymarket US']
  ].filter(([ids,fingerprints])=>ids.size===1&&fingerprints.size>1).map(([, ,venue])=>venue);
  const status=identityChanged?'IDENTITY_CHANGED':changedVenues.length?'TERMS_CHANGED':
   complete.length<samples.length?'EVIDENCE_INCOMPLETE':'REVIEW_REQUIRED';
  return {...pair,status,changedVenues,completeSamples:complete.length};
 });
}

export async function readNbaExchangeSeries(day,{sampleCount,includeTerms=false,includeFees=false,fetchImpl=fetch,now=Date.now,wait=delay}={}){
 if(!Number.isInteger(sampleCount)||sampleCount<2||sampleCount>4)throw Error('Use two to four order-book samples.');
 const intervalMs=10000;
 const samples=[],askChanges=[];
 let previous=new Map(),publicRequests=0;
 for(let sample=1;sample<=sampleCount;sample++){
  if(sample>1)await wait(intervalMs);
  const snapshot=await readNbaExchangeSlate(day,{fetchImpl,now,includeBooks:true,includeTerms,includeFees});
  const current=comparableAsks(snapshot);
  for(const [id,ask] of current){
   const prior=previous.get(id);
   if(!prior||Date.parse(ask.receivedAt)<=Date.parse(prior.receivedAt))continue;
   if(prior.sourceBookTime&&ask.sourceBookTime&&time(ask.sourceBookTime)<=time(prior.sourceBookTime))continue;
   if(ask.pricePerPayoutDollar===prior.pricePerPayoutDollar&&ask.availableSize===prior.availableSize)continue;
   askChanges.push({fromSample:sample-1,toSample:sample,previous:prior,current:ask});
  }
  previous=current;
  samples.push(snapshot);
  publicRequests+=snapshot.publicRequests;
  if(snapshot.rateLimited)break;
 }
 return {
  dateEastern:day,scope:'NBA_PUBLIC_WINNER_BOOK_SERIES',sampleCount,sampleIntervalMs:intervalMs,samples,askChanges,
  ...(includeTerms?{settlementReviews:summarizeNbaSettlementReview(samples)}:{}),
  rateLimited:samples.some(sample=>sample.rateLimited),publicRequests,settlementEquivalenceVerified:false,
  ordersPlaced:0,paidOddsApiCreditsSpent:0
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const args=process.argv.slice(2),sampleArgs=args.filter(arg=>arg.startsWith('--samples='));
  const dates=args.filter(arg=>!['--books','--terms','--fees'].includes(arg)&&!arg.startsWith('--samples='));
  if(dates.length>1||sampleArgs.length>1)throw Error('Usage: node scripts/nba-exchange-slate.mjs [YYYY-MM-DD] [--books] [--terms] [--fees] [--samples=2|3|4]');
  const day=dates[0]??nbaDay.format(new Date());
  const includeTerms=args.includes('--terms');
  const includeFees=args.includes('--fees');
  const result=sampleArgs.length?await readNbaExchangeSeries(day,{sampleCount:Number(sampleArgs[0].slice(10)),includeTerms,includeFees}):
   await readNbaExchangeSlate(day,{includeBooks:args.includes('--books'),includeTerms,includeFees});
  console.log(JSON.stringify(result,null,2));
  if(result.rateLimited||(result.samples??[result]).some(row=>Object.values(row.sourceStatus).includes('UNAVAILABLE')))process.exitCode=1;
 }catch(error){
  console.error(error.message);
  process.exitCode=1;
 }
}
