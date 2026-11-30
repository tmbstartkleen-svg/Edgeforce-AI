/** Bounded NBA personnel source inspection. Never infer availability or admit props. */
import {createHash} from 'node:crypto';
import {captureEspnRoster} from './roster-source-capture.mjs';
import {readArchivedFixtureEvidence} from './archived-fixture-evidence.mjs';
const regs=[{source_id:'espn-scoreboard-nba',upstream_id:'site.api.espn.com',enabled:1}];
const id=x=>typeof x==='string'&&/^\d{1,16}$/.test(x);
const sha=x=>createHash('sha256').update(x).digest('hex');
const base='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
const halt=r=>['HTTP_429','HTTP_403','HTTP_401','CAPTURE_FAILED'].includes(r?.reason);
function reference(row,now,final){
 const r=readArchivedFixtureEvidence(row,regs,{now,maxAgeMs:7*86400000});
 if(!r.ok||r.fixture.neutral!==false||![r.fixture.eventId,r.fixture.homeId,r.fixture.awayId].every(id))return null;
 const p=JSON.parse(row.payload).basketballScoreEvidence;
 if(p?.schema!=='ESPN_BASKETBALL_SCORE_V1'||p.status?.completed!==final||p.status?.name!==(final?'STATUS_FINAL':'STATUS_SCHEDULED'))return null;
 return r.fixture;
}
async function getJson(url,{clock,fetchImpl}){
 const fail=reason=>({ok:false,reason,records:[]});
 try{
  const started=clock(),res=await fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(!res.ok){await res.body?.cancel();return fail('HTTP_'+res.status);}
  if(res.url&&res.url!==url){await res.body?.cancel();return fail('UNEXPECTED_RESPONSE_URL');}
  if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();return fail('UNEXPECTED_CONTENT_TYPE');}
  if(Number(res.headers.get('content-length')||0)>2000000){await res.body?.cancel();return fail('RESPONSE_TOO_LARGE');}
  if(!res.body)return fail('EMPTY_RESPONSE');
  const reader=res.body.getReader(),parts=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2000000){await reader.cancel();return fail('RESPONSE_TOO_LARGE');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const bytes=Buffer.concat(parts),received=clock();
  if(!Number.isFinite(received)||received<started)return fail('INVALID_CLOCK');
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return fail('INVALID_JSON');}
  return {ok:true,body,observedAt:new Date(received).toISOString(),rawResponseSha256:sha(bytes),rawResponseBytes:size};
 }catch{return fail('CAPTURE_FAILED');}
}
export function projectBoxScore(body,fixture,observedAt){
 const empty=reason=>({ok:false,reason,records:[]});
 if(!fixture||Date.parse(observedAt)<=Date.parse(fixture.startAt))return empty('INVALID_CHRONOLOGY');
 const h=body?.header,c=h?.competitions;
 if(h?.id!==fixture.eventId||!Array.isArray(c)||c.length!==1||c[0].status?.type?.completed!==true||c[0].status?.type?.name!=='STATUS_FINAL')return empty('FINAL_EVENT_IDENTITY_UNCONFIRMED');
 const teams=c[0].competitors;
 if(!Array.isArray(teams)||teams.length!==2||!teams.some(t=>t.homeAway==='home'&&t.team?.id===fixture.homeId)||!teams.some(t=>t.homeAway==='away'&&t.team?.id===fixture.awayId))return empty('TEAM_ORIENTATION_MISMATCH');
 const players=body?.boxscore?.players;
 if(!Array.isArray(players)||players.length!==2||new Set(players.map(t=>t.team?.id)).size!==2||!players.every(t=>[fixture.homeId,fixture.awayId].includes(t.team?.id)))return empty('BOX_SCORE_TEAM_MISMATCH');
 const records=[],seen=new Set();
 for(const team of players){
  if(!Array.isArray(team.statistics)||team.statistics.length!==1)continue;
  const group=team.statistics[0],labels=group.labels;
  if(!Array.isArray(labels)||!labels.length||labels.length>60||new Set(labels).size!==labels.length||!Array.isArray(group.athletes)||group.athletes.length>50)continue;
  for(const entry of group.athletes){
   const athleteId=entry.athlete?.id;
   if(!id(athleteId)||seen.has(athleteId))return empty('DUPLICATE_OR_INVALID_ATHLETE_ID');
   seen.add(athleteId);
   const dnp=entry.didNotPlay===true,values=entry.stats;
   // DNP is explicit only; zero minutes or an empty array never implies participation.
   const stats={};
   if(!dnp&&Array.isArray(values)&&values.length===labels.length)for(let i=0;i<labels.length;i++)if(['MIN','PTS','REB','AST','STL','BLK','TO'].includes(labels[i])&&typeof values[i]==='string'&&/^\d+(?:\.\d+)?$/.test(values[i]))stats[labels[i]]=Number(values[i]);
   const participation=dnp?'DNP':entry.didNotPlay===false&&Number.isFinite(stats.MIN)&&stats.MIN>0?'PLAYED':'UNKNOWN';
   records.push({sport:'nba',eventId:fixture.eventId,athleteId,teamId:team.team.id,opponentId:team.team.id===fixture.homeId?fixture.awayId:fixture.homeId,participation,stats,observedAt,completed:true});
  }
 }
 return {ok:records.length>0,reason:records.length?'BOX_SCORE_REFERENCE_ONLY':'NO_EXPLICIT_PLAYER_RECORDS',records};
}
export function projectInjuries(body,teamIds,observedAt){
 const groups=body?.injuries;
 if(!Array.isArray(groups)||groups.length>100)return {ok:false,reason:'INJURY_SHAPE_UNCONFIRMED',records:[]};
 const records=[];
 for(const group of groups){
  const teamId=group.team?.id??group.id;
  if(!teamIds.includes(teamId)||!Array.isArray(group.injuries)||group.injuries.length>100)continue;
  for(const item of group.injuries){
   const athleteId=item.athlete?.id,status=item.status;
   if(!id(athleteId)||typeof status!=='string'||!status.trim()||status.length>80)continue;
   records.push({sport:'nba',teamId,athleteId,reportedStatus:status,sourceDate:typeof item.date==='string'?item.date:null,observedAt,eventId:null,eventAvailabilityVerified:false});
  }
 }
 return {ok:records.length>0,reason:records.length?'SOURCE_INJURY_REFERENCE_ONLY':'NO_SCOPED_INJURY_RECORDS',records};
}
export async function probeNbaPersonnel({archive,clock=Date.now,fetchImpl=fetch}={}){
 const empty=reason=>({status:'BLOCKED',reason,externalRequestAttempts:0,databaseWrites:0,executionEligible:false});
 if(archive?.schema!=='NBA_BOUNDED_HISTORY_CAPTURE_V1'||!Array.isArray(archive.scoreResearchCandidates)||!Array.isArray(archive.current?.rows)||!Array.isArray(archive.historyRows)||archive.historyRows.length>10000)return empty('INVALID_ARCHIVE');
 const candidate=archive.scoreResearchCandidates[0],row=archive.current.rows.find(r=>r.event_id===candidate?.eventId&&r.payload_hash===candidate.targetEvidenceSha256);
 const target=reference(row,clock(),false);
 if(!target)return empty('NO_EXACT_TARGET');
 const teamIds=[target.homeId,target.awayId],history=archive.historyRows.map(r=>reference(r,clock(),true)).filter(Boolean).sort((a,b)=>Date.parse(b.startAt)-Date.parse(a.startAt));
 const selected=[];
 for(const teamId of teamIds){const x=history.find(f=>[f.homeId,f.awayId].includes(teamId)&&!selected.some(s=>s.eventId===f.eventId));if(x)selected.push(x);}
 const rosters=[],boxScores=[],injuries=[];let externalRequestAttempts=0,stoppedReason=null;
 for(const teamId of teamIds){
  const r=await captureEspnRoster({sport:'nba',teamId,clock,fetchImpl});externalRequestAttempts++;
  // Do not retain raw roster payloads in this diagnostic artifact.
  const {archive:raw,...safe}=r;
  rosters.push({...safe,archiveDigest:raw?.payloadSha256??null});
  if(halt(r)){stoppedReason=r.reason;break;}
 }
 if(!stoppedReason)for(const fixture of selected){
  const r=await getJson(base+'summary?event='+fixture.eventId,{clock,fetchImpl});externalRequestAttempts++;
  const {body,...meta}=r;
  boxScores.push({eventId:fixture.eventId,...meta,...(r.ok?projectBoxScore(body,fixture,r.observedAt):{})});
  if(halt(r)){stoppedReason=r.reason;break;}
 }
 if(!stoppedReason){
  const r=await getJson(base+'injuries',{clock,fetchImpl});externalRequestAttempts++;
  const {body,...meta}=r;injuries.push({...meta,...(r.ok?projectInjuries(body,teamIds,r.observedAt):{})});
 }
 return {schema:'NBA_PERSONNEL_SOURCE_PROBE_V1',status:'SOURCE_REFERENCE_ONLY',targetEventId:target.eventId,teamIds,externalRequestAttempts,stoppedReason,rosters,boxScores,injuries,rosterRecords:rosters.reduce((n,r)=>n+r.records.length,0),playerGameRows:boxScores.reduce((n,r)=>n+(r.records?.length??0),0),injuryRecords:injuries.reduce((n,r)=>n+(r.records?.length??0),0),currentRosterIndependentlyVerified:false,eventAvailabilityVerified:false,playerHistoryComplete:false,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,calibrationEligible:false,paidOddsApiRequests:0,databaseWrites:0,executionEligible:false};
}
