/** Public retrospective reference capture, never executable market data. */
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {normalizePolyHistory,alignHistoricalActions} from '../src/lib/intelligence-core/historical-market-alignment.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const flags={marketIdentityCertified:false,marketAvailabilityVerified:false,calibrationEligible:false,executionEligible:false,fillEvidence:false};
const arr=x=>{if(Array.isArray(x))return x;try{const a=JSON.parse(x);return Array.isArray(a)?a:[];}catch{return [];}};
const time=x=>typeof x==='string'?Date.parse(x.replace(/([+-]\d{2})$/,'$1:00')):NaN;
const pin={'740777':'epl-bre-tot-2026-01-01','740780':'epl-cry-ful-2026-01-01','740781':'epl-liv-lee-2026-01-01','740788':'epl-bou-ars-2026-01-03','740795':'epl-bri-bur-2026-01-03'};
function clubName(name){return name.replace(/ FC$/,'');}
export function reviewedCandidates(b,g,old){
 const slug=pin[g.fixture.providerEventId],start=time(g.fixture.startAt),date=g.fixture.startAt.slice(0,10);
 if(!slug||b?.slug!==slug||time(b.startTime)!==start||!Array.isArray(b.markets)||b.markets.length>300||!Array.isArray(old.candidates)||old.candidates.length!==3||old.title!==b.title||!Array.isArray(g.teams)||g.teams.length!==2)return null;
 const names=String(b.title).split(' vs. ');if(names.length!==2||names.some((n,i)=>clubName(n)!==g.teams[i].name))return null;
 const [h,a]=names,roles=['HOME','DRAW','AWAY'],questions=['Will '+h+' win on '+date+'?','Will '+h+' vs. '+a+' end in a draw?','Will '+a+' win on '+date+'?'];
 const dateLabel=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long',day:'numeric',year:'numeric'}).format(start);
 const mapped=[],ids=new Set(),tokens=new Set();
 for(let i=0;i<3;i++){
  const role=roles[i],o=old.candidates.filter(c=>c.question===questions[i]);
  if(o.length!==1)return null;
  const matches=b.markets.filter(m=>String(m.id)===o[0].id&&m.slug===o[0].slug&&m.question===questions[i]);
  if(matches.length!==1)return null;
  const m=matches[0],out=arr(m.outcomes),t=arr(m.clobTokenIds),d=String(m.description??'');
  const predicate=role==='DRAW'?'If the game ends in a draw,':('If '+(role==='HOME'?h:a)+' wins,');
  const rules=['In the upcoming game, scheduled for '+dateLabel,predicate+' this market will resolve to "Yes".','Otherwise, this market will resolve to "No".','If the game is postponed, this market will remain open until the game has been completed.','If the game is canceled entirely, with no make-up game, this market will resolve '+(role==='DRAW'?'to "Yes".':'"No".'),'This market refers only to the outcome within the first 90 minutes of regular play plus stoppage time.'].join('\n');
  if(d!==rules||sha(d)!==o[0].rulesHash||m.sportsMarketType!=='moneyline'||m.closed!==true||time(m.gameStartTime)!==start||JSON.stringify(out)!=='["Yes","No"]'||t.length!==2||t.some(x=>typeof x!=='string'||!/^\d{1,78}$/.test(x)||tokens.has(x))||t[0]===t[1]||ids.has(String(m.id)))return null;
  ids.add(String(m.id));t.forEach(x=>tokens.add(x));mapped.push({role,marketId:String(m.id),slug:m.slug,yesToken:t[0],noToken:t[1],rulesHash:sha(d)});
 }
 return mapped;
}
async function get(url,receipts){
 const r=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
 const rec={url,status:r.status,receivedAt:new Date().toISOString()};receipts.push(rec);
 if(!r.ok){await r.body?.cancel();throw Error('HTTP_'+r.status);}
 if((r.url&&r.url!==url)||!r.body||!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel();throw Error('INVALID_RESPONSE');}
 const rd=r.body.getReader(),parts=[];let n=0;try{for(;;){const {done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>6000000){await rd.cancel();throw Error('BODY_TOO_LARGE');}parts.push(Buffer.from(value));}}finally{rd.releaseLock();}
 const raw=Buffer.concat(parts);rec.sha256=sha(raw);rec.bytes=n;return {body:JSON.parse(raw.toString('utf8')),receiptSha256:rec.sha256};
}
async function main(){
 const read=(path,digest)=>{const raw=fs.readFileSync(path);if(raw.length>8000000||sha(raw)!==digest)throw Error('SOURCE_DIGEST_MISMATCH');return JSON.parse(raw);};
 const a=read('epl-key-events.json','d1634156200b770ee2b0860878a6a9b782f3806655c9b0197470c0f1cf65d8a3'),m=read('epl-market-metadata.json','96aab6cf8344cc22e7b1d4047f47feafc98002bd6c477bcf9f8bf24bd9f85905');
 if(a.schema!=='EDGEFORCE_EPL_KEY_EVENT_REFERENCE_V1'||a.summary.goalsReconciledGames!==8||a.summary.keyEventRows!==132||m.schema!=='EDGEFORCE_EPL_MARKET_METADATA_V1'||m.summary.eventsWithMetadata!==5)throw Error('SOURCE_SCHEMA_MISMATCH');
 const results=[];let stopReason=null;
 function save(){
  const complete=results.filter(g=>g.observations.length===3&&g.observations.every(x=>x.points.length>0));
  const summary={schema:'EDGEFORCE_EPL_PRICE_REFERENCE_V1',selectedGames:5,attemptedGames:results.length,gamesWithCompleteThreeOutcomeHistory:complete.length,priceSamples:results.reduce((n,g)=>n+g.observations.reduce((a,b)=>a+b.points.length,0),0),matchedActionPricePairs:results.reduce((n,g)=>n+g.observations.reduce((a,b)=>a+b.alignment.matchedActions,0),0),requests:results.reduce((n,g)=>n+g.requests.length,0),stopReason,venue:'POLYMARKET_GLOBAL',...flags,paidOddsApiRequests:0,databaseWrites:0};
  const payload=JSON.stringify({schema:summary.schema,summary,results},null,2);fs.writeFileSync('epl-price-reference.json',payload);fs.writeFileSync('epl-price-summary.json',JSON.stringify({...summary,archiveSha256:sha(payload)},null,2));return summary;
 }
 for(const [eventId,slug] of Object.entries(pin)){
  const g=a.results.find(x=>x.fixture.providerEventId===eventId),old=m.results.find(x=>x.eventId===eventId);
  if(!g?.goalsReconciled||!old||JSON.stringify(g.fixture)!==JSON.stringify(old.fixture))throw Error('SOURCE_GAME_MISMATCH');
  const prior=old.responses.filter(x=>x.slug===slug&&x.status===200&&x.eventSlugMatches);
  if(prior.length!==1)throw Error('SOURCE_METADATA_MISSING');
  const row={eventId,fixture:g.fixture,requests:[],observations:[],candidates:null,reason:null,...flags};results.push(row);
  try{
   const meta=await get('https://gamma-api.polymarket.com/events/slug/'+slug,row.requests);
   const candidates=reviewedCandidates(meta.body,g,prior[0]);if(!candidates)throw Error('EXACT_METADATA_MISMATCH');
   row.candidates=candidates;
   const times=g.events.map(e=>Date.parse(e.wallClockAt)/1000),lo=Math.floor(Math.min(...times)/60)*60-60,hi=Math.ceil(Math.max(...times)/60)*60;
   if(!times.every(Number.isFinite)||hi<=lo||hi-lo>21600)throw Error('INVALID_EVENT_WINDOW');
   for(const c of candidates){
    const h=await get('https://clob.polymarket.com/prices-history?market='+c.yesToken+'&startTs='+lo+'&endTs='+hi+'&fidelity=1',row.requests);
    const mapping={venue:'POLYMARKET_GLOBAL',sport:'soccer-epl',eventId,contractId:c.yesToken,outcomeId:c.role,rulesHash:c.rulesHash,identityEvidenceHash:meta.receiptSha256,reviewStatus:'VERIFIED_EVENT_AND_RULES'};
    const n=normalizePolyHistory({mapping,start:lo,end:hi,...h});if(!n.ok)throw Error(n.reason);
    const al=alignHistoricalActions({mapping,actions:g.events,observations:n.observations});if(!al.ok)throw Error(al.reason);
    row.observations.push({role:c.role,contractId:c.yesToken,points:n.observations,alignment:al});
   }
   row.reason=row.observations.every(x=>x.points.length)?'THREE_OUTCOME_PRICE_REFERENCES_ONLY':'EMPTY_OUTCOME_HISTORY_UNVERIFIED';
  }catch(e){row.reason=String(e.message??'CAPTURE_FAILED').slice(0,120);if(['HTTP_401','HTTP_403','HTTP_429'].includes(row.reason))stopReason=row.reason;}
  save();if(stopReason)break;
 }
 console.log(JSON.stringify(save()));
}
if(process.argv[1]?.endsWith('epl-historical-market-references.mjs'))await main();
