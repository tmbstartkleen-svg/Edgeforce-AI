/** Final box scores are retrospective outcomes, never pregame features. */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
const id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const int=(x,max=500)=>typeof x==='string'&&/^\d{1,4}$/.test(x)&&Number(x)<=max?Number(x):typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=max?x:null;
const minutes=x=>{if(typeof x==='string'&&/^\d{1,2}:[0-5]\d$/.test(x)){const [m,s]=x.split(':').map(Number);return m<=90?60*m+s:null;}const n=int(x,90);return n===null?null:60*n;};
const flags={calibrationEligible:false,asOfFeaturesEligible:false,executionEligible:false,injuryHistoryVerified:false,completeRosterVerified:false};
const fail=reason=>({ok:false,reason,rows:[],...flags});
export function projectFinalBoxscore(body,f,receivedAt){
 const t=Date.parse(receivedAt);
 if(!['nba','ncaab','wnba'].includes(f?.sport)||![f.providerEventId,f.providerCompetitionId,f.homeId,f.awayId].every(id)||f.homeId===f.awayId||f.providerReportsCompleted!==true||f.providerStatus!=='STATUS_FINAL'||!Number.isFinite(t)||!Number.isFinite(Date.parse(f.startAt))||Date.parse(f.startAt)>=t||f.startAt.slice(0,4)!=='2026')return fail('INVALID_FIXTURE');
 const h=body?.header,c=h?.competitions;
 if(h?.id!==f.providerEventId||!Array.isArray(c)||c.length!==1||c[0]?.id!==f.providerCompetitionId||c[0]?.status?.type?.name!=='STATUS_FINAL'||c[0]?.status?.type?.completed!==true)return fail('FINAL_IDENTITY_MISMATCH');
 const teams=c[0].competitors;
 if(!Array.isArray(teams)||teams.length!==2)return fail('TEAM_IDENTITY_MISMATCH');
 const home=teams.find(x=>x.homeAway==='home'&&x.team?.id===f.homeId),away=teams.find(x=>x.homeAway==='away'&&x.team?.id===f.awayId);
 if(!home||!away)return fail('TEAM_IDENTITY_MISMATCH');
 const players=body?.boxscore?.players;
 if(!Array.isArray(players)||players.length!==2||new Set(players.map(x=>x?.team?.id)).size!==2)return fail('PLAYER_BOX_UNAVAILABLE');
 const rows=[],seen=new Set(),teamTotals=[];
 for(const group of players){
  const teamId=group.team?.id;
  if(![f.homeId,f.awayId].includes(teamId))return fail('PLAYER_TEAM_MISMATCH');
  const blocks=group.statistics;
  if(!Array.isArray(blocks)||blocks.length!==1)return fail('AMBIGUOUS_STAT_BLOCK');
  const b=blocks[0],labels=b.labels,athletes=b.athletes;
  if(!Array.isArray(labels)||new Set(labels).size!==labels.length||!['MIN','PTS','REB','AST'].every(k=>labels.includes(k))||!Array.isArray(athletes)||!athletes.length||athletes.length>50)return fail('STAT_LABELS_OR_ATHLETES_INVALID');
  let pts=0,played=0;
  for(const a of athletes){
   const playerId=a?.athlete?.id;
   if(!id(playerId)||seen.has(playerId))return fail('PLAYER_IDENTITY_DUPLICATE_OR_INVALID');
   seen.add(playerId);
   const base={sport:f.sport,eventId:f.providerEventId,teamId,playerId,receivedAt,starter:typeof a.starter==='boolean'?a.starter:null,classification:'RETROSPECTIVE_FINAL_BOX_SCORE',...flags};
   if(a.didNotPlay===true){if(Array.isArray(a.stats)&&a.stats.some(x=>x!==''&&x!=='--'&&x!=='-'&&x!==null))return fail('DNP_CONFLICT');rows.push({...base,status:'DNP',minutesSeconds:null,points:null,rebounds:null,assists:null,pra:null});continue;}
   if(a.active===false&&a.didNotPlay!==false)return fail('AMBIGUOUS_PARTICIPATION');
   if(!Array.isArray(a.stats)||a.stats.length!==labels.length)return fail('PLAYED_STAT_VECTOR_INVALID');
   const get=k=>a.stats[labels.indexOf(k)],p=int(get('PTS')),r=int(get('REB')),as=int(get('AST')),m=minutes(get('MIN'));
   if([p,r,as,m].some(x=>x===null))return fail('REQUIRED_STAT_MISSING');
   pts+=p;played++;
   rows.push({...base,status:'PLAYED',minutesSeconds:m,minutesPrecision:typeof get('MIN')==='string'&&get('MIN').includes(':')?'REPORTED_SECONDS':'REPORTED_WHOLE_MINUTES',points:p,rebounds:r,assists:as,pra:p+r+as});
  }
  const score=int((teamId===f.homeId?home:away).score);
  if(score===null||pts!==score||played===0)return fail('TEAM_POINTS_NOT_RECONCILED');
  teamTotals.push({teamId,points:pts,played});
 }
 return {ok:true,reason:'FINAL_BOX_SCORE_REFERENCE',rows,teamTotals,pointsReconciled:true,...flags};
}
export async function captureFinalBoxscore(f,{fetchImpl=fetch,clock=Date.now}={}){
 const url=scoreboardSource(f.sport).endpoint.replace(/\/scoreboard$/,'/summary')+'?event='+f.providerEventId;
 const meta={sport:f.sport,eventId:f.providerEventId,sourceUrl:url,externalRequests:1};
 try{
  const r=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  if(!r.ok){await r.body?.cancel();return {...fail('HTTP_'+r.status),...meta};}
  if((r.url&&r.url!==url)||!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(r.headers.get('content-type')||'')||!r.body){await r.body?.cancel();return {...fail('RESPONSE_INVALID'),...meta};}
  const reader=r.body.getReader(),parts=[];let bytes=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>4_000_000){await reader.cancel();return {...fail('RESPONSE_TOO_LARGE'),...meta};}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const raw=Buffer.concat(parts),receivedAt=new Date(clock()).toISOString();
  const receipt={receivedAt,rawResponseSha256:createHash('sha256').update(raw).digest('hex'),rawResponseBytes:bytes};
  return {...projectFinalBoxscore(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),f,receivedAt),...meta,...receipt};
 }catch{return {...fail('CAPTURE_FAILED'),...meta};}
}
