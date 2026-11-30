/** Staging reference warehouse only. No provider calls, writes, or raw payload access. */
type Row={record_count:number;record_set_sha256:string;verified_at:string;calibration_eligible:number;execution_eligible:number;classification:string};
type Db={prepare(sql:string):{bind(...values:unknown[]):{first<T>():Promise<T|null>;all<T>():Promise<{success:boolean;results:T[]}>}}};
type Env={CRON_SECRET?:unknown;RESEARCH_REFERENCE_DB?:unknown};
const snapshot='2026-11-30-15362221701';
const expected={partition_attempt:112,fixture:428,action_game:12,game_action:5473,action_player:6043,observed_minute:533,market_price:286,action_price_reference:941} as const;
const digest='cb1175ed6cce928d9d1d95bc4956d5439dc37a564aa9ec16ca38de5251c1c23b';
const headers={'Cache-Control':'no-store'};
const flags={coverageCertified:false,calibrationEligible:false,executionEligible:false,productionCutoverAuthorized:false};
const unavailable=(reason:string,status=503)=>Response.json({ok:false,reason,...flags},{status,headers});
export async function d1ResearchWarehouse(request:Request,env:Env):Promise<Response>{
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 if(typeof env.CRON_SECRET!=='string'||!env.CRON_SECRET)return unavailable('AUTH_NOT_CONFIGURED');
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return unavailable('UNAUTHORIZED',401);
 const db=env.RESEARCH_REFERENCE_DB as Db|undefined;
 if(!db||typeof db.prepare!=='function')return unavailable('RESEARCH_BINDING_MISSING');
 try{
  const marker=await db.prepare('SELECT record_count,record_set_sha256,verified_at,calibration_eligible,execution_eligible,classification FROM ef_ref_import_verification WHERE snapshot_id=?').bind(snapshot).first<Row>();
  if(!marker||marker.record_count!==13828||marker.record_set_sha256!==digest||marker.calibration_eligible!==0||marker.execution_eligible!==0||marker.classification!=='RETROSPECTIVE_REFERENCE_ONLY'||!Number.isFinite(Date.parse(marker.verified_at)))return unavailable('IMPORT_CERTIFICATE_MISSING_OR_INVALID');
  // Indexed snapshot/kind counts, no raw sports payloads leave the warehouse.
  const result=await db.prepare('SELECT kind,COUNT(*) AS n FROM ef_ref_record WHERE snapshot_id=? GROUP BY kind ORDER BY kind').bind(snapshot).all<{kind:string;n:number}>();
  if(result.success!==true||result.results.length!==Object.keys(expected).length)return unavailable('WAREHOUSE_COUNTS_UNAVAILABLE');
  const counts=Object.fromEntries(result.results.map(x=>[x.kind,x.n]));
  if(Object.entries(expected).some(([k,v])=>counts[k]!==v))return unavailable('WAREHOUSE_COUNT_MISMATCH');
  return Response.json({ok:true,snapshotId:snapshot,classification:'RETROSPECTIVE_REFERENCE_ONLY',verifiedAt:marker.verified_at,recordSetSha256:digest,recordCount:marker.record_count,counts,importCertificatePresent:true,countsReconciled:true,verifiedTrainingGames:0,verifiedHoldoutGames:0,...flags},{headers});
 }catch{return unavailable('RESEARCH_WAREHOUSE_READ_FAILED');}
}
