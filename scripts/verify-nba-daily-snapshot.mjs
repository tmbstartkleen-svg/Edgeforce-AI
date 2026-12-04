import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import postgres from 'postgres';
import {loadProvider} from '../tests/helpers/load-provider.mjs';

const database=new URL(process.env.DATABASE_URL);
const local=['127.0.0.1','localhost'].includes(database.hostname);
const production=process.argv[3]==='--production';
if(production)assert.equal(local,false);
else{
 assert.equal(local,true);
 assert.equal(database.pathname,'/edgeforce_nba_staging');
}
assert.equal(process.env.THE_ODDS_API_NBA_DAILY_ENABLED,'true');

const collection=JSON.parse(readFileSync(process.argv[2],'utf8'));
assert.equal(collection.status,'PUBLISHED');
assert.equal(collection.paidRequestAttempted,true);
assert.ok(Number.isInteger(collection.creditsUsed)&&collection.creditsUsed>=0&&collection.creditsUsed<=1);
assert.ok(collection.eventCount>0);

const sql=postgres(database.toString(),{prepare:false});
const dbOverride={'../db':{db:()=>sql}};
const config={
 id:'the-odds-api',name:'The Odds API',capability:'ODDS',url:'the-odds-api://live-board',
 apiKey:'staging-readback',enabled:true,priority:1,timeoutMs:7000,maxAgeMin:20,
 marketRole:'PUBLIC',consensusWeight:1,
};
let providerRequests=0;
const originalFetch=globalThis.fetch;
globalThis.fetch=async()=>{
 providerRequests++;
 throw new Error('The staging readback must use only stored odds.');
};

try{
 const {collectNbaDailyOdds,readNbaDailyOdds}=loadProvider('nbaDailyOdds',dbOverride);
 const [claim]=await sql`select eastern_day::text as day from public.edgeforce_nba_daily_odds_v1 where slot`;
 assert.ok(claim?.day);
 const duplicate=await collectNbaDailyOdds(config.apiKey,()=>new Date(`${claim.day}T17:00:00Z`));
 assert.equal(duplicate.status,'ALREADY_CLAIMED');
 const {fetchNormalizedOdds}=loadProvider('odds',{
  ...dbOverride,
  './config':{configuredProviders:()=>[config]},
  './healthStore':{loadProviderHealthStates:async()=>new Map(),recordProviderResult:async()=>{}},
 });
 const panel=await fetchNormalizedOdds();
 assert.equal(panel.mode,'live');
 assert.equal(panel.degraded,true);
 assert.equal(panel.panelMarkets.length,collection.quotes);
 assert.equal(panel.attempts[0].diagnostics.cacheHit,true);
 assert.equal(panel.attempts[0].diagnostics.requests.length,0);
 assert.ok(panel.panelMarkets.every(quote=>quote.sourceTimestamp&&Date.parse(quote.sourceTimestamp)<=Date.parse(collection.observedAt)));
 assert.ok(panel.markets.length>0);
 for(const quote of panel.markets){
  assert.equal(quote.consensus.bookCount,2);
  assert.equal(quote.consensus.providerCount,1);
 }
 const observedMs=Date.parse(collection.observedAt);
 const expiration=await readNbaDailyOdds(20,observedMs+20*60000);
 assert.equal(expiration,null);
 const firstTipoff=Math.min(...panel.panelMarkets.map(quote=>Date.parse(quote.startTime)));
 const atTipoff=await readNbaDailyOdds(20,firstTipoff);
 assert.ok(atTipoff===null||atTipoff.data.every(quote=>Date.parse(quote.startTime)>firstTipoff));
 assert.equal(providerRequests,0);
 console.log(JSON.stringify({
  status:production?'PRODUCTION_SNAPSHOT_VERIFIED':'STAGING_VERIFIED',
  observedAt:collection.observedAt,creditsUsed:collection.creditsUsed,
  remainingCredits:collection.remainingCredits,events:collection.eventCount,
  storedQuotes:panel.panelMarkets.length,consensusRows:panel.markets.length,
  expiryRuleVerified:true,firstTipoff:new Date(firstTipoff).toISOString(),
  sportsbooks:2,upstreamProviders:1,duplicateCollection:duplicate.status,readbackProviderRequests:providerRequests,
 },null,2));
}finally{
 globalThis.fetch=originalFetch;
 await sql.end({timeout:5});
}
