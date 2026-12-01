import {normalizeD1OpportunityQuotes} from './d1-sportsbook-opportunity-review';
import {reviewProviderArchive} from '../src/lib/intelligence-core/provider-archive-coverage.mjs';
type Archive=Parameters<typeof normalizeD1OpportunityQuotes>[0][number];
type Row=Archive&{ingested_at:string;sport:string;league:string;home_team:string;away_team:string;start_time:string};
type Registry={source_id:string;upstream_id:string;source_type:string;enabled:number};
type DB={prepare(sql:string):{bind(...args:unknown[]):{all<T>():Promise<{results:T[]}>}}};
type Env={CRON_SECRET?:unknown;INTELLIGENCE_DB?:unknown};
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
/** No provider calls or configuration changes. The receipt window catches late
 * arrival of stale source prices without certifying that a provider is live. */
export async function d1ProviderArchiveReview(request:Request,env:Env){
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<24)return json({ok:false,error:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return json({ok:false,error:'UNAUTHORIZED'},401);
 const db=env.INTELLIGENCE_DB as DB|undefined;
 if(!db?.prepare)return json({ok:false,error:'D1_UNAVAILABLE'},503);
 const now=Date.now();
 try{
  const [registry,archive]=await Promise.all([
   db.prepare(`SELECT source_id,upstream_id,source_type,enabled FROM intelligence_sources
    WHERE source_type='ODDS' ORDER BY source_id LIMIT 201`).bind().all<Registry>(),
   db.prepare(`SELECT source_id,upstream_id,source_event_id,sport,league,home_team,away_team,start_time,
    market_key,selection_key,bookmaker,american_odds,source_observed_at,ingested_at,raw_json,payload_sha256
    FROM sports_market_snapshots WHERE source_id IN (SELECT source_id FROM intelligence_sources WHERE source_type='ODDS')
    AND ingested_at>=? AND ingested_at<=?
    ORDER BY ingested_at DESC,snapshot_id DESC LIMIT 1001`)
    .bind(new Date(now-1200000).toISOString(),new Date(now+30000).toISOString()).all<Row>()
  ]);
  const report=reviewProviderArchive(registry.results,archive.results,{now,normalize:normalizeD1OpportunityQuotes});
  return json({ok:true,report});
 }catch{return json({ok:false,error:'PROVIDER_ARCHIVE_READ_FAILED'},503);}
}
