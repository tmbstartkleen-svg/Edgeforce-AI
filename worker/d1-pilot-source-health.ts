/** Authenticated aggregate operations receipt, not a live feed. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:string[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const workflows=['nfl_full','nfl_clock','mlb_full','mlb_innings','soccer','cricket','prospective_nfl','capacity'];
const lanes=workflows.slice(0,6);
const states=['COLLECTION_SUCCEEDED','COLLECTION_FAILED','COLLECTION_PENDING','COLLECTION_NOT_COMPLETED','NO_COLLECTION_ATTEMPT','WORKFLOW_EVIDENCE_UNAVAILABLE','MANUAL_MODE_UNVERIFIED'];
const laneStates=['VERIFIED_PARENT_METADATA','NO_VERIFIED_METADATA','MISSING_TABLES','BOUNDED_INCOMPLETE'];
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=max;
const stamp=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const day=(v:unknown):v is string=>stamp(v)&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v).toISOString().slice(0,10)===v;
const keys=(v:unknown,k:string[]):v is Row=>object(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const reply=(b:object,status=200)=>Response.json({...b,productionPrimary:false,forecastAuthorized:false,liveFeedCertified:false},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function query(db:DB,sql:string){const r=await db.prepare(sql).bind().all();if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');return r.results}
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
function attempt(v:unknown){
 if(v===null)return null;
 if(!object(v)||!count(v.run_id,Number.MAX_SAFE_INTEGER)||v.run_id===0||!stamp(v.created_at)||!['schedule','push','workflow_dispatch'].includes(String(v.event)))throw Error('ATTEMPT');
 const fields=['run_status','run_conclusion','job_status','job_conclusion'];
 for(const k of fields)if(v[k]!==null&&(typeof v[k]!=='string'||!/^[a-z_]{1,30}$/.test(v[k] as string)))throw Error('ATTEMPT_STATE');
 if(v.job_completed_at!==null&&!stamp(v.job_completed_at))throw Error('ATTEMPT_TIME');
 return {runId:v.run_id,event:v.event,createdAt:v.created_at,runStatus:v.run_status,runConclusion:v.run_conclusion,jobStatus:v.job_status,jobConclusion:v.job_conclusion,jobCompletedAt:v.job_completed_at,evidenceKind:v.evidence_kind==='NFL_RELEASE_TIMELINE_CATCHUP'?'NFL_RELEASE_TIMELINE_CATCHUP':'WORKFLOW_JOB'};
}
async function validate(row:Row){
 if(typeof row.payload!=='string'||new TextEncoder().encode(row.payload).length>64000||typeof row.receipt_sha!=='string'||!/^[a-f0-9]{64}$/.test(row.receipt_sha)||await digest(row.payload)!==row.receipt_sha)throw Error('CHECKSUM');
 const r:unknown=JSON.parse(row.payload);
 if(!object(r)||r.version!=='source-health-v1'||r.scope!=='HISTORICAL_PILOT_ONLY'||r.forecast_authorized!==false||r.live_feed_certified!==false||r.finished_at!==row.finished_at||r.run_id!==row.run_id||r.commit_sha!==row.commit_sha||!stamp(r.finished_at)||!stamp(r.observed_at)||Date.parse(r.finished_at)<Date.parse(r.observed_at)||Date.parse(r.finished_at)>Date.now()+300000||!['OBSERVED','OBSERVED_WITH_GAPS'].includes(String(r.result))||!keys(r.workflows,workflows)||!keys(r.lanes,lanes))throw Error('RECEIPT_SCHEMA');
 const ops:Record<string,unknown>={},coverage:Record<string,unknown>={};
 for(const key of workflows){
  const w=r.workflows[key];
  if(!object(w)||!states.includes(String(w.status))||!(w.success_stale===null||typeof w.success_stale==='boolean'))throw Error('WORKFLOW_SCHEMA');
  const latest=attempt(w.latest),success=attempt(w.last_success);
  if(success&&(success.jobStatus!=='completed'||success.jobConclusion!=='success'||!stamp(success.jobCompletedAt)))throw Error('SUCCESS_SCHEMA');
  if(success===null?(w.last_success_age_hours!==null||w.success_stale!==null):!(typeof w.last_success_age_hours==='number'&&Number.isFinite(w.last_success_age_hours)&&w.last_success_age_hours>=0&&w.success_stale===(w.last_success_age_hours>36)))throw Error('AGE_SCHEMA');
  if(w.status==='COLLECTION_SUCCEEDED'&&latest?.jobConclusion!=='success')throw Error('LATEST_SCHEMA');
  ops[key]={status:w.status,latest,lastSuccess:success,lastSuccessAgeHours:w.last_success_age_hours,successStale:w.success_stale};
 }
 for(const key of lanes){
  const l=r.lanes[key];
  if(!object(l)||!laneStates.includes(String(l.status)))throw Error('LANE_SCHEMA');
  if(l.status==='VERIFIED_PARENT_METADATA'){
   if(!count(l.games,5000)||l.games===0||!count(l.declared_rows,1000000)||!day(l.newest_game)||!day(l.oldest_game)||l.oldest_game>l.newest_game||!stamp(l.latest_collected)||!count(l.game_age_days,100000)||l.game_age_days!==Math.floor((Date.parse(r.observed_at.slice(0,10))-Date.parse(l.newest_game))/86400000))throw Error('COVERAGE_SCHEMA');
  }else if(l.status==='NO_VERIFIED_METADATA'?(l.games!==0||l.declared_rows!==0||l.newest_game!==null||l.latest_collected!==null||l.game_age_days!==null):[l.games,l.declared_rows,l.newest_game,l.latest_collected,l.game_age_days].some(x=>x!==null))throw Error('MISSING_SCHEMA');
  coverage[key]={status:l.status,games:l.games,declaredRows:l.declared_rows,newestGame:l.newest_game,latestCollected:l.latest_collected,gameAgeDays:l.game_age_days};
 }
 return {receiptSha:row.receipt_sha,finishedAt:r.finished_at,observedAt:r.observed_at,result:r.result,runId:r.run_id,workflows:ops,lanes:coverage};
}
export async function d1PilotSourceHealth(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 const warning='Daily historical pilot snapshot only. Collection job success does not certify a current feed or complete backfill. Counts are declared verified-parent metadata, not a new child-row integrity audit. College credentials, NBA source rights and market feeds are not rechecked here.';
 try{
  const db=env.INTELLIGENCE_DB;
  const t=await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='source_health_receipts'");
  if(!t.length)return reply({ok:true,status:'NO_PUBLISHED_EVIDENCE',receipt:null,warning});
  const rows=await query(db,'SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM source_health_receipts ORDER BY finished_at DESC,receipt_sha DESC LIMIT 1');
  if(!rows.length)return reply({ok:true,status:'NO_PUBLISHED_EVIDENCE',receipt:null,warning});
  try{
   const receipt=await validate(rows[0]);
   const age=Math.max(0,(Date.now()-Date.parse(receipt.finishedAt))/3600000);
   return reply({ok:true,status:'VERIFIED_SOURCE_HEALTH_RECEIPT',receipt,receiptAgeHours:age,receiptStale:age>36,warning});
  }catch(e){
   const allowed=['CHECKSUM','RECEIPT_SCHEMA','ATTEMPT','ATTEMPT_STATE','ATTEMPT_TIME','WORKFLOW_SCHEMA','SUCCESS_SCHEMA','AGE_SCHEMA','LATEST_SCHEMA','LANE_SCHEMA','COVERAGE_SCHEMA','MISSING_SCHEMA'];
   const reason=e instanceof Error&&allowed.includes(e.message)?e.message:'INVALID_RECEIPT_FORMAT';
   return reply({ok:true,status:'INVALID_LATEST_RECEIPT',validationReason:reason,receipt:null,warning});
  }
 }catch{return reply({ok:false,reason:'SOURCE_HEALTH_UNAVAILABLE'},503)}
}
