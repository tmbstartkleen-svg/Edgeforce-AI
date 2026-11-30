/** Bounded public historical source probe, one known NBA fixture, no order entry. */
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {normalizePolyHistory,alignHistoricalActions} from '../src/lib/intelligence-core/historical-market-alignment.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const eventId='401810327',slug='nba-mia-det-2026-01-01',start=1767312000; // 2026-01-02 00:00 UTC
const path=process.argv[2];if(!path||fs.statSync(path).size>8*1024*1024)throw Error('INVALID_ACTION_ARCHIVE');
const a=JSON.parse(fs.readFileSync(path,'utf8'));
if(a.schema!=='V280_BASKETBALL_ACTION_PROBE_V1')throw Error('INVALID_ACTION_SCHEMA');
const game=a.results?.find(x=>x.sport==='nba'&&x.eventId===eventId&&x.ok===true&&x.finalScoreReconciles===true);
if(!game||!Array.isArray(game.actions)||game.actions.length!==487||game.actions.some(x=>x.eventId!==eventId))throw Error('FIXTURE_ACTION_EVIDENCE_MISSING');
const result={schema:'V281_PUBLIC_MARKET_HISTORY_PROBE_V1',venue:'POLYMARKET_GLOBAL',eventId,slug,requests:[],marketCandidates:[],observations:[],alignment:null,marketIdentityCertified:false,marketAvailabilityVerified:false,calibrationEligible:false,executionEligible:false,paidOddsApiRequests:0,databaseWrites:0,reason:null};
async function get(url){
 const r=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
 const rec={url,status:r.status,receivedAt:new Date().toISOString()};result.requests.push(rec);
 if(!r.ok){await r.body?.cancel();throw Error('HTTP_'+r.status);}
 if(r.url&&r.url!==url){await r.body?.cancel();throw Error('UNEXPECTED_RESPONSE_URL');}
 if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(r.headers.get('content-type')||'')||!r.body){await r.body?.cancel();throw Error('INVALID_BODY');}
 const rd=r.body.getReader(),chunks=[];let n=0;
 try{for(;;){const {done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>3_000_000){await rd.cancel();throw Error('BODY_TOO_LARGE');}chunks.push(Buffer.from(value));}}finally{rd.releaseLock();}
 const raw=Buffer.concat(chunks);rec.sha256=sha(raw);rec.bytes=raw.length;return {body:JSON.parse(raw.toString('utf8')),receiptSha256:rec.sha256};
}
const arr=x=>{if(Array.isArray(x))return x;if(typeof x==='string'){try{const y=JSON.parse(x);return Array.isArray(y)?y:[];}catch{}}return [];};
try{
 const {body,receiptSha256}=await get('https://gamma-api.polymarket.com/events/slug/'+slug);
 if(body.slug!==slug||!Array.isArray(body.markets)||body.markets.length>300)throw Error('UNEXPECTED_EVENT_METADATA');
 const candidates=body.markets.filter(m=>{
 const o=arr(m.outcomes),tokens=arr(m.clobTokenIds),d=String(m.description??'');
 return m.slug===slug&&m.closed===true&&o.length===2&&o.includes('Heat')&&o.includes('Pistons')&&tokens.length===2&&new Set(tokens).size===2&&tokens.every(t=>typeof t==='string'&&/^\d{1,78}$/.test(t))&&/January 1/i.test(d)&&/7:00\s*PM\s*ET/i.test(d)&&/overtime/i.test(d)&&/cancel/i.test(d)&&/postpon/i.test(d)&&/50[\s-]*50/.test(d)&&/Heat win/i.test(d)&&/Pistons win/i.test(d);
 });
 result.marketCandidates=candidates.map(m=>({marketId:m.id,slug:m.slug,outcomes:arr(m.outcomes),tokens:arr(m.clobTokenIds),rulesHash:sha(String(m.description)),identityEvidenceHash:receiptSha256}));
 if(candidates.length!==1)throw Error('EXACT_MONEYLINE_CANDIDATE_NOT_UNIQUE');
 const m=candidates[0],outcomes=arr(m.outcomes),tokens=arr(m.clobTokenIds);
 const times=game.actions.map(x=>Date.parse(x.wallClockAt)/1000);
 if(times.some(t=>!Number.isFinite(t)||t<start-900||t>start+21600))throw Error('ACTION_CLOCK_WINDOW_MISMATCH');
 const lo=Math.floor(Math.min(...times)/60)*60-60,hi=Math.ceil(Math.max(...times)/60)*60;
 for(const outcome of ['Heat','Pistons']){
  const contractId=tokens[outcomes.indexOf(outcome)];
  const url='https://clob.polymarket.com/prices-history?market='+contractId+'&startTs='+lo+'&endTs='+hi+'&fidelity=1';
  const h=await get(url);
  // Evidence reference only: candidate passes strict metadata shape, not source-rights or independent identity certification.
  const mapping={venue:'POLYMARKET_GLOBAL',sport:'nba',eventId,contractId,outcomeId:outcome,rulesHash:sha(String(m.description)),identityEvidenceHash:receiptSha256,reviewStatus:'VERIFIED_EVENT_AND_RULES'};
  const normalized=normalizePolyHistory({mapping,start:lo,end:hi,...h});
  if(!normalized.ok)throw Error(normalized.reason);
  const alignment=alignHistoricalActions({mapping,actions:game.actions,observations:normalized.observations});
  result.observations.push({outcome,contractId,points:normalized.observations,reason:normalized.reason,alignment});
 }
 result.reason=result.observations.some(x=>x.points.length)?'HISTORICAL_PRICE_REFERENCE_CAPTURED':'EMPTY_PRICE_HISTORY_NOT_CERTIFIED';
}catch(e){result.reason=String(e.message??'PROBE_FAILED').slice(0,150);}
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.reason!=='HISTORICAL_PRICE_REFERENCE_CAPTURED')process.exitCode=1;
