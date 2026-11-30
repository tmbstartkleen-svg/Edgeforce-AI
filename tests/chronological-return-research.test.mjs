import test from 'node:test';import assert from 'node:assert/strict';
import {appendChronologicalRecord as append,emptyChronologicalLedgerHead as empty} from '../src/lib/intelligence-core/chronological-forecast-ledger.mjs';
import {evaluateChronologicalReturns as evaluate} from '../src/lib/intelligence-core/chronological-return-research.mjs';
const now=Date.parse('2026-11-30T12:00:00Z'),h='a'.repeat(64),costScenario={flatCostPerUnit:.02,winningProfitFeeRate:.1,chargeFlatOnRefund:false};
function make(results=['HOME','AWAY','PUSH','VOID',null]){
 const entries=[],decisions=[],closingQuotes=[],refs=[];let head=empty;
 const add=raw=>{const r=append(entries,raw,{now,expectedHeadHash:head});assert.equal(r.ok,true,r.reason);entries.push(r.entry);head=r.headHash;return r.headHash;};
 for(let i=0;i<results.length;i++){
  const contract={providerId:'p',sport:'nba',leagueId:'nba',eventId:'e'+i,marketId:'ml',scope:'FULL_GAME_INCLUDING_OVERTIME',rulesFingerprint:h,outcomes:['HOME','AWAY']};
  const forecastHash=add({kind:'FORECAST',contract,modelId:'m',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:'2026-11-29T00:00:00Z',issuedAt:'2026-11-29T01:00:00Z',startAt:'2026-11-29T20:00:00Z',probabilities:[.6,.4],trainingEvidence:[{eventId:'older',providerId:'p',sport:'nba',leagueId:'nba',completedAt:'2026-11-28T20:00:00Z',observedAt:'2026-11-28T21:00:00Z',evidenceSha256:h}]});
  refs.push({contract,forecastHash});
  const entryQuote={contract,venue:'example',sourceId:'s',observedAt:'2026-11-29T01:00:00Z',decimalOdds:[2,2],evidenceSha256:h};
  decisions.push({forecastHash,decisionId:'d'+i,decisionEvidenceSha256:h,decisionAt:'2026-11-29T01:01:00Z',selection:'HOME',entryQuote});
  closingQuotes.push({...entryQuote,forecastHash,observedAt:'2026-11-29T19:55:00Z',decimalOdds:[1.8,2.2]});
 }
 for(let i=0;i<results.length;i++){
  const result=results[i];if(result===null)continue;
  const disposition=['PUSH','VOID'].includes(result)?result:'RESULT';
  add({kind:'SETTLEMENT',...refs[i],completedAt:'2026-11-29T22:00:00Z',observedAt:'2026-11-29T23:00:00Z',final:true,disposition,outcome:disposition==='RESULT'?result:null,resultEvidenceSha256:h,reviewId:'r'+i});
 }
 return {entries,expectedHeadHash:head,decisions,closingQuotes};
}
const run=(x,patch={})=>evaluate(x.entries,{now,expectedHeadHash:x.expectedHeadHash,decisions:x.decisions,closingQuotes:x.closingQuotes,costScenario,...patch});
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-12,a+' != '+b);
test('fixed unit return, explicit cost, pushes voids and pending',()=>{
 const r=run(make()),g=r.groups[0];
 assert.deepEqual(g.coverage,{declaredSelections:5,resolved:4,distinctResolvedEvents:4,pending:1,wins:1,losses:1,pushes:1,voids:1,nearStartMatched:5});
 near(g.grossUnitProfit,0);near(g.totalCostUnits,.14);near(g.netUnitProfit,-.14);near(g.netRoi,-.035);
 assert.equal(r.actualProfit,null);assert.equal(r.actualFillsVerified,false);
});
test('refund cost assumption is explicit and pending never contributes to ROI',()=>{
 const x=make(),g=run(x,{costScenario:{...costScenario,chargeFlatOnRefund:true}}).groups[0];
 near(g.totalCostUnits,.18);near(g.netRoi,-.045);
 const pending=run(make([null])).groups[0];assert.equal(pending.netRoi,null);assert.equal(pending.netUnitProfit,null);
});
test('near-start proxy and proportional no-vig change, not certified closing line',()=>{
 const g=run(make(['HOME'])).groups[0],p=g.nearStartProxy;
 near(p.meanRawImpliedProbabilityChange,1/1.8-.5);near(p.meanNoVigProbabilityChange,.55-.5);near(p.meanEntryPriceVsNearStart,2/1.8-1);
 assert.equal(p.trueClosingLineCertified,false);
});
test('closing observations from another source venue or time are excluded; conflict withheld',()=>{
 const x=make(['HOME']),q=x.closingQuotes[0];
 for(const rows of [[{...q,venue:'other'}],[{...q,sourceId:'other'}],[{...q,observedAt:'2026-11-29T20:00:00Z'}],[{...q,observedAt:'2026-11-29T18:00:00Z'}],[{...q,contract:{...q.contract,eventId:'wrong'}}],[q,{...q,decimalOdds:[1.7,2.3]}]]){
  const g=run(x,{closingQuotes:rows}).groups[0];assert.equal(g.nearStartProxy.pairedSelections,0);assert.equal(g.nearStartProxy.meanNoVigProbabilityChange,null);
 }
 assert.equal(run(x,{closingQuotes:[q,q]}).groups[0].nearStartProxy.pairedSelections,1);
});
test('invalid decisions, stale or future entry quotes, duplicates and ledger mismatch fail closed',()=>{
 const x=make(['HOME']),d=x.decisions[0];
 for(const rows of [[d,d],[{...d,decisionAt:'2026-11-29T20:00:00Z'}],[{...d,selection:'DRAW'}],[{...d,entryQuote:{...d.entryQuote,observedAt:'2026-11-29T01:02:00Z'}}],[{...d,entryQuote:{...d.entryQuote,observedAt:'2026-11-28T01:00:00Z'}}]]){
  const r=run(x,{decisions:rows});assert.equal(r.groups.length,0);assert.ok(r.rejectedDecisions>0);
 }
 assert.equal(run(x,{expectedHeadHash:empty}).status,'BLOCKED');
 assert.equal(run(x,{costScenario:undefined}).status,'BLOCKED');
});
