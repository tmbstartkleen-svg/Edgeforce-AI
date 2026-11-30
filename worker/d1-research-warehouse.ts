/** Staging reference warehouse only. No provider calls, writes, or raw payload access. */
type Row={record_count:number;record_set_sha256:string;verified_at:string;calibration_eligible:number;execution_eligible:number;classification:string};
type Db={prepare(sql:string):{bind(...values:unknown[]):{first<T>():Promise<T|null>;all<T>():Promise<{success:boolean;results:T[]}>}}};
type Env={CRON_SECRET?:unknown;RESEARCH_REFERENCE_DB?:unknown};
const snapshot='2026-11-30-15362221701';
const expected={partition_attempt:112,fixture:428,action_game:12,game_action:5473,action_player:6043,observed_minute:533,market_price:286,action_price_reference:941} as const;
const digest='cb1175ed6cce928d9d1d95bc4956d5439dc37a564aa9ec16ca38de5251c1c23b';

type Lane={label:string;marker:string;table:string;artifact:number;digest:string;expected:Record<string,number>;countColumn:string;grouped?:boolean;scoped?:boolean;pendingAllowed?:boolean};
export const referenceLanes:Lane[]=[
 {label:'Fixture batch 2',marker:'ef_ref_fixture_delta_import',table:'ef_ref_fixture_delta',artifact:15365293959,digest:'835ca7150376a865c35d740db96246049a441098b86c0a34319df599ede1b6fe',expected:{partition:64,fixture:276},countColumn:'new_partitions+new_fixtures',grouped:true,scoped:true},
 {label:'Fixture batch 3',marker:'ef_ref_fixture_delta_import',table:'ef_ref_fixture_delta',artifact:15367545602,digest:'16ae77e6032f845bb53b05f3e31d80d63f423fdb28663e076fef53055b94a2a2',expected:{partition:64,fixture:179},countColumn:'new_partitions+new_fixtures',grouped:true,scoped:true},
 {label:'Fixture batch 4',marker:'ef_ref_fixture_delta_import',table:'ef_ref_fixture_delta',artifact:15368979115,digest:'f26ad0f4f831a202a5a8213c73437135537405be0e49bc29f8dcbcd687c73747',expected:{partition:64,fixture:185},countColumn:'new_partitions+new_fixtures',grouped:true,scoped:true},
 {label:'Fixture batch 5',marker:'ef_ref_fixture_delta_import',table:'ef_ref_fixture_delta',artifact:15368529512,digest:'b131c45f47aeae69f40a542669272d4f1bf44395b26c26869e8dc3817cf61658',expected:{partition:64,fixture:151},countColumn:'new_partitions+new_fixtures',grouped:true,scoped:true},
 {label:'Basketball final outcomes',marker:'ef_ref_player_import',table:'ef_ref_player_outcome',artifact:15365462293,digest:'7006aff3f1cd9537970da56e6e9d99ee27a8d2cd3b22f1671dce017723daa7d3',expected:{player:341},countColumn:'player_rows'},
 {label:'Basketball batch 2',marker:'ef_ref_basketball_delta_import',table:'ef_ref_basketball_delta',artifact:15366695144,digest:'b84c9bf8a0c6fabcc8042ed6f4e342eaf9829823e5e393db86bf50e00c629d53',expected:{action:5719,action_player:6343,game:12,minute:528,player:344},countColumn:'record_count',grouped:true,scoped:true},
 {label:'Basketball batch 3',marker:'ef_ref_basketball_delta_import',table:'ef_ref_basketball_delta',artifact:15370390008,digest:'907c0663191dbd296b67d64b5bb753c27ab5d1497951d290c8343eb21add90c4',expected:{action:5248,action_player:5720,game:11,minute:485,player:315},countColumn:'record_count',grouped:true,scoped:true,pendingAllowed:true},
 {label:'Football and hockey batch 1',marker:'ef_ref_multisport_import',table:'ef_ref_multisport_stat',artifact:15364488293,digest:'0734561d9c9be479ede0465473b41628b24acda8ec6f6a0eb59c5b1c5e7a6c37',expected:{multisport_stat:800},countColumn:'stat_lines'},
 {label:'Football and hockey batch 2',marker:'ef_ref_multisport_batch2_import',table:'ef_ref_multisport_batch2_stat',artifact:15370866247,digest:'7b69d6e8fbc6326053259e93fcedc796dd92382e24fe5ccc7bee7fbb920fb64c',expected:{multisport_stat:767},countColumn:'stat_lines'},
 {label:'NBA market history',marker:'ef_ref_market_delta_import',table:'ef_ref_market_delta',artifact:15366821977,digest:'40c3c9fc7cb75574bf00800f719f1d00dda2c6ee071cbbc25f7b715da21a2f92',expected:{price:1700,pair:5772},countColumn:'record_count',grouped:true,scoped:true},
 {label:'EPL final scores',marker:'ef_ref_epl_final_import',table:'ef_ref_epl_final',artifact:15368491288,digest:'210c0ec3f9bee6c134ee068b7f68518270cd10dbdd222e964b78dd9e6e869c89',expected:{soccer_final:8},countColumn:'record_count',scoped:true},
 {label:'EPL key events',marker:'ef_ref_epl_key_import',table:'ef_ref_epl_key_event',artifact:15369171245,digest:'139f2d60333b706215c6d0a2dbbfea0e19a9c93a62aef5b057ec0df68859cfff',expected:{soccer_action:132},countColumn:'record_count',scoped:true},
 {label:'EPL market metadata',marker:'ef_ref_epl_market_metadata_import',table:'ef_ref_epl_market_metadata',artifact:15369461685,digest:'2a0d33369c2cb882908145ac39a007fb2b1d4ed18f4183cd9b694bed2484ce1f',expected:{soccer_metadata:8},countColumn:'record_count',scoped:true},
 {label:'EPL market history',marker:'ef_ref_epl_price_import',table:'ef_ref_epl_price_delta',artifact:15368463461,digest:'656acbfc722ec103897bfdfdcee77c0e0f19be175c38e14f0a6949c194d9fe64',expected:{price:1740,pair:252},countColumn:'record_count',grouped:true,scoped:true}
];
const countAliases:Record<string,string>={partition:'partition_attempt',action:'game_action',game:'action_game',minute:'observed_minute',price:'market_price',pair:'action_price_reference',player:'player_outcome'};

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
  let verifiedAt=marker.verified_at,recordCount=marker.record_count,pendingRecordCount=0;
  const batches:{label:string;artifact:number;recordCount:number;status:'CERTIFIED'|'MARKER_PENDING';verifiedAt:string|null}[]=[];
  // Explicit allowlist of reviewed artifacts, not a discovery query or live-feed claim.
  for(const lane of referenceLanes){
   const expectedTotal=Object.values(lane.expected).reduce((a,b)=>a+b,0);
   const c=await db.prepare('SELECT '+lane.countColumn+' AS record_count,record_set_sha256,verified_at,calibration_eligible,execution_eligible FROM '+lane.marker+' WHERE snapshot_id=? AND source_artifact=?').bind(snapshot,lane.artifact).first<Row>();
   if(c&&(c.record_count!==expectedTotal||c.record_set_sha256!==lane.digest||c.calibration_eligible!==0||c.execution_eligible!==0||!Number.isFinite(Date.parse(c.verified_at))))return unavailable('ADDITIVE_CERTIFICATE_INVALID');
   if(!c&&!lane.pendingAllowed)return unavailable('ADDITIVE_CERTIFICATE_MISSING');
   const scope=' WHERE snapshot_id=?'+(lane.scoped?' AND source_artifact=?':'');
   const sql=lane.grouped?'SELECT kind,COUNT(*) AS n FROM '+lane.table+scope+' GROUP BY kind ORDER BY kind':"SELECT '"+Object.keys(lane.expected)[0]+"' AS kind,COUNT(*) AS n FROM "+lane.table+scope;
   const read=await db.prepare(sql).bind(...(lane.scoped?[snapshot,lane.artifact]:[snapshot])).all<{kind:string;n:number}>();
   if(read.success!==true||read.results.length!==Object.keys(lane.expected).length||Object.entries(lane.expected).some(([k,v])=>read.results.find(x=>x.kind===k)?.n!==v))return unavailable('ADDITIVE_COUNT_MISMATCH');
   if(c){recordCount+=expectedTotal;if(Date.parse(c.verified_at)>Date.parse(verifiedAt))verifiedAt=c.verified_at;
    for(const [k,v] of Object.entries(lane.expected)){const key=countAliases[k]??k;counts[key]=(counts[key]??0)+v;}
   }else pendingRecordCount+=expectedTotal;
   batches.push({label:lane.label,artifact:lane.artifact,recordCount:expectedTotal,status:c?'CERTIFIED':'MARKER_PENDING',verifiedAt:c?.verified_at??null});
  }
  return Response.json({ok:true,snapshotId:snapshot,classification:'RETROSPECTIVE_REFERENCE_ONLY',verifiedAt,baseRecordSetSha256:digest,recordCount,pendingRecordCount,counts,batches,importCertificatePresent:true,countsReconciled:true,verifiedTrainingGames:0,verifiedHoldoutGames:0,...flags},{headers});
 }catch{return unavailable('RESEARCH_WAREHOUSE_READ_FAILED');}
}
