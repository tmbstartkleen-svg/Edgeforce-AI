/** V280 historical basketball action references. Game clock != real-time market clock. */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
const lanes=new Set(['nba','ncaab','wnba']), id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const MAX=4_000_000;
const integer=(x,max)=>{if(typeof x==='string'&&/^\d{1,4}$/.test(x))x=Number(x);return Number.isSafeInteger(x)&&x>=0&&x<=max?x:null;};
const timestamp=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):null;
function validFixture(f,now){const t=timestamp(f?.startAt);return !!f&&lanes.has(f.sport)&&id(f.providerEventId)&&id(f.providerCompetitionId)&&id(f.homeId)&&id(f.awayId)&&f.homeId!==f.awayId&&f.providerReportsCompleted===true&&f.providerStatus==='STATUS_FINAL'&&t!==null&&t<now&&f.startAt.slice(0,4)==='2026';}
function clockSeconds(x){if(typeof x!=='string')return null;const m=/^(\d{1,2}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(x);if(m)return Number(m[1])*60+Number(m[2])+(m[3]?Number('0.'+m[3]):0);if(/^\d{1,2}(?:\.\d{1,3})?$/.test(x)&&Number(x)<60)return Number(x);return null;}
function periodDuration(s,p){if(s==='ncaab')return p<=2?1200:300;return p<=4?(s==='nba'?720:600):300;}
function baseline(reason){return {ok:false,reason,actions:[],minuteStates:[],observedMinuteBuckets:0,wallClockActions:0,playerReferenceActions:0,explicitScoringActions:0,playerStatDeltas:[],fullPlayByPlayVerified:false,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,marketAlignmentEligible:false,calibrationEligible:false,executionEligible:false};}
function stateKey(p,m){return p+':'+m;}
export function projectBasketballActions(body,f,receivedAt){
 const received=timestamp(receivedAt);if(received===null||!validFixture(f,received))return baseline('INVALID_FIXTURE_OR_RECEIPT');
 const h=body?.header,c=h?.competitions;if(h?.id!==f.providerEventId||!Array.isArray(c)||c.length!==1||c[0]?.id!==f.providerCompetitionId||c[0]?.status?.type?.completed!==true||c[0]?.status?.type?.name!=='STATUS_FINAL')return baseline('FINAL_EVENT_IDENTITY_UNVERIFIED');
 const teams=c[0].competitors;if(!Array.isArray(teams)||teams.length!==2)return baseline('INVALID_TEAM_IDENTITY');
 const home=teams.find(x=>x?.homeAway==='home'&&x.team?.id===f.homeId),away=teams.find(x=>x?.homeAway==='away'&&x.team?.id===f.awayId);
 if(!home||!away)return baseline('TEAM_ORIENTATION_MISMATCH');
 const finalHome=integer(home.score,500),finalAway=integer(away.score,500);
 if(finalHome===null||finalAway===null)return baseline('FINAL_SCORE_UNAVAILABLE');
 const plays=body?.plays;if(!Array.isArray(plays)||!plays.length||plays.length>2500)return baseline('PLAY_ARRAY_UNAVAILABLE_OR_OVERSIZE');
 const seen=new Set(),actions=[],minutes=new Map();let invalid=0,prior=null,discontinuities=0,wallClockActions=0,playerReferenceActions=0,explicitScoringActions=0;
 for(let i=0;i<plays.length;i++){
  const p=plays[i];if(!id(p?.id)) {invalid++;continue;}
  if(seen.has(p.id))return baseline('DUPLICATE_PLAY_ID');seen.add(p.id);
  const period=integer(p.period?.number,20),remaining=clockSeconds(p.clock?.displayValue),hs=integer(p.homeScore,500),as=integer(p.awayScore,500);
  if(period===null||period===0||remaining===null||remaining>periodDuration(f.sport,period)||hs===null||as===null){invalid++;continue;}
  const duration=periodDuration(f.sport,period),elapsed=duration-remaining,minute=Math.min(Math.ceil(duration/60)-1,Math.floor(elapsed/60));
  const chronological=!prior||(period>prior.period||(period===prior.period&&remaining<=prior.remainingSeconds));
  if(!chronological)return baseline('NONMONOTONIC_GAME_CLOCK');
  const scoreDecrease=!!prior&&(hs<prior.homeScore||as<prior.awayScore);if(scoreDecrease)discontinuities++;
  const rawWall=timestamp(p.wallclock),wall=rawWall!==null&&rawWall>=Date.parse(f.startAt)-900000&&rawWall<=received?new Date(rawWall).toISOString():null;
  if(wall)wallClockActions++;
  const playerIds=Array.isArray(p.participants)&&p.participants.length<=20?[...new Set(p.participants.map(x=>x?.athlete?.id).filter(id))]:[];
  if(playerIds.length)playerReferenceActions++;
  const teamId=[f.homeId,f.awayId].includes(p.team?.id)?p.team.id:null;
  const scoreValue=integer(p.scoreValue,6);
  const dh=prior?hs-prior.homeScore:null,da=prior?as-prior.awayScore:null;
  const scoringConfirmed=p.scoringPlay===true&&scoreValue!==null&&scoreValue>0&&prior!==null&&((teamId===f.homeId&&dh===scoreValue&&da===0)||(teamId===f.awayId&&da===scoreValue&&dh===0));
  if(scoringConfirmed)explicitScoringActions++;
  const row={eventId:f.providerEventId,playId:p.id,sourceArrayIndex:i,period,remainingSeconds:remaining,elapsedPeriodSeconds:elapsed,minuteIndex:minute,homeScore:hs,awayScore:as,teamId,playerIds,scoreValue:scoringConfirmed?scoreValue:null,scoreCorrection:scoreDecrease,playTypeId:id(p.type?.id)?p.type.id:null,wallClockAt:wall,wallClockKind:wall?'PROVIDER_REPORTED_ACTION_TIME':'UNAVAILABLE',receivedAt,playerStatDeltas:null};
  actions.push(row);const key=stateKey(period,minute),bucket=minutes.get(key);
  if(bucket){bucket.actionCount++;bucket.lastPlayId=row.playId;bucket.lastObservedRemainingSeconds=remaining;bucket.lastObservedHomeScore=hs;bucket.lastObservedAwayScore=as;bucket.lastObservedWallClockAt=wall;bucket.playerIds=[...new Set([...bucket.playerIds,...playerIds])];}
  else minutes.set(key,{eventId:f.providerEventId,period,minuteIndex:minute,actionCount:1,firstPlayId:row.playId,lastPlayId:row.playId,lastObservedRemainingSeconds:remaining,lastObservedHomeScore:hs,lastObservedAwayScore:as,lastObservedWallClockAt:wall,playerIds,classification:'OBSERVED_ACTION_BUCKET_NOT_MINUTE_CLOSE'});
  prior=row;
 }
 if(!actions.length)return baseline('NO_VALID_ACTIONS');
 const finalScoreReconciles=prior.homeScore===finalHome&&prior.awayScore===finalAway;
 const lastPeriod=prior.period,totalClockBuckets=Array.from({length:lastPeriod},(_,i)=>Math.ceil(periodDuration(f.sport,i+1)/60)).reduce((a,b)=>a+b,0);
 return {...baseline('SOURCE_ACTION_REFERENCES_ONLY'),ok:true,actions,minuteStates:[...minutes.values()],observedMinuteBuckets:minutes.size,clockBucketsThroughLastObservedPeriod:totalClockBuckets,unobservedMinuteBuckets:totalClockBuckets-minutes.size,returnedPlays:plays.length,rejectedPlays:invalid,scoreCorrections:discontinuities,finalScoreReconciles,wallClockActions,playerReferenceActions,explicitScoringActions,sourceOrderKind:'PROVIDER_ARRAY_ORDER_CLOCK_CHECKED'};
}
async function readBounded(res){if(!res.body||Number(res.headers.get('content-length')||0)>MAX){await res.body?.cancel();throw Error('RESPONSE_TOO_LARGE_OR_EMPTY');}const r=res.body.getReader(),parts=[];let n=0;try{for(;;){const {done,value}=await r.read();if(done)break;n+=value.byteLength;if(n>MAX){await r.cancel();throw Error('RESPONSE_TOO_LARGE_OR_EMPTY');}parts.push(Buffer.from(value));}}finally{r.releaseLock();}return Buffer.concat(parts);}
export async function captureBasketballActions({fixture,clock=Date.now,fetchImpl=fetch}={}){
 const started=clock(),fail=(reason,meta={})=>({...baseline(reason),externalRequests:0,...meta,paidOddsApiRequests:0,databaseWrites:0});
 if(!validFixture(fixture,started))return fail('INVALID_FIXTURE');
 const source=scoreboardSource(fixture.sport),url=source.endpoint.replace(/\/scoreboard$/,'/summary')+'?event='+fixture.providerEventId,meta={externalRequests:1,sport:fixture.sport,eventId:fixture.providerEventId,sourceUrl:url,sourceId:source.sourceId,upstreamId:source.upstreamId};
 try{
  const res=await fetchImpl(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),headers:{Accept:'application/json'}});
  if(!res.ok){await res.body?.cancel();return fail('HTTP_'+res.status,meta);}
  if(res.url&&res.url!==url){await res.body?.cancel();return fail('UNEXPECTED_RESPONSE_URL',meta);}
  if(!/^application\/(?:json|[^;]+\+json)(?:;|$)/i.test(res.headers.get('content-type')||'')){await res.body?.cancel();return fail('INVALID_CONTENT_TYPE',meta);}
  const raw=await readBounded(res),received=clock();if(!Number.isFinite(received)||received<started)return fail('INVALID_CLOCK',meta);
  const receipt={...meta,receivedAt:new Date(received).toISOString(),receiptTimeKind:'LOCAL_RECEIPT_TIME',rawResponseBytes:raw.length,rawResponseSha256:createHash('sha256').update(raw).digest('hex')};
  let body;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return fail('INVALID_JSON',receipt);}
  return {...projectBasketballActions(body,fixture,receipt.receivedAt),...receipt,paidOddsApiRequests:0,databaseWrites:0};
 }catch(e){return fail(e?.message==='RESPONSE_TOO_LARGE_OR_EMPTY'?e.message:'CAPTURE_FAILED',meta);}
}
export async function runBasketballActionProbe({archive,clock=Date.now,fetchImpl=fetch}={}){
 if(archive?.schema!=='HISTORICAL_FIXTURE_DISCOVERY_BATCH_V1'||archive.from!=='2026-01-01'||!Array.isArray(archive.captures)||archive.captures.length>8)throw Error('INVALID_HISTORICAL_BATCH');
 const selected=[],seen=new Set();
 for(const sport of ['nba','ncaab','wnba']){let n=0;for(const c of archive.captures){if(c?.sport!==sport||!c.ok||!Array.isArray(c.fixtures)||c.fixtures.length>200)continue;for(const f of c.fixtures){if(n>=2||selected.length>=4)break;if(f?.sport!==sport||!validFixture(f,clock()))continue;const key=sport+':'+f.providerEventId;if(seen.has(key))continue;seen.add(key);selected.push(f);n++;}}}
 const results=[];for(const f of selected){const r=await captureBasketballActions({fixture:f,clock,fetchImpl});results.push(r);if(['HTTP_429','HTTP_403','HTTP_401','CAPTURE_FAILED'].includes(r.reason))break;}
 const sum=k=>results.reduce((n,x)=>n+(x[k]??0),0);
 return {schema:'V280_BASKETBALL_ACTION_PROBE_V1',selectedFixtures:selected.length,attemptedFixtures:results.length,successfulFixtures:results.filter(x=>x.ok).length,externalRequests:sum('externalRequests'),observedActions:results.reduce((n,x)=>n+x.actions.length,0),observedMinuteBuckets:sum('observedMinuteBuckets'),wallClockActions:sum('wallClockActions'),playerReferenceActions:sum('playerReferenceActions'),explicitScoringActions:sum('explicitScoringActions'),playerStatDeltas:0,marketHistoryCaptured:0,completeCoverageVerified:false,calibrationEligible:false,executionEligible:false,paidOddsApiRequests:0,databaseWrites:0,results};
}
