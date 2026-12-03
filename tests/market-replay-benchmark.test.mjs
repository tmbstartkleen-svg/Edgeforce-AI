import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmarkMarketReplay} from '../src/lib/intelligence-core/market-replay-benchmark.mjs';
const row=i=>({forecastId:'f'+i,gameId:'g'+i,marketId:'m'+i,modelVersion:'v1',baselineVersion:'b1',
 sourceId:'s',replayEvidenceId:'r'+i,forecastCreatedAt:'2026-11-01T10:00:00Z',
 baselineObservedAt:'2026-11-01T09:00:00Z',gameStartedAt:'2026-11-01T12:00:00Z',
 gameEndedAt:'2026-11-01T15:00:00Z',labelObservedAt:'2026-11-01T16:00:00Z',
 historyComplete:true,observedTouch:true,predictedTouchProbability:.75,baselineTouchProbability:.5});
const sample=()=>Array.from({length:50},(_,i)=>row(i));
const evaluate=rows=>benchmarkMarketReplay({rows,asOf:'2026-12-02T00:00:00Z'});
test('paired scores use identical game cohorts and do not imply fills',()=>{
 const r=evaluate(sample());
 assert.equal(r.status,'PAIRED_RESEARCH_EVALUATED');
 assert.equal(r.modelBrier,.0625);assert.equal(r.baselineBrier,.25);assert.equal(r.brierSkill,.75);
 assert.equal(r.fillProbability,null);assert.equal(r.profitabilityEstablished,false);
});
test('many markets in a single game do not outweigh other games',()=>{
 const rows=sample();
 rows.push({...row(51),gameId:'g0',predictedTouchProbability:.25});
 const r=evaluate(rows);
 assert.equal(r.distinctGames,50);
 assert.equal(r.acceptedForecasts,51);
 assert.ok(Math.abs(r.modelBrier-.0675)<1e-12);
});
test('reject duplicates, late baselines, incomplete history and mixed model versions',()=>{
 for(const rows of [[...sample(),row(0)],sample().map((r,i)=>i===0?{...r,baselineObservedAt:'2026-11-01T11:00:00Z'}:r),
 sample().map((r,i)=>i===0?{...r,historyComplete:false}:r),
 sample().map((r,i)=>i===0?{...r,modelVersion:'v2'}:r)]){
  const r=evaluate(rows);assert.equal(r.modelBrier,null);assert.equal(r.status,'INSUFFICIENT_OR_INVALID_EVIDENCE');
 }
 assert.equal(evaluate(sample().slice(0,49)).brierSkill,null);
});
