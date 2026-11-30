/** Historical fixture discovery ONLY. No live model admission, trading, database or paid APIs. */
import {createHash} from 'node:crypto';
import {scoreSports,scoreboardSource} from './score-source-catalog.mjs';
const FIRST=Date.UTC(2022,0,1), LAST=Date.UTC(2026,11,31), DAY=86400000, MAX_BYTES=2_000_000;
const ids=scoreSports.map(x=>x.id), isId=x=>typeof x==='string'&&/^\d{1,16}$/.test(x);
const fmt=t=>new Date(t).toISOString().slice(0,10);
const day=s=>{if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(s))return NaN;const t=Date.parse(s+'T00:00:00Z');return Number.isFinite(t)&&fmt(t)===s?t:NaN;};
export function easternDay(t){const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(t);const v=k=>p.find(x=>x.type===k)?.value;return v('year')+'-'+v('month')+'-'+v('day');}
/** Explicit legacy cursor translation: V1 began 2026-01-01. Never reuse its raw integer in V2. */
export function translate2026Cursor(cursor){
 if(!Number.isSafeInteger(cursor)||cursor<0||cursor>365*ids.length)throw Error('INVALID_LEGACY_CURSOR');
 return ((Date.UTC(2026,0,1)-FIRST)/DAY)*ids.length+cursor;
}
export function planHistoricalBatch({through,cursor=0,limit=8}={}){
 const t=day(through);if(!Number.isFinite(t)||t<FIRST||t>LAST||!Number.isSafeInteger(cursor)||cursor<0||!Number.isSafeInteger(limit)||limit<1||limit>8)throw Error('INVALID_BACKFILL_SCOPE');
 const total=((t-FIRST)/DAY+1)*ids.length;if(cursor>total)throw Error('INVALID_BACKFILL_CURSOR');
 const partitions=[];for(let i=cursor;i<Math.min(cursor+limit,total);i++)partitions.push({index:i,date:fmt(FIRST+Math.floor(i/ids.length)*DAY),sport:ids[i%ids.length]});
 return {schema:'HISTORICAL_FIXTURE_PLAN_V2',from:'2022-01-01',through,totalPartitions:total,cursor,partitions,plannedNextCursor:cursor+partitions.length,completeCoverageVerified:false};
}
async function readBounded(res){if(!res.body||Number(res.headers.get('content-length')||0)>MAX_BYTES){await res.body?.cancel();throw Error('RESPONSE_SIZE_OR_BODY');}const r=res.body.getReader(),parts=[];let n=0;try{for(;;){const {done,value}=await r.read();if(done)break;n+=value.byteLength;if(n>MAX_BYTES){await r.cancel();throw Error('RESPONSE_SIZE_OR_BODY');}parts.push(Buffer.from(value));}}finally{r.releaseLock();}return Buffer.concat(parts);}
export async function discoverHistoricalPartition({sport,date,clock=Date.now,fetchImpl=fetch}={}){
 const t=day(date),started=clock(),base={sport,date,classification:'HISTORICAL_FIXTURE_DISCOVERY_ONLY',completeCoverageVerified:false,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,modelEligible:false,externalRequests:0,databaseWrites:0,paidOddsApiRequests:0};
 const fail=(reason,meta={})=>({...base,...meta,ok:false,reason,fixtures:[]});
 if(!ids.includes(sport)||!Number.isFinite(t)||t<FIRST||t>LAST||!Number.isFinite(started)||date>=easternDay(started))return fail('INVALID_SCOPE');
 const s=scoreboardSource(sport),url=s.endpoint+'?dates='+date.replaceAll('-','')+'&limit=200',meta={externalRequests:1,sourceId:s.sourceId,upstreamId:s.upstreamId,sourceUrl:url};
 try{
  const res=await fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  if(!res.ok){await res.body?.cancel();return fail('HTTP_'+res.status,meta);}
  if(res.url&&res.url!==url){await res.body?.cancel();return fail('UNEXPECTED_RESPONSE_URL',meta);}
  if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();return fail('INVALID_CONTENT_TYPE',meta);}
  const raw=await readBounded(res),received=clock();if(!Number.isFinite(received)||received<started)return fail('INVALID_CLOCK',meta);
  const receipt={...meta,receivedAt:new Date(received).toISOString(),receiptTimeKind:'LOCAL_RECEIPT_TIME',rawResponseSha256:createHash('sha256').update(raw).digest('hex'),rawResponseBytes:raw.length};
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return fail('INVALID_JSON',receipt);}
  if(!Array.isArray(body?.events)||body.events.length>200)return fail('INVALID_EVENTS',receipt);
  const seen=new Set(),fixtures=[];let rejected=0;
  for(const e of body.events){
   if(!isId(e?.id)){rejected++;continue;}
   if(seen.has(e.id))return fail('DUPLICATE_EVENT_ID',receipt);seen.add(e.id);
   const start=Date.parse(e.date),c=e.competitions,st=e.status?.type;
   if(!Number.isFinite(start)||start>=received||easternDay(start)!==date||!Array.isArray(c)||c.length!==1||!isId(c[0]?.id)||!Array.isArray(c[0].competitors)||c[0].competitors.length!==2||typeof st?.completed!=='boolean'||typeof st.name!=='string'||st.name.length>100){rejected++;continue;}
   const h=c[0].competitors.filter(x=>x?.homeAway==='home'),a=c[0].competitors.filter(x=>x?.homeAway==='away');
   if(h.length!==1||a.length!==1||!isId(h[0].team?.id)||!isId(a[0].team?.id)||h[0].team.id===a[0].team.id){rejected++;continue;}
   fixtures.push({sport,providerEventId:e.id,providerCompetitionId:c[0].id,startAt:new Date(start).toISOString(),homeId:h[0].team.id,awayId:a[0].team.id,neutralSite:typeof c[0].neutralSite==='boolean'?c[0].neutralSite:null,providerStatus:st.name,providerReportsCompleted:st.completed,playByPlayStatus:'NOT_CAPTURED',marketHistoryStatus:'NOT_CAPTURED'});
  }
  return {...base,...receipt,ok:true,reason:body.events.length?'SOURCE_RESPONSE_CAPTURED':'SOURCE_RETURNED_EMPTY_NOT_CERTIFIED',returnedEvents:body.events.length,rejected,atRequestedLimit:body.events.length===200,fixtures};
 }catch(e){return fail(e?.message==='RESPONSE_SIZE_OR_BODY'?e.message:'CAPTURE_FAILED',meta);}
}
export async function runHistoricalBatch({through,cursor=0,limit=8,clock=Date.now,fetchImpl=fetch}={}){
 const p=planHistoricalBatch({through,cursor,limit});if(through>=easternDay(clock()))throw Error('UNCOMPLETED_DATE_SCOPE');
 const captures=[];let nextCursor=cursor;for(const part of p.partitions){const c=await discoverHistoricalPartition({...part,clock,fetchImpl});captures.push({index:part.index,...c});if(!c.ok)break;nextCursor++;}
 return {...p,schema:'HISTORICAL_FIXTURE_DISCOVERY_BATCH_V2',captures,nextCursor,stopReason:captures.find(x=>!x.ok)?.reason??null,externalRequests:captures.reduce((n,x)=>n+x.externalRequests,0),discoveredFixtures:captures.reduce((n,x)=>n+x.fixtures.length,0),completeCoverageVerified:false,playByPlayCaptured:0,marketHistoryCaptured:0,databaseWrites:0,paidOddsApiRequests:0,executionEligible:false};
}
