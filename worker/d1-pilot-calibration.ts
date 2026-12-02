/** Isolated, authenticated, read-only aggregate calibration evidence. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:string[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const SPORTS=['nfl','mlb'] as const;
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
  return reply({ok:true,reports,warning:'Retrospective corrected source data only. NFL and MLB benchmarks and cohorts differ; do not compare scores across sports or infer profitability. Receipt timestamps are not live-data freshness.'});
 }catch{return reply({ok:false,reason:'CALIBRATION_EVIDENCE_UNAVAILABLE'},503)}
}
