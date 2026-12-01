import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {observedProbability,observedIdentity,observedTimestamp,referenceBook,explicitBinaryPrices,dedupeReferenceContracts} from '../src/lib/intelligence-core/prediction-observation-evidence.mjs';
test('rejects missing, coerced and out-of-range price observations',()=>{
 for(const x of [null,undefined,'',false,true,NaN,Infinity,-.1,1.1,50,'50','not a price'])assert.equal(observedProbability(x),undefined);
 assert.equal(observedProbability('0.45'),.45);assert.equal(observedProbability(0),0);assert.equal(observedProbability(1),1);
});
test('requires real source identity and timezone-bearing timestamps',()=>{
 for(const x of [null,undefined,' ',12])assert.equal(observedIdentity(x),undefined);
 assert.equal(observedIdentity('abc-123'),'abc-123');
 assert.equal(observedTimestamp('2026-11-29T12:00:00'),undefined);
 assert.equal(observedTimestamp('2026-11-29T12:00:00Z'),'2026-11-29T12:00:00Z');
});
test('binary outcome labels determine price ordering, with no invented complement',()=>{
 assert.deepEqual(explicitBinaryPrices('["No","Yes"]','["0.43","0.54"]'),{yes:.54,no:.43});
 for(const [outcomes,prices] of [[['Home','Away'],[.4,.6]],[['Yes','No','Draw'],[.4,.4,.2]],[['Yes','No'],[.4]],[['Yes','No'],[.4,null]],[['Yes','Yes'],[.4,.6]]])assert.equal(explicitBinaryPrices(outcomes,prices),null);
});
test('crossed or missing books cannot become synthetic executable quotes',()=>{
 assert.deepEqual(referenceBook(.7,.3),{bid:undefined,ask:undefined});
 assert.deepEqual(referenceBook(undefined,.5),{bid:undefined,ask:.5});
 assert.deepEqual(referenceBook(.4,.5),{bid:.4,ask:.5});
});
test('provider adapters consume strict evidence; title matching stays heuristic',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const config=read('src/lib/predictionMarkets.ts'),poly=read('src/lib/providers/polymarket.ts'),kalshi=read('src/lib/providers/kalshi.ts'),flow=read('src/lib/predictionFlow.ts');
 assert.match(config,/if\(!id\|\|!title\|\|yes===undefined\|\|no===undefined\)return \[\]/);
 assert.match(config,/sourceObservedAt:observedTimestamp\(/);
 assert.match(poly,/explicitBinaryPrices\(row.outcomes,row.outcomePrices\)/);
 assert.doesNotMatch(poly,/polymarket-\$\{index\}/);
 assert.match(kalshi,/noProbabilityKind:'IMPLIED_COMPLEMENT'/);
 assert.doesNotMatch(kalshi,/kalshi-\$\{index\}/);
 assert.match(flow,/matchQuality:'HEURISTIC'/);
 assert.doesNotMatch(flow,/matchQuality:bestSim/);
});

test('observation timestamps reject impossible calendar dates and rollover hours',()=>{
 for(const value of ['2026-02-29T00:00:00Z','2024-02-30T00:00:00Z','2026-04-31T12:00:00-05:00','1900-02-29T00:00:00Z','2026-11-29T24:00:00Z','2026-11-29T12:60:00Z','2026-11-29T12:00:60Z'])
  assert.equal(observedTimestamp(value),undefined,value);
 for(const value of ['2024-02-29T00:00:00Z','2000-02-29T12:00:00Z','2026-11-29T12:00-05:00','2026-11-29T12:00:00.123Z'])
  assert.equal(observedTimestamp(value),value,value);
});

const duplicateClock=Date.parse('2026-11-29T12:05:00Z');
const contract={source:'Kalshi',venueType:'PREDICTION_EXCHANGE',id:'market-1',title:'Example outcome',sourceEventId:'event-1',yesProbability:.4,noProbability:.6,modelProbability:.4,volume:100};
test('reference dedupe separates provider and exchange identity namespaces',()=>{
 const r=dedupeReferenceContracts([contract,{...contract,venueType:'PREDICTION_PROVIDER',yesProbability:.6,noProbability:.4}],duplicateClock);
 assert.equal(r.contracts.length,2);assert.equal(r.withheldGroups,0);
});
test('unresolved duplicate price or fixture conflicts are withheld even with high volume',()=>{
 for(const other of [{...contract,yesProbability:.7,noProbability:.3,volume:10000},{...contract,sourceEventId:'event-2'},{...contract,title:'Another outcome'}]){
  const r=dedupeReferenceContracts([contract,other],duplicateClock);
  assert.equal(r.withheldGroups,1);assert.deepEqual(r.contracts,[]);
 }
 const equal=dedupeReferenceContracts([contract,{...contract,volume:200}],duplicateClock);
 assert.equal(equal.contracts[0].volume,200);
});
test('newest dated observation wins; same-time conflicts and future timestamps fail closed',()=>{
 const old={...contract,sourceObservedAt:'2026-11-29T12:00:00Z',volume:99999};
 const next={...contract,sourceObservedAt:'2026-11-29T12:04:00Z',yesProbability:.5,noProbability:.5,volume:10};
 assert.deepEqual(dedupeReferenceContracts([old,next],duplicateClock).contracts,[next]);
 assert.equal(dedupeReferenceContracts([next,{...next,yesProbability:.8}],duplicateClock).withheldGroups,1);
 assert.equal(dedupeReferenceContracts([old,{...next,sourceObservedAt:undefined}],duplicateClock).withheldGroups,1);
 assert.equal(dedupeReferenceContracts([{...next,sourceObservedAt:'2026-11-29T12:06:00Z'}],duplicateClock).withheldGroups,1);
});
