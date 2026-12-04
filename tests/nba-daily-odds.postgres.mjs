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
  const day=new Date('2026-12-04T04:59:59Z');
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

  const agingEvent={...event,bookmakers:event.bookmakers.map(book=>({
   ...book,last_update:new Date(Date.now()-21*60000).toISOString(),
  }))};
  await sql`update public.edgeforce_nba_daily_odds_v1 set events=${sql.json([agingEvent])}`;
  assert.equal(await reader.readNbaDailyOdds(20),null);

  await sql`update public.edgeforce_nba_daily_odds_v1 set received_at=now()-interval '21 minutes'`;
  assert.equal(await reader.readNbaDailyOdds(20),null);

  const loneBook={...event,bookmakers:[event.bookmakers[0]]};
  results=[loneBook];
  const nextDay=new Date('2026-12-04T05:00:00Z');
  assert.equal((await collector.collectNbaDailyOdds('fixture',nextDay)).status,'NO_CURRENT_PAIRS');
  assert.equal((await reader.collectNbaDailyOdds('fixture',nextDay)).status,'ALREADY_CLAIMED');
  assert.equal((await reader.collectNbaDailyOdds('fixture',day)).status,'ALREADY_CLAIMED');
  assert.equal(await reader.readNbaDailyOdds(20),null);
  assert.equal(starts,2);
 });

 await test('a provider policy block has a distinct receipt and consumes the daily claim',async()=>{
  failureKind='CREDIT_RESERVE';
  starts=0;
  const day=new Date('2026-12-05T05:00:00Z');
  assert.deepEqual(await collector.collectNbaDailyOdds('fixture',day),{
   status:'PROVIDER_BLOCKED',failureKind:'CREDIT_RESERVE',paidRequestAttempted:false,
   creditsUsed:null,remainingCredits:24,
  });
  assert.equal((await reader.collectNbaDailyOdds('fixture',day)).status,'ALREADY_CLAIMED');
  assert.equal(await reader.readNbaDailyOdds(20),null);
  assert.equal(starts,1);
 });
}finally{
 await sql`drop table if exists public.edgeforce_nba_daily_odds_v1`;
 await sql.end({timeout:5});
}
