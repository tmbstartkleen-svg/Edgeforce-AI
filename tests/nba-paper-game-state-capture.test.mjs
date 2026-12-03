import test from 'node:test';
import assert from 'node:assert/strict';
import {captureNbaPaperGameStates,normalizeNbaPaperGameState} from '../scripts/capture-nba-paper-game-states.mjs';
import {replayLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-replay.mjs';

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
