import test from 'node:test';import assert from 'node:assert/strict';
import {analyzeThreeWayExposure as analyze} from '../src/lib/intelligence-core/three-way-exposure-research.mjs';
const h='a'.repeat(64),asOf='2026-11-29T20:00:00Z';
const fixture={eventId:'e',leagueId:'eng.1',homeId:'h',awayId:'a',scope:'REGULATION_INCLUDING_STOPPAGE'};
const legs=['HOME','DRAW','AWAY'].map((outcome,i)=>({...fixture,outcome,venue:i===1?'polymarket_us':'kalshi',marketId:'m'+i,outcomeId:'yes',reviewId:'r'+i,rulesEvidenceSha256:h,fixtureEvidenceSha256:h,reviewedAt:'2026-11-29T19:00:00Z',currency:'USD',payoutMicros:1000000,entryMicros:300000,requestedQuantity:100,assumedAllocatedQuantity:100,entryFeeMicrosPerContract:10000,winnerFeeMicrosPerContract:0,flatEntryFeeMicros:1000000,refundEntryFeesOnVoid:false}));
const run=(ls=legs,patch={})=>analyze({fixture,legs:ls,asOf,budgetMicros:100000000,...patch});
test('explicit fees applied and complete set is not certified profit',()=>{
 const r=run();assert.equal(r.status,'HYPOTHETICAL_EXPOSURE_RESEARCH_ONLY');assert.equal(r.assumedAllocatedCapitalUsd,96);
 assert.deepEqual(r.normalOutcomes.map(x=>x.allocatedNetPnlUsd),[4,4,4]);assert.equal(r.completeSetsInAssumedAllocation,100);assert.equal(r.guaranteedProfit,false);assert.equal(r.actualProfit,null);
});
test('partial allocation exposes asymmetric outcomes and capital commitment',()=>{
 const r=run(legs.map((l,i)=>({...l,assumedAllocatedQuantity:i===0?100:i===1?50:0})));
 assert.equal(r.completeSetsInAssumedAllocation,0);assert.equal(r.assumedAllocatedCapitalUsd,48.5);
 assert.deepEqual(r.normalOutcomes.map(x=>x.allocatedNetPnlUsd),[51.5,1.5,-48.5]);
 assert.equal(r.worstIndependentAllocationPnlUsd,-66);// A single winning AWAY contract returns $1 but costs $1.31 including the flat fee.
 assert.equal(r.normalOutcomes[2].minConditionalPnlUsd,-64.31);
 assert.deepEqual(r.normalOutcomes[2].worstAllocation,{HOME:100,DRAW:100,AWAY:1});
});
test('all void and mixed void scenarios explicitly charged or refunded',()=>{
 const r=run();assert.equal(r.allVoid.allocatedNetPnlUsd,-6);assert.equal(r.mixedVoidStress.length,18);
 const q=run(legs.map(l=>({...l,refundEntryFeesOnVoid:true})));assert.equal(q.allVoid.allocatedNetPnlUsd,0);
});
test('winner fees reduce payouts and budget breaches flagged',()=>{
 const r=run(legs.map(l=>({...l,winnerFeeMicrosPerContract:20000})),{budgetMicros:95000000});
 assert.equal(r.normalOutcomes[0].allocatedNetPnlUsd,2);assert.equal(r.budgetExceededInScenario,true);
});
test('malformed and inconsistent evidence rejected, no guessed fees',()=>{
 for(const patch of [{eventId:'wrong'},{scope:'INCLUDING_EXTRA_TIME'},{entryFeeMicrosPerContract:undefined},{assumedAllocatedQuantity:101},{reviewedAt:'2026-12-01T00:00:00Z'},{payoutMicros:2000000},{outcome:'DRAW'}])assert.equal(run([{...legs[0],...patch},legs[1],legs[2]]).status,'BLOCKED');
 assert.equal(run(legs,{budgetMicros:-1}).status,'BLOCKED');
});

test('independent allocation extrema agree with exhaustive enumeration including flat fees and voids',()=>{
 const small=legs.map((l,i)=>({...l,requestedQuantity:3+i,assumedAllocatedQuantity:2,entryMicros:250000+i*100000,entryFeeMicrosPerContract:10000+i*20000,winnerFeeMicrosPerContract:i*10000,flatEntryFeeMicros:1000000-i*250000,refundEntryFeesOnVoid:i===1}));
 const r=run(small);
 for(const scenario of [...r.normalOutcomes,r.allVoid,...r.mixedVoidStress]){
  let min=Infinity,max=-Infinity;
  for(let h=0;h<=small[0].requestedQuantity;h++)for(let d=0;d<=small[1].requestedQuantity;d++)for(let a=0;a<=small[2].requestedQuantity;a++){
   const quantities=[h,d,a];let net=0;
   for(let i=0;i<3;i++){
    const l=small[i],q=quantities[i];
    const fees=q*l.entryFeeMicrosPerContract+(q>0?l.flatEntryFeeMicros:0);
    const cost=q*l.entryMicros+fees;
    const returned=scenario.voidedOutcomes.includes(l.outcome)?q*l.entryMicros+(l.refundEntryFeesOnVoid?fees:0):scenario.winner===l.outcome?q*(1000000-l.winnerFeeMicrosPerContract):0;
    net+=returned-cost;
   }
   min=Math.min(min,net);max=Math.max(max,net);
  }
  assert.equal(scenario.minConditionalPnlUsd,min/1000000);
  assert.equal(scenario.maxConditionalPnlUsd,max/1000000);
 }
});
