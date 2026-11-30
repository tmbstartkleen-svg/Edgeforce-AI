/** Read-only CBB market-history capture, only from pinned reconciled source evidence. */
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {normalizePolyHistory,alignHistoricalActions} from '../src/lib/intelligence-core/historical-market-alignment.mjs';
import {exactCandidate,candidateDiagnostics} from './historical-market-expansion.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
const arr=x=>{try{const a=typeof x==='string'?JSON.parse(x):x;return Array.isArray(a)?a:[];}catch{return [];}};
const norm=x=>typeof x==='string'?x.trim().replace(/\s+/g,' ').toLowerCase():'';
const flags={calibrationEligible:false,executionEligible:false,liveAvailabilityVerified:false,fillEvidence:false,completeCoverageVerified:false};
const candidates=[
 {eventId:'401814526',slug:'cbb-toledo-kentst-2026-01-16',away:'Toledo Rockets',home:'Kent State Golden Flashes',awayId:'2649',homeId:'2309',startAt:'2026-01-16T23:30:00.000Z',awayScore:84,homeScore:87,n:536,first:'2026-01-16T23:35:50.000Z',last:'2026-01-17T01:50:16.000Z',timeLabel:'6:30 PM'},
 {eventId:'401822903',slug:'cbb-creigh-prov-2026-01-16',away:'Creighton Bluejays',home:'Providence Friars',awayId:'156',homeId:'2507',startAt:'2026-01-16T23:30:00.000Z',awayScore:88,homeScore:93,n:561,first:'2026-01-16T23:32:05.000Z',last:'2026-01-17T01:52:13.000Z',timeLabel:'6:30 PM'},
 {eventId:'401822902',slug:'cbb-marq-depaul-2026-01-16',away:'Marquette Golden Eagles',home:'DePaul Blue Demons',awayId:'269',homeId:'305',startAt:'2026-01-17T01:30:00.000Z',awayScore:75,homeScore:80,n:391,first:'2026-01-17T01:43:26.000Z',last:'2026-01-17T03:44:00.000Z',timeLabel:'8:30 PM'}
];
const raw=fs.readFileSync(process.argv[2]);
if(raw.length>16000000||hash(raw)!=='f13b9c3d4e0337cd32cd501f4b90e408f8d9c5f3e35750d6be655516b01dfbe0')throw Error('SOURCE_DIGEST_MISMATCH');
const archive=JSON.parse(raw);
if(archive.schema!=='EDGEFORCE_BASKETBALL_EVIDENCE_BATCH2_V1')throw Error('SOURCE_SCHEMA_MISMATCH');
let requests=0,stopReason=null;
const results=[];
async function get(url,receipts){
 if(requests>=12)throw Error('REQUEST_BUDGET');
 requests++;
 const receipt={url,attemptedAt:new Date().toISOString(),status:null,receivedAt:null};receipts.push(receipt);
 let res;try{res=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});}catch(e){receipt.failure='NETWORK_OR_TIMEOUT';throw Error('NETWORK_OR_TIMEOUT');}
 receipt.status=res.status;receipt.receivedAt=new Date().toISOString();
 if(!res.ok){await res.body?.cancel();throw Error('HTTP_'+res.status);}
 if(!res.body||(res.url&&res.url!==url)||!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();throw Error('INVALID_RESPONSE');}
 const reader=res.body.getReader(),parts=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>6000000){await reader.cancel();throw Error('RESPONSE_TOO_LARGE');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
 const b=Buffer.concat(parts);receipt.sha256=hash(b);receipt.bytes=size;
 return {body:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b)),receiptSha256:receipt.sha256};
}
function save(){
 const summary={schema:'EDGEFORCE_CBB_PRICE_REFERENCE_V1',sourceActionArtifact:15366695144,sourceActionSha256:hash(raw),attemptedGames:results.length,exactMoneylineMappings:results.filter(g=>g.mapping).length,gamesWithBothPriceSeries:results.filter(g=>g.observations.length===2&&g.observations.every(o=>o.points.length>0)).length,priceSamples:results.reduce((n,g)=>n+g.observations.reduce((a,o)=>a+o.points.length,0),0),matchedPairs:results.reduce((n,g)=>n+g.observations.reduce((a,o)=>a+o.alignment.matchedActions,0),0),requests,stopReason,paidOddsApiRequests:0,databaseWrites:0,...flags};
 const b=JSON.stringify({schema:summary.schema,summary,results},null,2);
 fs.writeFileSync('cbb-price-reference.json',b);fs.writeFileSync('cbb-price-summary.json',JSON.stringify({...summary,archiveSha256:hash(b)},null,2));return summary;
}
for(const c of candidates){
 const g={candidate:c,requests:[],mapping:null,contractDiagnostics:null,observations:[],reason:null,...flags};results.push(g);
 try{
  const matches=archive.results.filter(x=>x.fixture?.sport==='ncaab'&&x.fixture.providerEventId===c.eventId&&x.action?.ok&&x.action.finalScoreReconciles&&x.box?.ok&&x.box.pointsReconciled);
  if(matches.length!==1)throw Error('PINNED_ACTION_IDENTITY');
  const x=matches[0],f=x.fixture,actions=x.action.actions;
  if(f.homeId!==c.homeId||f.awayId!==c.awayId||f.startAt!==c.startAt||f.providerReportsCompleted!==true||f.providerStatus!=='STATUS_FINAL'||actions.length!==c.n||new Set(actions.map(a=>a.playId)).size!==c.n||actions.some(a=>a.eventId!==c.eventId||a.wallClockKind!=='PROVIDER_REPORTED_ACTION_TIME'||!Number.isFinite(Date.parse(a.wallClockAt))))throw Error('PINNED_ACTION_MISMATCH');
  const lastAction=actions.at(-1);
  if(lastAction.homeScore!==c.homeScore||lastAction.awayScore!==c.awayScore)throw Error('ARCHIVE_FINAL_SCORE_MISMATCH');
  const times=actions.map(a=>Date.parse(a.wallClockAt)).sort((a,b)=>a-b);
  if(new Date(times[0]).toISOString()!==c.first||new Date(times.at(-1)).toISOString()!==c.last)throw Error('ACTION_WINDOW_MISMATCH');
  const e=await get('https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary?event='+c.eventId,g.requests);
  const h=e.body?.header,comp=h?.competitions;
  if(h?.id!==c.eventId||!Array.isArray(comp)||comp.length!==1||comp[0].id!==f.providerCompetitionId||comp[0].status?.type?.name!=='STATUS_FINAL'||comp[0].status?.type?.completed!==true||!Array.isArray(comp[0].competitors)||comp[0].competitors.length!==2)throw Error('ESPN_IDENTITY_MISMATCH');
  for(const side of ['away','home']){
   const t=comp[0].competitors.find(y=>y.homeAway===side);
   if(t?.team?.id!==c[side+'Id']||![t.team.displayName,t.team.location+' '+t.team.name].some(v=>norm(v)===norm(c[side]))||String(t.score)!==String(c[side+'Score']))throw Error('TEAM_OR_FINAL_SCORE_MISMATCH');
  }
  const meta=await get('https://gamma-api.polymarket.com/events/slug/'+c.slug,g.requests);
  const criteria={slug:c.slug,teams:[{name:c.away},{name:c.home}],dateLabel:'January 16',timeLabel:c.timeLabel};
  const diagnostic=candidateDiagnostics(meta.body,criteria);
  g.contractDiagnostics={eventSlugMatches:diagnostic.eventSlugMatches,marketCount:diagnostic.marketCount,exactSlugCount:diagnostic.exactSlugCount??null,checks:diagnostic.checks.map(({marketId,slug,outcomes,descriptionSha256,predicates,failed})=>({marketId,slug,outcomes,descriptionSha256,predicates,failed}))};
  const m=exactCandidate(meta.body,criteria);
  if(!m||m.sportsMarketType!=='moneyline')throw Error('EXACT_MONEYLINE_NOT_VERIFIED');
  const rules=norm(m.description);
  const expected=order=>norm('In the upcoming CBB game, scheduled for January 16 at '+c.timeLabel+' ET: '+order.map(k=>'If the '+c[k]+' win, the market will resolve to "'+c[k]+'".').join(' ')+' If the game is postponed, this market will remain open until the game has been completed. If the game is canceled entirely, with no make-up game, this market will resolve 50-50. The result will be determined based on the final score including any overtime periods.');
  if(rules!==expected(['away','home'])&&rules!==expected(['home','away']))throw Error('EXACT_SETTLEMENT_RULES_NOT_VERIFIED');
  const tokens=arr(m.clobTokenIds),labels=arr(m.outcomes);
  if(!/^\d+$/.test(String(m.id))||tokens.length!==2||labels.length!==2||new Set(tokens).size!==2)throw Error('TOKEN_IDENTITY_MISMATCH');
  g.mapping={marketId:String(m.id),slug:c.slug,labels,tokens,rulesHash:hash(m.description),identityEvidenceHash:meta.receiptSha256,sourceTeamReceipt:e.receiptSha256};
  const lo=Math.floor(times[0]/60000)*60-60,hi=Math.ceil(times.at(-1)/60000)*60;
  g.historyWindow={startUnix:lo,endUnix:hi,classification:'OBSERVED_ACTION_WINDOW_WITH_ONE_MINUTE_LEAD_IN',pregameCoverageVerified:false};
  for(let i=0;i<2;i++){
   const role=norm(labels[i])===norm(c.away)?'AWAY':norm(labels[i])===norm(c.home)?'HOME':null;
   if(!role)throw Error('OUTCOME_ROLE_MISMATCH');
   const mapping={venue:'POLYMARKET_GLOBAL',sport:'ncaab',eventId:c.eventId,contractId:tokens[i],outcomeId:role,rulesHash:g.mapping.rulesHash,identityEvidenceHash:g.mapping.identityEvidenceHash,reviewStatus:'VERIFIED_EVENT_AND_RULES'};
   const p=await get('https://clob.polymarket.com/prices-history?market='+tokens[i]+'&startTs='+lo+'&endTs='+hi+'&fidelity=1',g.requests);
   const n=normalizePolyHistory({mapping,start:lo,end:hi,...p});
   if(!n.ok)throw Error(n.reason);
   const alignment=alignHistoricalActions({mapping,actions,observations:n.observations});
   if(!alignment.ok)throw Error(alignment.reason);
   g.observations.push({role,contractId:tokens[i],points:n.observations,alignment});
  }
  g.reason=g.observations.every(o=>o.points.length>0)?'RETROSPECTIVE_REFERENCE_ONLY':'EMPTY_OR_PARTIAL_HISTORY';
 }catch(e){g.reason=String(e.message??'CAPTURE_FAILED').slice(0,100);if(['HTTP_401','HTTP_403','HTTP_429','REQUEST_BUDGET','NETWORK_OR_TIMEOUT'].includes(g.reason))stopReason=g.reason;}
 save();if(stopReason)break;
}
const summary=save();console.log(JSON.stringify(summary));
if(summary.requests>12)throw Error('REQUEST_BUDGET_EXCEEDED');
