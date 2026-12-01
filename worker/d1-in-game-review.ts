import {createHash} from 'node:crypto';
import {normalizeD1OpportunityQuotes} from './d1-sportsbook-opportunity-review';
import {reviewScoreboardState,reviewArchivedPriceMovement} from '../src/lib/intelligence-core/in-game-evidence.mjs';
import {reviewFixtureLinkedMovement} from '../src/lib/intelligence-core/fixture-linked-movement.mjs';
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...args:unknown[]):{all<T>():Promise<{results:T[]}>}}};
type Env={CRON_SECRET?:unknown;INTELLIGENCE_DB?:unknown;SPORTS_NETWORK_DB?:unknown;FIXTURE_MAPPING_REVIEW_JSON?:unknown};
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
/** Independent bounded archive reads; reviewed server configuration is the only
 * permitted cross-provider mapping authority. No polling or writes. */
export async function d1InGameReview(request:Request,env:Env){
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<24)return json({ok:false,error:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return json({ok:false,error:'UNAUTHORIZED'},401);
 const now=Date.now(),end=new Date(now).toISOString(),start=new Date(now-1200000).toISOString();
 async function scores(){
  const db=env.SPORTS_NETWORK_DB as DB|undefined;
  if(!db?.prepare)return {status:'SCORE_NETWORK_UNAVAILABLE',report:null,rawRows:null};
  try{
   const result=await db.prepare(`SELECT o.source_id,o.upstream_id,o.event_id,o.observation_kind,
    o.observed_at,o.payload_hash,o.payload,s.enabled AS source_enabled,s.source_type
    FROM intelligence_observations o JOIN intelligence_sources s
    ON s.source_id=o.source_id AND s.upstream_id=o.upstream_id
    WHERE s.enabled=1 AND s.source_type='scoreboard' AND o.observation_kind='score'
    AND o.observed_at>=? AND o.observed_at<=?
    ORDER BY o.observed_at DESC,o.source_id,o.event_id,o.payload_hash LIMIT 301`).bind(start,end).all<Row>();
   const report=reviewScoreboardState(result.results,{now,maxRows:300});
   return {status:report.status,report,rawRows:result.results.length<=300?result.results:null};
  }catch{return {status:'SCORE_NETWORK_READ_FAILED',report:null,rawRows:null};}
 }
 async function markets(){
  const db=env.INTELLIGENCE_DB as DB|undefined;
  if(!db?.prepare)return {status:'ODDS_ARCHIVE_UNAVAILABLE',report:null,rejected:null};
  try{
   const result=await db.prepare(`SELECT m.* FROM sports_market_snapshots m
    JOIN intelligence_sources s ON s.source_id=m.source_id AND s.upstream_id=m.upstream_id
    WHERE s.enabled=1 AND s.source_type='ODDS' AND m.source_observed_at>=? AND m.source_observed_at<=?
    ORDER BY m.source_observed_at DESC,m.source_id,m.source_event_id,m.market_key,m.selection_key,m.payload_sha256 LIMIT 501`).bind(start,end).all<Row>();
   const raw=result.results;
   if(raw.length>500)return {status:'TRUNCATED_WINDOW',report:null,rejected:null};
   type Archive=Parameters<typeof normalizeD1OpportunityQuotes>[0][number];
   const valid=raw.filter(r=>{
    if(typeof r.raw_json!=='string'||createHash('sha256').update(r.raw_json).digest('hex')!==r.payload_sha256)return false;
    try{
     const q=JSON.parse(r.raw_json);
     return [['sport','sport'],['league','league'],['home_team','home'],['away_team','away'],['start_time','startTime']].every(([a,b])=>typeof r[a]==='string'&&String(r[a]).trim()&&r[a]===q[b]);
    }catch{return false;}
   }) as Array<Archive&{league:string;home_team:string;away_team:string;start_time:string}>;
   // Attach metadata only to the exact normalized row that passed raw identity checks.
   const quotes=valid.flatMap(r=>normalizeD1OpportunityQuotes([r],[{source_id:r.source_id,upstream_id:r.upstream_id}],now).quotes.map(q=>({...q,
    fixtureEvidence:{league:r.league,home:r.home_team,away:r.away_team,startAt:r.start_time}})));
   const report=reviewArchivedPriceMovement(quotes,{now,maxRows:500});
   return {status:report.status,report,rejected:raw.length-quotes.length};
  }catch{return {status:'ODDS_ARCHIVE_READ_FAILED',report:null,rejected:null};}
 }
 const [scoreRead,marketLane]=await Promise.all([scores(),markets()]);
 const {rawRows,...scoreLane}=scoreRead;
 const fixtureAlignment=reviewFixtureLinkedMovement({manifest:env.FIXTURE_MAPPING_REVIEW_JSON,scoreRows:rawRows,movement:marketLane.report,now});
 return json({ok:true,mode:'IN_GAME_EVIDENCE_REVIEW',generatedAt:end,windowMs:1200000,
  scoreLane,marketLane,fixtureAlignment,fixtureMappingStatus:fixtureAlignment.status,joinedMarkets:fixtureAlignment.joinedMarkets,
  liveCoverageCertified:false,executable:false,externalRequests:0,ordersPlaced:0});
}
