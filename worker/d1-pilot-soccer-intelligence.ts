/** Protected historical soccer coverage and calibration evidence. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:string[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const LEAGUES=['EPL','BUNDESLIGA','LALIGA','SERIE_A','LIGUE_1'];
const TARGETS=['full_time','half_time','second_half','halftime_conditional_full_time'];
const MODELS=['team_goals','league_goals','league_frequency','neutral'];
const SHA=/^[a-f0-9]{64}$/;
const FLAGS={productionPrimary:false,forecastAuthorized:false,modelAuthorized:false,pointInTimeCertified:false,liveFeed:false,independentScoreVerification:false};
const reply=(body:object,status=200)=>Response.json({...body,...FLAGS},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=6001;
const score=(v:unknown,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max;
const keys=(v:unknown,k:string[]):v is Row=>object(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const digest=async(v:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))),x=>x.toString(16).padStart(2,'0')).join('');
async function query(db:DB,sql:string,params:string[]=[]){
 const r=await db.prepare(sql).bind(...params).all();
 if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');
 return r.results;
}
const coverageSql="WITH scoped AS (SELECT a.game_id,a.game_date,a.snapshot_hash,g.league,g.verification,g.match_json FROM openfootball_active_matches a LEFT JOIN openfootball_match_revisions g ON a.game_id=g.game_id AND a.snapshot_hash=g.snapshot_hash AND a.game_date=g.game_date WHERE a.game_date>=? AND a.game_date<? ORDER BY a.game_date,a.game_id LIMIT 6001), checked AS (SELECT *,CASE WHEN verification='VERIFIED' AND json_extract(match_json,'$.game_id')=game_id AND json_extract(match_json,'$.game_date')=game_date AND json_extract(match_json,'$.league')=league AND json_type(match_json,'$.full_time')='array' AND json_array_length(match_json,'$.full_time')=2 AND (json_type(match_json,'$.half_time')='null' OR (json_type(match_json,'$.half_time')='array' AND json_array_length(match_json,'$.half_time')=2)) THEN 1 ELSE 0 END AS accepted FROM scoped) SELECT league,count(*) AS matches,sum(CASE WHEN json_type(match_json,'$.half_time')='array' THEN 1 ELSE 0 END) AS halftime,sum(CASE WHEN accepted=0 THEN 1 ELSE 0 END) AS invalid,min(game_date) AS oldest,max(game_date) AS newest FROM checked GROUP BY league";
async function coverage(db:DB,tables:Set<unknown>){
 const before=new Date().toISOString().slice(0,10),cutoff=new Date(Date.parse(before)-729*86400000).toISOString().slice(0,10);
 const unavailable={status:'NO_WAREHOUSE_EVIDENCE',cutoff,before,leagues:null,storedMatches:null,storedHalftime:null};
 if(!tables.has('openfootball_active_matches')||!tables.has('openfootball_match_revisions'))return unavailable;
 try{
  const rows=await query(db,coverageSql,[cutoff,before]);
  const leagues:Record<string,{matches:number;halftime:number;oldest:string|null;newest:string|null}>={};
  for(const k of LEAGUES)leagues[k]={matches:0,halftime:0,oldest:null,newest:null};
  const seen=new Set<string>();let total=0,halves=0;
  for(const r of rows){
   if(typeof r.league!=='string'||!LEAGUES.includes(r.league)||seen.has(r.league)||!count(r.matches)||r.matches===0||!count(r.halftime)||r.halftime>r.matches||r.invalid!==0||!date(r.oldest)||!date(r.newest)||r.oldest<cutoff||r.newest>=before||r.oldest>r.newest)throw Error('INVALID_ACTIVE_COVERAGE');
   seen.add(r.league);total+=r.matches;halves+=r.halftime;
   leagues[r.league]={matches:r.matches,halftime:r.halftime,oldest:r.oldest,newest:r.newest};
  }
  if(total>6000)throw Error('COVERAGE_LIMIT');
  return {status:'VERIFIED_ACTIVE_METADATA',cutoff,before,leagues,storedMatches:total,storedHalftime:halves};
 }catch{return {...unavailable,status:'INVALID_OR_BOUNDED_WAREHOUSE_EVIDENCE'}}
}
function group(g:unknown,max:number,threshold:number){
 if(!object(g)||!count(g.evaluated)||!count(g.holdout)||!count(g.observed)||g.evaluated>g.observed||g.observed>g.holdout||g.holdout>max||!keys(g.models,MODELS)||g.status!==(g.evaluated>=threshold?'RETROSPECTIVE_REVIEW_ONLY':'INSUFFICIENT_RESEARCH_SAMPLE'))throw Error('GROUP_SCHEMA');
 if(g.observed===0?g.coverage!==null:!(typeof g.coverage==='number'&&score(g.coverage,1)&&Math.abs(g.coverage-g.evaluated/g.observed)<1e-12))throw Error('COVERAGE_SCHEMA');
 const models:Record<string,unknown>={};
 for(const name of MODELS){
  const m=g.models[name];
  if(!object(m)||!(g.evaluated===0?m.multiclass_brier===null&&m.log_loss===null&&m.classwise_ece===null:score(m.multiclass_brier,2)&&score(m.log_loss,Math.log(1e9)+1e-9)&&score(m.classwise_ece,1)))throw Error('MODEL_SCHEMA');
  models[name]={multiclassBrier:m.multiclass_brier,logLoss:m.log_loss,classwiseEce:m.classwise_ece};
 }
 return {evaluated:g.evaluated,holdout:g.holdout,observed:g.observed,coverage:g.coverage,status:g.status,models};
}
async function validate(row:Row){
 if(typeof row.payload!=='string'||new TextEncoder().encode(row.payload).length>64000||typeof row.receipt_sha!=='string'||!SHA.test(row.receipt_sha)||await digest(row.payload)!==row.receipt_sha)throw Error('CHECKSUM');
 const r:unknown=JSON.parse(row.payload);
 if(!object(r)||r.version!=='soccer-calibration-receipt-v1'||r.evaluation_version!=='soccer-walk-forward-v1'||r.result!=='RETROSPECTIVE_EVALUATED'||r.finished_at!==row.finished_at||r.run_id!==row.run_id||r.commit_sha!==row.commit_sha||typeof r.finished_at!=='string'||!Number.isFinite(Date.parse(r.finished_at))||Date.parse(r.finished_at)>Date.now()+300000||typeof r.run_id!=='string'||!/^\d{1,20}$/.test(r.run_id)||typeof r.commit_sha!=='string'||!/^[a-f0-9]{40}$/.test(r.commit_sha)||r.source!=='openfootball/football.json'||r.license!=='https://creativecommons.org/publicdomain/zero/1.0/'||r.forecast_authorized!==false||r.model_authorized!==false||r.live_feed!==false||r.point_in_time_certified!==false||r.independent_score_verification!==false||!date(r.cutoff)||!date(r.before)||!date(r.latest_source_game)||r.latest_source_game<r.cutoff||r.latest_source_game>=r.before||!count(r.source_games)||!count(r.source_half_time_games)||r.source_half_time_games>r.source_games||!keys(r.source_by_league,LEAGUES)||!keys(r.targets,TARGETS)||typeof r.evaluation_digest!=='string'||!SHA.test(r.evaluation_digest))throw Error('RECEIPT_SCHEMA');
 const sourceByLeague:Record<string,{matches:number;halftime:number}>={};
 for(const k of LEAGUES){
  const x=r.source_by_league[k];
  if(!object(x)||!count(x.matches)||!count(x.halftime)||x.halftime>x.matches)throw Error('SOURCE_COUNTS');
  sourceByLeague[k]={matches:x.matches,halftime:x.halftime};
 }
 if(Object.values(sourceByLeague).reduce((a,v)=>a+v.matches,0)!==r.source_games||Object.values(sourceByLeague).reduce((a,v)=>a+v.halftime,0)!==r.source_half_time_games)throw Error('SOURCE_ACCOUNTING');
 const targets:Record<string,unknown>={};
 for(const k of TARGETS){
  const t=r.targets[k],timing=k==='halftime_conditional_full_time'?'CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME':'PREGAME_HISTORICAL_REPLAY';
  if(!object(t)||t.timing!==timing||!keys(t.by_league,LEAGUES))throw Error('TARGET_SCHEMA');
  const overall=group(t.overall,r.source_games,200);
  const byLeague=Object.fromEntries(LEAGUES.map(l=>[l,group((t.by_league as Row)[l],sourceByLeague[l].matches,50)]));
  for(const key of ['evaluated','holdout','observed'] as const)if(Object.values(byLeague).reduce((a,v)=>a+v[key],0)!==overall[key])throw Error('COHORT_ACCOUNTING');
  targets[k]={timing,overall,byLeague};
 }
 return {receiptSha:row.receipt_sha,finishedAt:r.finished_at,runId:r.run_id,cutoff:r.cutoff,before:r.before,latestSourceGame:r.latest_source_game,
  sourceMatches:r.source_games,sourceHalftime:r.source_half_time_games,sourceByLeague,targets,evaluationDigest:r.evaluation_digest,source:r.source,license:r.license};
}
export async function d1PilotSoccerIntelligence(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 const warning='Stored active match metadata and historical replay are distinct cohorts. Historical team results only; no player statistics, live feed or independently certified scores. Compare three-class Brier (0–2) within the same target and cohort; halftime-conditioned results are not pregame estimates.';
 try{
  const db=env.INTELLIGENCE_DB;
  const tables=new Set((await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('openfootball_active_matches','openfootball_match_revisions','soccer_calibration_receipts')")).map(x=>x.name));
  const stored=await coverage(db,tables);
  const base={ok:true,stored,warning,source:'openfootball/football.json',license:'https://creativecommons.org/publicdomain/zero/1.0/'};
  if(!tables.has('soccer_calibration_receipts'))return reply({...base,status:'NO_PUBLISHED_EVIDENCE',receipt:null});
  const rows=await query(db,'SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM soccer_calibration_receipts ORDER BY finished_at DESC,receipt_sha DESC LIMIT 1');
  if(!rows.length)return reply({...base,status:'NO_PUBLISHED_EVIDENCE',receipt:null});
  try{
   const receipt=await validate(rows[0]);
   return reply({...base,status:'VERIFIED_SOCCER_AGGREGATE_RECEIPT',receipt,
    sourceAgeDays:Math.floor((Date.parse(stored.before)-Date.parse(receipt.latestSourceGame))/86400000)});
  }catch{return reply({...base,status:'INVALID_LATEST_RECEIPT',receipt:null})}
 }catch{return reply({ok:false,reason:'SOCCER_EVIDENCE_UNAVAILABLE'},503)}
}
