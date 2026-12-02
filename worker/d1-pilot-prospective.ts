/** Authenticated prospective aggregate evidence, isolated from production. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:string[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const FLAGS={productionPrimary:false,forecastAuthorized:false,modelAuthorized:false,actualStartIndependentlyCertified:false,independentResultCertification:false};
const VERSION='prospective-nfl-receipt-v1';
const SHA=/^[a-f0-9]{64}$/;
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const counts=['history_games','eligible_candidates','locked_total','new_locked','lock_window_closed','outcome_revisions_total','new_outcomes','corrected_outcomes'];
const reasons=['SOURCE_FIXTURE_MISSING_OR_OUT_OF_SCOPE','SCHEDULE_IDENTITY_CHANGED','AWAITING_RESULT','SETTLEMENT_BATCH_LIMIT'];
const reply=(body:object,status=200)=>Response.json({...body,...FLAGS},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const record=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const count=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=2000;
const score=(x:unknown,max:number)=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=max;
const time=(v:unknown)=>typeof v==='string'&&UTC.test(v)&&Number.isFinite(Date.parse(v));
async function query(db:DB,sql:string){
 const r=await db.prepare(sql).bind().all();
 if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');
 return r.results;
}
const digest=async(s:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),x=>x.toString(16).padStart(2,'0')).join('');
function sum(v:unknown,keys:string[]){
 if(!record(v)||!Object.keys(v).every(k=>keys.includes(k))||!Object.values(v).every(count))throw Error('INVALID_COUNTS');
 return (Object.values(v) as number[]).reduce((a,b)=>a+b,0);
}
const auditReasons=["MISSING_REFERENCE","AMBIGUOUS_REFERENCE","SCOREBOARD_NOT_FOUND","AMBIGUOUS_SCOREBOARD","IDENTITY_DISAGREEMENT","UNMAPPED_TEAM","INVALID_SCHEDULE_TIMESTAMP","SCOREBOARD_NOT_FINAL","INVALID_RESULT_TIMESTAMP","INVALID_SCOREBOARD_SCORE","SCORE_DISAGREEMENT","AGREED"];
function matchedScoreboard(v:unknown,primary:Row,fetched:string,finished:string){
 if(!record(v)||v.version!=='nfl-scoreboard-reconciliation-v1'||v.independent_result_certification!==false||!count(v.eligible)||v.eligible!==primary.evaluated_games||!count(v.matched)||v.matched>v.eligible||typeof v.status!=='string')throw Error('AUDIT_SCHEMA');
 const n=v.eligible,m=v.matched,s=v.status;
 const total=sum(v.counts,auditReasons);
 if(!record(v.counts))throw Error('AUDIT_COUNTS');
 if(s==='RECONCILED_ALL'||s==='RECONCILIATION_PARTIAL'){
  if(n===0||total!==n||(v.counts.AGREED??0)!==m||(s==='RECONCILED_ALL')!==(m===n)||typeof v.checked_at!=='string'||!time(v.checked_at)||Date.parse(v.checked_at)<Date.parse(fetched)||Date.parse(v.checked_at)>Date.parse(finished))throw Error('AUDIT_ACCOUNTING');
 }else if(!['NO_EVALUATED_OUTCOMES','AUDIT_UNAVAILABLE','AUDIT_SCOPE_LIMIT'].includes(s)||m!==0||total!==0||Object.keys(v.counts).length||v.checked_at!==null||(s==='NO_EVALUATED_OUTCOMES')!==(n===0))throw Error('AUDIT_STATUS');
 const a=v.matched_accuracy;
 if(!record(a)||a.evaluated_games!==m||a.brier_definition!==primary.brier_definition||a.log_loss_clip!==1e-6||a.status!==(m>=100?'PROSPECTIVE_RESEARCH_SAMPLE':'INSUFFICIENT_PROSPECTIVE_SAMPLE')||sum(a.outcomes,['home','away','tie'])!==m||!record(a.outcomes)||!record(primary.outcomes))throw Error('MATCHED_ACCURACY');
 const baseOutcomes=primary.outcomes;
 for(const [k,x] of Object.entries(a.outcomes))if(typeof x!=='number'||x>Number(baseOutcomes[k]??0))throw Error('MATCHED_OUTCOMES');
 const metrics:Record<string,unknown>={};
 for(const key of ['model','baseline']){
  const x=a[key],b=primary[key];
  if(!record(x)||Object.keys(x).length!==2||!(m===0?x.multiclass_brier===null&&x.log_loss===null:score(x.multiclass_brier,2)&&score(x.log_loss,-Math.log(1e-6)+1e-9)))throw Error('MATCHED_SCORE');
  if(m===n&&(!record(b)||x.multiclass_brier!==b.multiclass_brier||x.log_loss!==b.log_loss))throw Error('FULL_AUDIT_SCORE_MISMATCH');
  metrics[key]={multiclass_brier:x.multiclass_brier,log_loss:x.log_loss};
 }
 return {status:s,eligible:n,matched:m,counts:v.counts,checkedAt:v.checked_at,accuracy:{evaluatedGames:m,...metrics,outcomes:a.outcomes,status:a.status,brierDefinition:a.brier_definition}};
}
async function validate(row:Row){
 if(typeof row.payload!=='string'||new TextEncoder().encode(row.payload).length>16000||typeof row.receipt_sha!=='string'||!SHA.test(row.receipt_sha)||await digest(row.payload)!==row.receipt_sha)throw Error('CHECKSUM');
 const r:unknown=JSON.parse(row.payload);
 if(!record(r)||r.version!==VERSION||r.model_version!=='nfl-prospective-elo-v1'||r.result!=='COLLECTED'||r.finished_at!==row.finished_at||r.run_id!==row.run_id||r.commit_sha!==row.commit_sha||typeof r.run_id!=='string'||!/^\d{1,20}$/.test(r.run_id)||typeof r.commit_sha!=='string'||!/^[a-f0-9]{40}$/.test(r.commit_sha)||typeof r.source_sha!=='string'||!SHA.test(r.source_sha)||r.research_only!==true||r.model_authorized!==false||r.forecast_authorized!==false||r.actual_start_independently_certified!==false||r.independent_result_certification!==false||r.minimum_lock_lead_minutes!==60||!time(r.finished_at)||!time(r.source_fetched_at)||typeof r.finished_at!=='string'||typeof r.source_fetched_at!=='string'||Date.parse(r.finished_at)<Date.parse(r.source_fetched_at)||Date.parse(r.finished_at)-Date.parse(r.source_fetched_at)>3600000||!counts.every(k=>count(r[k])))throw Error('RECEIPT_SCHEMA');
 const a=r.accuracy;
 if(!record(a)||!count(a.evaluated_games)||!count(r.locked_total)||!count(r.outcome_revisions_total)||a.evaluated_games>r.outcome_revisions_total||sum(r.unscored,reasons)+a.evaluated_games!==r.locked_total||sum(a.outcomes,['home','away','tie'])!==a.evaluated_games||a.brier_definition!=='SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2'||a.log_loss_clip!==1e-6||a.status!==(a.evaluated_games>=100?'PROSPECTIVE_RESEARCH_SAMPLE':'INSUFFICIENT_PROSPECTIVE_SAMPLE'))throw Error('COHORT_SCHEMA');
 for(const key of ['model','baseline']){
  const m=a[key];
  if(!record(m)||!(a.evaluated_games===0?m.multiclass_brier===null&&m.log_loss===null:score(m.multiclass_brier,2)&&score(m.log_loss,-Math.log(1e-6)+1e-9)))throw Error('SCORE_SCHEMA');
 }
 const reconciliation=Object.hasOwn(r,'scoreboard_reconciliation')?matchedScoreboard(r.scoreboard_reconciliation,a,r.source_fetched_at,r.finished_at):null;
 // Explicit projection: never echo arbitrary receipt fields or individual estimates.
 return {receiptSha:row.receipt_sha,modelVersion:r.model_version,finishedAt:r.finished_at,sourceFetchedAt:r.source_fetched_at,
  historyThrough:r.history_through,historyGames:r.history_games,lockedTotal:r.locked_total,newLocked:r.new_locked,
  outcomeRevisions:r.outcome_revisions_total,unscored:r.unscored,accuracy:{evaluatedGames:a.evaluated_games,
  model:a.model,baseline:a.baseline,outcomes:a.outcomes,status:a.status,brierDefinition:a.brier_definition},
  runId:r.run_id,commitSha:r.commit_sha,sourceSha:r.source_sha,minimumLockLeadMinutes:60,reconciliation};
}
export async function d1PilotProspective(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 const warning='Latest completed collection only. Source-reported scheduled kickoff and scores are not independently certified. Three-class Brier is 0–2; not comparable to binary historical Brier. No wagering or production prediction authorization.';
 try{
  const db=env.INTELLIGENCE_DB;
  const tables=await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name='prospective_nfl_receipts'");
  if(!tables.length)return reply({ok:true,status:'NO_PUBLISHED_EVIDENCE',receipt:null,warning});
  const rows=await query(db,'SELECT receipt_sha,finished_at,run_id,commit_sha,payload FROM prospective_nfl_receipts ORDER BY finished_at DESC,receipt_sha DESC LIMIT 1');
  if(!rows.length)return reply({ok:true,status:'NO_PUBLISHED_EVIDENCE',receipt:null,warning});
  try{
   const receipt=await validate(rows[0]);
   const age=Date.now()-Date.parse(receipt.finishedAt);
   if(age< -300000)throw Error('FUTURE_RECEIPT');
   return reply({ok:true,status:'VERIFIED_PROSPECTIVE_AGGREGATE_RECEIPT',receipt,
    receiptAgeHours:Math.max(0,age)/3600000,collectionEvidenceStale:age>36*3600000,warning});
  }catch{return reply({ok:true,status:'INVALID_LATEST_RECEIPT',receipt:null,warning})}
 }catch{return reply({ok:false,reason:'PROSPECTIVE_EVIDENCE_UNAVAILABLE'},503)}
}
