import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {playerPropDirection as dir,signedPlayerStatAdjustment as sign,describePlayerWorkload as describe,nbaWorkloadScenario as scenario} from '../src/lib/intelligence-core/player-workload-research.mjs';
const playerContext={name:'Sample Player'},now=Date.parse('2026-11-30T04:00:00Z');
const game=i=>({eventId:'e'+i,source:'p',completed:true,statDate:new Date(now-(i+1)*86400000).toISOString(),observedAt:new Date(now-i*86400000).toISOString(),minutes:30,usageRate:.25,stats:{points:20}});
test('stat lift helps over and hurts under, and ambiguous direction is neutral',()=>{
 assert.equal(sign(dir({playerContext,selection:'Over 20.5',market:'Points Over/Under'}),.02),.02);
 assert.equal(sign(dir({playerContext,selection:'Under 20.5',market:'Points Over/Under'}),.02),-.02);
 assert.equal(dir({playerContext,selection:'Over/Under',market:'Points Over'}),0);
 assert.equal(dir({selection:'Over 20.5'}),0);assert.equal(sign(0,.02),0);
});
test('workload windows expose actual sample and paired minutes without zero padding',()=>{
 const games=Array.from({length:20},(_,i)=>game(i));games[0]={...games[0],minutes:null,usageRate:null};
 const r=describe(games,'points',now);
 assert.equal(r.windows[3].minutesObserved,2);assert.equal(r.windows[3].meanMinutes,30);
 assert.equal(r.windows[3].usageObserved,2);assert.equal(r.windows[3].pairedGames,2);assert.equal(r.windows[3].complete,false);
 assert.equal(r.windows[20].statPerMinute,2/3);assert.equal(r.modelProbability,null);
});
test('NBA pace and minutes scenario is exposure-based and explicitly hypothetical',()=>{
 const history=describe(Array.from({length:10},(_,i)=>game(i)),'points',now);
 const r=scenario({sport:'NBA',history,projectedMinutes:36,baselinePace:100,targetPace:105});
 assert.equal(r.status,'HYPOTHETICAL_RESEARCH_ONLY');assert.ok(Math.abs(r.projectedStat-25.2)<1e-9);assert.equal(r.calibrated,false);
});
test('unknown pace, insufficient paired history and invalid minutes withhold scenarios',()=>{
 const history=describe(Array.from({length:9},(_,i)=>game(i)),'points',now);
 assert.equal(scenario({sport:'NBA',history,projectedMinutes:36,baselinePace:100,targetPace:105}).projectedStat,null);
 const complete=describe(Array.from({length:10},(_,i)=>game(i)),'points',now);
 for(const patch of [{sport:'NFL'},{projectedMinutes:60},{targetPace:null}])assert.equal(scenario({sport:'NBA',history:complete,projectedMinutes:36,baselinePace:100,targetPace:105,...patch}).projectedStat,null);
});
test('simulation signs unsigned player effects and does not reverse already signed opponent effects',()=>{
 const s=readFileSync(new URL('../src/lib/simulation.ts',import.meta.url),'utf8');
 assert.match(s,/signedPlayerStatAdjustment\(propDirection,\(feat\(m,'roleStatLift'\)/);
 assert.match(s,/signedPlayerStatAdjustment\(propDirection,\(feat\(m,'lineupStarterDelta'\)/);
 assert.match(s,/feat\(m,'playerVsOpponentSignal'\)\*\.008/);
 assert.match(s,/1-2\*Math.abs\(\.5-/);
});
