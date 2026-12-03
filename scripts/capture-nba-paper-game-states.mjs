import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {
 FEEDS,easternDay,scoreboardUrl,summaryUrl,normalizeEvent,normalizePlayerBoxRows
} from './lib/daily-sports-warehouse.mjs';

const nba=FEEDS.find(feed=>feed.id==='nba');
const FETCH_TIMEOUT_MS=12000;
const SAMPLE_INTERVAL_MS=5000;
const array=value=>Array.isArray(value)?value:[];
const id=value=>typeof value==='string'&&/^\d{1,30}$/.test(value);
const isText=value=>typeof value==='string'&&value.trim().length>0&&value.length<=120;
const text=value=>isText(value)?value.trim():null;
const integer=value=>{
 if(typeof value==='string'&&/^\d{1,4}$/.test(value))value=Number(value);
 return Number.isSafeInteger(value)&&value>=0?value:null;
};
const millis=value=>typeof value==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;

function injuryReports(raw,teamIds){
 const rows=array(raw?.injuries);
 const teams=teamIds.map(teamId=>{
  const matches=rows.filter(team=>'espn:nba:team:'+team?.team?.id===teamId);
  if(matches.length!==1||!Array.isArray(matches[0].injuries))return {teamId,status:'UNAVAILABLE',players:[]};
  const players=matches[0].injuries.flatMap(row=>{
   if(!id(row?.athlete?.id)||!text(row.status))return [];
   return [{athleteId:'espn:basketball:athlete:'+row.athlete.id,
    name:text(row.athlete.displayName),status:text(row.status)}];
  });
  return {teamId,status:players.length===matches[0].injuries.length?'REPORTED':'PARTIAL',players};
 });
 return teams;
}

// A packet receipt and last play timestamp describe distinct parts of the feed.
export function normalizeNbaPaperGameState(raw,event,receivedAt){
 const competition=array(raw?.header?.competitions)[0];
 const teams=array(competition?.competitors);
 if(raw?.header?.id!==event.sourceEventId||competition?.id!==event.sourceEventId||teams.length!==2||
  ![event.home,event.away].every((team,i)=>teams.some(row=>
   row?.homeAway===(i===0?'home':'away')&&'espn:nba:team:'+row.team?.id===team.id)))return null;
 const status=competition.status?.type;
 const phase=status?.state==='pre'?'SCHEDULED':status?.state==='in'?'LIVE':
  status?.state==='post'&&status.name==='STATUS_FINAL'&&status.completed===true?'FINAL':'UNKNOWN';
 const last=array(raw.plays).at(-1);
 const wallclock=millis(last?.wallclock),start=Date.parse(event.start);
 const lastPlay=id(last?.id)?{
  playId:last.id,period:integer(last.period?.number),clock:text(last.clock?.displayValue),
  lastPlayAt:raw.wallclockAvailable===true&&Number.isFinite(wallclock)&&wallclock>=start&&wallclock<=receivedAt?wallclock:null
 }:null;
 const side=role=>{
  const team=teams.find(row=>row.homeAway===role);
  return {teamId:'espn:nba:team:'+team.team.id,score:['LIVE','FINAL'].includes(phase)?integer(team.score):null};
 };
 const box=normalizePlayerBoxRows(raw,event,nba);
 const eventId='espn:nba:'+event.sourceEventId;
 return {
  eventId,stateEvidenceId:eventId+':espn-summary:'+receivedAt,startsAt:event.start,receivedAt,
  upstreamId:'espn-site-api',phase,status:text(status?.name),
  home:side('home'),away:side('away'),lastPlay,playerBox:box,
  injuries:injuryReports(raw,[event.home.id,event.away.id])
 };
}

async function readJson(fetchImpl,url){
 const response=await fetchImpl(url,{
  method:'GET',redirect:'error',signal:AbortSignal.timeout(FETCH_TIMEOUT_MS),headers:{Accept:'application/json'}
 });
 if(response.status===429)throw Error('SOURCE_RATE_LIMITED');
 if(!response.ok||!response.body)throw Error('PUBLIC_READ_FAILED');
 const reader=response.body.getReader(),decoder=new TextDecoder();
 let bytes=0,body='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>8_000_000){
    void reader.cancel().catch(()=>undefined);
    throw Error('PUBLIC_RESPONSE_TOO_LARGE');
   }
   body+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(body+decoder.decode());
 }finally{reader.releaseLock();}
}

