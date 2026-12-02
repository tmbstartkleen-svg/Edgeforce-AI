import * as providerCoverage from '../src/lib/intelligence-core/provider-archive-coverage.mjs';
import * as fixtureLink from '../src/lib/intelligence-core/fixture-linked-movement.mjs';
import * as ingame from '../src/lib/intelligence-core/in-game-evidence.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as crypto from 'node:crypto';
import * as core from '../src/lib/intelligence-core/sports-evidence.mjs';
import * as engine from '../src/lib/intelligence-core/market-opportunity-engine.mjs';
import * as identity from '../src/lib/intelligence-core/market-identity-and-movement.mjs';
import * as edgeJoin from '../src/lib/intelligence-core/d1-verified-edge-join.mjs';
const now=Date.parse('2026-10-25T12:00:00Z');
const input={source_id:'network',upstream_id:'origin',event_id:'event-1',payload_hash:'b'.repeat(64),observed_at:new Date(now-1000).toISOString()};
const quote={source_event_id:'event-1',market_key:'moneyline',selection_key:'home',payload_sha256:'a'.repeat(64)};
const run={event_id:'event-1',market_key:'moneyline',selection_key:'home',run_count:1000,model_version:'v1',created_at:new Date(now).toISOString(),feature_snapshot:JSON.stringify({quotePayloadSha256:quote.payload_sha256,monteCarlo:{runs:1000,hits:650},inputEvidence:[input]})};
test('MC uses actual hits and trials, with a bounded sampling interval',()=>{
 const result=core.monteCarloForQuote(quote,[{...run,model_probability:.99}],[input],now);
 assert.equal(result.percent,65);assert.equal(result.runs,1000);assert.equal(result.calibrated,false);
 assert.ok(result.low<65&&result.high>65&&result.low>0&&result.high<100);
});
test('no fallback from generic or market-implied probabilities',()=>{
 assert.equal(core.monteCarloForQuote(quote,[{...run,feature_snapshot:'{}',model_probability:.99}],[],now),null);
});
test('wrong quote, event, market, selection, stale runs and missing inputs are rejected',()=>{
 for(const patch of [{event_id:'other'},{market_key:'spread'},{selection_key:'away'},{created_at:new Date(now-1200001).toISOString()},{created_at:new Date(now+1).toISOString()},{feature_snapshot:'invalid'},{run_count:1001}])assert.equal(core.monteCarloForQuote(quote,[{...run,...patch}],[input],now),null);
 assert.equal(core.monteCarloForQuote({...quote,payload_sha256:'c'.repeat(64)},[run],[input],now),null);
 assert.equal(core.monteCarloForQuote(quote,[run],[],now),null);
 assert.equal(core.monteCarloForQuote(quote,[run],[{...input,upstream_id:'wrong'}],now),null);
});
test('invalid trial counts and unobserved/late input references are rejected',()=>{
 const base=JSON.parse(run.feature_snapshot);
 for(const mc of [{runs:99,hits:50},{runs:1000,hits:1001},{runs:1000,hits:-1},{runs:1000,hits:1.5}])assert.equal(core.monteCarloForQuote(quote,[{...run,feature_snapshot:JSON.stringify({...base,monteCarlo:mc})}],[input],now),null);
 const later={...input,observed_at:new Date(now+1).toISOString()};
 assert.equal(core.monteCarloForQuote(quote,[{...run,feature_snapshot:JSON.stringify({...base,inputEvidence:[later]})}],[later],now),null);
});
test('all registered sports remain visible and score feeds never imply odds coverage',()=>{
 const rows=core.buildSportsCoverage([{id:'epl',label:'EPL',family:'soccer'},{id:'tennis-atp',label:'ATP',family:'tennis'},{id:'ncaam-basketball',label:'NCAAB',family:'basketball'}],[{source_id:'espn-scoreboard-soccer-epl',total:3,latest:new Date(now-2*86400000).toISOString()},{source_id:'espn-scoreboard-ncaab',total:2,latest:new Date(now).toISOString()}],now);
 assert.equal(rows.length,3);assert.equal(rows[0].status,'STALE_STORED_SCORES');assert.equal(rows[1].status,'NO_STORED_SCORES');assert.equal(rows[2].observations,2);
});
function load(path,dependencies={}){
 const exports={};
 const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{exports,require:name=>{if(!(name in dependencies))throw Error(name);return dependencies[name]},Response,Request,Date,Map,Set,URL});return exports;
}
const registry=load('src/lib/sportRegistry.ts');
const normalizer=load('worker/d1-sportsbook-opportunity-review.ts',{'node:crypto':crypto,'../src/lib/intelligence-core/market-opportunity-engine.mjs':engine,'../src/lib/intelligence-core/market-identity-and-movement.mjs':identity,'../src/lib/intelligence-core/d1-verified-edge-join.mjs':edgeJoin});
const {d1SportsEvidence}=load('worker/d1-sports-evidence.ts',{'node:crypto':crypto,'../src/lib/sportRegistry':registry,'./d1-sportsbook-opportunity-review':normalizer,'../src/lib/intelligence-core/sports-evidence.mjs':core});
const token='test-operator-token-32-characters';
test('authentication precedes all reads from both stores',async()=>{
 const db={prepare(){throw Error('must not access')}};
 const response=await d1SportsEvidence(new Request('https://example.test'),{CRON_SECRET:token,INTELLIGENCE_DB:db,SPORTS_NETWORK_DB:db});assert.equal(response.status,401);
});
test('empty stores expose the full registry with unavailable odds and no writes',async()=>{
 const queries=[];const db={prepare(sql){assert.match(sql,/^SELECT /);queries.push(sql);return {bind(){return {all:async()=>({results:[]})}}}}};
 const response=await d1SportsEvidence(new Request('https://example.test',{headers:{authorization:'Bearer '+token}}),{CRON_SECRET:token,INTELLIGENCE_DB:db,SPORTS_NETWORK_DB:db});
 const data=await response.json();assert.equal(response.status,200);assert.equal(data.coverage.length,registry.GLOBAL_SPORT_REGISTRY.length);assert.equal(data.rows.length,0);assert.equal(data.completeCoverageCertified,false);assert.equal(data.externalRequests,0);assert.equal(queries.length,4);
});
test('missing network binding fails explicitly rather than presenting zero coverage',async()=>{
 const response=await d1SportsEvidence(new Request('https://example.test',{headers:{authorization:'Bearer '+token}}),{CRON_SECRET:token,INTELLIGENCE_DB:{prepare(){}}});assert.equal(response.status,503);
});
test('real archive identity and checksum gate the odds beside simulation columns',async()=>{
 const time=Date.now();
 const raw={sourceId:'approved',upstreamId:'origin',sourceEventId:'event',market:'moneyline',selection:'home',bookmaker:'Book',odds:-110,observedAt:time-1000,settlementKey:'full-time',outcomeSetType:'TWO_WAY',outcomes:['home','away'],currency:'USD',venueType:'SPORTSBOOK',sport:'nfl',league:'NFL',home:'Home',away:'Away',startTime:new Date(time+3600000).toISOString()};
 const text=JSON.stringify(raw);
 const row={source_id:raw.sourceId,upstream_id:raw.upstreamId,source_event_id:raw.sourceEventId,market_key:raw.market,selection_key:raw.selection,bookmaker:raw.bookmaker,american_odds:raw.odds,source_observed_at:new Date(raw.observedAt).toISOString(),raw_json:text,payload_sha256:crypto.createHash('sha256').update(text).digest('hex'),sport:raw.sport,league:raw.league,home_team:raw.home,away_team:raw.away,start_time:raw.startTime};
 const check=async change=>{
  const db={prepare(sql){return {bind(){return {all:async()=>({results:sql.includes('FROM sports_market_snapshots')?[{...row,...change}]:sql.includes("source_type='ODDS'")?[{source_id:'approved',upstream_id:'origin'}]:[]})}}}}};
  return (await d1SportsEvidence(new Request('https://example.test',{headers:{authorization:'Bearer '+token}}),{CRON_SECRET:token,INTELLIGENCE_DB:db,SPORTS_NETWORK_DB:db})).json();
 };
 const data=await check({});assert.equal(data.rows.length,1);assert.equal(data.rows[0].odds,-110);assert.equal(data.rows[0].monteCarlo,null);
 assert.equal((await check({sport:'tennis'})).rows.length,0);
 assert.equal((await check({payload_sha256:'0'.repeat(64)})).rows.length,0);
});

