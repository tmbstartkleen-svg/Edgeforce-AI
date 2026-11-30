import test from 'node:test';import assert from 'node:assert/strict';
import {evaluateLimitTouchEvidence as evaluate} from '../src/lib/intelligence-core/limit-touch-evidence-research.mjs';
const base=Date.parse('2026-11-29T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString(),h='a'.repeat(64);
const contract={venue:'kalshi',sourceId:'feed',eventId:'e',marketId:'m',outcomeId:'yes',rulesFingerprint:h,currency:'USD',quantityUnit:'WHOLE_CONTRACTS',tickMicros:10000};
const order={orderId:'o',decisionEvidenceSha256:h,declaredAt:iso(-5),activeAt:iso(0),expiresAt:iso(100),side:'BUY',limitMicros:400000,quantity:100};
const coverage={contract,evidenceSha256:h,providerDeclaredComplete:true,from:iso(0),until:iso(100)};
const p=(s,quantity=50,patch={})=>({contract,tradeId:'t'+s,sourceAt:iso(s),receivedAt:iso(s+1),priceMicros:400000,quantity,aggressorSide:'SELL',sideBasis:'PROVIDER_REPORTED_AGGRESSOR',evidenceSha256:h,...patch});
const run=(prints,patch={})=>evaluate({contract,order,prints,coverage,asOf:iso(120),queueScenarios:[0,100,200],...patch});
test('observed price touch is separate from explicit queue scenarios',()=>{
 const r=run([p(10,100),p(20,50),p(30,300,{priceMicros:390000})]);
 assert.equal(r.observedTouch,true);assert.equal(r.observedTouchQuantity,450);assert.equal(r.reportedOpposingAtLimitQuantity,150);
 assert.deepEqual(r.scenarios.map(x=>x.counterfactualAllocatedQuantity),[100,50,0]);assert.equal(r.actualFilledQuantity,null);assert.equal(r.fillProbability,null);
});
test('no returned touch is unknown, not confirmed absence or no fill',()=>{
 const r=run([p(10,100,{priceMicros:410000})],{coverage:undefined});
 assert.equal(r.observedTouch,null);assert.equal(r.touchStatus,'NO_TOUCH_IN_RETURNED_SAMPLE');assert.equal(r.scenarios.length,0);
});
test('unknown direction, boundary and malformed evidence withhold scenarios',()=>{
 for(const prints of [[p(10,50,{aggressorSide:'UNKNOWN',sideBasis:'UNREPORTED'})],[p(0),p(20)],[p(10,{})],[p(20,50,{sourceAt:null})],[p(20,50,{contract:{...contract,outcomeId:'no'}})]]){
  assert.equal(run(prints).scenarioStatus,'WITHHELD_INSUFFICIENT_OR_AMBIGUOUS_EVIDENCE');
 }
});
test('duplicate trade prints do not multiply volume and conflicts are quarantined',()=>{
 const a=p(10,100);assert.equal(run([a,a]).reportedOpposingAtLimitQuantity,100);
 const r=run([a,p(10,200),p(20,50)]);assert.equal(r.coverage.conflictingTradeIds,1);assert.equal(r.reportedOpposingAtLimitQuantity,50);assert.equal(r.scenarios.length,0);
});
test('sell-side direction and exact level enforced',()=>{
 const r=run([p(10,100,{aggressorSide:'BUY'}),p(20,100,{priceMicros:410000,aggressorSide:'BUY'}),p(30,100)],{order:{...order,side:'SELL'}});
 assert.equal(r.observedTouchQuantity,300);assert.equal(r.reportedOpposingAtLimitQuantity,100);
 assert.equal(r.scenarios[0].counterfactualAllocatedQuantity,100);
});
test('invalid decision chronology, quantity and hypothetical queue rejected',()=>{
 for(const patch of [{order:{...order,declaredAt:iso(1)}},{order:{...order,quantity:0}},{queueScenarios:[-1]},{asOf:iso(99)}])assert.equal(run([],patch).status,'BLOCKED');
});
