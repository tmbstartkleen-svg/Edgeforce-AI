import test from 'node:test';import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {runIndependentScoreResearch as score} from '../src/lib/intelligence-core/independent-score-research.mjs';
import {replaySampledMarketPath as replay} from '../src/lib/intelligence-core/chronological-market-replay.mjs';
const iso=t=>new Date(t).toISOString(),h='a'.repeat(64);
const now=Date.parse('2026-11-30T12:00:00Z');
const fixture={sport:'nba',providerId:'fixture',leagueId:'nba',eventId:'target',homeId:'h',awayId:'a',startAt:iso(now+3600000),neutralSite:false,scope:'FULL_GAME_INCLUDING_OVERTIME'};
function history(n){
 return Array.from({length:n},(_,i)=>{
  const start=now-86400000-(i*1800000);
  return {...fixture,eventId:'past-'+i,homeId:i%2?'h':'other-home',awayId:i%2?'other-away':'a',startAt:iso(start),completedAt:iso(start+10800000),observedAt:iso(start+14400000),completed:true,homeScore:100+i%13,awayScore:90+i%7,evidenceSha256:h};
 });
}
const contract={venue:'fixture',sourceId:'source',eventId:'event',marketId:'market',outcomeId:'outcome',rulesFingerprint:h,priceKind:'REFERENCE_PRICE'};
const start=now-50000000;
function observations(n){
 return Array.from({length:n},(_,i)=>({contract,sourceAt:iso(start+i*1000),receivedAt:iso(start+i*1000+100),price:[.6,.45,.5,.55][i%4],evidenceSha256:h}));
}
function runReplay(rows){return replay({contract,observations:rows,windowStart:iso(start),windowEnd:iso(now-100),gameStart:iso(start-1000),gameEnd:iso(now+1000),now});}
test('10,000 score records and 100,000 trials complete within a generous CI ceiling',{timeout:30000},()=>{
 const rows=history(10000),t=performance.now();
 const r=score({fixture,history:rows,asOf:iso(now),seed:123,trials:100000,totalLine:200,homeSpread:-5});
 const elapsed=performance.now()-t;
 assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY',r.reason);assert.equal(r.coverage.leagueGames,10000);assert.equal(r.completedTrials,100000);
 const q=r.frequencies;assert.equal(q.homeWin.hits+q.awayWin.hits+q.draw.hits,100000);assert.equal(q.over.hits+q.under.hits+q.totalPush.hits,100000);
 assert.equal(r.approvedForBetting,false);assert.ok(elapsed<15000,'score research exceeded 15 seconds: '+elapsed.toFixed(1));
 console.log(JSON.stringify({benchmark:'synthetic-score',historyRows:10000,trials:100000,elapsedMs:Math.round(elapsed),ceilingMs:15000}));
});
test('50,000 sampled prices preserve episode accounting and bounded runtime',{timeout:30000},()=>{
 const rows=observations(50000),t=performance.now(),r=runReplay(rows),elapsed=performance.now()-t;
 assert.equal(r.status,'SAMPLED_PRICE_RESEARCH_ONLY');assert.equal(r.coverage.acceptedPoints,50000);
 assert.equal(r.coverage.segments,1);assert.equal(r.observedDips,r.observedRecoveries+r.censoredEpisodes);
 assert.ok(r.observedRecoveries>0);assert.equal(r.executionEligible,false);assert.equal(r.fillProbability,null);
 assert.ok(elapsed<15000,'sampled replay exceeded 15 seconds: '+elapsed.toFixed(1));
 console.log(JSON.stringify({benchmark:'synthetic-market-replay',observations:50000,elapsedMs:Math.round(elapsed),ceilingMs:15000}));
});
test('oversized histories, replay inputs and unsupported trial counts fail closed',()=>{
 const base={fixture,history:[],asOf:iso(now),seed:1,trials:100000};
 assert.equal(score({...base,history:Array(10001).fill(null)}).reason,'INVALID_RESEARCH_CONFIGURATION');
 assert.equal(score({...base,trials:1000000}).reason,'INVALID_RESEARCH_CONFIGURATION');
 assert.equal(runReplay(Array(50001).fill(null)).reason,'INVALID_REPLAY_CONFIGURATION');
});
test('replay gaps and conflicting snapshots at scale do not create continuous fill evidence',()=>{
 const rows=observations(5000),gap=rows.filter((_,i)=>i<2000||i>=2100);
 gap.push({...rows[3000],price:.01});
 const r=runReplay(gap);
 assert.equal(r.coverage.conflictingTimes,1);assert.ok(r.coverage.segmentBreaks>=2);
 assert.equal(r.continuousCoverageVerified,false);assert.equal(r.actualFillsVerified,false);
});