const scoreAt=(observed,patch={},rowPatch={})=>{
 const id=rowPatch.event_id??'fixture-1';
 const payload=JSON.stringify({sport:'nba',sourceEventId:id,status:'STATUS_IN_PROGRESS',eventDate:new Date(observed-3600000).toISOString(),teams:[{name:'Home',score:'91'},{name:'Away',score:'88'}],observationTimeIsCollectionTime:true,...patch});
 return {source_id:'espn-scoreboard-nba',upstream_id:'site.api.espn.com',event_id:id,observation_kind:'score',observed_at:new Date(observed).toISOString(),payload_hash:crypto.createHash('sha256').update(payload).digest('hex'),payload,source_enabled:1,source_type:'scoreboard',...rowPatch};
};
test('scoreboard review preserves collection freshness, actual status, and source namespace',()=>{
 const recent=scoreAt(now-1000),scheduled=scoreAt(now-5000,{status:'STATUS_SCHEDULED',eventDate:new Date(now-100000).toISOString()},{event_id:'scheduled'}),stale=scoreAt(now-181000,{}, {event_id:'old'});
 const r=ingame.reviewScoreboardState([recent,scheduled,stale],{now});
 assert.equal(r.status,'REFERENCE_SCORE_STATES');assert.equal(r.games.length,3);
 assert.equal(r.games[0].reportedState,'IN_PROGRESS_REPORTED');assert.equal(r.games[0].freshness,'RECENT_COLLECTION');
 assert.equal(r.games[1].reportedState,'SCHEDULED_REPORTED');assert.equal(r.games[1].teams[0].score,null);
 assert.equal(r.games[2].freshness,'STALE_COLLECTION');
 assert.equal(r.classification,'SCORES_NOT_ODDS');assert.equal(r.liveCoverageCertified,false);
 assert.equal(r.sourceTimeBasis,'COLLECTOR_OBSERVATION_TIME');
});
test('latest conflicting or corrupt scoreboard observations never revive older scores',()=>{
 const older=scoreAt(now-5000);
 const newer=scoreAt(now-1000);
 const conflicting=scoreAt(now-1000,{teams:[{name:'Home',score:'90'},{name:'Away',score:'88'}]});
 const r=ingame.reviewScoreboardState([older,newer,conflicting],{now});
 assert.equal(r.games.length,0);assert.equal(r.conflicts,1);
 assert.equal(ingame.reviewScoreboardState([older,{...newer,payload_hash:'0'.repeat(64)}],{now}).games.length,0);
 assert.equal(ingame.reviewScoreboardState([scoreAt(now-1000,{sourceEventId:'wrong'})],{now}).games.length,0);
 assert.equal(ingame.reviewScoreboardState([scoreAt(now+1)],{now}).games.length,0);
 assert.equal(ingame.reviewScoreboardState([scoreAt(now-1,{}, {source_enabled:0})],{now}).games.length,0);
 assert.equal(ingame.reviewScoreboardState([older,newer],{now,maxRows:1}).status,'TRUNCATED_WINDOW');
});
test('legacy NFL collector evidence is accepted only with matching collection timestamp',()=>{
 const t=now-1000;
 const payload={sport:'NFL',sourceEventId:undefined,eventId:'fixture-1',source:'ESPN_PUBLIC_SCOREBOARD',observedAt:new Date(t).toISOString(),observationTimeIsCollectionTime:undefined,teams:[{team:'Home',score:'21'},{team:'Away',score:'14'}]};
 const rowPatch={source_id:'espn-scoreboard-nfl'};
 assert.equal(ingame.reviewScoreboardState([scoreAt(t,payload,rowPatch)],{now}).games.length,1);
 assert.equal(ingame.reviewScoreboardState([scoreAt(t,{...payload,observedAt:new Date(t-1).toISOString()},rowPatch)],{now}).games.length,0);
});
const moveQuote=(observedAt,odds,extra={})=>({eventId:'fixture-1',marketKey:'moneyline',settlementKey:'NBA_FULL',sport:'nba',currency:'USD',venueType:'SPORTSBOOK',side:'BACK',outcomes:['Home','Away'],selection:'Home',bookmaker:'DraftKings',providerId:'p1',upstreamId:'u1',observedAt,odds,...extra});
test('movement compares two distinct observations only within exact source and market identity',()=>{
 const a=moveQuote(now-10000,100),b=moveQuote(now-1000,-150);
 const r=ingame.reviewArchivedPriceMovement([a,b,moveQuote(now-1000,200,{providerId:'p2'}),moveQuote(now-1000,200,{currency:'EUR'})],{now});
 assert.equal(r.series.length,1);assert.equal(r.series[0].observations,2);
 assert.ok(Math.abs(r.series[0].movementPp-10)<1e-9);
 assert.equal(r.series[0].gameStateJoined,false);assert.equal(r.fixtureMappingStatus,'NO_APPROVED_CROSS_PROVIDER_MAPPING');
 assert.equal(ingame.reviewArchivedPriceMovement([a,a],{now}).series.length,0);
 assert.equal(ingame.reviewArchivedPriceMovement([a,b,moveQuote(now-1000,-130)],{now}).conflicts,1);
 assert.equal(ingame.reviewArchivedPriceMovement([a,b],{now,maxRows:1}).status,'TRUNCATED_WINDOW');
});
const {d1InGameReview}=load('worker/d1-in-game-review.ts',{'node:crypto':crypto,'./d1-sportsbook-opportunity-review':normalizer,'../src/lib/intelligence-core/in-game-evidence.mjs':ingame,'../src/lib/intelligence-core/fixture-linked-movement.mjs':fixtureLink});
test('in-game gateway authenticates first and handles missing score and odds lanes independently',async()=>{
 const noAccess={prepare(){throw Error('must not read')}};
 const req=new Request('https://example.test',{headers:{authorization:'Bearer '+token}});
 assert.equal((await d1InGameReview(new Request('https://example.test'),{CRON_SECRET:token,SPORTS_NETWORK_DB:noAccess,INTELLIGENCE_DB:noAccess})).status,401);
 const reads=[];
 const scoreDb={prepare(sql){assert.match(sql,/^SELECT /);assert.match(sql,/LIMIT 301/);reads.push(sql);return {bind(){return {all:async()=>({results:[scoreAt(Date.now()-1000)]})}}}}};
 const r=await (await d1InGameReview(req,{CRON_SECRET:token,SPORTS_NETWORK_DB:scoreDb})).json();
 assert.equal(reads.length,1);assert.equal(r.scoreLane.report.games.length,1);
 assert.equal(r.marketLane.status,'ODDS_ARCHIVE_UNAVAILABLE');assert.equal(r.joinedMarkets,0);
 assert.equal(r.externalRequests,0);assert.equal(r.ordersPlaced,0);
});

