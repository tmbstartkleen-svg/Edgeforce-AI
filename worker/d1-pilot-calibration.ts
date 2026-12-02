/** Isolated, authenticated, read-only aggregate calibration evidence. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:string[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const SPORTS=['nfl','mlb','cricket'] as const;
const SHA=/^[a-f0-9]{64}$/;
const FLAGS={productionPrimary:false,modelAuthorized:false,forecastAuthorized:false,pointInTimeCertified:false};
const reply=(body:object,status=200)=>Response.json({...body,...FLAGS},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const score=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;
const digest=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),x=>x.toString(16).padStart(2,'0')).join('');
async function query(db:DB,sql:string,params:string[]=[]){
 const r=await db.prepare(sql).bind(...params).all();
 if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');
 return r.results;
}
const cricketTargets:Record<string,[string,string,string|null,number]>={
 runs_full:['batting','batter_runs',null,19.5],fours_full:['batting','boundary_fours',null,1.5],sixes_full:['batting','boundary_sixes',null,.5],wickets_full:['bowling','bowler_wickets',null,.5],
 runs_powerplay:['batting','batter_runs','overs_1_6',9.5],runs_middle:['batting','batter_runs','overs_7_15',9.5],runs_death:['batting','batter_runs','overs_16_20',9.5],
 wickets_powerplay:['bowling','bowler_wickets','overs_1_6',.5],wickets_middle:['bowling','bowler_wickets','overs_7_15',.5],wickets_death:['bowling','bowler_wickets','overs_16_20',.5]};
const modelNames=['personal','smoothed','population','population_shrunk','neutral'];
const exact=(v:unknown,k:string[]):v is Row=>object(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
function cricketGroup(m:unknown,maxGames:number,maxRows:number){
 if(!object(m)||!count(m.evaluations)||!count(m.games)||!count(m.players)||!count(m.recorded)||!count(m.role_eligible)||!count(m.observed))throw Error('CRICKET_COUNTS');
 const n=Number(m.evaluations),g=Number(m.games),recorded=Number(m.recorded),eligible=Number(m.role_eligible),observed=Number(m.observed);
 if(n>observed||observed>eligible||eligible>recorded||recorded>maxRows||g>Math.min(n,maxGames)||Number(m.players)>n||m.status!==(n>=100&&g>=20?'RETROSPECTIVE_REVIEW_ONLY':'INSUFFICIENT_RESEARCH_SAMPLE')||(observed===0?m.coverage!==null:!(score(m.coverage)&&Math.abs(Number(m.coverage)-n/observed)<1e-12))||!exact(m.models,modelNames))throw Error('CRICKET_COHORT');
 for(const model of Object.values(m.models)){
  if(!object(model)||!['brier','ece','mean_probability','observed_rate','log_loss'].every(k=>n===0?model[k]===null:k==='log_loss'?typeof model[k]==='number'&&Number.isFinite(model[k])&&Number(model[k])>=0:score(model[k])))throw Error('CRICKET_MODEL');
 }
 return {n,g,recorded,eligible,observed};
}
function verifyCricket(r:Row){
 if(r.evaluation_version!=='cricket-walk-forward-v1'||r.role_conditioned!==true||!exact(r.sources,['IPL','MLC'])||!exact(r.metrics,Object.keys(cricketTargets)))throw Error('CRICKET_SCHEMA');
 const sources:Record<string,{games:number;rows:number}>={};
 for(const key of ['IPL','MLC']){
  const s=r.sources[key];
  if(!object(s)||!count(s.games)||!count(s.rows)||Number(s.games)<=0||Number(s.games)>2500||Number(s.rows)>40*Number(s.games)||Number(s.rows)<Number(s.games)||typeof s.sha256!=='string'||!SHA.test(s.sha256))throw Error('CRICKET_SOURCE');
  sources[key]={games:Number(s.games),rows:Number(s.rows)};
 }
 if(sources.IPL.games+sources.MLC.games!==r.source_games||sources.IPL.rows+sources.MLC.rows!==r.source_player_rows)throw Error('CRICKET_SOURCE_TOTAL');
 for(const [key,m] of Object.entries(r.metrics)){
  if(!object(m)||!exact(m.by_league,['IPL','MLC']))throw Error('CRICKET_LEAGUES');
  const [role,metric,phase,line]=cricketTargets[key];
  if(m.role!==role||m.metric!==metric||m.phase!==phase||m.threshold!==line)throw Error('CRICKET_PROTOCOL');
  const overall=cricketGroup(m,Number(r.source_games),Number(r.source_player_rows)),ipl=cricketGroup(m.by_league.IPL,sources.IPL.games,sources.IPL.rows),mlc=cricketGroup(m.by_league.MLC,sources.MLC.games,sources.MLC.rows);
  for(const k of ['n','g','recorded','eligible','observed'] as const)if(overall[k]!==ipl[k]+mlc[k])throw Error('CRICKET_ACCOUNTING');
 }
}
async function verifiedReceipt(row:Row,sport:string){
 if(typeof row.payload!=='string'||new TextEncoder().encode(row.payload).length>120000||typeof row.receipt_sha!=='string'||!SHA.test(row.receipt_sha)||await digest(row.payload)!==row.receipt_sha)throw Error('RECEIPT_CHECKSUM');
 const r:unknown=JSON.parse(row.payload);
 if(!object(r)||r.version!=='calibration-receipt-v1'||r.sport!==sport||r.finished_at!==row.finished_at||r.run_id!==row.run_id||r.commit_sha!==row.commit_sha||r.forecast_authorized!==false||r.model_authorized!==false||r.point_in_time_certified!==false||!count(r.source_games)||!count(r.source_player_rows)||!object(r.metrics)||typeof r.finished_at!=='string'||!Number.isFinite(Date.parse(r.finished_at)))throw Error('RECEIPT_SCHEMA');
 const keys=Object.keys(r.metrics);
 if(r.result==='RETROSPECTIVE_EVALUATED'){
  if(keys.length!==(sport==='nfl'?7:10))throw Error('METRIC_COUNT');
 }else if(r.result!=='NO_ELIGIBLE_HISTORICAL_GAMES'||sport!=='mlb'||keys.length!==0)throw Error('RECEIPT_RESULT');
 for(const m of Object.values(r.metrics)){
  if(!object(m)||!count(m.evaluations)||!count(m.games)||!object(m.models)||Object.keys(m.models).length!==(sport==='nfl'?3:5))throw Error('METRIC_SCHEMA');
  for(const model of Object.values(m.models)){
   if(!object(model)||!(m.evaluations===0?model.brier===null:score(model.brier)))throw Error('MODEL_SCHEMA');
  }
 }
 if(sport==='cricket')verifyCricket(r);
 return {receiptSha:row.receipt_sha,...r};
}
export async function d1PilotCalibration(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 try{
  const db=env.INTELLIGENCE_DB;
  const tables=await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='historical_calibration_receipts'");
  const reports:Record<string,unknown>={};
  for(const sport of SPORTS){
   if(!tables.length){reports[sport]={status:'NO_PUBLISHED_EVIDENCE',receipt:null};continue}
   const rows=await query(db,'SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM historical_calibration_receipts WHERE sport=? ORDER BY finished_at DESC,receipt_sha DESC LIMIT 1',[sport]);
   if(!rows.length){reports[sport]={status:'NO_PUBLISHED_EVIDENCE',receipt:null};continue}
   try{const receipt=await verifiedReceipt(rows[0],sport);reports[sport]={status:'VERIFIED_AGGREGATE_RECEIPT',receipt}}
   catch{reports[sport]={status:'INVALID_LATEST_RECEIPT',receipt:null}}
  }
  return reply({ok:true,reports,warning:'Retrospective corrected source data only. NFL, MLB and cricket benchmarks and cohorts differ; cricket is conditioned on observed roles and phases; do not compare scores across sports or infer profitability. Receipt timestamps are not live-data freshness.'});
 }catch{return reply({ok:false,reason:'CALIBRATION_EVIDENCE_UNAVAILABLE'},503)}
}
