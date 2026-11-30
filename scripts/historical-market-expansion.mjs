/** Bounded public market-history research only. No executable quotes or fill claims. */
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {normalizePolyHistory,alignHistoricalActions} from '../src/lib/intelligence-core/historical-market-alignment.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const arr=x=>{if(Array.isArray(x))return x;if(typeof x==='string'){try{const y=JSON.parse(x);return Array.isArray(y)?y:[];}catch{}}return [];};
const clean=x=>String(x??'').trim().toLowerCase();
const escaped=x=>x.replace(/[.*+?^$\u007b\u007d()|[\]\\]/g,'\\$&');
const word=(s,x)=>new RegExp('\\b'+escaped(x)+'\\b','i').test(s);
// Both "7:00PM" and "7:00 PM" express the same scheduled Eastern time.
function scheduledEasternTime(description,dateLabel,timeLabel){
 const t=/^([1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)$/i.exec(timeLabel);
 if(!t)return false;
 const exact=new RegExp('\\b'+escaped(dateLabel)+'(?:\\s+at\\s+|,\\s*)'+escaped(t[1])+':'+t[2]+'\\s*'+t[3]+'\\s+(?:ET|EST|EDT)\\b','i');
 return exact.test(description);
}
const flags={marketIdentityCertified:false,marketAvailabilityVerified:false,calibrationEligible:false,executionEligible:false,fillEvidence:false};
const alias={gs:'gsw',no:'nop',ny:'nyk',sa:'sas',utah:'uta',wsh:'was'};
export function candidateDiagnostics(body,{slug,teams,dateLabel,timeLabel}){
 if(body?.slug!==slug||!Array.isArray(body.markets)||body.markets.length>300)return {eventSlugMatches:body?.slug===slug,marketCount:Array.isArray(body?.markets)?body.markets.length:null,checks:[]};
 const checks=body.markets.filter(m=>m.slug===slug).slice(0,12).map(m=>{
  const o=arr(m.outcomes),t=arr(m.clobTokenIds),d=String(m.description??'');
  const predicates={closed:m.closed===true,binary:o.length===2,uniqueTokens:t.length===2&&new Set(t).size===2&&t.every(x=>typeof x==='string'&&/^\d{1,78}$/.test(x)),teamLabels:teams.every(x=>o.filter(y=>clean(y)===clean(x.name)).length===1),date:word(d,dateLabel),time:scheduledEasternTime(d,dateLabel,timeLabel),timezone:/\b(?:ET|EST|EDT)\b/i.test(d),overtime:/overtime/i.test(d),cancel:/cancel/i.test(d),postpone:/postpon/i.test(d),split:/50[\s-]*50/.test(d),winRules:teams.every(x=>new RegExp('\\b'+escaped(x.name)+'\\s+win','i').test(d))};
  return {marketId:String(m.id??'').slice(0,80),slug:String(m.slug??'').slice(0,120),outcomes:o.map(x=>String(x).slice(0,80)).slice(0,4),description:d.slice(0,1800),descriptionSha256:sha(d),predicates,failed:Object.keys(predicates).filter(k=>!predicates[k])};
 });
 return {eventSlugMatches:true,marketCount:body.markets.length,exactSlugCount:body.markets.filter(m=>m.slug===slug).length,checks};
}
export function exactCandidate(body,criteria){
 const d=candidateDiagnostics(body,criteria);
 if(!d.eventSlugMatches||d.exactSlugCount>12)return null;
 const accepted=d.checks.filter(x=>x.failed.length===0);
 if(accepted.length!==1)return null;
 const matches=body.markets.filter(m=>m.slug===criteria.slug&&String(m.id??'').slice(0,80)===accepted[0].marketId);
 return matches.length===1?matches[0]:null;
}
async function get(url,receipts){
 const r=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
 const rec={url,status:r.status,receivedAt:new Date().toISOString()};receipts.push(rec);
 if(!r.ok){await r.body?.cancel();throw Error('HTTP_'+r.status);}
 if((r.url&&r.url!==url)||!r.body||!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(r.headers.get('content-type')||'')){await r.body?.cancel();throw Error('INVALID_RESPONSE');}
 const rd=r.body.getReader(),parts=[];let n=0;
 try{for(;;){const {done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>6000000){await rd.cancel();throw Error('BODY_TOO_LARGE');}parts.push(Buffer.from(value));}}finally{rd.releaseLock();}
 const raw=Buffer.concat(parts);rec.sha256=sha(raw);rec.bytes=raw.length;
 return {body:JSON.parse(raw.toString('utf8')),receiptSha256:rec.sha256};
}
function identity(body,f){
 const h=body?.header,c=h?.competitions;
 if(h?.id!==f.providerEventId||!Array.isArray(c)||c.length!==1||c[0].id!==f.providerCompetitionId||c[0].status?.type?.name!=='STATUS_FINAL'||c[0].status?.type?.completed!==true)throw Error('ESPN_IDENTITY_MISMATCH');
 const teams=['away','home'].map(side=>{
  const x=c[0].competitors?.find(x=>x.homeAway===side&&x.team?.id===(side==='home'?f.homeId:f.awayId));
  const raw=clean(x?.team?.abbreviation),name=x?.team?.name;
  if(!/^[a-z]{2,4}$/.test(raw)||typeof name!=='string'||!/^[A-Za-z0-9 ]{2,30}$/.test(name))throw Error('TEAM_LABEL_UNVERIFIED');
  return {code:alias[raw]??raw,name,id:x.team.id};
 });
 if(teams[0].code===teams[1].code)throw Error('TEAM_CODE_COLLISION');
 return teams;
}
const main=async()=>{
 const path=process.argv[2];if(!path||fs.statSync(path).size>16000000)throw Error('INVALID_ARCHIVE');
 const raw=fs.readFileSync(path);
 if(sha(raw)!=='f13b9c3d4e0337cd32cd501f4b90e408f8d9c5f3e35750d6be655516b01dfbe0')throw Error('UNEXPECTED_ACTION_ARCHIVE_DIGEST');
 const archive=JSON.parse(raw);
 if(archive.schema!=='EDGEFORCE_BASKETBALL_EVIDENCE_BATCH2_V1')throw Error('INVALID_SCHEMA');
 const candidates=archive.results.filter(x=>x.fixture?.sport==='nba'&&x.action?.ok&&x.action.finalScoreReconciles&&x.box?.ok&&x.box.pointsReconciled);
 if(candidates.length!==6)throw Error('EXPECTED_SIX_NBA_GAMES');
 const results=[];let stopReason=null;
 function save(){
  const successful=results.filter(x=>x.observations.some(y=>y.points.length));
  const summary={schema:'EDGEFORCE_MARKET_HISTORY_EXPANSION_V1',selectedGames:6,attemptedGames:results.length,gamesWithPriceReferences:successful.length,priceSamples:results.reduce((n,x)=>n+x.observations.reduce((a,b)=>a+b.points.length,0),0),matchedActionPricePairs:results.reduce((n,x)=>n+x.observations.reduce((a,b)=>a+(b.alignment.matchedActions??0),0),0),requests:results.reduce((n,x)=>n+x.requests.length,0),stopReason,venue:'POLYMARKET_GLOBAL',...flags,paidOddsApiRequests:0,databaseWrites:0};
  const payload=JSON.stringify({schema:summary.schema,summary,results},null,2);
  fs.writeFileSync('market-history-expansion.json',payload);
  fs.writeFileSync('market-history-summary.json',JSON.stringify({...summary,archiveSha256:sha(payload)},null,2));
  return summary;
 }
 for(const x of candidates){
  const f=x.fixture,eventId=f.providerEventId,game={eventId,fixture:f,requests:[],observations:[],candidate:null,diagnostics:[],reason:null,...flags};results.push(game);
  try{
   const source=await get('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event='+eventId,game.requests),teams=identity(source.body,f);
   const start=Date.parse(f.startAt),dateParts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(start);
   const part=k=>dateParts.find(x=>x.type===k).value;
   const date=part('year')+'-'+part('month')+'-'+part('day');
   const dateLabel=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'long',day:'numeric'}).format(start);
   const timeLabel=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',hour12:true}).format(start);
   const slugs=['nba-'+teams[0].code+'-'+teams[1].code+'-'+date,'nba-'+teams[1].code+'-'+teams[0].code+'-'+date];
   game.expectedIdentity={teams,dateLabel,timeLabel,slugs};
   const matches=[];
   for(const slug of slugs){
    try{const meta=await get('https://gamma-api.polymarket.com/events/slug/'+slug,game.requests),m=exactCandidate(meta.body,{slug,teams,dateLabel,timeLabel});game.diagnostics.push({slug,receiptSha256:meta.receiptSha256,...candidateDiagnostics(meta.body,{slug,teams,dateLabel,timeLabel})});if(m)matches.push({m,slug,receipt:meta.receiptSha256});}
    catch(e){if(e.message!=='HTTP_404')throw e;}
   }
   if(matches.length!==1)throw Error('EXACT_CONTRACT_CANDIDATE_NOT_UNIQUE');
   const {m,slug,receipt}=matches[0],o=arr(m.outcomes),tokens=arr(m.clobTokenIds);
   game.candidate={slug,marketId:m.id,outcomes:o,tokens,rulesHash:sha(String(m.description)),identityEvidenceHash:receipt,sourceTeamReceipt:source.receiptSha256};
   const times=x.action.actions.map(a=>Date.parse(a.wallClockAt)/1000);
   if(times.some(t=>!Number.isFinite(t)||t<start/1000-900||t>start/1000+21600))throw Error('ACTION_CLOCK_WINDOW_MISMATCH');
   const lo=Math.floor(Math.min(...times)/60)*60-60,hi=Math.ceil(Math.max(...times)/60)*60;
   for(let i=0;i<o.length;i++){
    const h=await get('https://clob.polymarket.com/prices-history?market='+tokens[i]+'&startTs='+lo+'&endTs='+hi+'&fidelity=1',game.requests);
    const mapping={venue:'POLYMARKET_GLOBAL',sport:'nba',eventId,contractId:tokens[i],outcomeId:o[i],rulesHash:game.candidate.rulesHash,identityEvidenceHash:receipt,reviewStatus:'VERIFIED_EVENT_AND_RULES'};
    const n=normalizePolyHistory({mapping,start:lo,end:hi,...h});if(!n.ok)throw Error(n.reason);
    const alignment=alignHistoricalActions({mapping,actions:x.action.actions,observations:n.observations});if(!alignment.ok)throw Error(alignment.reason);
    game.observations.push({outcome:o[i],contractId:tokens[i],points:n.observations,alignment});
   }
   game.reason=game.observations.some(y=>y.points.length)?'HISTORICAL_PRICE_REFERENCES':'EMPTY_HISTORY_UNVERIFIED';
  }catch(e){game.reason=String(e.message??'CAPTURE_FAILED').slice(0,120);if(['HTTP_401','HTTP_403','HTTP_429'].includes(game.reason))stopReason=game.reason;}
  save();if(stopReason)break;
 }
 const report=save();console.log(JSON.stringify(report));if(report.requests>30)throw Error('REQUEST_BUDGET_EXCEEDED');
};
if(process.argv[1]&&process.argv[1].endsWith('historical-market-expansion.mjs'))await main();