const startAt=new Date(now-3600000).toISOString();
const fixtureOdds={eventId:'book-fixture-99',eventStartTime:Date.parse(startAt),fixtureEvidence:{league:'NBA',home:'Home Club',away:'Away Club',startAt}};
const mapping={id:'mapping-1',approved:true,reviewer:'reviewer-1',evidenceRef:'fixture-review-1',
 reviewedAt:new Date(now-7200000).toISOString(),recordedAt:new Date(now-7199000).toISOString(),expiresAt:new Date(now+3600000).toISOString(),
 score:{sourceId:'espn-scoreboard-nba',upstreamId:'site.api.espn.com',eventId:'fixture-1',sport:'nba',startAt,teams:['Home','Away']},
 odds:{sourceId:'p1',upstreamId:'u1',eventId:'book-fixture-99',sport:'nba',league:'NBA',home:'Home Club',away:'Away Club',startAt}};
const manifest=(mappings=[mapping])=>JSON.stringify({version:1,mappings});
const fixtureScores=[
 scoreAt(now-11000,{eventDate:startAt,teams:[{name:'Home',score:'90'},{name:'Away',score:'88'}]}),
 scoreAt(now-2000,{eventDate:startAt,teams:[{name:'Away',score:'88'},{name:'Home',score:'93'}]})
];
const fixtureMoves=ingame.reviewArchivedPriceMovement([moveQuote(now-10000,100,fixtureOdds),moveQuote(now-1000,-150,fixtureOdds)],{now});
const align=(overrides={})=>fixtureLink.reviewFixtureLinkedMovement({manifest:manifest(),scoreRows:fixtureScores,movement:fixtureMoves,now,...overrides});
test('reviewed mapping joins distinct source event IDs and explicit team aliases using collection snapshots',()=>{
 const r=align();
 assert.equal(r.status,'REVIEWED_REFERENCE_ALIGNMENT');assert.equal(r.joinedMarkets,1);
 const row=r.rows[0];
 assert.equal(row.scoreEventId,'fixture-1');assert.equal(row.oddsEventId,'book-fixture-99');
 assert.deepEqual(row.teams,[{name:'Home Club',before:90,after:93,change:3},{name:'Away Club',before:88,after:88,change:0}]);
 assert.equal(row.observationCount,2);assert.ok(Math.abs(row.movementPp-10)<1e-9);
 assert.ok(Date.parse(row.firstScoreCollectedAt)<=Date.parse(row.firstQuoteObservedAt));
 assert.ok(Date.parse(row.lastScoreCollectedAt)<=Date.parse(row.lastQuoteObservedAt));
 assert.equal(r.externallyVerified,false);assert.equal(r.lookaheadCertified,false);assert.equal(r.causalityCertified,false);
 assert.equal(row.receiptTimingCertified,false);assert.equal(r.executable,false);
});
test('manifest is fail-closed when absent, malformed, duplicated or recorded after the price window began',()=>{
 assert.equal(align({manifest:undefined}).status,'MAPPING_NOT_CONFIGURED');
 assert.equal(align({manifest:'not-json'}).status,'MAPPING_MANIFEST_INVALID');
 assert.equal(align({manifest:manifest([mapping,{...mapping,id:'duplicate'}])}).status,'MAPPING_MANIFEST_INVALID');
 assert.equal(align({manifest:manifest([mapping,{...mapping,id:'ambiguous',odds:{...mapping.odds,eventId:'other'}}])}).status,'MAPPING_MANIFEST_INVALID');
 assert.equal(align({manifest:manifest([{...mapping,recordedAt:new Date(now-9000).toISOString()}])}).withheld.MAPPING_OUTSIDE_REVIEW_WINDOW,1);
 assert.equal(align({manifest:manifest([{...mapping,expiresAt:new Date(now-1).toISOString()}])}).withheld.MAPPING_OUTSIDE_REVIEW_WINDOW,1);
 assert.equal(align({scoreRows:null}).status,'ARCHIVES_UNAVAILABLE_OR_TRUNCATED');
});
test('inconsistent odds metadata, wrong namespace, and equal or later-only scores cannot qualify',()=>{
 const changed=ingame.reviewArchivedPriceMovement([moveQuote(now-10000,100,fixtureOdds),
  moveQuote(now-1000,-150,{...fixtureOdds,fixtureEvidence:{...fixtureOdds.fixtureEvidence,home:'Different home'}})],{now});
 assert.equal(changed.series[0].fixtureEvidence,null);
 assert.equal(align({movement:changed}).withheld.ODDS_FIXTURE_EVIDENCE_MISMATCH,1);
 assert.equal(align({manifest:manifest([{...mapping,odds:{...mapping.odds,upstreamId:'different'}}])}).withheld.NO_REVIEWED_FIXTURE_MAPPING,1);
 assert.equal(align({scoreRows:[fixtureScores[0]]}).withheld.INSUFFICIENT_DISTINCT_SCORE_OBSERVATIONS,1);
 assert.equal(align({scoreRows:[fixtureScores[0],scoreAt(now,{eventDate:startAt})]}).withheld.INSUFFICIENT_DISTINCT_SCORE_OBSERVATIONS,1);
});
test('score conflicts, incorrect fixture metadata, status changes and corrections block alignment',()=>{
 const intermediate=scoreAt(now-5000,{eventDate:startAt,teams:[{name:'Home',score:'92'},{name:'Away',score:'88'}]});
 const corrupt={...intermediate,payload_hash:'0'.repeat(64)};
 const conflict=scoreAt(now-5000,{eventDate:startAt,teams:[{name:'Home',score:'91'},{name:'Away',score:'88'}]});
 assert.equal(align({scoreRows:[...fixtureScores,corrupt]}).withheld.CONFLICT_OR_NON_ACTIVE_SCORE_STATE,1);
 assert.equal(align({scoreRows:[...fixtureScores,intermediate,conflict]}).withheld.CONFLICT_OR_NON_ACTIVE_SCORE_STATE,1);
 assert.equal(align({scoreRows:[...fixtureScores,scoreAt(now-5000,{eventDate:startAt,status:'STATUS_FINAL'})]}).withheld.CONFLICT_OR_NON_ACTIVE_SCORE_STATE,1);
 assert.equal(align({scoreRows:[...fixtureScores,scoreAt(now-5000,{eventDate:new Date(now-3601000).toISOString()})]}).withheld.CONFLICT_OR_NON_ACTIVE_SCORE_STATE,1);
 assert.equal(align({scoreRows:[...fixtureScores,scoreAt(now-5000,{eventDate:startAt,teams:[{name:'Home',score:'94'},{name:'Away',score:'88'}]})]}).withheld.SCORE_CORRECTION_OR_RESET,1);
});

