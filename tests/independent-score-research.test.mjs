import test from 'node:test';import assert from 'node:assert/strict';
import {runIndependentScoreResearch as run} from '../src/lib/intelligence-core/independent-score-research.mjs';
const asOf='2026-11-30T04:00:00Z',cutoff=Date.parse(asOf);
const fixture={sport:'nba',providerId:'p',leagueId:'nba',eventId:'target',homeId:'h',awayId:'a',startAt:'2026-12-01T00:00:00Z',neutralSite:false,scope:'FULL_GAME_INCLUDING_OVERTIME'};
const history=Array.from({length:40},(_,i)=>({...fixture,eventId:'e'+i,homeId:i%2===0?'h':'other-h',awayId:i%2===1?'a':'other-a',startAt:new Date(cutoff-(i+2)*86400000).toISOString(),completedAt:new Date(cutoff-(i+2)*86400000+3*3600000).toISOString(),observedAt:new Date(cutoff-(i+1)*86400000).toISOString(),completed:true,homeScore:105+i%12,awayScore:95+i%9,evidenceSha256:'a'.repeat(64)}));
const input={fixture,history,asOf,seed:23,trials:10000,totalLine:210,homeSpread:-3};
test('deterministic score-only simulation with coherent mutually exclusive outcomes',()=>{
 const r=run(input);assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY');assert.deepEqual(r,run(input));
 assert.equal(r.completedTrials,10000);assert.equal(r.marketPricesUsed,false);assert.equal(r.modelProbability,null);
 const f=r.frequencies;assert.equal(f.homeWin.hits+f.awayWin.hits+f.draw.hits,10000);
 assert.equal(f.over.hits+f.under.hits+f.totalPush.hits,10000);
 assert.equal(f.homeCover.hits+f.awayCover.hits+f.spreadPush.hits,10000);
 assert.ok(Math.abs(r.projectedHomeScore+r.projectedAwayScore-r.projectedTotal)<1e-9);
});
test('market odds and caller-provided probabilities never change simulated scores',()=>{
 assert.deepEqual(run(input),run({...input,fixture:{...fixture,odds:1000,modelProb:.99,marketProb:.01},modelProbability:.99,history:history.map(r=>({...r,odds:-500}))}));
});
test('reject future data, conflicting duplicates, other providers and target fixture',()=>{
 const r=run({...input,history:[...history,{...history[0],homeScore:199},{...history[1]},{...history[2],eventId:'future',observedAt:'2026-12-02T00:00:00Z'},{...history[3],eventId:'other',providerId:'other'},{...history[4],eventId:'target'}]});
 assert.equal(r.coverage.leagueGames,39);assert.equal(r.coverage.conflictingEvents,1);assert.equal(r.coverage.duplicates,2);assert.equal(r.coverage.rejected,3);
 assert.equal(run({...input,history:history.slice(0,10)}).reason,'INSUFFICIENT_SCORE_HISTORY');
});
test('EPL draw is a regulation outcome; NBA tie remains unresolved',()=>{
 const soccer={...fixture,sport:'soccer-epl',leagueId:'eng.1',scope:'REGULATION_INCLUDING_STOPPAGE'};
 const rows=history.map(r=>({...r,sport:soccer.sport,leagueId:soccer.leagueId,scope:soccer.scope,homeScore:1,awayScore:1}));
 const r=run({fixture:soccer,history:rows,asOf,seed:1,trials:1000,totalLine:2});
 assert.equal(r.frequencies.draw.hits,1000);assert.equal(r.frequencies.totalPush.hits,1000);assert.equal(r.tieMeaning,'REGULATION_DRAW');
 assert.equal(r.frequencies.homeWin.samplingInterval95[0],0);
 assert.equal(run(input).tieMeaning,'UNRESOLVED_SIMULATED_TIE_NOT_A_FINAL_MONEYLINE_RESULT');
});
test('invalid seeds, timestamps, scope and unsupported sports are blocked',()=>{
 for(const seed of [0,4294967296,1.5])assert.equal(run({...input,seed}).status,'BLOCKED');
 for(const patch of [{sport:'NFL'},{neutralSite:true},{scope:'REGULATION'},{startAt:'2026-12-01T00:00:00'}])assert.equal(run({...input,fixture:{...fixture,...patch}}).status,'BLOCKED');
});
