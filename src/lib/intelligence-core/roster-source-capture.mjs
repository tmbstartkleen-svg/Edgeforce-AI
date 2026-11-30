/** Bounded public roster capture. Explicit team binding and archive integrity are not independent roster certification. */
import {createHash} from 'node:crypto';
import {scoreSports} from './score-source-catalog.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const MAX_BYTES=2000000;
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const id=x=>typeof x==='string'&&/^\d{1,16}$/.test(x);
const text=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const validHash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const norm=x=>text(x)?x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').trim():'';
const endpoint=(sport,teamId)=>{
 const spec=scoreSports.find(s=>s.id===sport);
 if(!spec||!id(teamId))throw Error('EXACT_APPROVED_SPORT_AND_TEAM_REQUIRED');
 return 'https://site.api.espn.com/apis/site/v2/sports/'+spec.path+'/teams/'+teamId+'/roster';
};
async function readBounded(response){
 if(Number(response.headers.get('content-length')||0)>MAX_BYTES){await response.body?.cancel();throw Error('RESPONSE_TOO_LARGE');}
 if(!response.body)throw Error('EMPTY_RESPONSE');
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 let bytes=0,result='';
 try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX_BYTES){await reader.cancel();throw Error('RESPONSE_TOO_LARGE');}result+=decoder.decode(value,{stream:true});}return result+decoder.decode();}finally{reader.releaseLock();}
}
export function projectEspnRoster(body,{sport,teamId,observedAt}={}){
 const empty=reason=>({ok:false,reason,records:[],currentRosterIndependentlyVerified:false});
 try{endpoint(sport,teamId);}catch{return empty('INVALID_SCOPE');}
 if(!observedTimestamp(observedAt)||body?.team?.id!==teamId||!text(body.team.displayName))return empty('TEAM_IDENTITY_UNCONFIRMED');
 if(!Array.isArray(body.athletes)||body.athletes.length>500)return empty('INVALID_ROSTER_SHAPE');
 const flat=[];
 for(const entry of body.athletes){
  if(Array.isArray(entry?.items))flat.push(...entry.items);
  else flat.push(entry);
  if(flat.length>500)return empty('INVALID_ROSTER_SHAPE');
 }
 const seen=new Set(),records=[];
 const statuses={active:'ACTIVE',inactive:'INACTIVE',suspended:'SUSPENDED',injuredreserve:'INJURED_RESERVE',out:'OUT'};
 for(const athlete of flat){
  if(!id(athlete?.id)||!text(athlete.displayName))continue;
  if(seen.has(athlete.id))return empty('DUPLICATE_ATHLETE_ID');
  seen.add(athlete.id);
  if(athlete.team?.id!==undefined&&athlete.team.id!==teamId)return empty('ATHLETE_TEAM_CONFLICT');
  const statusKey=norm(athlete.status?.type??athlete.status?.name).replaceAll(' ','');
  const status=Object.hasOwn(statuses,statusKey)?statuses[statusKey]:undefined;
  if(!status)continue;
  records.push({providerId:'espn-site-api',athleteId:athlete.id,sport,teamId,team:body.team.displayName,name:athlete.displayName,status,observedAt,evidenceKind:'EXPLICIT_ROSTER_REPORT',observationTimeKind:'LOCAL_RECEIPT_TIME'});
 }
 return {ok:records.length>0,reason:records.length?'SOURCE_SCOPED_ROSTER_REFERENCE':'NO_EXPLICIT_ROSTER_STATUSES',records,currentRosterIndependentlyVerified:false};
}
export async function captureEspnRoster({sport,teamId,fetchImpl=fetch,clock=Date.now}={}){
 const sourceUrl=endpoint(sport,teamId);
 const base={schema:'EDGEFORCE_ESPN_ROSTER_CAPTURE_V1',sport,teamId,externalRequestAttempts:1,automaticRetries:0,paidOddsApiRequests:0,currentRosterIndependentlyVerified:false,calibrationEligible:false};
 try{
  const response=await fetchImpl(sourceUrl,{method:'GET',redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(!response.ok){await response.body?.cancel();return {...base,ok:false,reason:'HTTP_'+response.status};}
  if(response.url&&response.url!==sourceUrl){await response.body?.cancel();return {...base,ok:false,reason:'UNEXPECTED_RESPONSE_URL'};}
  const rawJson=await readBounded(response),observedAt=new Date(clock()).toISOString();
  let body;try{body=JSON.parse(rawJson);}catch{return {...base,ok:false,reason:'INVALID_JSON'};}
  const archive={sport,teamId,sourceUrl,observedAt,observationTimeKind:'LOCAL_RECEIPT_TIME',rawJson,payloadSha256:sha(rawJson)};
  const projected=projectEspnRoster(body,{sport,teamId,observedAt});
  return {...base,...projected,archive};
 }catch(e){return {...base,ok:false,reason:e instanceof Error&&['RESPONSE_TOO_LARGE','EMPTY_RESPONSE'].includes(e.message)?e.message:'CAPTURE_FAILED'};}
}
export function readEspnRosterArchive(archive,{now=Date.now(),maxAgeMs=86400000}={}){
 const fail=reason=>({ok:false,reason,records:[],payloadIntegrityVerified:false,currentRosterIndependentlyVerified:false});
 let source;try{source=endpoint(archive?.sport,archive?.teamId);}catch{return fail('INVALID_SCOPE');}
 if(archive.sourceUrl!==source||!observedTimestamp(archive.observedAt)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||Date.parse(archive.observedAt)>now||now-Date.parse(archive.observedAt)>maxAgeMs)return fail('STALE_OR_INVALID_ARCHIVE');
 if(typeof archive.rawJson!=='string'||Buffer.byteLength(archive.rawJson,'utf8')>MAX_BYTES||!validHash(archive.payloadSha256)||sha(archive.rawJson)!==archive.payloadSha256)return fail('PAYLOAD_HASH_MISMATCH');
 let body;try{body=JSON.parse(archive.rawJson);}catch{return fail('INVALID_JSON');}
 const projected=projectEspnRoster(body,archive);
 return {...projected,payloadIntegrityVerified:true,sourceAuthenticityCertified:false};
}
/** A reviewed second-provider assertion can be compared but cannot certify identity.
 * Provider identifiers are distinct namespaces; no names-only automatic joins.
 */
export function reviewRosterIdentityMapping({espnArchive,reference,review,now=Date.now()}={}){
 const fail=reason=>({ok:false,reason,crossProviderIdentityCertified:false,currentRosterIndependentlyVerified:false,executionEligible:false});
 const parsed=readEspnRosterArchive(espnArchive,{now});
 if(!parsed.ok)return fail(parsed.reason);
 if(!reference||!review||!text(reference.providerId)||reference.providerId==='espn-site-api'||![reference.athleteId,reference.teamId,reference.team,reference.name,reference.sport,review.reviewId].every(text)||!validHash(reference.evidenceSha256)||review.referenceEvidenceSha256!==reference.evidenceSha256||review.espnEvidenceSha256!==espnArchive.payloadSha256||review.referenceProviderId!==reference.providerId||review.referenceAthleteId!==reference.athleteId||review.referenceTeamId!==reference.teamId)return fail('EXPLICIT_REVIEW_BINDINGS_REQUIRED');
 const observed=Date.parse(reference.observedAt),reviewed=Date.parse(review.reviewedAt);
 if(!observedTimestamp(reference.observedAt)||!observedTimestamp(review.reviewedAt)||observed>reviewed||Date.parse(espnArchive.observedAt)>reviewed||reviewed>now||now-observed>86400000||now-reviewed>86400000)return fail('INVALID_REVIEW_CHRONOLOGY');
 const record=parsed.records.find(r=>r.athleteId===review.espnAthleteId&&r.teamId===review.espnTeamId);
 if(!record||record.sport!==reference.sport||norm(record.name)!==norm(reference.name)||norm(record.team)!==norm(reference.team)||record.status!==reference.status)return fail('ROSTER_REFERENCE_DISAGREEMENT');
 return {ok:true,reason:'CONSISTENT_REVIEW_RECORDS_ONLY',espnAthleteId:record.athleteId,referenceAthleteId:reference.athleteId,crossProviderIdentityCertified:false,currentRosterIndependentlyVerified:false,executionEligible:false};
}