test('in-game gateway attaches raw fixture metadata only after archive validation and accepts mapping only from server configuration',async()=>{
 const current=Date.now(),scheduled=new Date(current-3600000).toISOString();
 const scoreRows=[
  scoreAt(current-11000,{eventDate:scheduled}),
  scoreAt(current-2000,{eventDate:scheduled,teams:[{name:'Home',score:'93'},{name:'Away',score:'88'}]})
 ];
 const quoteRow=(observedAt,odds)=>{
  const raw={sourceId:'p1',upstreamId:'u1',sourceEventId:'book-fixture-99',market:'moneyline',selection:'Home',bookmaker:'DraftKings',odds,observedAt,
   settlementKey:'NBA_FULL',outcomeSetType:'TWO_WAY',outcomes:['Home','Away'],currency:'USD',venueType:'SPORTSBOOK',sport:'nba',league:'NBA',home:'Home Club',away:'Away Club',startTime:scheduled};
  const raw_json=JSON.stringify(raw);
  return {source_id:raw.sourceId,upstream_id:raw.upstreamId,source_event_id:raw.sourceEventId,market_key:raw.market,selection_key:raw.selection,bookmaker:raw.bookmaker,american_odds:odds,
   source_observed_at:new Date(observedAt).toISOString(),raw_json,payload_sha256:crypto.createHash('sha256').update(raw_json).digest('hex'),sport:raw.sport,league:raw.league,home_team:raw.home,away_team:raw.away,start_time:raw.startTime};
 };
 const oddsRows=[quoteRow(current-10000,100),quoteRow(current-1000,-150)];
 const config=manifest([{...mapping,reviewedAt:new Date(current-7200000).toISOString(),recordedAt:new Date(current-7199000).toISOString(),expiresAt:new Date(current+3600000).toISOString(),score:{...mapping.score,startAt:scheduled},odds:{...mapping.odds,startAt:scheduled}}]);
 const db=rows=>({prepare(sql){assert.match(sql,/^SELECT /);return {bind(){return {all:async()=>({results:rows})}}}}});
 const req=new Request('https://example.test?manifest='+encodeURIComponent(config),{headers:{authorization:'Bearer '+token}});
 const env={CRON_SECRET:token,SPORTS_NETWORK_DB:db(scoreRows),INTELLIGENCE_DB:db(oddsRows)};
 const absent=await (await d1InGameReview(req,env)).json();
 assert.equal(absent.joinedMarkets,0);assert.equal(absent.fixtureAlignment.status,'MAPPING_NOT_CONFIGURED');
 const linked=await (await d1InGameReview(req,{...env,FIXTURE_MAPPING_REVIEW_JSON:config})).json();
 assert.equal(linked.joinedMarkets,1);assert.equal(linked.fixtureAlignment.status,'REVIEWED_REFERENCE_ALIGNMENT');
 assert.equal(linked.scoreLane.rawRows,undefined);assert.equal(linked.fixtureAlignment.rows[0].receiptTimingCertified,false);
 const invalid=await (await d1InGameReview(req,{...env,FIXTURE_MAPPING_REVIEW_JSON:config,INTELLIGENCE_DB:db([oddsRows[0],{...oddsRows[1],payload_sha256:'0'.repeat(64)}])})).json();
 assert.equal(invalid.joinedMarkets,0);assert.equal(invalid.marketLane.rejected,1);
});

