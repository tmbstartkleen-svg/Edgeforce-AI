import test from 'node:test';import assert from 'node:assert/strict';
import {replaySoccerThreeWay as replay} from '../src/lib/intelligence-core/soccer-three-way-replay.mjs';
const base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString(),h='a'.repeat(64);
const fixture={venue:'example',sourceId:'feed',leagueId:'eng.1',eventId:'e',rulesFingerprint:h,scope:'REGULATION_INCLUDING_STOPPAGE',priceKind:'REFERENCE_PRICE',homeId:'h',awayId:'a',startAt:iso(0),endAt:iso(300),contracts:{HOME:{marketId:'m',outcomeId:'h'},DRAW:{marketId:'m',outcomeId:'d'},AWAY:{marketId:'m',outcomeId:'a'}}};
const frame=(s,prices=[.5,.3,.2])=>({frameId:'f'+s,capturedAt:iso(s),quotes:['HOME','DRAW','AWAY'].map((side,i)=>({...fixture,...fixture.contracts[side],side,price:prices[i],sourceAt:iso(s-2),receivedAt:iso(s-1),evidenceSha256:h}))});
const run=(frames,patch={})=>replay({fixture,frames,windowStart:iso(-120),windowEnd:iso(300),now:base+400000,...patch});
test('synchronized complete outcome vector and descriptive rotation',()=>{
 const r=run([frame(10),frame(20,[.3,.5,.2])]);assert.equal(r.coverage.acceptedFrames,2);assert.equal(r.observedOppositeDirectionCount,1);
 assert.deepEqual(r.transitions[0].positive,['DRAW']);assert.deepEqual(r.transitions[0].negative,['HOME']);assert.equal(r.fillProbability,null);
});
test('missing or mismatched outcome, venue, rules and stale/skewed quotes rejected',()=>{
 for(const patch of [{quotes:frame(20).quotes.slice(0,2)},...['venue','rulesFingerprint','outcomeId','homeId','priceKind','sourceAt','receivedAt'].map(k=>({quotes:frame(20).quotes.map((q,i)=>i===0?{...q,[k]:k==='sourceAt'?iso(10):k==='receivedAt'?iso(21):'wrong'}:q)}))]){
  const r=run([frame(10),{...frame(20),...patch},frame(30)]);
  assert.equal(r.coverage.rejectedFrames,1);assert.equal(r.transitions.length,0);
 }
});
test('gaps and pregame/in-game phase transitions cannot be bridged',()=>{
 const r=run([frame(-10),frame(10),frame(120)]);assert.equal(r.coverage.segments,3);assert.equal(r.transitions.length,0);
});
test('raw sums not normalized, exact duplicates do not multiply samples',()=>{
 const a=frame(10,[.6,.4,.3]),r=run([a,a,frame(20,[.5,.4,.3])]);
 assert.equal(r.coverage.duplicateFrames,1);assert.ok(Math.abs(r.samples[0].rawPriceSum-1.3)<1e-12);assert.equal(r.probabilityNormalizationApplied,false);
});
test('conflicting frame ids or timestamps quarantine path',()=>{
 const a=frame(20),b=frame(20,[.3,.4,.3]);const r=run([frame(10),a,b,frame(30)]);
 assert.equal(r.coverage.acceptedFrames,2);assert.equal(r.transitions.length,0);
 const q=run([frame(10),{...frame(20),frameId:'f10'},frame(30)]);assert.equal(q.coverage.acceptedFrames,1);
});
test('unlocated malformed frames and reused source samples prevent transitions',()=>{
 const r=run([frame(10),{frameId:'bad'},frame(20)]);assert.equal(r.transitions.length,0);
 const a=frame(10),b=frame(11);b.quotes=a.quotes;
 assert.equal(run([a,b]).transitions.length,0);
 assert.equal(run([],{fixture:{...fixture,scope:'INCLUDING_EXTRA_TIME'}}).status,'BLOCKED');
});
