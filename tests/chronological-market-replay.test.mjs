import test from 'node:test';import assert from 'node:assert/strict';
import {replaySampledMarketPath as replay} from '../src/lib/intelligence-core/chronological-market-replay.mjs';
const base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString(),h='a'.repeat(64);
const contract={venue:'example',sourceId:'feed',eventId:'game',marketId:'market',outcomeId:'HOME',rulesFingerprint:h,priceKind:'REFERENCE_PRICE'};
const p=(s,price,extra={})=>({contract,sourceAt:iso(s),receivedAt:iso(s+1),price,evidenceSha256:h,...extra});
const run=(observations,patch={})=>replay({contract,observations,windowStart:iso(-120),windowEnd:iso(300),gameStart:iso(0),gameEnd:iso(300),now:base+400000,maxGapMs:60000,maxReceiptLagMs:30000,...patch});
test('sampled dip and recovery, never a fill',()=>{
 const r=run([p(10,.6),p(20,.45),p(30,.4),p(40,.46)]);
 assert.equal(r.observedDips,1);assert.equal(r.observedRecoveries,1);assert.equal(r.episodes[0].observedRecoveryMs,10000);
 assert.equal(r.fillProbability,null);assert.equal(r.continuousCoverageVerified,false);
});
test('large gap censors episode rather than bridging it',()=>{
 const r=run([p(10,.6),p(20,.4),p(120,.65)]);
 assert.equal(r.coverage.segments,2);assert.equal(r.censoredEpisodes,1);assert.equal(r.observedRecoveries,0);assert.equal(r.meanObservedRecoveryMs,null);
});
test('same-time conflicting samples and invalid exact-contract points break continuity',()=>{
 const r=run([p(10,.6),p(20,.4),p(25,.3),p(25,.5),p(30,.6)]);
 assert.equal(r.coverage.conflictingTimes,1);assert.equal(r.observedRecoveries,0);
 const q=run([p(10,.6),p(20,.4),p(25,.2,{receivedAt:null}),p(30,.6)]);
 assert.equal(q.coverage.barrierTimes,1);assert.equal(q.censoredEpisodes,1);
});
test('pregame and in-game separated; cross-contract observations excluded',()=>{
 const r=run([p(-20,.6),p(-10,.4),p(10,.65),p(20,.2,{contract:{...contract,outcomeId:'AWAY'}})]);
 assert.equal(r.censoredEpisodes,1);assert.equal(r.episodes[0].phase,'PREGAME');assert.equal(r.coverage.rejectedRows,1);
});
test('late arrivals, missing source timestamps and wrong price kind rejected',()=>{
 const r=run([p(10,.6,{receivedAt:iso(50)}),p(20,.4,{sourceAt:null}),p(30,.2,{contract:{...contract,priceKind:'TRADE_PRINT'}})]);
 assert.equal(r.coverage.acceptedPoints,0);assert.equal(r.coverage.rejectedRows,3);assert.equal(r.meanObservedRecoveryMs,null);
 assert.equal(run([],{dipThreshold:0}).status,'BLOCKED');
});
test('arrival-order reversal splits path, exact duplicates do not multiply samples',()=>{
 const r=run([p(10,.6,{receivedAt:iso(35)}),p(20,.4),p(20,.4),p(30,.5)]);
 assert.equal(r.coverage.duplicateRows,1);assert.equal(r.coverage.segments,2);assert.equal(r.observedDips,0);
});
