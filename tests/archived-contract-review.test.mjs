import test from 'node:test';import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildFixtureIdentityEvidence,projectScoreboardFixture} from '../src/lib/intelligence-core/archived-fixture-evidence.mjs';
import {reviewArchivedContractPair as review} from '../src/lib/intelligence-core/archived-contract-review.mjs';
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const now=Date.parse('2026-11-29T20:00:00Z'),observedAt='2026-11-29T19:00:00Z',reviewedAt='2026-11-29T19:30:00Z';
const event={id:'123',date:'2026-11-29T22:00:00Z',competitions:[{neutralSite:false,competitors:[{homeAway:'home',team:{id:'h'}},{homeAway:'away',team:{id:'a'}}]}]};
const fixture=projectScoreboardFixture(event,'nfl');
const payload=JSON.stringify({fixtureIdentityEvidence:buildFixtureIdentityEvidence(event,'nfl')});
const fixtureRow={source_id:'espn-scoreboard-nfl',upstream_id:'site.api.espn.com',event_id:'123',observed_at:observedAt,observation_kind:'score',payload,payload_hash:sha(payload)};
const registrations=[{source_id:fixtureRow.source_id,upstream_id:fixtureRow.upstream_id,enabled:1}];
const rules={scope:'MATCH_WINNER',period:'FULL',outcomeRule:'HOME_WIN',overtimeRule:'INCLUDED',drawRule:'NO',voidRule:'REFUND',postponementRule:'VOID_24H',resolutionAuthority:'OFFICIAL_RESULT',payoutCurrency:'USD',payoutUnits:'1'};
const leftMarket={ticker:'K-123',event_ticker:'K-EVENT',rules_primary:'Illustrative rule text from a test fixture.'};
const rightMarket={slug:'p-market',marketSides:[{id:'11',identifier:'p-market',long:true}],rules:'Illustrative venue rule text, not a live market.'};
const archive=(venue,sourceUrl,body)=>{const rawJson=JSON.stringify(body);return {venue,sourceUrl,observedAt,rawJson,payloadSha256:sha(rawJson)}};
const leftArchive=archive('kalshi','https://external-api.kalshi.com/trade-api/v2/markets/K-123',{market:leftMarket});
const rightArchive=archive('polymarket_us','https://gateway.polymarket.us/v1/events/slug/p-event',{event:{slug:'p-event',markets:[rightMarket]}});
const base={fixture,rules,fixtureEvidenceSha256:fixtureRow.payload_hash,outcomeId:'HOME_WIN',polarity:'YES',reviewed:true,reviewedAt};
const leftReview={...base,venue:'kalshi',contractId:'K-123',sourceEventId:'K-EVENT',sourceOutcomeId:'YES',reviewId:'k-review',rulesEvidenceSha256:leftArchive.payloadSha256,ruleFields:['rules_primary'],ruleTextSha256:sha(JSON.stringify([['rules_primary',leftMarket.rules_primary]]))};
const rightReview={...base,venue:'polymarket_us',contractId:'p-market',sourceEventId:'p-event',sourceOutcomeId:'11',sourceSideLong:true,reviewId:'p-review',rulesEvidenceSha256:rightArchive.payloadSha256,ruleFields:['rules'],ruleTextSha256:sha(JSON.stringify([['rules',rightMarket.rules]]))};
const input={fixtureRow,registrations,leftArchive,leftReview,rightArchive,rightReview,now};
test('exact hash-bound records pass consistency but never certify execution',()=>{const r=review(input);assert.equal(r.ok,true);assert.equal(r.sourceAuthenticityCertified,false);assert.equal(r.settlementEquivalenceCertified,false);assert.equal(r.executionEligible,false);});
test('tampered bytes, wrong source or stale capture are rejected',()=>{
 for(const x of [{...leftArchive,rawJson:leftArchive.rawJson+' '},{...leftArchive,sourceUrl:'https://evil.example/markets/K-123'},{...leftArchive,observedAt:'2026-11-27T19:00:00Z'}])assert.equal(review({...input,leftArchive:x}).ok,false);
 assert.equal(review({...input,rightArchive:{...rightArchive,sourceUrl:'https://gamma-api.polymarket.com/events/p-event'}}).ok,false);
});
test('wrong source event, outcome, side, rule text or fixture hash rejects',()=>{
 for(const x of [{sourceEventId:'wrong'},{sourceOutcomeId:'12'},{sourceSideLong:false},{ruleTextSha256:'a'.repeat(64)},{fixtureEvidenceSha256:'b'.repeat(64)},{fixture:{...fixture,homeId:'other'}}])assert.equal(review({...input,rightReview:{...rightReview,...x}}).ok,false);
});
test('matching raw hashes cannot bypass settlement differences or unapproved fixture source',()=>{
 assert.equal(review({...input,rightReview:{...rightReview,rules:{...rules,overtimeRule:'EXCLUDED'}}}).reason,'PAIR_REVIEW_REJECTED');
 assert.equal(review({...input,registrations:[]}).reason,'FIXTURE_EVIDENCE_REJECTED');
});
test('review must occur after capture; source rule field must actually exist',()=>{
 assert.equal(review({...input,leftReview:{...leftReview,reviewedAt:'2026-11-29T18:00:00Z'}}).ok,false);
 assert.equal(review({...input,rightReview:{...rightReview,ruleFields:['nonexistent']}}).ok,false);
});
