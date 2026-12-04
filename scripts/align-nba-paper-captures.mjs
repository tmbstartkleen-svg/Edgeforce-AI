import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

const validTime=value=>Number.isSafeInteger(value)&&value>=0;
const moment=value=>typeof value==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
const nbaEvent=value=>typeof value==='string'&&/^espn:nba:\d+$/.test(value);

function collectStates(rows){
 const states=new Map(),ids=new Set();
 for(const row of rows){
  if(!nbaEvent(row?.eventId)||!validTime(row.receivedAt)||!validTime(moment(row.startsAt))||
   row.upstreamId!=='espn-site-api'||row.stateEvidenceId!==row.eventId+':espn-summary:'+row.receivedAt||
   ids.has(row.stateEvidenceId))throw Error('INVALID_GAME_STATE_EVIDENCE');
  ids.add(row.stateEvidenceId);
  if(!states.has(row.eventId))states.set(row.eventId,[]);
  states.get(row.eventId).push(row);
 }
 for(const game of states.values())game.sort((a,b)=>a.receivedAt-b.receivedAt);
 return states;
}

function alignState(states,game,boundary,liveMaxAgeMs){
 const state=states.findLast(row=>row.receivedAt<=boundary);
 if(!state)return {status:states.length?'STATE_ARRIVED_LATER':'STATE_UNAVAILABLE'};
 if(moment(state.startsAt)!==moment(game.startsAt))return {status:'EVENT_START_MISMATCH'};
 if(state.phase!==game.phase)return {status:'PHASE_MISMATCH'};
 if(game.phase==='LIVE'){
  const play=state.lastPlay?.lastPlayAt;
  if(!validTime(play)||play<moment(state.startsAt)||play>state.receivedAt)return {status:'LIVE_PLAY_TIME_UNAVAILABLE'};
  if(boundary-play>liveMaxAgeMs)return {status:'LIVE_STATE_TOO_OLD'};
 }
 return {status:game.phase==='LIVE'?'LIVE_CONTEXT':'PREGAME_CONTEXT',
  stateEvidenceId:state.stateEvidenceId,stateReceivedAt:state.receivedAt,
  stateAgeMs:boundary-state.receivedAt,lastPlay:state.lastPlay??null
 };
}

function bookTiming(current,previous){
 const receiptGapMs=previous&&current.receivedAt>previous.receivedAt?current.receivedAt-previous.receivedAt:null;
 const sourceBookAgeMs=current.sourceBookTime===null?null:current.receivedAt-current.sourceBookTime;
 let sourceClockStatus='UNAVAILABLE';
 if(current.sourceBookTime!==null){
  const priorTime=previous?.sourceBookTime;
  sourceClockStatus=priorTime==null?'FIRST':
   current.sourceBookTime>priorTime?'ADVANCED':current.sourceBookTime===priorTime?'REPEATED':'REGRESSED';
 }
 return {receiptGapMs,sourceBookAgeMs,sourceClockStatus};
}

function summarizeBookTiming(observations){
 const groups=new Map();
 for(const {venue,phase,timing} of observations){
  if(timing===null)continue;
  const key=JSON.stringify([venue,phase]);
  if(!groups.has(key))groups.set(key,{
   venue,phase,books:0,receiptGaps:0,maxReceiptGapMs:null,sourceTimedBooks:0,maxSourceBookAgeMs:null,
   repeatedSourceTimes:0,regressedSourceTimes:0
  });
  const group=groups.get(key);
  group.books++;
  if(timing.receiptGapMs!==null){
   group.receiptGaps++;
   group.maxReceiptGapMs=Math.max(group.maxReceiptGapMs??0,timing.receiptGapMs);
  }
  if(timing.sourceBookAgeMs!==null){
   group.sourceTimedBooks++;
   group.maxSourceBookAgeMs=Math.max(group.maxSourceBookAgeMs??0,timing.sourceBookAgeMs);
  }
  group.repeatedSourceTimes+=Number(timing.sourceClockStatus==='REPEATED');
  group.regressedSourceTimes+=Number(timing.sourceClockStatus==='REGRESSED');
 }
 return [...groups.values()];
}

