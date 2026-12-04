import test from 'node:test';
import assert from 'node:assert/strict';
import {captureNbaPaperGameStates,normalizeNbaPaperGameState} from '../scripts/capture-nba-paper-game-states.mjs';
import {replayLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-replay.mjs';
import {alignNbaPaperCaptures} from '../scripts/align-nba-paper-captures.mjs';
import {captureNbaPublicPaperTape} from '../scripts/capture-nba-public-paper-tape.mjs';

const day='2026-12-03';
const start='2026-12-04T00:30:00Z';
const clock=Date.parse(start)+1_000_000;
const competition=(eventId,state='in')=>({
 id:eventId,date:start,
 status:{type:{state,name:state==='post'?'STATUS_FINAL':'STATUS_IN_PROGRESS',completed:state==='post'}},
 competitors:[
  {team:{id:'14',displayName:'Miami Heat'},homeAway:'home',score:'25'},
  {team:{id:'27',displayName:'Washington Wizards'},homeAway:'away',score:'23'}
 ]
});
const boardRow=eventId=>{
 const game=competition(eventId);
 return {id:eventId,date:start,status:game.status,competitions:[game]};
};
const summary=(eventId,state='in')=>({
 header:{id:eventId,competitions:[competition(eventId,state)]},
 wallclockAvailable:true,
 plays:[{id:'1234',wallclock:new Date(clock-500).toISOString(),period:{number:2},clock:{displayValue:'10:45'}}],
 boxscore:{players:['14','27'].map((id,i)=>({
  team:{id},statistics:[{labels:['MIN','PTS','REB','AST'],athletes:[{
   active:true,athlete:{id:String(i+100),displayName:'Fixture Player '+i},stats:['6:30','8','4','2']
  }]}]
 }))},
 injuries:[{team:{id:'14'},injuries:[
  {status:'Questionable',athlete:{id:'100',displayName:'Fixture Player 0'}}
 ]}]
});
const event={sourceEventId:'1000',start,home:{id:'espn:nba:team:14'},away:{id:'espn:nba:team:27'}};

test('capture preserves score, box stats, source play time, and missing injury coverage',()=>{
 const state=normalizeNbaPaperGameState(summary('1000'),event,clock);
 assert.equal(state.eventId,'espn:nba:1000');
 assert.equal(state.phase,'LIVE');
 assert.deepEqual([state.home.score,state.away.score],[25,23]);
 assert.deepEqual(state.lastPlay,{playId:'1234',period:2,clock:'10:45',lastPlayAt:clock-500});
 assert.equal(state.playerBox.status,'OK');
 assert.equal(state.playerBox.players[0].stats.rebounds,4);
 assert.equal(state.playerBox.players[0].stats.minutes,6.5);
 assert.deepEqual(state.injuries.map(report=>report.status),['REPORTED','UNAVAILABLE']);
 assert.equal(state.injuries[0].players[0].status,'Questionable');
 const raw=summary('1000');
 raw.plays[0].wallclock=new Date(clock+1000).toISOString();
 assert.equal(normalizeNbaPaperGameState(raw,event,clock).lastPlay.lastPlayAt,null);
 assert.equal(normalizeNbaPaperGameState(summary('1001'),event,clock),null);
});

test('bounded slate capture retains partial results and stops polling finalized games',async()=>{
 const calls=[];
 const fetchImpl=async url=>{
  const requested=new URL(url);
  const id=requested.searchParams.get('event');
  calls.push(id);
  if(!id)return Response.json({events:['1000','1001','1002','1002'].map(boardRow)});
  return id==='1000'?Response.json(summary(id,'post')):new Response(null,{status:503});
 };
 const waits=[];
 const tape=await captureNbaPaperGameStates({day,samples:2,fetchImpl,clock:()=>clock,
  wait:async milliseconds=>{waits.push(milliseconds);}
 });
 assert.deepEqual(calls,[null,'1000','1001','1001']);
 assert.deepEqual(waits,[5000]);
 assert.equal(tape.games,2);
 assert.equal(tape.ambiguousEvents,1);
 assert.equal(tape.publicRequests,4);
 assert.deepEqual(tape.gameStates.map(row=>row.phase),['FINAL']);
 assert.deepEqual(tape.gaps.map(gap=>gap.reason),['SUMMARY_UNAVAILABLE','SUMMARY_UNAVAILABLE']);
});

test('capture stops sending requests to the summary source when it is rate limited',async()=>{
 const tape=await captureNbaPaperGameStates({day,samples:3,clock:()=>clock,
  wait:async()=>assert.fail('rate-limited source was retried'),
  fetchImpl:async url=>new URL(url).searchParams.has('event')
   ?new Response(null,{status:429})
   :Response.json({events:['1000','1001','1002','1003','1004'].map(boardRow)})
 });
 assert.equal(tape.rateLimited,true);
 assert.equal(tape.publicRequests,5);
 assert.deepEqual(tape.gaps.map(x=>x.reason),Array(4).fill('SOURCE_RATE_LIMITED'));
});

test('recorded replay excludes forecasts without previously received live event evidence',()=>{
 const state=normalizeNbaPaperGameState(summary('1000'),event,clock);
 const contract={sport:'NBA',currency:'USD',eventId:state.eventId,marketKey:'player_rebounds',
  playerId:'espn:basketball:athlete:100',statKey:'rebounds',lineKey:'9.5',periodKey:'FULL',
  settlementKey:'nba:full:ot-included',selection:'Over'};
 const forecast={...contract,probability:.7,modelType:'INDEPENDENT',pregameRevision:'fixture',
  stateEvidenceId:state.stateEvidenceId,stateObservedAt:clock-500,asOf:clock+5,receivedAt:clock+15};
 const quote=(ask,offset)=>({...contract,upstreamId:'fixture-book',venue:'Kalshi',venueType:'PREDICTION_MARKET',
  askPerPayoutDollar:ask,feesPerPayoutDollar:0,observedAt:clock+offset,receivedAt:clock+offset,
  marketStatus:'OPEN',eventStatus:'LIVE',size:10
 });
 const tape={evidence:'SYNTHETIC',gameStates:[state],quotes:[quote(.61,20),quote(.47,70)],forecasts:[forecast]};
 assert.equal(replayLivePaperDips(tape).signals.length,1);
 for(const broken of [
  {...state,phase:'FINAL'},{...state,eventId:'espn:nba:1001'},
  {...state,receivedAt:clock+10},{...state,lastPlay:{...state.lastPlay,lastPlayAt:null}}
 ]){
  const result=replayLivePaperDips({...tape,gameStates:[broken]});
  assert.equal(result.signals.length,0);
  assert.equal(result.unlinkedForecasts,1);
 }
 assert.throws(()=>replayLivePaperDips({...tape,gameStates:[state,state]}),/INVALID_PAPER_GAME_STATE/);
});

const iso=milliseconds=>new Date(milliseconds).toISOString();
const booksAt=(source,phase='LIVE',ticker='fixture-kalshi')=>({
 scope:'NBA_GAME_WINNER_DISCOVERY',dateEastern:day,games:[{
  eventId:'espn:nba:1000',phase,startsAt:start,home:'MIA',away:'WAS',
  kalshi:{tickerByTeam:{MIA:'fixture-kalshi'}},polymarketUS:{marketSlug:'fixture-poly'},
  bookAudit:{
   kalshi:{MIA:{ticker,status:'TWO_SIDED_DEPTH',receivedAt:iso(clock+100),sourceBookTime:null,
    bestAsk:{pricePerPayoutDollar:.51,availableSize:12}}},
   polymarketUS:{marketSlug:'fixture-poly',status:'TWO_SIDED_DEPTH',
    receivedAt:iso(clock+100),sourceBookTime:iso(source),outcomes:{long:{team:'MIA'}}}
  }
 }]
});
const states=(...gameStates)=>({mode:'NBA_PAPER_GAME_STATE_CAPTURE',dateEastern:day,gameStates});

test('aligns each exchange clock to game state previously received for the same NBA event',()=>{
 const earlier=normalizeNbaPaperGameState(summary('1000'),event,clock-100);
 const later=normalizeNbaPaperGameState(summary('1000'),event,clock+50);
 const result=alignNbaPaperCaptures(booksAt(clock-50),states(later,earlier));
 const [kalshi,poly]=result.bookObservations;
 assert.equal(kalshi.comparisonClock,'RECEIPT');
 assert.equal(kalshi.context.stateEvidenceId,later.stateEvidenceId);
 assert.equal(poly.comparisonClock,'SOURCE_BOOK_TIME');
 assert.equal(poly.context.stateEvidenceId,earlier.stateEvidenceId);
 assert.equal(poly.context.stateAgeMs,50);
 assert.deepEqual(result.statusCounts,{LIVE_CONTEXT:2});
 assert.equal(result.eligibleForPaperEntry,false);
 const early=alignNbaPaperCaptures(booksAt(clock-200),states(later,earlier));
 assert.equal(early.bookObservations[1].context.status,'STATE_ARRIVED_LATER');
 assert.equal(early.bookObservations[1].context.stateEvidenceId,undefined);
});

test('withholds missing, stale, and mismatched game context without promoting public quotes',()=>{
 const staleSummary=summary('1000');
 staleSummary.plays[0].wallclock=iso(clock-6500);
 const stale=normalizeNbaPaperGameState(staleSummary,event,clock-100);
 assert.deepEqual(alignNbaPaperCaptures(booksAt(clock-50),states(stale)).statusCounts,{LIVE_STATE_TOO_OLD:2});
 const current=normalizeNbaPaperGameState(summary('1000'),event,clock-100);
 assert.deepEqual(alignNbaPaperCaptures(booksAt(clock-50,'SCHEDULED'),states(current)).statusCounts,{PHASE_MISMATCH:2});
 const mismatched=alignNbaPaperCaptures(booksAt(clock-50,'LIVE','wrong-ticker'),states(current));
 assert.equal(mismatched.bookObservations[0].context.status,'BOOK_UNAVAILABLE');
 assert.equal(mismatched.bookObservations[0].bestAsk,null);
 assert.throws(()=>alignNbaPaperCaptures(booksAt(clock-50),states(current,current)),/INVALID_GAME_STATE_EVIDENCE/);
});

const fullBook=(source,receivedAt)=>{
 const result=booksAt(source,'SCHEDULED');
 result.games[0].bookAudit.kalshi.MIA.receivedAt=iso(receivedAt);
 result.games[0].bookAudit.polymarketUS.receivedAt=iso(receivedAt);
 return {...result,rateLimited:false,publicRequests:6,gamesWithTwoSidedDepth:1,
  sourceStatus:{espn:'AVAILABLE',kalshi:'AVAILABLE',polymarketUS:'AVAILABLE'}};
};
const capturedState=receivedAt=>({
 publicRequests:2,rateLimited:false,gaps:[],invalidScheduleRows:0,ambiguousEvents:0,
 gameStates:[normalizeNbaPaperGameState(summary('1000','pre'),event,receivedAt)]
});

test('captures game state before books and uses earlier rounds for lagging book timestamps',async()=>{
 let now=clock;
 const events=[];
 const result=await captureNbaPublicPaperTape({day,sampleCount:2,
  captureStates:async options=>{events.push('state');assert.equal(options.day,day);return capturedState(now);},
  readBooks:async (date,options)=>{
   events.push('book');
   assert.equal(date,day);
   assert.equal(options.includeBooks,true);
   assert.equal(options.includeTerms,true);
   assert.equal(options.includeFees,true);
   return fullBook(now-100,now+500);
  },
  wait:async milliseconds=>{events.push(milliseconds);now+=milliseconds;}
 });
 assert.deepEqual(events,['state','book',10000,'state','book']);
 assert.deepEqual(result.rounds.map(round=>round.status),['CAPTURED','CAPTURED']);
 assert.deepEqual(result.alignment.statusCounts,{PREGAME_CONTEXT:3,STATE_ARRIVED_LATER:1});
 assert.equal(result.alignment.bookObservations[3].context.stateReceivedAt,clock);
 assert.deepEqual(result.alignment.bookObservations[3].timing,{
  receiptGapMs:10000,sourceBookAgeMs:600,sourceClockStatus:'ADVANCED'
 });
 assert.equal(result.books.settlementReviews.length,2);
 assert.ok(result.books.settlementReviews.every(row=>row.status==='EVIDENCE_INCOMPLETE'));
 assert.equal(result.publicRequests,16);
 assert.equal(result.eligibleForPaperEntry,false);
});

test('measures snapshot gaps and exchange clock age separately for exact consecutive books',()=>{
 const before=fullBook(clock,clock+500);
 const repeat=fullBook(clock,clock+11000);
 const regressed=fullBook(clock-100,clock+22000);
 const live=fullBook(clock+20000,clock+28000);
 live.games[0].phase='LIVE';
 const result=alignNbaPaperCaptures({
  scope:'NBA_PUBLIC_WINNER_BOOK_SERIES',dateEastern:day,samples:[before,repeat,regressed,live]
 },states());
 const books=result.bookObservations.filter(row=>row.venue==='Polymarket US');
 assert.deepEqual(books.map(row=>row.timing),[
  {receiptGapMs:null,sourceBookAgeMs:500,sourceClockStatus:'FIRST'},
  {receiptGapMs:10500,sourceBookAgeMs:11000,sourceClockStatus:'REPEATED'},
  {receiptGapMs:11000,sourceBookAgeMs:22100,sourceClockStatus:'REGRESSED'},
  {receiptGapMs:null,sourceBookAgeMs:8000,sourceClockStatus:'FIRST'}
 ]);
 assert.deepEqual(result.bookTimingByVenueAndPhase.filter(row=>row.phase==='SCHEDULED'),[
  {venue:'Kalshi',phase:'SCHEDULED',books:3,receiptGaps:2,maxReceiptGapMs:11000,
   sourceTimedBooks:0,maxSourceBookAgeMs:null,repeatedSourceTimes:0,regressedSourceTimes:0},
  {venue:'Polymarket US',phase:'SCHEDULED',books:3,receiptGaps:2,maxReceiptGapMs:11000,
   sourceTimedBooks:3,maxSourceBookAgeMs:22100,repeatedSourceTimes:1,regressedSourceTimes:1}
 ]);
});

test('does not measure a consecutive receipt gap across a failed capture round or unusable book',async()=>{
 let round=0,now=clock;
 const result=await captureNbaPublicPaperTape({day,sampleCount:3,
  captureStates:async ()=>{
   if(++round===2)throw Error('SOURCE_UNAVAILABLE');
   return capturedState(now);
  },
  readBooks:async ()=>{
   const sample=fullBook(now-100,now+500);
   if(round===3)sample.games[0].bookAudit.kalshi.MIA.status='INCOMPLETE_DEPTH';
   return sample;
  },
  wait:async milliseconds=>{now+=milliseconds;}
 });
 assert.deepEqual(result.books.samples.map(sample=>sample.captureRound),[1,3]);
 assert.equal(result.alignment.bookObservations[2].timing,null);
 assert.equal(result.alignment.bookObservations[3].timing.receiptGapMs,null);
 assert.equal(result.alignment.bookObservations[3].timing.sourceClockStatus,'FIRST');
});

test('retains completed rounds and stops before an exchange read after an ESPN rate limit',async()=>{
 let tries=0,books=0;
 const result=await captureNbaPublicPaperTape({day,sampleCount:3,
  captureStates:async ()=>{
   if(tries++===1)throw Error('SOURCE_RATE_LIMITED');
   return capturedState(clock);
  },
  readBooks:async ()=>{books++;return fullBook(clock,clock+500);},wait:async()=>{}
 });
 assert.equal(books,1);
 assert.equal(result.rateLimited,true);
 assert.equal(result.publicRequests,9);
 assert.deepEqual(result.rounds.map(round=>round.status),['CAPTURED','GAME_STATE_RATE_LIMITED']);
 assert.equal(result.books.samples.length,1);
});
