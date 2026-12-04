import {db} from '../db';
import {normalizeOddsPayload} from './normalizeOdds';
import {probeTheOddsApiNba} from './theOddsApi';

const nbaClock=new Intl.DateTimeFormat('en-US',{
 timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'
});
const BOOKS=['DraftKings','FanDuel'];
const MAX_AGE_MIN=20;

function easternDate(at:Date){
 const {year,month,day}=Object.fromEntries(nbaClock.formatToParts(at).map(({type,value})=>[type,value]));
 return `${year}-${month}-${day}`;
}

function currentQuotes(events:unknown[],receivedAt:string,now=Date.now(),maxAgeMin=MAX_AGE_MIN){
 const received=Date.parse(receivedAt);
 if(events.length>100||!Number.isFinite(received)||received>now||now-received>=maxAgeMin*60000)return [];
 const {markets}=normalizeOddsPayload(events,receivedAt,maxAgeMin);
 const games=new Map<string,typeof markets>();
 for(const quote of markets){
  if(!quote.sourceEventId||!BOOKS.includes(quote.sourceBook||'')||quote.market!=='h2h'||
   Date.parse(quote.startTime)<=now||!Number.isSafeInteger(quote.odds)||quote.home===quote.away||
   !quote.sourceTimestamp||Date.parse(quote.sourceTimestamp)>received||now-Date.parse(quote.sourceTimestamp)>=maxAgeMin*60000||
   (quote.selection!==quote.home&&quote.selection!==quote.away))continue;
  const rows=games.get(quote.sourceEventId)||[];
  rows.push(quote);
  games.set(quote.sourceEventId,rows);
 }
 return [...games.values()].filter(rows=>BOOKS.every(book=>{
  const sides=rows.filter(quote=>quote.sourceBook===book);
  return sides.length===2&&sides[0].selection!==sides[1].selection;
 })).flat().map(quote=>({...quote,bookmaker:quote.sourceBook}));
}

// The single row is both the daily credit claim and current snapshot. A failed
// or interrupted request keeps its claim because the provider may have billed it.
export async function collectNbaDailyOdds(apiKey:string,clock=()=>new Date()){
 const sql=db();
 if(!sql||!apiKey)return {status:'UNCONFIGURED' as const};
 const sessionDay=easternDate(clock());
 const claimed=await sql.begin(async tx=>{
  await tx`set local client_min_messages to warning`;
  await tx`select pg_advisory_xact_lock(hashtextextended('edgeforce-nba-daily-odds-v1',0))`;
  await tx`create table if not exists public.edgeforce_nba_daily_odds_v1(
   slot boolean primary key check(slot),
   eastern_day date not null,
   received_at timestamptz,
   events jsonb
  )`;
  return tx`insert into public.edgeforce_nba_daily_odds_v1(slot,eastern_day) values(true,${sessionDay})
   on conflict(slot) do update set eastern_day=excluded.eastern_day,received_at=null,events=null
   where edgeforce_nba_daily_odds_v1.eastern_day<excluded.eastern_day returning slot`;
 });
 if(claimed.length!==1)return {status:'ALREADY_CLAIMED' as const};

 const result=await probeTheOddsApiNba(apiKey,{canSpend:()=>easternDate(clock())===sessionDay});
 const observedAt=result.diagnostics.requests.find(request=>request.endpoint==='SPORT_ODDS')?.observedAt;
 const quotes=result.ok&&observedAt?currentQuotes(result.data,observedAt):[];
 const receipt={
  paidRequestAttempted:result.attempts.length>0,
  creditsUsed:result.attempts[0]?.cost??null,
  remainingCredits:result.quota.remaining??null,
 };
 if(!result.ok)return {
  status:'PROVIDER_BLOCKED' as const,
  failureKind:result.diagnostics.failureKind??null,
  ...receipt,
 };
 if(!observedAt||!quotes.length)return {status:'NO_CURRENT_PAIRS' as const,...receipt};
 const stored=await sql`update public.edgeforce_nba_daily_odds_v1
  set received_at=${observedAt},events=${sql.json(result.data as Parameters<typeof sql.json>[0])}
  where slot and eastern_day=${sessionDay} and events is null returning slot`;
 return stored.length===1?{status:'PUBLISHED' as const,observedAt,eventCount:quotes.length/4,quotes:quotes.length,...receipt}
  :{status:'SUPERSEDED' as const,...receipt};
}

export async function readNbaDailyOdds(maxAgeMin:number,now=Date.now()){
 const sql=db();
 if(!sql)return null;
 const limit=Math.min(MAX_AGE_MIN,maxAgeMin);
 const readAt=new Date(now).toISOString();
 const rows=await sql`select extract(epoch from received_at)*1000 as observed_ms,events
  from public.edgeforce_nba_daily_odds_v1 where slot and
  received_at>${readAt}::timestamptz-${limit}*interval '1 minute' and received_at<=${readAt}::timestamptz`;
 const row=rows[0];
 if(!row||!Array.isArray(row.events)||!Number.isFinite(Number(row.observed_ms)))return null;
 const observedAt=new Date(Number(row.observed_ms)).toISOString();
 const data=currentQuotes(row.events,observedAt,now,limit);
 if(!data.length)return null;
 const expiresAt=Math.min(Number(row.observed_ms)+limit*60000,
  ...data.map(quote=>Math.min(Date.parse(quote.startTime),Date.parse(quote.sourceTimestamp!)+limit*60000)));
 return {observedAt,data,expiresAt};
}

export async function nbaDailyOddsReadiness(at=new Date()){
 const sql=db();
 if(!sql)return {status:'UNCONFIGURED' as const};
 const [table]=await sql`select to_regclass('public.edgeforce_nba_daily_odds_v1') is not null as present`;
 if(!table?.present)return {status:'UNCLAIMED' as const};
 const snapshot=await readNbaDailyOdds(MAX_AGE_MIN,at.getTime());
 if(snapshot)return {
  status:'FRESH' as const,observedAt:snapshot.observedAt,
  expiresAt:new Date(snapshot.expiresAt).toISOString(),quotes:snapshot.data.length,
 };
 const [claim]=await sql`select eastern_day>=${easternDate(at)}::date as claimed
  from public.edgeforce_nba_daily_odds_v1 where slot`;
 return {status:claim?.claimed?'DAILY_CLAIMED_NO_FRESH_SNAPSHOT' as const:'UNCLAIMED' as const};
}