export function alignNbaPaperCaptures(books,gameStates,{liveMaxAgeMs=5000}={}){
 const samples=books?.scope==='NBA_PUBLIC_WINNER_BOOK_SERIES'?books.samples:
  books?.scope==='NBA_GAME_WINNER_DISCOVERY'?[books]:null;
 if(!Array.isArray(samples)||!samples.length||samples.length>4||
  gameStates?.mode!=='NBA_PAPER_GAME_STATE_CAPTURE'||!Array.isArray(gameStates.gameStates)||
  typeof books.dateEastern!=='string'||books.dateEastern!==gameStates.dateEastern||
  !validTime(liveMaxAgeMs)||liveMaxAgeMs===0)throw Error('INVALID_NBA_CAPTURE_PAIR');

 const states=collectStates(gameStates.gameStates);
 const bookObservations=[];
 const statusCounts={};
 let previous=new Map(),previousRound=0;
 for(const [index,sample] of samples.entries()){
  const round=sample?.captureRound??index+1;
  if(sample?.scope!=='NBA_GAME_WINNER_DISCOVERY'||sample.dateEastern!==books.dateEastern||
   !Array.isArray(sample.games)||!Number.isSafeInteger(round)||round<=previousRound)throw Error('INVALID_NBA_BOOK_SAMPLE');
  if(round!==previousRound+1)previous.clear();
  const current=new Map();
  for(const game of sample.games){
   if(!game?.bookAudit)continue;
   if(!nbaEvent(game.eventId)||!validTime(moment(game.startsAt)))throw Error('INVALID_NBA_BOOK_EVENT');
   const entries=Object.entries(game.bookAudit.kalshi??{}).map(([team,book])=>({
    venue:'Kalshi',team,marketId:game.kalshi?.tickerByTeam?.[team],book,
    expectedBookId:book?.ticker
   }));
   entries.push({venue:'Polymarket US',marketId:game.polymarketUS?.marketSlug,
    book:game.bookAudit.polymarketUS,expectedBookId:game.bookAudit.polymarketUS?.marketSlug});
   for(const {venue,team,marketId,book,expectedBookId} of entries){
    const receivedAt=moment(book?.receivedAt);
    const providerTime=moment(book?.sourceBookTime);
    const sourceBookTime=validTime(providerTime)&&providerTime<=receivedAt?providerTime:null;
    const boundary=sourceBookTime??receivedAt;
    const usable=typeof marketId==='string'&&marketId===expectedBookId&&
     book?.status==='TWO_SIDED_DEPTH'&&validTime(receivedAt)&&['LIVE','SCHEDULED'].includes(game.phase);
    const context=usable?alignState(states.get(game.eventId)??[],game,boundary,liveMaxAgeMs):{status:'BOOK_UNAVAILABLE'};
    const key=JSON.stringify([game.eventId,moment(game.startsAt),game.phase,venue,marketId,team]);
    const clocks={receivedAt,sourceBookTime};
    const timing=usable?bookTiming(clocks,previous.get(key)):null;
    if(usable)current.set(key,clocks);
    statusCounts[context.status]=(statusCounts[context.status]??0)+1;
    bookObservations.push({
     sample:index+1,eventId:game.eventId,phase:game.phase,venue,marketId:marketId??null,...(team?{team}:{}),
     receivedAt:validTime(receivedAt)?receivedAt:null,sourceBookTime,
     comparisonClock:sourceBookTime===null?'RECEIPT':'SOURCE_BOOK_TIME',
     ...(venue==='Kalshi'?{bestAsk:usable?book.bestAsk??null:null}:{outcomes:usable?book.outcomes??null:null}),
     context,timing
    });
   }
  }
  previous=current;
  previousRound=round;
 }
 return {
  mode:'NBA_PUBLIC_BOOK_GAME_STATE_ALIGNMENT',dateEastern:books.dateEastern,liveMaxAgeMs,
  samples:samples.length,gameStates:gameStates.gameStates.length,statusCounts,bookObservations,
  bookTimingByVenueAndPhase:summarizeBookTiming(bookObservations),
  settlementEquivalenceVerified:false,eligibleForPaperEntry:false,ordersPlaced:0
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [booksPath,statesPath,...extra]=process.argv.slice(2);
 if(!booksPath||!statesPath||extra.length){
  console.error('Usage: node scripts/align-nba-paper-captures.mjs <books.json> <game-states.json>');
  process.exitCode=2;
 }else try{
  const [books,states]=await Promise.all([booksPath,statesPath].map(async path=>JSON.parse(await readFile(path,'utf8'))));
  console.log(JSON.stringify(alignNbaPaperCaptures(books,states),null,2));
 }catch(error){
  console.error('NBA capture alignment failed',error instanceof SyntaxError?'INVALID_JSON':error.code??error.message);
  process.exitCode=1;
 }
}
