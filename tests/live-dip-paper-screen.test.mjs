import test from 'node:test';
import assert from 'node:assert/strict';
import {screenLivePaperDips} from '../src/lib/intelligence-core/live-dip-paper-screen.mjs';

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
