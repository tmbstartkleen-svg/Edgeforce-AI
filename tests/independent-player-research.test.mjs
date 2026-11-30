import test from 'node:test';import assert from 'node:assert/strict';
import {runIndependentPlayerResearch as run} from '../src/lib/intelligence-core/independent-player-research.mjs';
const asOf='2026-11-30T04:00:00Z',cutoff=Date.parse(asOf),day=86400000;
const fixture={sport:'nba',providerId:'p',leagueId:'nba',scope:'FULL_GAME_INCLUDING_OVERTIME',eventId:'target',athleteId:'a',teamId:'t',opponentId:'o',startAt:'2026-12-01T00:00:00Z'};
const history=Array.from({length:20},(_,i)=>({...fixture,eventId:'e'+i,startAt:new Date(cutoff-(i+2)*day).toISOString(),completedAt:new Date(cutoff-(i+2)*day+3*3600000).toISOString(),observedAt:new Date(cutoff-(i+1)*day).toISOString(),completed:true,participation:'PLAYED',stats:i%2?{points:20,rebounds:5,assists:5}:{points:30,rebounds:10,assists:10},evidenceSha256:'a'.repeat(64)}));
const markets=[{id:'points-over',statKey:'points',line:25,direction:'OVER'},{id:'pra-over',statKey:'pra',line:40,direction:'OVER'},{id:'points-under',statKey:'points',line:25,direction:'UNDER'},{id:'reb-push',statKey:'rebounds',line:5,direction:'OVER'}];
const input={fixture,history,markets,asOf,seed:17,trials:10000};
test('same game stats and joint wins remain coherent, no contradictory outcomes',()=>{
 const r=run(input);assert.equal(r.status,'PLAYER_HISTORY_RESEARCH_ONLY');assert.deepEqual(r,run(input));
 assert.equal(r.markets[0].win.hits,r.markets[1].win.hits);
 assert.equal(r.jointWinFrequencies[JSON.stringify(['points-over','pra-over'])].hits,r.markets[0].win.hits);
 assert.equal(r.jointWinFrequencies[JSON.stringify(['points-over','points-under'])].hits,0);
 assert.equal(r.markets[3].push.hits,r.markets[2].win.hits);
 assert.ok(r.covariance[0][1]>0);
 for(const m of r.markets)assert.equal(m.win.hits+m.loss.hits+m.push.hits,10000);
 assert.equal(r.modelProbability,null);assert.equal(r.currentRosterVerified,false);
});
test('market prices do not affect paired stat sampling',()=>{
 assert.deepEqual(run(input),run({...input,fixture:{...fixture,modelProb:.99},markets:markets.map(m=>({...m,odds:1000})),history:history.map(x=>({...x,marketProb:.01}))}));
});
test('recent missing component or DNP blocks rather than silently backfilling',()=>{
 for(const patch of [{stats:{points:30,rebounds:10}},{participation:'DNP'},{stats:{points:30,rebounds:10,assists:10,pra:30}}]){
  const rows=[{...history[0],...patch},...history.slice(1)];
  assert.equal(run({...input,history:rows}).reason,'INSUFFICIENT_COMPLETE_RECENT_HISTORY');
 }
});
test('exact provider athlete team and chronology prevent cross-scope leakage',()=>{
 const extra=[{...history[0],eventId:'other',athleteId:'wrong'},{...history[1],eventId:'wrong-team',teamId:'old'},{...history[2],eventId:'future',observedAt:'2026-12-02T00:00:00Z'},{...history[3],eventId:'other-source',providerId:'q'}];
 const r=run({...input,history:[...history,...extra,{...history[19],stats:{points:31,rebounds:10,assists:10}}]});
 assert.equal(r.coverage.rejected,4);assert.equal(r.coverage.conflictingEvents,1);assert.equal(r.coverage.completePairedGames,19);
 assert.equal(r.windows[20].complete,false);
});
test('football signed yardage and pass attempts are sport scoped',()=>{
 const target={...fixture,sport:'nfl',leagueId:'nfl'};
 const rows=history.map(x=>({...x,sport:'nfl',leagueId:'nfl',stats:{rushingyards:-2,passattempts:25,pa:999}}));
 const specs=[{id:'yards',statKey:'rushingyards',line:0,direction:'UNDER'},{id:'attempts',statKey:'passattempts',line:24.5,direction:'OVER'}];
 const r=run({...input,fixture:target,history:rows,markets:specs});
 assert.equal(r.status,'PLAYER_HISTORY_RESEARCH_ONLY');assert.equal(r.projectedMeans.rushingyards,-2);assert.equal(r.projectedMeans.passattempts,25);
 assert.equal(run({...input,fixture:target,history:rows,markets:[{id:'x',statKey:'pra',line:1,direction:'OVER'}]}).reason,'INVALID_OR_DUPLICATE_PROP_SPECIFICATION');
});
test('MLB requires scheduled nine innings and explicit non-shortened history',()=>{
 const target={...fixture,sport:'mlb',leagueId:'mlb',scope:'FULL_GAME_INCLUDING_EXTRA_INNINGS',scheduledInnings:9};
 const rows=history.map(x=>({...x,sport:'mlb',leagueId:'mlb',scope:target.scope,scheduledInnings:9,shortened:false,stats:{hits:1}}));
 const x={...input,fixture:target,history:rows,markets:[{id:'hits',statKey:'hits',line:1,direction:'OVER'}]};
 assert.equal(run(x).markets[0].push.hits,10000);
 assert.equal(run({...x,fixture:{...target,scheduledInnings:7}}).reason,'NINE_INNING_FIXTURE_REQUIRED');
 assert.equal(run({...x,history:rows.map(r=>({...r,shortened:true}))}).reason,'INSUFFICIENT_COMPLETE_RECENT_HISTORY');
});

