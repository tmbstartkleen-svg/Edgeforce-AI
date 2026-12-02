import {probePersistedWagerReviewSchema} from '../src/lib/persistedWagerReview';

type ProbeStatus='SCHEMA_READABLE'|'BINDING_UNAVAILABLE'|'SCHEMA_OR_READ_FAILED'|'BINDING_ALIAS_BLOCKED';
type Db={prepare(sql:string):{all():Promise<{results?:unknown[];success?:boolean}>}};
type Env={CRON_SECRET?:unknown;INTELLIGENCE_DB?:unknown;SPORTS_NETWORK_DB?:unknown;PAPER_SCALP_DB?:unknown;DEPLOYMENT_COMMIT?:unknown;
 FIXTURE_MAPPING_REVIEW_JSON?:unknown;PAPER_SCALP_REVIEW_ENABLED?:unknown;PAPER_SCALP_HALT_ENABLED?:unknown;
 D1_SPORTS_MARKET_ARCHIVE_ENABLED?:unknown;PREDICTION_CATALOG_ENABLED?:unknown;PREDICTION_ORDERBOOK_ENABLED?:unknown;PREDICTION_WATCH_WRITE_ENABLED?:unknown};
const headers={'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff'};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers});
const flags=(env:Env)=>({
 sportsArchiveWrites:env.D1_SPORTS_MARKET_ARCHIVE_ENABLED==='true',
 predictionCatalog:env.PREDICTION_CATALOG_ENABLED==='true',
 predictionOrderbook:env.PREDICTION_ORDERBOOK_ENABLED==='true',
 predictionWatchWrites:env.PREDICTION_WATCH_WRITE_ENABLED==='true',
 paperReview:env.PAPER_SCALP_REVIEW_ENABLED==='true',
 paperHalt:env.PAPER_SCALP_HALT_ENABLED==='true',
 fixtureMappingConfigured:typeof env.FIXTURE_MAPPING_REVIEW_JSON==='string'&&env.FIXTURE_MAPPING_REVIEW_JSON.trim().length>0
});
/** Fixed zero-row probes inspect the columns the workspaces actually reference.
 * No table contents, count scans, writes, credentials or provider requests. */
