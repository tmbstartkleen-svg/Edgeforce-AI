import test from 'node:test';import assert from 'node:assert/strict';
import {analyzeLargeTradePrints as analyze} from '../src/lib/intelligence-core/large-trade-research.mjs';
const base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString(),h='a'.repeat(64);
const contract={venue:'kalshi',sourceId:'example',eventId:'e',marketId:'m',outcomeId:'yes',rulesFingerprint:h,currency:'USD',quantityUnit:'WHOLE_CONTRACTS',tickMicros:10000};
const p=(s,quantity=100,patch={})=>({contract,tradeId:'t'+s,sourceAt:iso(s),receivedAt:iso(s+1),evidenceSha256:h,priceMicros:500000,quantity,aggressorSide:'BUY',sideBasis:'PROVIDER_REPORTED_AGGRESSOR',...patch});
const prior=()=>Array.from({length:20},(_,i)=>p(i-25));
const run=(prints,patch={})=>analyze({contract,prints,windowStart:iso(0),windowEnd:iso(100),asOf:iso(120),minBaselinePrints:20,...patch});
test('large print uses earlier observed baseline and absolute notional floor',()=>{
 const r=run([...prior(),p(10,4000),p(20,200)]);
 assert.equal(r.diagnostics[0].baselineCount,20);assert.equal(r.diagnostics[0].baselineQuantileUsd,50);
 assert.equal(r.large.prints,1);assert.equal(r.large.totalNotionalUsd,2000);assert.equal(r.traderIdentityVerified,false);
});
test('same-time or later-received observations cannot leak into earlier baseline',()=>{
 const r=run([...prior().slice(0,19),p(9,100,{receivedAt:iso(12)}),p(10,4000),p(10,100,{tradeId:'same'}),p(30)]);
 assert.equal(r.diagnostics.find(x=>x.tradeId==='t10').classification,'INSUFFICIENT_PRIOR_PRINTS');
 assert.equal(r.diagnostics.find(x=>x.tradeId==='same').baselineCount,19);
});
test('unknown direction is kept separate; inferred side rejected',()=>{
 const r=run([...prior(),p(10,4000,{aggressorSide:'UNKNOWN',sideBasis:'UNREPORTED'}),p(20,4000,{aggressorSide:'SELL'}),p(30,100,{sideBasis:'INFERRED'})]);
 assert.equal(r.large.unknownSideNotionalUsd,2000);assert.equal(r.all.reportedSellNotionalUsd,2000);
 assert.equal(r.all.knownSideNotionalFraction,.5);assert.equal(r.coverage.rejectedRows,1);
});
test('duplicate observations count once; conflicting identity quarantined',()=>{
 const a=p(10,4000);const r=run([...prior(),a,a,p(20,100),p(20,200)]);
 assert.equal(r.coverage.duplicateRows,1);assert.equal(r.coverage.conflictingTradeIds,1);assert.equal(r.all.prints,1);
});
test('mismatched contract, stale and invalid units rejected; empty metrics null',()=>{
 const r=run([p(10,100,{contract:{...contract,venue:'polymarket_us'}}),p(20,100,{receivedAt:iso(60)}),p(30,1.5),p(40,100,{sourceAt:null})]);
 assert.equal(r.coverage.rejectedRows,4);assert.equal(r.all.prints,0);assert.equal(r.all.reportedSignedNotionalImbalance,null);
 assert.equal(run([],{minBaselinePrints:1}).status,'BLOCKED');
});
