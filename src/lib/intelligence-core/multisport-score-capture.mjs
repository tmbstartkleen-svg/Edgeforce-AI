/** Read-only NFL and NCAA basketball score evidence. Separate from original NBA candidate model. */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
import {easternDate,completedEasternDates} from './basketball-source-probe.mjs';
import {buildFixtureIdentityEvidence,buildBasketballScoreEvidence,readArchivedFixtureEvidence,projectScoreboardFixture} from './archived-fixture-evidence.mjs';
import {runIndependentScoreResearch} from './independent-score-research.mjs';
const sports=['nfl','ncaab','ncaaf','soccer-epl'],sha=x=>createHash('sha256').update(x).digest('hex');
const halt=new Set(['HTTP_429','HTTP_401','HTTP_403','CAPTURE_FAILED']);
const iso=t=>new Date(t).toISOString();
const spec=sport=>sports.includes(sport)?scoreboardSource(sport):null;
const limits=Object.freeze({nfl:{days:28,bytes:250000},ncaab:{days:14,bytes:1000000},ncaaf:{days:14,bytes:1000000},'soccer-epl':{days:14,bytes:250000}});
function projection(event,sport){
 const fixture=buildFixtureIdentityEvidence(event,sport,{allowMissingEplVenue:true});
 if(!fixture)return null;
 if(sport==='ncaab')return buildBasketballScoreEvidence(event,sport);
 if(sport==='ncaaf'||sport==='soccer-epl'){
  const status=event.status?.type,teams=event.competitions[0].competitors,soccer=sport==='soccer-epl',finalName=soccer?'STATUS_FULL_TIME':'STATUS_FINAL';
  // EPL league-only endpoint; require explicit full time and second period, never penalty/extra-time status.
  if(typeof status?.completed!=='boolean'||!['STATUS_SCHEDULED',finalName].includes(status.name)||status.completed!==(status.name===finalName))return null;
  if(soccer&&status.completed&&event.status.period!==2)return null;
  if(!soccer&&event.season?.type!==2&&event.season?.type!==3)return null;
  if(status.completed&&!teams.every(t=>typeof t.score==='string'&&/^\d{1,3}$/.test(t.score)&&Number(t.score)<=(soccer?25:150)))return null;
  if(status.completed&&!soccer&&Number(teams[0].score)===Number(teams[1].score))return null;
  return {schema:soccer?'ESPN_EPL_REGULATION_SCORE_V1':'ESPN_NCAAF_SCORE_V1',fixture,scope:soccer?'REGULATION_INCLUDING_STOPPAGE':'FULL_GAME_INCLUDING_OVERTIME',...(soccer?{period:status.completed?event.status.period:null}:{seasonType:event.season.type===2?'REGULAR':'POSTSEASON'}),status:{name:status.name,completed:status.completed},scores:status.completed?teams.map(t=>({homeAway:t.homeAway,teamId:t.team.id,score:t.score})):null};
 }
 const status=event.status?.type,seasonType=event.season?.type===2?'REGULAR':event.season?.type===3?'POSTSEASON':null;
 if(!seasonType||typeof status?.completed!=='boolean'||!['STATUS_FINAL','STATUS_SCHEDULED'].includes(status.name)||status.completed!==(status.name==='STATUS_FINAL'))return null;
 const teams=event.competitions[0].competitors;
 if(status.completed&&!teams.every(t=>typeof t.score==='string'&&/^\d{1,3}$/.test(t.score)&&Number(t.score)<=100))return null;
 if(status.completed&&seasonType==='POSTSEASON'&&Number(teams[0].score)===Number(teams[1].score))return null;
 return {schema:'ESPN_NFL_SCORE_V1',fixture,seasonType,status:{name:status.name,completed:status.completed},scores:status.completed?teams.map(t=>({homeAway:t.homeAway,teamId:t.team.id,score:t.score})):null};
}
async function bounded(response,MAX_BYTES){
 if(Number(response.headers.get('content-length')||0)>MAX_BYTES){await response.body?.cancel();throw Error('RESPONSE_TOO_LARGE');}
 if(!response.body)throw Error('EMPTY_RESPONSE');
 const r=response.body.getReader(),chunks=[];let n=0;
 try{while(true){const {done,value}=await r.read();if(done)break;n+=value.byteLength;if(n>MAX_BYTES){await r.cancel();throw Error('RESPONSE_TOO_LARGE');}chunks.push(Buffer.from(value));}}finally{r.releaseLock();}
 return Buffer.concat(chunks);
}
export async function captureScoreDate({sport,date,clock=Date.now,fetchImpl=fetch}={}){
 const source=spec(sport),started=clock(),today=easternDate(started);
 if(!source||![today,...completedEasternDates(started,limits[sport].days)].includes(date))return {ok:false,reason:'INVALID_SCOPE',attempts:0,rows:[],sourceOnlyObservations:[]};
 const sourceUrl=source.endpoint+'?dates='+date;
 const base={sport,date,sourceUrl,responseByteLimit:limits[sport].bytes,attempts:1,paidOddsApiRequests:0,databaseWrites:0,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false};
 const fail=reason=>({...base,ok:false,reason,rows:[],sourceOnlyObservations:[]});
 try{
  const response=await fetchImpl(sourceUrl,{method:'GET',redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(!response.ok){await response.body?.cancel();return fail('HTTP_'+response.status);}
  if(response.url&&response.url!==sourceUrl){await response.body?.cancel();return fail('UNEXPECTED_RESPONSE_URL');}
  if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();return fail('UNEXPECTED_CONTENT_TYPE');}
  const raw=await bounded(response,limits[sport].bytes),received=clock();
  if(!Number.isFinite(received)||received<started)return fail('INVALID_RECEIPT_CLOCK');
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return fail('INVALID_JSON');}
  if(!Array.isArray(body?.events)||body.events.length>200)return fail('INVALID_EVENT_ARRAY');
  const rows=[],sourceOnlyObservations=[],ids=new Set();
  const observedAt=iso(received),rawResponseSha256=sha(raw);
  let rejected=0,scheduled=0,final=0;
  for(const event of body.events){
   const p=projection(event,sport);
   if(!p||easternDate(Date.parse(event.date))!==date){rejected++;continue;}
   if(ids.has(event.id))return fail('DUPLICATE_EVENT_ID');ids.add(event.id);
   if(p.status.completed){if(Date.parse(event.date)>=received){rejected++;continue;}}
   else if(date!==today||Date.parse(event.date)<=received){rejected++;continue;}
   const payload=JSON.stringify({fixtureIdentityEvidence:p.fixture,...(['nfl','ncaaf'].includes(sport)?{footballScoreEvidence:p}:sport==='soccer-epl'?{soccerScoreEvidence:p}:{basketballScoreEvidence:p})});
   const row={source_id:source.sourceId,upstream_id:source.upstreamId,event_id:event.id,observation_kind:'score',observed_at:observedAt,payload,payload_hash:sha(payload)};
   if(!Object.hasOwn(p.fixture.event.competitions[0],'neutralSite')){
    sourceOnlyObservations.push({
     reason:'MISSING_NEUTRAL_SITE',kind:p.status.completed?'FINAL':'SCHEDULED',
     sourceDate:date,sourceUrl,rawResponseSha256,row
    });
    continue;
   }
   if(p.status.completed)final++;else scheduled++;
   rows.push(row);
  }
  const reason=rows.length?'SOURCE_SHAPED_OBSERVATIONS_CAPTURED':sourceOnlyObservations.length?'SOURCE_ONLY_VENUE_UNVERIFIED':'NO_ELIGIBLE_FIXTURE_OR_FINAL';
  return {...base,ok:rows.length+sourceOnlyObservations.length>0,reason,observedAt,rawResponseSha256,rawResponseBytes:raw.length,returnedEvents:body.events.length,rejected,scheduled,final,rows,sourceOnlyObservations,completeScheduleVerified:false};
 }catch(e){return fail(['RESPONSE_TOO_LARGE','EMPTY_RESPONSE'].includes(e?.message)?e.message:'CAPTURE_FAILED');}
}
function projectRow(row,sport,now){
 const source=spec(sport),read=readArchivedFixtureEvidence(row,[{source_id:source.sourceId,upstream_id:source.upstreamId,enabled:1}],{now,maxAgeMs:86400000});
 if(!read.ok||read.fixture.neutral!==false)return null;
 const x=JSON.parse(row.payload),p=['nfl','ncaaf'].includes(sport)?x.footballScoreEvidence:sport==='soccer-epl'?x.soccerScoreEvidence:x.basketballScoreEvidence,f=read.fixture;
 const schemas={nfl:'ESPN_NFL_SCORE_V1',ncaaf:'ESPN_NCAAF_SCORE_V1',ncaab:'ESPN_BASKETBALL_SCORE_V1','soccer-epl':'ESPN_EPL_REGULATION_SCORE_V1'},scope=sport==='soccer-epl'?'REGULATION_INCLUDING_STOPPAGE':'FULL_GAME_INCLUDING_OVERTIME';
 if(p?.schema!==schemas[sport]||p.fixture?.catalogSport!==sport||JSON.stringify(projectScoreboardFixture(p.fixture.event,sport))!==JSON.stringify(f))return null;
 if(['nfl','ncaaf'].includes(sport)&&!['REGULAR','POSTSEASON'].includes(p.seasonType))return null;
 if(['ncaaf','soccer-epl'].includes(sport)&&p.scope!==scope)return null;
 if(sport==='soccer-epl'&&p.status?.completed===true&&p.period!==2)return null;
 const fixture={sport,providerId:source.sourceId,leagueId:f.leagueId,eventId:f.eventId,homeId:f.homeId,awayId:f.awayId,neutralSite:false,startAt:f.startAt,scope,...(['nfl','ncaaf'].includes(sport)?{seasonType:p.seasonType}:{})};
 if(p.status?.name==='STATUS_SCHEDULED'&&p.status.completed===false&&p.scores===null&&Date.parse(row.observed_at)<Date.parse(f.startAt))return {kind:'SCHEDULED',fixture};
 if(p.status?.name!==(sport==='soccer-epl'?'STATUS_FULL_TIME':'STATUS_FINAL')||p.status.completed!==true||Date.parse(row.observed_at)<=Date.parse(f.startAt)||!Array.isArray(p.scores)||p.scores.length!==2)return null;
 const h=p.scores.filter(x=>x?.homeAway==='home'&&x.teamId===f.homeId),a=p.scores.filter(x=>x?.homeAway==='away'&&x.teamId===f.awayId);
 if(h.length!==1||a.length!==1||![h[0],a[0]].every(x=>typeof x.score==='string'&&/^\d{1,3}$/.test(x.score)))return null;
 return {kind:'FINAL',fixture:{...fixture,completed:true,completedAt:row.observed_at,observedAt:row.observed_at,homeScore:Number(h[0].score),awayScore:Number(a[0].score),evidenceSha256:row.payload_hash}};
}
export async function captureMultiSportScores({clock=Date.now,fetchImpl=fetch,group='original'}={}){
 const selected=group==='original'?['nfl','ncaab']:group==='football-soccer'?['ncaaf','soccer-epl']:null;
 if(!selected)throw Error('UNAPPROVED_GROUP');
 const started=clock(),today=easternDate(started),lanes=[];let stoppedReason=null,attempts=0;
 for(const sport of selected){
  const dates=completedEasternDates(started,limits[sport].days);
  const captures=[],byId=new Map(),conflicts=new Set(),targets=[],sourceOnlyById=new Map();
  if(!stoppedReason)for(const date of [...dates,today]){
   const r=await captureScoreDate({sport,date,clock,fetchImpl});attempts+=r.attempts;
   const {rows,sourceOnlyObservations,...summary}=r;
   captures.push({...summary,sourceOnlyCount:sourceOnlyObservations.length});
   for(const evidence of sourceOnlyObservations){
    const id=evidence.row.event_id,prior=sourceOnlyById.get(id);
    if(prior&&prior.row.payload_hash!==evidence.row.payload_hash)conflicts.add(id);
    else if(!prior)sourceOnlyById.set(id,evidence);
   }
   for(const row of rows){
    const p=projectRow(row,sport,clock());if(!p)continue;
    if(p.kind==='SCHEDULED'){targets.push(row);continue;}
    const prior=byId.get(row.event_id);if(prior&&prior.payload_hash!==row.payload_hash)conflicts.add(row.event_id);
    else if(!prior)byId.set(row.event_id,row);
   }
   if(halt.has(r.reason)){stoppedReason=r.reason;break;}
  }
  for(const id of sourceOnlyById.keys()){
   if(byId.has(id)||targets.some(row=>row.event_id===id))conflicts.add(id);
  }
  const sourceOnlyObservations=[...sourceOnlyById.values()].filter(e=>!conflicts.has(e.row.event_id));
  const historyRows=[...byId].filter(([id])=>!conflicts.has(id)).map(([,row])=>row),asOf=iso(clock());
  const history=historyRows.map(row=>projectRow(row,sport,Date.parse(asOf))).filter(p=>p?.kind==='FINAL').map(p=>p.fixture);
  const researchTargets=targets.filter(row=>!conflicts.has(row.event_id));
  const simulations=researchTargets.slice(0,15).map(row=>{
   const p=projectRow(row,sport,Date.parse(asOf));
   if(!p||Date.parse(asOf)-Date.parse(row.observed_at)>3600000)return {eventId:row.event_id,status:'BLOCKED',reason:'STALE_OR_INVALID_TARGET'};
   const r=runIndependentScoreResearch({fixture:p.fixture,history,asOf,seed:23,trials:10000});
   return {eventId:row.event_id,status:r.status,reason:r.reason??null,coverage:r.coverage??(Number.isInteger(r.leagueGames)?{leagueGames:r.leagueGames,homeTeamHomeGames:r.homeTeamHomeGames,awayTeamAwayGames:r.awayTeamAwayGames}:null),completedTrials:r.completedTrials??0,calibrated:false,executionEligible:false};
  });
  lanes.push({sport,requestedHistoricalDays:limits[sport].days,responseByteLimit:limits[sport].bytes,captures,historyRows,targets:researchTargets,sourceOnlyObservations,distinctFinalEvents:historyRows.length,conflictingEvents:conflicts.size,simulations,successfulResearchRuns:simulations.filter(x=>x.status==='SCORE_HISTORY_RESEARCH_ONLY').length,completeScheduleVerified:false});
 }
 return {schema:'MULTISPORT_SCORE_CAPTURE_V1',status:lanes.some(x=>x.historyRows.length||x.targets.length||x.sourceOnlyObservations.length)?'SOURCE_RESEARCH_ONLY':'BLOCKED',externalRequestAttempts:attempts,stoppedReason,lanes,paidOddsApiRequests:0,databaseWrites:0,receiptTimeBasis:'ACTUAL_COLLECTION_TIME_NOT_HISTORICAL_AS_OF',historicalBacktestEligible:false,calibrationEligible:false,executionEligible:false};
}
