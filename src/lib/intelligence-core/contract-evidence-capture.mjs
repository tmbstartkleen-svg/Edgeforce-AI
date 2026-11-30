/** Explicit public detail capture. Two bounded GETs at most, no credentials or retries.
 * Capture time is local receipt time, not a venue quote timestamp.
 * Raw response text is retained; never infer fixture equivalence from market titles.
 */
import {createHash} from 'node:crypto';
const LIMIT=1000000;
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const ticker=x=>typeof x==='string'&&/^[A-Z0-9_-]{1,120}$/.test(x);
const slug=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,239}$/.test(x);
async function boundedText(r){
 if(Number(r.headers.get('content-length')||0)>LIMIT){await r.body?.cancel();throw Error('RESPONSE_TOO_LARGE');}
 if(!r.body)throw Error('EMPTY_RESPONSE');
 const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 let bytes=0,text='';
 try{while(true){
  const {done,value}=await reader.read();if(done)break;
  bytes+=value.byteLength;if(bytes>LIMIT){await reader.cancel();throw Error('RESPONSE_TOO_LARGE');}
  text+=decoder.decode(value,{stream:true});
 }return text+decoder.decode();}finally{reader.releaseLock();}
}
async function capture(venue,url,check,fetchImpl,clock){
 try{
  const r=await fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(8000)});
  if(!r.ok){await r.body?.cancel();return {ok:false,venue,reason:'HTTP_'+r.status};}
  if(r.url&&r.url!==url){await r.body?.cancel();return {ok:false,venue,reason:'UNEXPECTED_RESPONSE_URL'};}
  const rawJson=await boundedText(r);
  let body;try{body=JSON.parse(rawJson)}catch{return {ok:false,venue,reason:'INVALID_JSON'}}
  const identity=check(body);
  if(!identity)return {ok:false,venue,reason:'REQUESTED_IDENTITY_NOT_CONFIRMED'};
  const observedAt=new Date(clock()).toISOString();
  return {ok:true,venue,identity,archive:{venue,sourceUrl:url,observedAt,rawJson,payloadSha256:sha(rawJson),observationTimeKind:'LOCAL_RECEIPT_TIME'},settlementReviewed:false};
 }catch(e){return {ok:false,venue,reason:e instanceof Error&&['RESPONSE_TOO_LARGE','EMPTY_RESPONSE'].includes(e.message)?e.message:'CAPTURE_FAILED'};}
}
export async function captureContractEvidence({kalshiTicker,polyEventSlug,polyMarketSlug,fetchImpl=fetch,clock=Date.now}={}){
 if(!ticker(kalshiTicker)||!slug(polyEventSlug)||!slug(polyMarketSlug)||typeof fetchImpl!=='function'||typeof clock!=='function')throw Error('EXACT_VENUE_IDENTIFIERS_REQUIRED');
 const kUrl='https://external-api.kalshi.com/trade-api/v2/markets/'+encodeURIComponent(kalshiTicker);
 const pUrl='https://gateway.polymarket.us/v1/events/slug/'+encodeURIComponent(polyEventSlug);
 const results=await Promise.all([
  capture('kalshi',kUrl,b=>{
   const m=b?.market;
   if(m?.ticker!==kalshiTicker||!ticker(m.event_ticker)||m.market_type!=='binary')return null;
   return {contractId:m.ticker,sourceEventId:m.event_ticker,documentedRuleFields:['rules_primary','rules_secondary'].filter(k=>typeof m[k]==='string'&&m[k].trim())};
  },fetchImpl,clock),
  capture('polymarket_us',pUrl,b=>{
   const e=b?.event;if(e?.slug!==polyEventSlug||!Array.isArray(e.markets))return null;
   const m=e.markets.filter(x=>x?.slug===polyMarketSlug);if(m.length!==1)return null;
   return {contractId:m[0].slug,sourceEventId:e.slug,marketFieldNames:Object.keys(m[0]).sort(),ruleFieldSchemaVerified:false};
  },fetchImpl,clock)
 ]);
 return {schema:'EDGEFORCE_CONTRACT_CAPTURE_V1',complete:results.every(r=>r.ok),results,externalRequestAttempts:2,automaticRetries:0,paidOddsApiRequests:0,fixtureEquivalenceCertified:false,settlementEquivalenceCertified:false,executionEligible:false};
}
