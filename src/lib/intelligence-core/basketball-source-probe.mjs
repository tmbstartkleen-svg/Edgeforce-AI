/** One public scoreboard request; no database, credentials, odds, or execution. */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
import {buildFixtureIdentityEvidence,buildBasketballScoreEvidence} from './archived-fixture-evidence.mjs';
const MAX_BYTES=250000;
const sha=x=>createHash('sha256').update(x).digest('hex');
const source=scoreboardSource('nba');
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
export function easternDate(now){
 if(!Number.isFinite(now))throw Error('INVALID_CLOCK');
 const p=Object.fromEntries(eastern.formatToParts(new Date(now)).map(x=>[x.type,x.value]));
 return p.year+p.month+p.day;
}
async function bounded(response){
 if(Number(response.headers.get('content-length')||0)>MAX_BYTES){await response.body?.cancel();throw Error('RESPONSE_TOO_LARGE');}
 if(!response.body)throw Error('EMPTY_RESPONSE');
 const reader=response.body.getReader(),parts=[];let length=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>MAX_BYTES){await reader.cancel();throw Error('RESPONSE_TOO_LARGE');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
 return Buffer.concat(parts);
}
export function completedEasternDates(now,count=14){
 if(!Number.isSafeInteger(count)||count<1||count>28)throw Error('INVALID_BACKFILL_LIMIT');
 const today=easternDate(now),midnight=Date.parse(today.slice(0,4)+'-'+today.slice(4,6)+'-'+today.slice(6,8)+'T00:00:00Z');
 return Array.from({length:count},(_,i)=>new Date(midnight-(i+1)*86400000).toISOString().slice(0,10).replaceAll('-',''));
}
export async function probeBasketballSource({fetchImpl=fetch,clock=Date.now,requestedDate}={}){
 const started=clock(),today=easternDate(started),date=requestedDate??today;
 if(date!==today&&!completedEasternDates(started,28).includes(date))return {ok:false,reason:'DATE_OUTSIDE_BOUNDED_WINDOW',externalRequestAttempts:0,databaseWrites:0,rows:[]};
 const sourceUrl=source.endpoint+'?dates='+date;
 const base={schema:'NBA_PUBLIC_SCOREBOARD_PROBE_V1',sourceUrl,requestedEasternDate:date,externalRequestAttempts:1,automaticRetries:0,paidOddsApiRequests:0,databaseWrites:0,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,calibrationEligible:false,executionEligible:false};
 const fail=reason=>({...base,ok:false,reason,rows:[]});
 try{
  const response=await fetchImpl(sourceUrl,{method:'GET',redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(!response.ok){await response.body?.cancel();return fail('HTTP_'+response.status);}
  if(response.url&&response.url!==sourceUrl){await response.body?.cancel();return fail('UNEXPECTED_RESPONSE_URL');}
  if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(response.headers.get('content-type')||'')){await response.body?.cancel();return fail('UNEXPECTED_CONTENT_TYPE');}
  const bytes=await bounded(response),received=clock();
  if(!Number.isFinite(received)||received<started)return fail('INVALID_RECEIPT_CLOCK');
  const observedAt=new Date(received).toISOString();
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{return fail('INVALID_JSON');}
  if(!Array.isArray(body?.events)||body.events.length>100)return fail('INVALID_EVENT_ARRAY');
  const ids=new Set(),rows=[];let rejected=0,scheduled=0,final=0;
  for(const event of body.events){
   const fixture=buildFixtureIdentityEvidence(event,'nba'),basketball=buildBasketballScoreEvidence(event,'nba');
   if(!fixture||!basketball){rejected++;continue;}
   if(easternDate(Date.parse(event.date))!==date){rejected++;continue;}
   if(ids.has(event.id))return fail('DUPLICATE_EVENT_ID');
   ids.add(event.id);
   if(basketball.status.completed){if(Date.parse(event.date)>=received){rejected++;continue;}final++;}
   else{if(date!==today||Date.parse(event.date)<=received){rejected++;continue;}scheduled++;}
   const payload=JSON.stringify({fixtureIdentityEvidence:fixture,basketballScoreEvidence:basketball});
   rows.push({source_id:source.sourceId,upstream_id:source.upstreamId,event_id:event.id,observation_kind:'score',observed_at:observedAt,payload,payload_hash:sha(payload)});
  }
  return {...base,ok:rows.length>0,reason:rows.length?'SOURCE_SHAPED_OBSERVATIONS_CAPTURED':'NO_ELIGIBLE_FIXTURE_OR_FINAL',observedAt,rawResponseSha256:sha(bytes),rawResponseBytes:bytes.length,returnedEvents:body.events.length,rejectedEvents:rejected,scheduled,final,rows};
 }catch(e){return fail(e instanceof Error&&['RESPONSE_TOO_LARGE','EMPTY_RESPONSE'].includes(e.message)?e.message:'CAPTURE_FAILED');}
}
