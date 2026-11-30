/** Retrospective provider-labelled stat lines, not independent forecasts or complete player totals. */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
const lanes=new Set(['nfl','ncaaf','nhl']),id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const flags={calibrationEligible:false,asOfFeaturesEligible:false,executionEligible:false,completeStatsVerified:false,statTotalsReconciled:false};
const fail=reason=>({ok:false,reason,rows:[],...flags});
const valid=(f,t)=>lanes.has(f?.sport)&&[f.providerEventId,f.providerCompetitionId,f.homeId,f.awayId].every(id)&&f.homeId!==f.awayId&&f.providerReportsCompleted===true&&f.providerStatus==='STATUS_FINAL'&&Number.isFinite(t)&&Number.isFinite(Date.parse(f.startAt))&&Date.parse(f.startAt)<t&&f.startAt.startsWith('2026-');
const text=x=>typeof x==='string'&&x.trim()&&x.length<=120?x.trim():null;
const score=x=>typeof x==='string'&&/^\d{1,3}$/.test(x)?Number(x):Number.isSafeInteger(x)&&x>=0&&x<=999?x:null;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function projectMultisportStatLines(body,f,receivedAt){
 if(!valid(f,Date.parse(receivedAt)))return fail('INVALID_FIXTURE');
 const h=body?.header,c=h?.competitions;
 if(h?.id!==f.providerEventId||!Array.isArray(c)||c.length!==1||c[0]?.id!==f.providerCompetitionId||c[0]?.status?.type?.name!=='STATUS_FINAL'||c[0]?.status?.type?.completed!==true)return fail('FINAL_IDENTITY_MISMATCH');
 const teams=c[0].competitors;
 if(!Array.isArray(teams)||teams.length!==2)return fail('TEAM_IDENTITY_MISMATCH');
 const home=teams.find(x=>x.homeAway==='home'&&x.team?.id===f.homeId),away=teams.find(x=>x.homeAway==='away'&&x.team?.id===f.awayId);
 const homeScore=score(home?.score),awayScore=score(away?.score);
 if(!home||!away||homeScore===null||awayScore===null)return fail('FINAL_SCORE_UNAVAILABLE');
 const groups=body?.boxscore?.players;
 if(!Array.isArray(groups)||groups.length!==2||new Set(groups.map(g=>g?.team?.id)).size!==2)return fail('PLAYER_BOX_UNAVAILABLE');
 const rows=[],seen=new Set(),blocks=[];let rejected=0;
 for(const g of groups){
  const teamId=g.team?.id;
  if(![f.homeId,f.awayId].includes(teamId)||!Array.isArray(g.statistics)||!g.statistics.length||g.statistics.length>30)return fail('TEAM_STAT_GROUP_MISMATCH');
  let teamRows=0;const seenBlocks=new Set();
  for(const [index,b] of g.statistics.entries()){
   const labels=b?.labels,athletes=b?.athletes;
   if(!Array.isArray(labels)||!labels.length||labels.length>60||labels.some(x=>!text(x))||new Set(labels).size!==labels.length||!Array.isArray(athletes)||athletes.length>100)return fail('STAT_BLOCK_SCHEMA_UNVERIFIED');
   const category=text(b.name)||text(b.type)||text(b.displayName)||'UNLABELLED_BLOCK';
   const blockKey=hash([category,index,labels]);if(seenBlocks.has(blockKey))return fail('DUPLICATE_BLOCK');seenBlocks.add(blockKey);
   blocks.push({teamId,category,blockKey,labels,sourceBlockIndex:index,sourceAthleteRows:athletes.length});
   for(const a of athletes){
    const playerId=a?.athlete?.id;
    if(!id(playerId)){rejected++;continue;}
    const key=[teamId,blockKey,playerId].join(':');if(seen.has(key))return fail('DUPLICATE_PLAYER_BLOCK');seen.add(key);
    const dnp=a.didNotPlay===true,stats=a.stats;
    if(dnp&&Array.isArray(stats)&&stats.some(x=>x!==null&&x!==''&&x!=='--'&&x!=='-'))return fail('DNP_CONFLICT');
    if(!dnp&&(!Array.isArray(stats)||stats.length!==labels.length||stats.some(x=>x!==null&&!(typeof x==='string'&&x.length<=80)&&!(typeof x==='number'&&Number.isFinite(x))))){rejected++;continue;}
    const values=Object.fromEntries(labels.map((k,i)=>[k,dnp?null:(stats[i]===null||stats[i]===''||stats[i]==='--'||stats[i]==='-'?null:stats[i])]));
    rows.push({sport:f.sport,eventId:f.providerEventId,teamId,playerId,category,blockKey,sourceBlockIndex:index,status:dnp?'DNP':'REPORTED_STAT_LINE',labels,values,receivedAt,classification:'RETROSPECTIVE_PROVIDER_STAT_LINE',...flags});teamRows++;
   }
  }
  if(!teamRows)return fail('TEAM_PLAYER_LINES_MISSING');
 }
 return {ok:true,reason:'FINAL_GAME_PROVIDER_STAT_LINES',homeScore,awayScore,rows,blocks,rejected,finalIdentityVerified:true,...flags};
}
export async function captureMultisportStatLines(f,{fetchImpl=fetch,clock=Date.now}={}){
 if(!valid(f,clock()))return {...fail('INVALID_FIXTURE'),externalRequests:0};
 const url=scoreboardSource(f.sport).endpoint.replace(/\/scoreboard$/,'/summary')+'?event='+f.providerEventId;
 const meta={sport:f.sport,eventId:f.providerEventId,sourceUrl:url,externalRequests:1};
 try{
  const r=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Accept:'application/json'}});
  if(!r.ok){await r.body?.cancel();return {...fail('HTTP_'+r.status),...meta};}
  if(!r.body||(r.url&&r.url!==url)||!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel();return {...fail('RESPONSE_INVALID'),...meta};}
  const reader=r.body.getReader(),parts=[];let n=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>6000000){await reader.cancel();return {...fail('RESPONSE_TOO_LARGE'),...meta};}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const raw=Buffer.concat(parts),receivedAt=new Date(clock()).toISOString();
  return {...projectMultisportStatLines(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),f,receivedAt),...meta,receivedAt,rawResponseSha256:createHash('sha256').update(raw).digest('hex'),rawResponseBytes:n};
 }catch{return {...fail('CAPTURE_FAILED'),...meta};}
}