export async function captureNbaPaperGameStates({
 day=easternDay(),samples=1,fetchImpl=fetch,clock=Date.now,wait=delay
}={}){
 if(!Number.isInteger(samples)||samples<1||samples>12)throw Error('INVALID_SAMPLE_COUNT');
 const board=await readJson(fetchImpl,scoreboardUrl(nba,day));
 if(!Array.isArray(board?.events))throw Error('INVALID_SCOREBOARD');
 const scheduleAt=clock();
 const schedule=new Map(),duplicates=new Set();
 let invalidScheduleRows=0;
 for(const item of board.events){
  const game=normalizeEvent(item,nba,day,scheduleAt);
  if(!game||game.gameDate!==day){invalidScheduleRows++;continue;}
  if(schedule.has(game.sourceEventId))duplicates.add(game.sourceEventId);
  else schedule.set(game.sourceEventId,game);
 }
 for(const duplicate of duplicates)schedule.delete(duplicate);
 const games=[...schedule.values()];
 const gameStates=[],gaps=[];
 let publicRequests=1,rateLimited=false;
 const finished=new Set();
 for(let sample=1;sample<=samples&&finished.size<games.length&&!rateLimited;sample++){
  if(sample>1)await wait(SAMPLE_INTERVAL_MS);
  const remaining=games.filter(game=>!finished.has(game.sourceEventId));
  // Bound concurrent calls while retaining one receipt time per returned packet.
  for(let i=0;i<remaining.length&&!rateLimited;i+=4){
   const batch=remaining.slice(i,i+4);
   publicRequests+=batch.length;
   const results=await Promise.allSettled(batch.map(async event=>{
    const summary=await readJson(fetchImpl,summaryUrl(nba,event));
    return normalizeNbaPaperGameState(summary,event,clock());
   }));
   for(const [j,result] of results.entries()){
    const eventId=batch[j].sourceEventId;
    const state=result.status==='fulfilled'?result.value:null;
    if(!state){
     let reason='IDENTITY_UNVERIFIED';
     if(result.status==='rejected'){
      reason=result.reason?.message==='SOURCE_RATE_LIMITED'?'SOURCE_RATE_LIMITED':'SUMMARY_UNAVAILABLE';
      if(reason==='SOURCE_RATE_LIMITED')rateLimited=true;
     }
     gaps.push({eventId:'espn:nba:'+eventId,sample,reason});
     continue;
    }
    gameStates.push(state);
    if(state.phase==='FINAL')finished.add(eventId);
   }
  }
 }
 gameStates.sort((a,b)=>a.receivedAt-b.receivedAt||a.eventId.localeCompare(b.eventId));
 return {
  mode:'NBA_PAPER_GAME_STATE_CAPTURE',evidence:'RECORDED',dateEastern:day,games:games.length,
  scheduleAt,invalidScheduleRows,ambiguousEvents:duplicates.size,publicRequests,rateLimited,gameStates,gaps,
  ordersPlaced:0,paidOddsApiCreditsSpent:0
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [day,samples,...extra]=process.argv.slice(2);
 if(extra.length||samples!==undefined&&!/^\d+$/.test(samples)){
  console.error('Usage: node scripts/capture-nba-paper-game-states.mjs [YYYY-MM-DD] [samples]');
  process.exitCode=2;
 }else try{
  const result=await captureNbaPaperGameStates({day,samples:samples===undefined?1:Number(samples)});
  console.log(JSON.stringify(result,null,2));
  if(result.gaps.length||result.invalidScheduleRows||result.ambiguousEvents)process.exitCode=1;
 }catch(error){
  console.error('NBA game-state capture failed',error instanceof Error?error.message:'UNKNOWN_ERROR');
  process.exitCode=1;
 }
}