test('sportsbook review preserves quote checksums and withholds corrupted archive instead of older-price fallback',async()=>{
 const current=Date.now(),startTime=new Date(current+3600000).toISOString();
 const quoteRow=(selection,bookmaker,sourceId,upstreamId,observedAt,odds)=>{
  const raw={sourceId,upstreamId,sourceEventId:'fixture-a',market:'moneyline',selection,bookmaker,odds,observedAt,settlementKey:'NBA_FULL',outcomeSetType:'TWO_WAY',outcomes:['Home','Away'],currency:'USD',venueType:'SPORTSBOOK',sport:'nba',league:'NBA',home:'Home',away:'Away',startTime};
  const raw_json=JSON.stringify(raw);
  return {source_id:sourceId,upstream_id:upstreamId,source_event_id:raw.sourceEventId,market_key:raw.market,selection_key:selection,bookmaker,american_odds:odds,source_observed_at:new Date(observedAt).toISOString(),raw_json,payload_sha256:crypto.createHash('sha256').update(raw_json).digest('hex')};
 };
 const home=quoteRow('Home','Book A','p1','u1',current-1000,150),away=quoteRow('Away','Book B','p2','u2',current-2000,150);
 const registry=[{source_id:'p1',upstream_id:'u1'},{source_id:'p2',upstream_id:'u2'}];
 const makeDb=rows=>({prepare(sql){return {bind(){return {all:async()=>({results:sql.includes('FROM sports_market_snapshots')?rows:sql.includes('FROM intelligence_sources')?registry:[]})}}}}});
 const req=new Request('https://example.test',{headers:{authorization:'Bearer '+token}});
 const result=await normalizer.d1SportsbookOpportunityReview(req,{CRON_SECRET:token,INTELLIGENCE_DB:makeDb([home,away])});
 assert.equal(result.status,200);
 const body=await result.json(),legs=body.opportunities.opportunities[0].stakes;
 assert.equal(legs.find(x=>x.selection==='Home').archivePayloadSha256,home.payload_sha256);
 assert.equal(legs.find(x=>x.selection==='Home').providerId,'p1');
 assert.equal(body.opportunities.opportunities[0].crossProviderFixtureCertified,false);
 const corrupt=await normalizer.d1SportsbookOpportunityReview(req,{CRON_SECRET:token,INTELLIGENCE_DB:makeDb([home,away,{...home,payload_sha256:'0'.repeat(64)}])});
 assert.equal(corrupt.status,503);assert.equal((await corrupt.json()).error,'ARCHIVE_CHECKSUM_MISMATCH');
});

