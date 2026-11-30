/** Bounded public sports-market websocket reference probe. No authentication or orders. */
import {createHash,randomUUID} from 'node:crypto';
import {createReadOnlyRecorder} from '../src/lib/intelligence-core/readonly-stream-recorder.mjs';
const out={schema:'V288_PUBLIC_POLY_STREAM_PROBE_V1',venue:'POLYMARKET_GLOBAL',classification:'BOUNDED_PUBLIC_REFERENCE_ONLY',discoveryRequests:0,websocketConnections:0,marketIdentityCertified:false,executionEligible:false,calibrationEligible:false,fillEvidence:false,continuousStreamingCertified:false,paidOddsApiRequests:0,databaseWrites:0,reason:null,session:null};
const parse=x=>{try{return Array.isArray(x)?x:JSON.parse(x);}catch{return [];}};
let ws,recorder,heartbeat,deadline;
try{
 const candidates=[];
 out.discoveryPages=[];
 // Smaller pages keep the per-response safety cap intact.
 for(let offset=0;offset<20;offset+=5){
  const url='https://gamma-api.polymarket.com/events?active=true&closed=false&tag_slug=nba&limit=5&offset='+offset;
  out.discoveryRequests++;
  const response=await fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  out.discoveryStatus=response.status;
  if(!response.ok||!response.body){await response.body?.cancel();throw Error('DISCOVERY_HTTP_'+response.status);}
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>4_000_000){await reader.cancel();throw Error('DISCOVERY_TOO_LARGE');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  const raw=Buffer.concat(chunks),digest=createHash('sha256').update(raw).digest('hex');
  const events=JSON.parse(raw.toString('utf8'));if(!Array.isArray(events)||events.length>5)throw Error('INVALID_DISCOVERY_RESPONSE');
  out.discoveryPages.push({offset,bytes:raw.length,eventCount:events.length,sha256:digest});
  for(const e of events){if(typeof e.slug!=='string'||!/^nba-[a-z0-9]+-[a-z0-9]+-2026-\d{2}-\d{2}$/.test(e.slug)||e.closed!==false||!Array.isArray(e.markets))continue;
   for(const m of e.markets){const tokens=parse(m.clobTokenIds);if(m.slug!==e.slug||m.closed!==false||m.active!==true||m.enableOrderBook!==true||!Array.isArray(tokens)||tokens.length!==2||!tokens.every(x=>typeof x==='string'&&/^\d{1,78}$/.test(x)))continue;
    candidates.push({slug:e.slug,contractId:tokens[0]});}
  }
  if(candidates.length||events.length<5)break;
 }
 out.candidateCount=candidates.length;if(!candidates.length)throw Error('NO_ELIGIBLE_PUBLIC_NBA_MARKET');
 candidates.sort((a,b)=>a.slug.localeCompare(b.slug));const candidate=candidates[0];
 out.candidate=candidate;recorder=createReadOnlyRecorder({venue:out.venue,contractId:candidate.contractId,sessionId:randomUUID()});
 out.websocketConnections++;
 await new Promise(resolve=>{
  let finished=false;
  const finish=reason=>{if(finished)return;finished=true;clearTimeout(deadline);clearInterval(heartbeat);out.reason=reason;recorder.close(reason,Date.now());try{ws?.close();}catch{}resolve();};
  ws=new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
  deadline=setTimeout(()=>finish('BOUNDED_CAPTURE_ENDED'),22000);
  ws.addEventListener('open',()=>{if(finished)return;out.opened=true;ws.send(JSON.stringify({type:'market',assets_ids:[candidate.contractId]}));heartbeat=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send('PING');},10000);});
  ws.addEventListener('message',e=>{if(finished)return;if(typeof e.data!=='string'){finish('NON_TEXT_FRAME');return;}if(!recorder.ingest(e.data,Date.now()))finish('RECORDER_INVALIDATED');});
  ws.addEventListener('error',()=>finish('WEBSOCKET_ERROR'));
  ws.addEventListener('close',()=>finish('REMOTE_DISCONNECTED'));
 });
 out.session=recorder.report();
}catch(e){out.reason=String(e.message??'PROBE_FAILED').slice(0,120);if(recorder){recorder.close(out.reason,Date.now());out.session=recorder.report();}}
process.stdout.write(JSON.stringify(out,null,2)+'\n');
if(!out.session?.accepted)process.exitCode=1;
