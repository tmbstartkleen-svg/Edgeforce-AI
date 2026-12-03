import test from 'node:test';
import assert from 'node:assert/strict';
import {auditLivePricePath} from '../src/lib/intelligence-core/live-price-path-evidence.mjs';
const start=Date.parse('2026-11-01T12:00:00Z');
const stamp=n=>new Date(start+n*1000).toISOString();
const base={gameId:'g',marketId:'m',outcomeId:'o',sourceId:'s',asOf:stamp(120),
 periods:[{id:'Q1',start:stamp(0),end:stamp(60)}]};
const row=(t,price,status='OPEN')=>({gameId:'g',marketId:'m',outcomeId:'o',sourceId:'s',
 observedAt:stamp(t),receivedAt:stamp(t+1),price,status});
const sample=[row(0,.6),row(20,.4),row(40,.5),row(60,.65)];
const run=observations=>auditLivePricePath({...base,observations});
test('observed path describes a trough and subsequent recovery without fill claims',()=>{
 const r=run(sample),p=r.periods[0];
 assert.equal(p.status,'OBSERVED_PATH_RESEARCH_ONLY');
 assert.equal(p.minimum,.4);assert.equal(p.maximum,.65);assert.equal(p.recoveredToOpening,true);
 assert.equal(p.largestGapMs,20_000);assert.equal(p.fillProbability,null);
 assert.equal(r.continuousCoverageCertified,false);assert.equal(r.profitabilityEstablished,false);
});
test('gaps, conflicting quotes, wrong identity and suspension block path summary',()=>{
 for(const observations of [[sample[0],sample[3]],[...sample,row(20,.3)],
 [...sample,{...row(30,.4),marketId:'wrong'}],[...sample,row(30,null,'SUSPENDED')]]){
  const p=run(observations).periods[0];
  assert.equal(p.status,'INCOMPLETE_PATH');assert.equal(p.minimum,null);
  assert.equal(p.recoveredToOpening,null);
 }
});
test('adjacent periods never double-count a boundary observation',()=>{
 const r=auditLivePricePath({...base,observations:[...sample,row(80,.7),row(100,.8)],
 periods:[{id:'Q1',start:stamp(0),end:stamp(60)},{id:'Q2',start:stamp(60),end:stamp(100)}]});
 assert.equal(r.periods[0].observations,3);assert.equal(r.periods[1].observations,3);
 assert.equal(r.periods[1].first,.65);
});
