import assert from 'node:assert/strict';
import {test} from 'node:test';
import postgres from 'postgres';
import {loadProvider} from './helpers/load-provider.mjs';

const url=new URL(process.env.SHARP_TEST_DATABASE_URL);
assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/edgeforce_snapshot_test');
const sql=postgres(url.toString(),{max:8,prepare:false});
const originalTime=new Date(Date.now()-60000).toISOString();
const observedAt=new Date(Date.now()-30000).toISOString();
const event={
 id:'fixture-nba',sport_title:'NBA',sport_key:'basketball_nba',
 home_team:'Boston Celtics',away_team:'Miami Heat',commence_time:new Date(Date.now()+3600000).toISOString(),
 bookmakers:['DraftKings','FanDuel'].map(title=>({title,last_update:originalTime,markets:[{
  key:'h2h',outcomes:[{name:'Boston Celtics',price:-125},{name:'Miami Heat',price:115}]
 }]}))
};
let results;
let starts=0;
let failureKind;
const probeTheOddsApiNba=async()=>{
 starts++;
 if(failureKind)return {ok:false,data:[],attempts:[],quota:{remaining:24},
  diagnostics:{failureKind,requests:[]}};
 return {ok:true,data:results,attempts:[{cost:1}],quota:{remaining:498},
  diagnostics:{requests:[{endpoint:'SPORT_ODDS',observedAt}]}};
};
const overrides={'../db':{db:()=>sql},'./theOddsApi':{probeTheOddsApiNba}};
const collector=loadProvider('nbaDailyOdds',overrides);
const reader=loadProvider('nbaDailyOdds',overrides);

