import test from 'node:test';import assert from 'node:assert/strict';
import {runIndependentIndividualResearch as run} from '../src/lib/intelligence-core/independent-individual-research.mjs';
const asOf='2026-11-30T04:00:00Z',cutoff=Date.parse(asOf);
const fixture={sport:'tennis',providerId:'p',leagueId:'atp',scope:'COMPLETED_SINGLES_MATCH',eventId:'target',participantAId:'a',participantBId:'b',startAt:'2026-12-01T00:00:00Z',bestOf:3,surface:'HARD',environment:'OUTDOOR'};
const rows=Array.from({length:40},(_,i)=>({...fixture,eventId:'e'+i,participantAId:i%2?'other-a':'a',participantBId:i%2?'b':'other-b',startAt:new Date(cutoff-(i+2)*86400000).toISOString(),completedAt:new Date(cutoff-(i+2)*86400000+3*3600000).toISOString(),observedAt:new Date(cutoff-(i+1)*86400000).toISOString(),status:'COMPLETED',completed:true,aSets:2,bSets:i%3?0:1,winnerId:i%2?'other-a':'a',evidenceSha256:'a'.repeat(64)}));
const input={fixture,history:rows,asOf,seed:23,trials:10000,totalSetsLine:2.5};
test('tennis outcome frequencies reconcile and ignore prices, with explicit participant orientation',()=>{
 const r=run(input),f=r.frequencies;
 assert.equal(r.status,'INDIVIDUAL_HISTORY_RESEARCH_ONLY');assert.deepEqual(r,run(input));
 assert.deepEqual(r,run({...input,fixture:{...fixture,marketProb:.01,odds:1000},history:rows.map(r=>({...r,odds:-500}))}));
 assert.equal(f.participantAWin.hits+f.participantBWin.hits+f.draw.hits,10000);
 assert.equal(f.draw.hits,0);assert.equal(f.overSets.hits+f.underSets.hits+f.setsPush.hits,10000);
 assert.ok(f.participantAWin.frequency>.7);assert.equal(r.calibrated,false);assert.equal(r.modelProbability,null);
});
test('surface, format, future evidence, retirements and conflicting duplicates cannot enter sample',()=>{
 const r=run({...input,history:[...rows,{...rows[0],bSets:0},{...rows[1]},{...rows[2],eventId:'future',observedAt:'2026-12-02T00:00:00Z'},{...rows[3],eventId:'retired',status:'RETIRED'},{...rows[4],eventId:'clay',surface:'CLAY'}]});
 assert.equal(r.coverage.leagueMatches,39);assert.equal(r.coverage.conflictingEvents,1);assert.equal(r.coverage.duplicates,2);assert.equal(r.coverage.rejected,3);
 assert.equal(run({...input,fixture:{...fixture,bestOf:5}}).reason,'INSUFFICIENT_MATCH_HISTORY');
 assert.equal(run({...input,fixture:{...fixture,environment:undefined}}).status,'BLOCKED');
});
test('table tennis requires valid completed best-of-seven scores and supports set totals',()=>{
 const target={...fixture,sport:'table-tennis',leagueId:'test-tt',bestOf:7};
 const history=rows.map(r=>({...r,sport:target.sport,leagueId:target.leagueId,bestOf:7,aSets:4,bSets:2}));
 const r=run({...input,fixture:target,history,totalSetsLine:6});
 assert.equal(r.status,'INDIVIDUAL_HISTORY_RESEARCH_ONLY');assert.equal(r.frequencies.setsPush.hits,10000);assert.equal(r.projectedSets.total,6);
 assert.equal(run({...input,fixture:target,history:history.map(r=>({...r,aSets:3}))}).reason,'INSUFFICIENT_MATCH_HISTORY');
});
test('MMA winner and winning method counts reconcile with explicit draws',()=>{
 const target={...fixture,sport:'mma',leagueId:'ufc',scope:'COMPLETED_BOUT',scheduledRounds:3,weightClass:'LIGHTWEIGHT',ruleset:'UNIFIED_MMA'};
 const history=rows.map((r,i)=>({...r,sport:target.sport,leagueId:target.leagueId,scope:target.scope,scheduledRounds:3,weightClass:target.weightClass,ruleset:target.ruleset,outcome:i%5===0?'DRAW':'A_WIN',method:i%5===0?'DRAW':i%2?'SUBMISSION':'KO_TKO'}));
 const x={fixture:target,history,asOf,seed:7,trials:10000};
 const r=run(x),f=r.frequencies;
 assert.equal(r.status,'INDIVIDUAL_HISTORY_RESEARCH_ONLY');assert.ok(f.draw.hits>0);
 assert.equal(f.participantAWin.hits+f.participantBWin.hits+f.draw.hits,10000);
 assert.equal(f.A_KO_TKO.hits+f.A_SUBMISSION.hits+f.A_DECISION.hits+f.A_DISQUALIFICATION.hits,f.participantAWin.hits);
 assert.equal(f.B_KO_TKO.hits+f.B_SUBMISSION.hits+f.B_DECISION.hits+f.B_DISQUALIFICATION.hits,f.participantBWin.hits);
 assert.equal(r.projectedSets,null);assert.equal(run({...x,totalSetsLine:2.5}).reason,'UNSUPPORTED_TOTAL_SETS_LINE');
 assert.equal(run({...x,history:history.map(r=>({...r,status:'NO_CONTEST'}))}).reason,'INSUFFICIENT_MATCH_HISTORY');
 assert.equal(run({...x,fixture:{...target,scheduledRounds:5}}).reason,'INSUFFICIENT_MATCH_HISTORY');
});
test('missing history, invalid seeds and ambiguous time fail closed',()=>{
 assert.equal(run({...input,history:rows.slice(0,10)}).reason,'INSUFFICIENT_MATCH_HISTORY');
 assert.equal(run({...input,seed:4294967296}).status,'BLOCKED');
 assert.equal(run({...input,asOf:'2026-11-30T04:00:00'}).status,'BLOCKED');
 assert.equal(run({...input,totalSetsLine:2.25}).reason,'UNSUPPORTED_TOTAL_SETS_LINE');
});
