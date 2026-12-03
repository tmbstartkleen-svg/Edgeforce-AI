import test from 'node:test';
import assert from 'node:assert/strict';
import {screenLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-screen.mjs';
import {replayLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-replay.mjs';

const now=Date.parse('2026-12-03T23:00:00Z');
const contract={sport:'NBA',currency:'USD',eventId:'nba:fixture-1',marketKey:'player_rebounds',playerId:'player-7',
 statKey:'rebounds',lineKey:'9.5',periodKey:'FULL',settlementKey:'nba:full:ot-included',selection:'Over'};
const forecast={...contract,probability:0.67,modelType:'INDEPENDENT',pregameRevision:'roster-v4',
 stateObservedAt:now-800,asOf:now-700};
const odds=(venue,american,observedAt,patch={})=>({...contract,venue,upstreamId:venue,odds:american,observedAt,
 venueType:'SPORTSBOOK',marketStatus:'OPEN',eventStatus:'LIVE',size:50,feesPerPayoutDollar:0,...patch});
const exchange=(venue,ask,observedAt)=>odds(venue,undefined,observedAt,{
 venueType:'PREDICTION_MARKET',askPerPayoutDollar:ask,feesPerPayoutDollar:.025,size:40
});

test('one live player dip keeps the best all-in venue and alternative books under one key',()=>{
 const quotes=[odds('DraftKings',-140,now-1300),odds('DraftKings',105,now-300),
  odds('FanDuel',-125,now-1400),odds('FanDuel',115,now-200),
  exchange('Polymarket US',.57,now-2100),exchange('Polymarket US',.46,now-150),
  exchange('Kalshi',.59,now-1800),exchange('Kalshi',.49,now-120)];
 const result=screenLivePaperDips(quotes,[forecast],{now});
 assert.equal(result.opportunities.length,1);
 assert.equal(result.opportunities[0].best.venue,'fanduel');
 assert.deepEqual(result.opportunities[0].alternatives.map(x=>x.venue),['polymarket us','draftkings','kalshi']);
 assert.equal(result.ordersPlaced,0);
 assert.deepEqual(screenLivePaperDips([...quotes].reverse(),[forecast],{now}),result);
});

test('a suspended or conflicting latest quote never revives an older dip',()=>{
 const quotes=[odds('Kalshi',-140,now-1500),odds('Kalshi',120,now-400)];
 assert.equal(screenLivePaperDips(quotes,[forecast],{now}).opportunities.length,1);
 const suspended=odds('Kalshi',undefined,now-200,{marketStatus:'SUSPENDED',size:0});
 assert.equal(screenLivePaperDips([...quotes,suspended],[forecast],{now}).opportunities.length,0);
 const conflict=odds('KALSHI',130,now-400);
 assert.equal(screenLivePaperDips([...quotes,conflict],[forecast],{now}).opportunities.length,0);
});

test('requires the same prop, a usable live state, and a forecast known when the quote arrived',()=>{
 const quotes=[odds('FanDuel',-140,now-1800),odds('FanDuel',120,now-400)];
 for(const wrong of [
  {...forecast,lineKey:'10.5'},{...forecast,periodKey:'Q4'},{...forecast,playerId:'player-8'},
  {...forecast,stateObservedAt:now-5100},{...forecast,asOf:now-100},{...forecast,pregameRevision:''}
 ]){
  assert.equal(screenLivePaperDips(quotes,[wrong],{now}).opportunities.length,0);
 }
 assert.equal(screenLivePaperDips(quotes,[forecast],{now:now+1600}).opportunities.length,0);
 assert.equal(screenLivePaperDips(quotes,[forecast,{...forecast,asOf:now-100}],{now}).opportunities.length,0);
 assert.equal(screenLivePaperDips(quotes,[forecast,{...forecast,probability:.75}],{now}).opportunities.length,0);
});

const received=(row,receivedAt)=>({...row,receivedAt});
const tape=(quotes,forecasts=[received(forecast,now-600)])=>({evidence:'SYNTHETIC',quotes,forecasts});
const kalshi=(ask,offset,patch={})=>({
 ...received(exchange('Kalshi',ask,now+offset),now+offset),...patch
});

test('replays an overlapping three-game slate and confirms or loses the selected quote by receipt time',()=>{
 const poly=(ask,offset)=>received(exchange('Polymarket US',ask,now+offset),now+offset);
 const book=(price,offset,eventId)=>received(odds('FanDuel',price,now+offset,{eventId}),now+offset);
 const datedForecasts=[received(forecast,now-600),
  received({...forecast,eventId:'nba:fixture-2'},now-500),
  received({...forecast,eventId:'nba:fixture-3'},now-500)];
 const quotes=[
  kalshi(.63,-900),kalshi(.44,0),kalshi(.43,325),
  poly(.62,-850),poly(.45,0),poly(.43,50),
  book(-145,-900,'nba:fixture-2'),book(130,30,'nba:fixture-2'),
  {...book(130,100,'nba:fixture-2'),marketStatus:'SUSPENDED',size:0},
  book(-140,-720,'nba:fixture-3'),book(110,200,'nba:fixture-3')
 ];
 const result=replayLivePaperDips(tape(quotes,datedForecasts));
 assert.equal(result.tapeEvidence,'SYNTHETIC');
 assert.equal(result.gamesWithQuotes,3);
 assert.equal(result.contractsWithQuotes,3);
 assert.deepEqual(result.venueCoverage,[
  {venue:'fanduel',gamesWithQuotes:2},{venue:'kalshi',gamesWithQuotes:1},{venue:'polymarket us',gamesWithQuotes:1}
 ]);
 assert.deepEqual(result.signals.map(signal=>[signal.best.venue,signal.quoteCheck.status]),[
  ['kalshi','QUOTE_CONFIRMED'],['fanduel','QUOTE_LOST'],['fanduel','INSUFFICIENT_OBSERVATIONS']
 ]);
 assert.deepEqual(result.signals[0].alternatives.map(offer=>offer.venue),['polymarket us']);
 assert.equal(result.signals[0].quoteCheck.receivedAt,now+325);
 assert.equal(result.repeatedSignals,1);
 assert.equal(result.ordersPlaced,0);
 assert.equal(result.externalRequests,0);
 assert.deepEqual(replayLivePaperDips(tape([...quotes].reverse(),[...datedForecasts].reverse())),result);
});

test('uses only forecasts received by the dip and applies later roster revisions to later dips',()=>{
 const quotes=[kalshi(.58,-900),kalshi(.44,0),kalshi(.57,11000),kalshi(.41,11200)];
 const lateForecast=received(forecast,now+1);
 const revisedForecast=received({
  ...forecast,probability:.58,pregameRevision:'roster-v5',asOf:now+11000,stateObservedAt:now+10900
 },now+11100);
 const result=replayLivePaperDips(tape(quotes,[lateForecast,revisedForecast]));
 assert.deepEqual(result.signals.map(signal=>[
  signal.detectedAt,signal.best.pregameRevision,signal.best.modelProbability
 ]),[[now+11200,'roster-v5',.58]]);
 assert.deepEqual(replayLivePaperDips(tape(quotes,[lateForecast])).signals,[]);
 assert.equal(replayLivePaperDips(tape(quotes,[received(forecast,now-600),revisedForecast])).signals.length,2);
});

test('requires later source-time evidence from the selected venue at usable price and size',()=>{
 const start=[kalshi(.59,-900),kalshi(.45,0)];
 for(const followup of [
  kalshi(.45,300,{observedAt:now+100}),
  kalshi(.45,1600),
  received(exchange('Polymarket US',.43,now+300),now+300),
  kalshi(.43,300,{lineKey:'10.5'})
 ]){
  assert.equal(replayLivePaperDips(tape([...start,followup])).signals[0].quoteCheck.status,'INSUFFICIENT_OBSERVATIONS');
 }
 for(const followup of [
  kalshi(.46,200),kalshi(.45,300,{size:.5}),kalshi(.45,300,{upstreamId:'alternate-feed'}),
  kalshi(.45,300,{marketStatus:'SUSPENDED'})
 ]){
  assert.equal(replayLivePaperDips(tape([...start,followup,kalshi(.43,350)])).signals[0].quoteCheck.status,'QUOTE_LOST');
 }
 const thin=[start[0],{...start[1],size:.5},kalshi(.43,350)];
 assert.equal(replayLivePaperDips(tape(thin)).signals[0].quoteCheck.status,'INSUFFICIENT_INITIAL_SIZE');
 assert.throws(()=>replayLivePaperDips(tape([kalshi(.45,0,{receivedAt:now-1})])),/INVALID_PAPER_DIP_REPLAY_OBSERVATION/);
 assert.throws(()=>replayLivePaperDips(tape(start),{delayMs:300,windowMs:250}),/INVALID_PAPER_DIP_REPLAY/);
});