try{
 await test('one credit claim per Eastern day persists across instances and the snapshot preserves source timestamps',async()=>{
  starts=0;
  results=[event];
  const day=()=>new Date('2026-12-04T04:59:59Z');
  assert.deepEqual(await reader.nbaDailyOddsReadiness(day()),{status:'UNCLAIMED'});
  const [before]=await sql`select to_regclass('public.edgeforce_nba_daily_odds_v1') as table`;
  assert.equal(before.table,null);
  const claims=await Promise.all(Array.from({length:14},(_,i)=>(i%2?collector:reader).collectNbaDailyOdds('fixture',day)));
  assert.equal(starts,1);
  const published=claims.filter(claim=>claim.status==='PUBLISHED');
  assert.equal(published.length,1);
  assert.equal(published[0].quotes,4);
  assert.equal(published[0].paidRequestAttempted,true);
  assert.ok(claims.every(claim=>['PUBLISHED','ALREADY_CLAIMED'].includes(claim.status)));
  const snapshot=await reader.readNbaDailyOdds(20);
  assert.equal(snapshot.observedAt,observedAt);
  assert.equal(snapshot.data.length,4);
  assert.ok(snapshot.data.every(quote=>quote.sourceTimestamp===originalTime));
  assert.deepEqual([...new Set(snapshot.data.map(quote=>quote.bookmaker))],['DraftKings','FanDuel']);
  assert.deepEqual(await reader.nbaDailyOddsReadiness(),{
   status:'FRESH',observedAt,expiresAt:new Date(snapshot.expiresAt).toISOString(),quotes:4,
  });

  const agingEvent={...event,bookmakers:event.bookmakers.map(book=>({
   ...book,last_update:new Date(Date.now()-21*60000).toISOString(),
  }))};
  await sql`update public.edgeforce_nba_daily_odds_v1 set events=${sql.json([agingEvent])}`;
  assert.equal(await reader.readNbaDailyOdds(20),null);

  await sql`update public.edgeforce_nba_daily_odds_v1 set received_at=now()-interval '21 minutes'`;
  assert.equal(await reader.readNbaDailyOdds(20),null);
  assert.deepEqual(await reader.nbaDailyOddsReadiness(day()),{status:'DAILY_CLAIMED_NO_FRESH_SNAPSHOT'});

  const loneBook={...event,bookmakers:[event.bookmakers[0]]};
  results=[loneBook];
  const nextDay=()=>new Date('2026-12-04T05:00:00Z');
  assert.deepEqual(await reader.nbaDailyOddsReadiness(nextDay()),{status:'UNCLAIMED'});
  assert.equal((await collector.collectNbaDailyOdds('fixture',nextDay)).status,'NO_CURRENT_PAIRS');
  assert.equal((await reader.collectNbaDailyOdds('fixture',nextDay)).status,'ALREADY_CLAIMED');
  assert.equal((await reader.collectNbaDailyOdds('fixture',day)).status,'ALREADY_CLAIMED');
  assert.equal(await reader.readNbaDailyOdds(20),null);
  assert.equal(starts,2);
 });

 await test('a provider policy block has a distinct receipt and consumes the daily claim',async()=>{
  failureKind='CREDIT_RESERVE';
  starts=0;
  const day=()=>new Date('2026-12-05T05:00:00Z');
  assert.deepEqual(await collector.collectNbaDailyOdds('fixture',day),{
   status:'PROVIDER_BLOCKED',failureKind:'CREDIT_RESERVE',paidRequestAttempted:false,
   creditsUsed:null,remainingCredits:24,
  });
  assert.equal((await reader.collectNbaDailyOdds('fixture',day)).status,'ALREADY_CLAIMED');
  assert.equal(await reader.readNbaDailyOdds(20),null);
  assert.equal(starts,1);
 });

 await test('the shared snapshot reaches the odds panel without public reads spending credits',async t=>{
  const previousFlag=process.env.THE_ODDS_API_NBA_DAILY_ENABLED;
  process.env.THE_ODDS_API_NBA_DAILY_ENABLED='true';
  t.after(()=>{
   if(previousFlag===undefined)delete process.env.THE_ODDS_API_NBA_DAILY_ENABLED;
   else process.env.THE_ODDS_API_NBA_DAILY_ENABLED=previousFlag;
  });
  const apiKey='fixture';
  let clockTime='2026-12-07T04:59:59Z';
  const clock=()=>new Date(clockTime);
  const paidRequests=[];
  let crossMidnight=false;
  t.mock.method(globalThis,'fetch',async input=>{
   const path=new URL(input).pathname;
   if(path==='/v4/sports/'){
    if(crossMidnight)clockTime='2026-12-07T05:00:00Z';
    return Response.json([{key:'basketball_nba',active:true}],{
     headers:{'x-requests-remaining':'499','x-requests-last':'0'},
    });
   }
   assert.equal(path,'/v4/sports/basketball_nba/odds');
   paidRequests.push(path);
   return Response.json([event],{
    headers:{'x-requests-remaining':'498','x-requests-last':'1'},
   });
  });
  const config={id:'the-odds-api',name:'The Odds API',capability:'ODDS',url:'the-odds-api://live-board',
   apiKey,enabled:true,priority:1,timeoutMs:7000,maxAgeMin:20,marketRole:'PUBLIC',consensusWeight:1};
  const adapterOverrides={'../db':{db:()=>sql}};
  const {fetchProviderJson}=loadProvider('http',adapterOverrides);
  const {collectNbaDailyOdds}=loadProvider('nbaDailyOdds',adapterOverrides);

  assert.equal((await fetchProviderJson(config)).diagnostics.failureKind,'CREDIT_PAUSED');
  assert.equal(paidRequests.length,0);

  crossMidnight=true;
  const rollover=await collectNbaDailyOdds(apiKey,clock);
  assert.equal(rollover.status,'PROVIDER_BLOCKED');
  assert.equal(rollover.failureKind,'DEADLINE');
  assert.equal(rollover.paidRequestAttempted,false);
  crossMidnight=false;
  assert.equal((await collectNbaDailyOdds(apiKey,clock)).status,'PUBLISHED');
  assert.equal((await collectNbaDailyOdds(apiKey,clock)).status,'ALREADY_CLAIMED');

  const {fetchNormalizedOdds,oddsSnapshotCurrent}=loadProvider('odds',{
   ...adapterOverrides,'./config':{configuredProviders:()=>[config]},
   './healthStore':{loadProviderHealthStates:async()=>new Map(),recordProviderResult:async()=>{}},
  });
  const panel=await fetchNormalizedOdds();
  assert.equal(panel.mode,'live');
  assert.equal(panel.degraded,true);
  assert.equal(panel.panelMarkets.length,4);
  assert.equal(panel.markets.length,2);
  assert.ok(panel.panelMarkets.every(quote=>quote.sourceTimestamp===originalTime));
  for(const quote of panel.markets){
   assert.equal(quote.consensus.bookCount,2);
   assert.equal(quote.consensus.providerCount,1);
  }
  assert.equal(panel.attempts[0].diagnostics.cacheHit,true);
  assert.deepEqual(panel.attempts[0].diagnostics.requests,[]);
  const expiresAt=Date.parse(originalTime)+20*60000;
  assert.equal(panel.attempts[0].diagnostics.snapshotExpiresAt,expiresAt);
  assert.equal(oddsSnapshotCurrent(panel,expiresAt-1),true);
  assert.equal(oddsSnapshotCurrent(panel,expiresAt),false);

  const started={...event,commence_time:new Date(Date.now()-60000).toISOString()};
  await sql`update public.edgeforce_nba_daily_odds_v1 set events=${sql.json([started])}`;
  assert.equal((await fetchProviderJson(config)).diagnostics.failureKind,'CREDIT_PAUSED');
  assert.equal(paidRequests.length,1);
 });
}finally{
 await sql`drop table if exists public.edgeforce_nba_daily_odds_v1`;
 await sql.end({timeout:5});
}