const coverageRegistry=[
 {source_id:'provider-a',upstream_id:'upstream-a',source_type:'ODDS',enabled:1},
 {source_id:'provider-b',upstream_id:'upstream-a',source_type:'ODDS',enabled:1},
 {source_id:'provider-c',upstream_id:'upstream-c',source_type:'ODDS',enabled:0},
 {source_id:'provider-d',upstream_id:'upstream-d',source_type:'ODDS',enabled:1}
];
const coverageQuote=(clock,sourceId='provider-a',patch={},extra={})=>{
 const raw={sourceId,upstreamId:coverageRegistry.find(s=>s.source_id===sourceId)?.upstream_id??'unknown',
  sourceEventId:'fixture-a',market:'moneyline',selection:'Home',bookmaker:'DraftKings',odds:-110,observedAt:clock-5000,
  settlementKey:'NBA_FULL',outcomeSetType:'TWO_WAY',outcomes:['Home','Away'],currency:'USD',venueType:'SPORTSBOOK',sport:'nba',
  league:'NBA',home:'Home',away:'Away',startTime:new Date(clock+3600000).toISOString(),...patch};
 const raw_json=JSON.stringify(raw);
 return {source_id:sourceId,upstream_id:raw.upstreamId,source_event_id:raw.sourceEventId,market_key:raw.market,
  selection_key:raw.selection,bookmaker:raw.bookmaker,american_odds:raw.odds,source_observed_at:new Date(raw.observedAt).toISOString(),
  ingested_at:new Date(clock-1000).toISOString(),raw_json,payload_sha256:crypto.createHash('sha256').update(raw_json).digest('hex'),
  sport:raw.sport,league:raw.league,home_team:raw.home,away_team:raw.away,start_time:raw.startTime,...extra};
};
const coverage=(rows,reg=coverageRegistry)=>providerCoverage.reviewProviderArchive(reg,rows,{now,normalize:normalizer.normalizeD1OpportunityQuotes});
test('provider archive review separates receipt activity from accepted source evidence and upstream labels',()=>{
 const good=coverageQuote(now);
 const other=coverageQuote(now,'provider-b',{bookmaker:'FanDuel'});
 const stale=coverageQuote(now,'provider-b',{observedAt:now-1200001});
 const disabled=coverageQuote(now,'provider-c');
 const r=coverage([good,good,other,stale,disabled]);
 assert.equal(r.status,'ARCHIVE_EVIDENCE_ONLY');
 assert.equal(r.totals.registered,4);assert.equal(r.totals.enabled,3);
 assert.equal(r.totals.withAcceptedEvidence,2);assert.equal(r.totals.distinctUpstreamLabels,1);
 assert.equal(r.totals.acceptedDistinctQuotes,2);assert.equal(r.totals.draftKingsLabelObserved,true);
 assert.equal(r.providers[0].receivedRows,2);assert.equal(r.providers[0].acceptedDistinctQuotes,1);
 assert.equal(r.providers[0].maxAcceptedReceiptLagMs,4000);
 assert.equal(r.providers[2].status,'REGISTERED_DISABLED');assert.equal(r.providers[3].status,'NO_RECENT_RECEIPTS');
 assert.equal(r.sportCoverage[0].multipleUpstreamLabels,false);
 assert.equal(r.rejections.STALE_SOURCE_TIME,1);
 assert.equal(r.rejections.UNREGISTERED_DISABLED_OR_MISMATCHED_SOURCE,1);
 assert.equal(r.liveConnectivityCertified,false);assert.equal(r.independentOwnershipCertified,false);
 assert.equal(r.credentialValidityCertified,false);assert.equal(r.externalRequests,0);
});
test('provider archive review rejects corrupt, clock-inconsistent, contradictory and conflicted evidence',()=>{
 const a=coverageQuote(now),conflict=coverageQuote(now,'provider-a',{odds:110});
 const rows=[a,conflict,coverageQuote(now,'provider-b',{}, {payload_sha256:'0'.repeat(64)}),
  coverageQuote(now,'provider-b',{}, {ingested_at:new Date(now+1).toISOString()}),
  coverageQuote(now,'provider-b',{}, {home_team:'Wrong fixture'}),
  coverageQuote(now,'provider-b',{upstreamId:'wrong'})];
 const r=coverage(rows);
 assert.equal(r.status,'NO_ACCEPTED_RECENT_QUOTES');assert.equal(r.totals.acceptedDistinctQuotes,0);
 assert.equal(r.providers[0].status,'RECENT_RECEIPTS_WITHOUT_VALID_QUOTES');
 for(const reason of ['CONFLICTING_SOURCE_QUOTE','ARCHIVE_CHECKSUM_MISMATCH','INVALID_RECEIPT_OR_SOURCE_CLOCK','FIXTURE_METADATA_MISMATCH','UNREGISTERED_DISABLED_OR_MISMATCHED_SOURCE'])
  assert.equal(r.rejections[reason],1);
 assert.deepEqual(r.sportCoverage,[]);
});
test('provider audit withholds totals on truncated reads or ambiguous registry',()=>{
 const a=coverageQuote(now);
 for(const r of [coverage(Array(1001).fill(a)),coverage([],Array(201).fill(coverageRegistry[0]))]){
  assert.equal(r.status,'TRUNCATED_WINDOW');assert.equal(r.totals,null);assert.deepEqual(r.providers,[]);
 }
 assert.equal(coverage([a],[coverageRegistry[0],coverageRegistry[0]]).status,'INVALID_REGISTRY');
});
const {d1ProviderArchiveReview}=load('worker/d1-provider-archive-review.ts',{'./d1-sportsbook-opportunity-review':normalizer,'../src/lib/intelligence-core/provider-archive-coverage.mjs':providerCoverage});
test('provider coverage gateway authenticates before bounded read-only registry and receipt queries',async()=>{
 const noAccess={prepare(){throw Error('must not read')}};
 assert.equal((await d1ProviderArchiveReview(new Request('https://example.test'),{CRON_SECRET:token,INTELLIGENCE_DB:noAccess})).status,401);
 const req=new Request('https://example.test',{headers:{authorization:'Bearer '+token}});
 assert.equal((await d1ProviderArchiveReview(req,{CRON_SECRET:token})).status,503);
 const reads=[];
 const db={prepare(sql){assert.match(sql,/^SELECT /);reads.push(sql);
  return {bind(){return {all:async()=>({results:sql.includes('FROM sports_market_snapshots')?[coverageQuote(Date.now())]:coverageRegistry})}}}}};
 const response=await d1ProviderArchiveReview(req,{CRON_SECRET:token,INTELLIGENCE_DB:db});
 assert.equal(response.status,200);
 const body=await response.json();
 assert.equal(body.report.totals.acceptedDistinctQuotes,1);assert.equal(body.report.oddsApiCreditsSpent,0);
 assert.equal(reads.length,2);assert.ok(reads.some(s=>s.includes('LIMIT 201')));assert.ok(reads.some(s=>s.includes('LIMIT 1001')));
 assert.ok(reads.some(s=>s.includes('ingested_at>=?')));
});