async function probe(binding:unknown,statements:readonly string[]):Promise<ProbeStatus>{
 const db=binding as Db|undefined;
 if(!db||typeof db.prepare!=='function')return 'BINDING_UNAVAILABLE';
 try{
  for(const statement of statements){
   const result=await db.prepare(statement).all();
   if(result.success!==true||!Array.isArray(result.results)||result.results.length!==0)return 'SCHEMA_OR_READ_FAILED';
  }
  return 'SCHEMA_READABLE';
 }catch{return 'SCHEMA_OR_READ_FAILED';}
}
export async function workspaceReleaseReview(request:Request,env:Env):Promise<Response>{
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<24)return json({ok:false,error:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return json({ok:false,error:'UNAUTHORIZED'},401);
 const f=flags(env);
 const samePaperBinding=!!env.PAPER_SCALP_DB&&(env.PAPER_SCALP_DB===env.INTELLIGENCE_DB||env.PAPER_SCALP_DB===env.SPORTS_NETWORK_DB);
 const [sports,models,scores,prediction,paper,portfolio]=await Promise.all([
  probe(env.INTELLIGENCE_DB,[
   'SELECT source_id,upstream_id,source_type,enabled FROM intelligence_sources LIMIT 0',
   'SELECT snapshot_id,source_id,upstream_id,source_event_id,sport,league,home_team,away_team,start_time,market_key,selection_key,bookmaker,american_odds,source_observed_at,ingested_at,raw_json,payload_sha256 FROM sports_market_snapshots LIMIT 0'
  ]),
  probe(env.INTELLIGENCE_DB,[
   'SELECT id,event_id,market_key,selection_key,model_version,run_count,model_probability,confidence,feature_snapshot,created_at FROM model_runs LIMIT 0',
   'SELECT id,model_version,sport,market_key,sample_size,brier_score,log_loss,calibration_error,period_end,created_at FROM calibration_metrics LIMIT 0'
  ]),
  probe(env.SPORTS_NETWORK_DB,[
   'SELECT source_id,upstream_id,source_type,enabled FROM intelligence_sources LIMIT 0',
   'SELECT source_id,upstream_id,event_id,observation_kind,observed_at,payload_hash,payload FROM intelligence_observations LIMIT 0'
  ]),
  probe(env.INTELLIGENCE_DB,[
   'SELECT watch_id,created_at FROM prediction_arbitrage_watches LIMIT 0',
   'SELECT observation_id,watch_id,observed_at,minimum_combined_cents,status FROM prediction_arbitrage_observations LIMIT 0',
   'SELECT alert_id,watch_id,status,reason,first_seen_at,delivery_state,confirmed_executable FROM prediction_arbitrage_alerts LIMIT 0'
  ]),
  samePaperBinding?Promise.resolve<ProbeStatus>('BINDING_ALIAS_BLOCKED'):probe(env.PAPER_SCALP_DB,[
   'SELECT market_id,revision,snapshot_json,updated_at FROM paper_scalp_ledgers LIMIT 0'
  ]),
  probePersistedWagerReviewSchema()
 ]);
 const checks=[
  {id:'sportsbook_archive',binding:'INTELLIGENCE_DB',status:sports},
  {id:'model_evidence',binding:'INTELLIGENCE_DB',status:models},
  {id:'scoreboard_archive',binding:'SPORTS_NETWORK_DB',status:scores},
  {id:'prediction_watch_ledger',binding:'INTELLIGENCE_DB',status:prediction},
  {id:'isolated_paper_ledger',binding:'PAPER_SCALP_DB',status:paper},
  {id:'persistent_wager_ledger',binding:'POSTGRES',status:portfolio}
 ];
 const schemaBlockers=checks.filter(c=>c.status!=='SCHEMA_READABLE').map(c=>c.id.toUpperCase()+'_'+c.status);
 const featureBlockers=[
  ...(!f.fixtureMappingConfigured?['REVIEWED_FIXTURE_MAPPING_NOT_CONFIGURED']:[]),
  ...(!f.predictionCatalog?['PREDICTION_CATALOG_DISABLED']:[]),
  ...(!f.predictionOrderbook?['PREDICTION_ORDERBOOK_DISABLED']:[]),
  ...(!f.predictionWatchWrites?['PREDICTION_WATCH_WRITES_DISABLED']:[]),
  ...(!f.paperReview?['PAPER_REVIEW_DISABLED']:[]),
  ...(!f.paperHalt?['PAPER_HALT_DISABLED']:[])
 ];
 const evidenceBlockers=[
  'LICENSED_LIVE_ODDS_AND_INDEPENDENT_OWNERSHIP_UNCERTIFIED',
  'CROSS_PROVIDER_FIXTURE_AND_RECEIPT_TIME_EVIDENCE_UNCERTIFIED',
  'SPORTSBOOK_NATIVE_ROUTING_AND_LIVE_PRICES_UNCERTIFIED',
  'PAPER_DATABASE_ISOLATION_RESTART_AND_PORTFOLIO_RISK_UNCERTIFIED',
  'LIVE_PREDICTION_MARKET_FEES_FILL_AND_SETTLEMENT_UNCERTIFIED',
  'CALIBRATED_OUT_OF_SAMPLE_VALUE_UNCERTIFIED',
  'DEPLOYED_VISUAL_AND_EXACT_COMMIT_ACCEPTANCE_REQUIRED'
 ];
 const deploymentCommit=typeof env.DEPLOYMENT_COMMIT==='string'&&/^[a-f0-9]{40}$/.test(env.DEPLOYMENT_COMMIT)?env.DEPLOYMENT_COMMIT:null;
 if(!deploymentCommit)evidenceBlockers.push('DEPLOYED_COMMIT_IDENTITY_UNAVAILABLE');
 return json({ok:true,mode:'WORKSPACE_RELEASE_REVIEW',status:'NOT_CERTIFIED',generatedAt:new Date().toISOString(),
  deploymentCommit,checks,flags:f,schemaBlockers,featureBlockers,evidenceBlockers,
  schemaProbePassed:checks.every(c=>c.status==='SCHEMA_READABLE'),paperBindingAliasDetected:samePaperBinding,
  paperPhysicalIsolationCertified:false,liveCoverageCertified:false,launchCertified:false,
  productionPromotionAuthorized:false,executable:false,oddsApiCreditsSpent:0,externalProviderRequests:0,ordersPlaced:0,writesPerformed:0,
  scope:'SCHEMA_AND_CONFIGURATION_ONLY'});
}
