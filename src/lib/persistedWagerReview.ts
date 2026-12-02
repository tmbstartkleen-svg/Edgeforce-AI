import {db} from './db';
import {reviewPersistedStraightWagers} from './intelligence-core/persisted-wager-review.mjs';

const headers={'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff'};
const reply=(value:unknown,status=200)=>Response.json(value,{status,headers});
const iso=(x:unknown)=>x instanceof Date&&Number.isFinite(x.getTime())?x.toISOString():x;
/** Uses the existing wager ledger, never the screenshot-history fallback.
 * No wager, settlement, account or odds provider writes are allowed.
 */
export async function persistedWagerReviewGateway(request:Request,secret:unknown){
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 if(typeof secret!=='string'||secret.length<24)return reply({ok:false,error:'PORTFOLIO_AUTH_UNCONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,error:'UNAUTHORIZED'},401);
 const days=new URL(request.url).searchParams.get('days')??'30';
 if(!['7','30','90'].includes(days))return reply({ok:false,error:'INVALID_PORTFOLIO_WINDOW'},400);
 const now=Date.now(),startMs=now-Number(days)*86400000;
 try{
  const sql=db();
  if(!sql)return reply({ok:false,error:'PERSISTED_WAGER_DATABASE_UNAVAILABLE'},503);
  const rows=await sql`
   select s.id,s.source,s.confidence,s.sport,s.sportsbook,s.leg_count as "legCount",
    s.placed_at as "placedAt",s.settled_at as "settledAt",s.stake::text as stake,s.returned::text as returned,
    s.result,s.settlement_source as "settlementSource",s.combined_odds as "combinedOdds",s.model_probability::text as "modelProbability",
    l."actualLegCount",l.selection,l."marketType",l."eventId",l."offeredOdds",l."legModelProbability"
   from bet_slips s
   left join lateral (
    select count(*)::int as "actualLegCount",min(selection) as selection,min(market_type) as "marketType",
     min(event_id) as "eventId",min(offered_odds) as "offeredOdds",min(model_probability)::text as "legModelProbability"
    from bet_legs where bet_slip_id=s.id
   ) l on true
   where s.leg_count=1 and s.placed_at>=${new Date(startMs).toISOString()} and s.placed_at<=${new Date(now).toISOString()}
   order by s.placed_at desc,s.id asc limit 501
  `;
  const report=reviewPersistedStraightWagers(rows.map(r=>({...r,placedAt:iso(r.placedAt),settledAt:iso(r.settledAt)})),{now,startMs,maxRows:500});
  return reply({ok:true,source:'EXISTING_PERSISTED_WAGER_LEDGER',report});
 }catch{return reply({ok:false,error:'PERSISTED_WAGER_READ_FAILED'},503);}
}

/** Zero-row schema probe for the release review. Must run inside the existing
 * authorized database scope; never reads wager records or applies migrations. */
export async function probePersistedWagerReviewSchema():Promise<'SCHEMA_READABLE'|'BINDING_UNAVAILABLE'|'SCHEMA_OR_READ_FAILED'>{
 try{
  const sql=db();
  if(!sql)return 'BINDING_UNAVAILABLE';
  await sql`
   select s.id,s.source,s.confidence,s.sport,s.sportsbook,s.leg_count,s.placed_at,s.settled_at,
    s.stake,s.returned,s.result,s.settlement_source,s.combined_odds,s.model_probability,
    l.bet_slip_id,l.selection,l.market_type,l.event_id,l.offered_odds,l.model_probability
   from bet_slips s left join bet_legs l on l.bet_slip_id=s.id limit 0
  `;
  return 'SCHEMA_READABLE';
 }catch{return 'SCHEMA_OR_READ_FAILED';}
}