test('workspace release audit authenticates before any database probe',async()=>{
 let probes=0;
 const db={prepare(){probes++;throw Error('unexpected read')}};
 const {workspaceReleaseReview}=load('worker/workspace-release-review.ts',{'../src/lib/persistedWagerReview':{probePersistedWagerReviewSchema:async()=>{probes++;return 'SCHEMA_READABLE'}}});
 const env={CRON_SECRET:token,INTELLIGENCE_DB:db,SPORTS_NETWORK_DB:db,PAPER_SCALP_DB:db};
 const url='https://example.test/api/operations/workspace-release-review';
 assert.equal((await workspaceReleaseReview(new Request(url),env)).status,401);
 assert.equal((await workspaceReleaseReview(new Request(url,{headers:{authorization:'Bearer wrong'}}),env)).status,401);
 assert.equal((await workspaceReleaseReview(new Request(url,{method:'POST',headers:{authorization:'Bearer '+token}}),env)).status,405);
 assert.equal((await workspaceReleaseReview(new Request(url),{...env,CRON_SECRET:'short'})).status,503);
 assert.equal(probes,0);
});
test('workspace release audit checks readable schemas without authorizing production',async()=>{
 const statements=[];
 const db=()=>({prepare(sql){assert.match(sql,/^SELECT [^;]+ LIMIT 0$/);statements.push(sql);return {all:async()=>({success:true,results:[]})}}});
 let postgresCalls=0;
 const {workspaceReleaseReview}=load('worker/workspace-release-review.ts',{'../src/lib/persistedWagerReview':{probePersistedWagerReviewSchema:async()=>{postgresCalls++;return 'SCHEMA_READABLE'}}});
 const env={CRON_SECRET:token,INTELLIGENCE_DB:db(),SPORTS_NETWORK_DB:db(),PAPER_SCALP_DB:db(),DEPLOYMENT_COMMIT:'a'.repeat(40),
 FIXTURE_MAPPING_REVIEW_JSON:'private-configuration-not-returned',PAPER_SCALP_REVIEW_ENABLED:'true',PAPER_SCALP_HALT_ENABLED:'true',PREDICTION_CATALOG_ENABLED:'true',PREDICTION_ORDERBOOK_ENABLED:'true',PREDICTION_WATCH_WRITE_ENABLED:'true'};
 const response=await workspaceReleaseReview(new Request('https://example.test',{headers:{authorization:'Bearer '+token}}),env);
 assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);
 const body=await response.json();
 assert.equal(statements.length,10);assert.equal(postgresCalls,1);assert.equal(body.checks.length,6);
 assert.ok(body.checks.every(c=>c.status==='SCHEMA_READABLE'));
 assert.equal(body.schemaProbePassed,true);assert.equal(body.schemaBlockers.length,0);assert.equal(body.featureBlockers.length,0);
 assert.equal(body.deploymentCommit,'a'.repeat(40));assert.equal(body.status,'NOT_CERTIFIED');
 assert.equal(body.launchCertified,false);assert.equal(body.productionPromotionAuthorized,false);assert.equal(body.executable,false);
 assert.equal(body.paperPhysicalIsolationCertified,false);assert.equal(body.liveCoverageCertified,false);
 assert.equal(body.writesPerformed,0);assert.equal(body.externalProviderRequests,0);assert.equal(body.oddsApiCreditsSpent,0);
 assert.ok(body.evidenceBlockers.length>=7);
 assert.ok(!JSON.stringify(body).includes(token));assert.ok(!JSON.stringify(body).includes('private-configuration-not-returned'));
});
test('workspace release audit distinguishes missing bindings, unreadable schemas and paper aliases',async()=>{
 const statements=[];
 const db={prepare(sql){statements.push(sql);return {all:async()=>sql.includes('model_runs')?{success:false,results:[]}:{success:true,results:[]}}}};
 const {workspaceReleaseReview}=load('worker/workspace-release-review.ts',{'../src/lib/persistedWagerReview':{probePersistedWagerReviewSchema:async()=> 'SCHEMA_OR_READ_FAILED'}});
 const body=await (await workspaceReleaseReview(new Request('https://example.test',{headers:{authorization:'Bearer '+token}}),{CRON_SECRET:token,INTELLIGENCE_DB:db,PAPER_SCALP_DB:db,DEPLOYMENT_COMMIT:'unverified'})).json();
 assert.equal(body.schemaProbePassed,false);assert.equal(body.paperBindingAliasDetected,true);
 assert.equal(body.checks.find(c=>c.id==='isolated_paper_ledger').status,'BINDING_ALIAS_BLOCKED');
 assert.equal(body.checks.find(c=>c.id==='scoreboard_archive').status,'BINDING_UNAVAILABLE');
 assert.equal(body.checks.find(c=>c.id==='model_evidence').status,'SCHEMA_OR_READ_FAILED');
 assert.equal(body.checks.find(c=>c.id==='persistent_wager_ledger').status,'SCHEMA_OR_READ_FAILED');
 assert.ok(!statements.some(s=>s.includes('paper_scalp_ledgers')));
 assert.equal(body.deploymentCommit,null);assert.ok(body.evidenceBlockers.includes('DEPLOYED_COMMIT_IDENTITY_UNAVAILABLE'));
 assert.ok(body.featureBlockers.includes('PAPER_REVIEW_DISABLED'));assert.equal(body.productionPromotionAuthorized,false);
});