const workloadRows=history.map((r,i)=>({...r,minutes:i%2?20:34,usageRate:i%2?.18:.3,opponentId:i%2?'other-o':'o'}));
test('explicit NBA workload scenario selects intact paired records, not independently scaled stats',()=>{
 const base=run({...input,history:workloadRows});
 const high=run({...input,history:workloadRows,scenario:{minutes:34,usageRate:.3}});
 const low=run({...input,history:workloadRows,scenario:{minutes:20,usageRate:.18}});
 assert.equal(high.status,'HYPOTHETICAL_PLAYER_SCENARIO_ONLY');
 assert.equal(low.status,'HYPOTHETICAL_PLAYER_SCENARIO_ONLY');
 assert.equal(base.status,'PLAYER_HISTORY_RESEARCH_ONLY');
 assert.equal(high.projectedMeans.points,30);assert.equal(low.projectedMeans.points,20);
 assert.equal(high.projectedMeans.pra,50);assert.equal(low.projectedMeans.pra,30);
 assert.equal(high.scenario.coverage.matchedGames,10);
 assert.equal(high.scenario.currentMinutesVerified,false);assert.equal(high.availabilityApplied,false);
 assert.equal(high.modelProbability,null);
});
test('same opponent scenario requires exact opponent identity and adequate complete recent support',()=>{
 const r=run({...input,history:workloadRows,scenario:{sameOpponentOnly:true}});
 assert.equal(r.status,'HYPOTHETICAL_PLAYER_SCENARIO_ONLY');
 assert.equal(r.scenario.coverage.sameOpponentGames,10);assert.equal(r.projectedMeans.points,30);
 assert.equal(r.opponentAdjustmentApplied,false);
 assert.equal(run({...input,history:workloadRows.map(x=>({...x,opponentId:'other'})),scenario:{sameOpponentOnly:true}}).reason,'INSUFFICIENT_MATCHED_SCENARIO_HISTORY');
});
test('unobserved workload and unsupported assumptions fail closed',()=>{
 assert.equal(run({...input,scenario:{minutes:34}}).reason,'INSUFFICIENT_MATCHED_SCENARIO_HISTORY');
 for(const scenario of [{minutes:0},{minutes:49},{usageRate:30},{minutes:'34'},{pace:100},{sameOpponentOnly:'yes'},{}])
  assert.equal(run({...input,history:workloadRows,scenario}).reason,'INVALID_WORKLOAD_SCENARIO');
 const nfl={...fixture,sport:'nfl',leagueId:'nfl'};
 assert.equal(run({...input,fixture:nfl,scenario:{minutes:30}}).reason,'INVALID_WORKLOAD_SCENARIO');
});
test('conflicting observed workload duplicates are not arbitrarily selected',()=>{
 const r=run({...input,history:[...workloadRows,{...workloadRows[0],minutes:20}],scenario:{minutes:34}});
 assert.equal(r.reason,'INSUFFICIENT_MATCHED_SCENARIO_HISTORY');
 assert.equal(r.coverage.conflictingEvents,1);
});
