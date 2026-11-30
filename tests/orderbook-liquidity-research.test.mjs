import test from 'node:test';import assert from 'node:assert/strict';
import {inspectDisplayedLiquidity as inspect,compareDisplayedLiquidity as compare} from '../src/lib/intelligence-core/orderbook-liquidity-research.mjs';
const base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString(),h='a'.repeat(64);
const contract={venue:'kalshi',sourceId:'example',eventId:'e',marketId:'m',outcomeId:'yes',rulesFingerprint:h,currency:'USD',quantityUnit:'WHOLE_CONTRACTS',bookBasis:'BINARY_COMPLEMENT_ASK',tickMicros:10000};
const row=(s,patch={})=>({contract,snapshotId:'s'+s,sourceAt:iso(s),receivedAt:iso(s+1),evidenceSha256:h,marketOpen:true,depthKind:'AGGREGATED_DISPLAYED_LEVELS',bids:[{priceMicros:450000,quantity:30},{priceMicros:480000,quantity:70},{priceMicros:400000,quantity:200}],asks:[{priceMicros:550000,quantity:20},{priceMicros:500000,quantity:30},{priceMicros:600000,quantity:100}],...patch});
const run=(snapshot,patch={})=>inspect({contract,snapshot,asOf:iso(15),...patch});
const series=snapshots=>compare({contract,snapshots,asOf:iso(300)});
test('strict units and band-relative displayed depth',()=>{
 const r=run(row(10));assert.equal(r.status,'DISPLAYED_LIQUIDITY_RESEARCH_ONLY');assert.equal(r.bestBid,.48);assert.equal(r.bestAsk,.5);
 assert.equal(r.bidDepth,100);assert.equal(r.askDepth,50);assert.ok(Math.abs(r.depthImbalance-1/3)<1e-12);
 assert.ok(Math.abs(r.depthWeightedMidpoint-.494)<1e-12);assert.equal(r.queuePosition,null);assert.equal(r.actualFillsVerified,false);
});
test('stale, missing source, wrong venue or contract, closed market rejected',()=>{
 for(const patch of [{sourceAt:iso(-30)},{sourceAt:null},{receivedAt:iso(16)},{contract:{...contract,outcomeId:'no'}},{contract:{...contract,venue:'polymarket_us'}},{marketOpen:false},{depthKind:'PARTIAL_UNKNOWN'}])assert.equal(run(row(10,patch)).status,'BLOCKED');
});
test('duplicate price levels, fractional or string quantities, off tick and crossed books rejected',()=>{
 for(const bids of [[{priceMicros:480000,quantity:1},{priceMicros:480000,quantity:2}],[{priceMicros:480000,quantity:1.5}],[{priceMicros:480000,quantity:'2'}],[{priceMicros:481000,quantity:2}],[{priceMicros:500000,quantity:2}],[]])assert.equal(run(row(10,{bids})).status,'BLOCKED');
});
test('displayed depth change is descriptive and rebased band marked',()=>{
 const r=series([row(10),row(20,{bids:[{priceMicros:490000,quantity:100}]})]);
 assert.equal(r.transitions.length,1);assert.equal(r.transitions[0].depthBandRebased,true);assert.equal(r.tradeFlowInferred,false);
});
test('duplicate, gaps, conflicting same-time samples and missing timestamps never bridge',()=>{
 const a=row(10),b=row(20);
 assert.equal(series([a,a,b]).coverage.duplicateSnapshots,1);
 assert.equal(series([a,row(120)]).transitions.length,0);
 assert.equal(series([a,b,row(20,{bids:[{priceMicros:480000,quantity:1}]}),row(30)]).transitions.length,0);
 assert.equal(series([a,row(20,{sourceAt:null}),row(30)]).transitions.length,0);
});
