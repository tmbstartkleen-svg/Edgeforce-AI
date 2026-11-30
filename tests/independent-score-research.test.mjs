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
test('EPL draw is a regulation outcome; NBA final tie is not permitted',()=>{
 const soccer={...fixture,sport:'soccer-epl',leagueId:'eng.1',scope:'REGULATION_INCLUDING_STOPPAGE'};
 const rows=history.map(r=>({...r,sport:soccer.sport,leagueId:soccer.leagueId,scope:soccer.scope,homeScore:1,awayScore:1}));
 const r=run({fixture:soccer,history:rows,asOf,seed:1,trials:1000,totalLine:2});
 assert.equal(r.frequencies.draw.hits,1000);assert.equal(r.frequencies.totalPush.hits,1000);assert.equal(r.tieMeaning,'REGULATION_DRAW');
 assert.equal(r.frequencies.homeWin.samplingInterval95[0],0);
 assert.equal(run(input).tieMeaning,'FINAL_TIE_NOT_PERMITTED');
 assert.equal(run(input).frequencies.draw.hits,0);
});
test('invalid seeds, timestamps, scope and unsupported sports are blocked',()=>{
 for(const seed of [0,4294967296,1.5])assert.equal(run({...input,seed}).status,'BLOCKED');
 for(const patch of [{sport:'NFL'},{neutralSite:true},{scope:'REGULATION'},{startAt:'2026-12-01T00:00:00'}])assert.equal(run({...input,fixture:{...fixture,...patch}}).status,'BLOCKED');
});

const sportCase=(sport,{seasonType,homeScore,awayScore}={})=>{
 const target={...fixture,sport,leagueId:sport,...(seasonType?{seasonType}:{})};
 const rows=history.map((r,i)=>({...r,sport,leagueId:sport,...(seasonType?{seasonType}:{}),homeScore:homeScore??(i%2?24:27),awayScore:awayScore??(i%2?17:21)}));
 return {...input,fixture:target,history:rows,totalLine:44,homeSpread:-3};
};
test('NFL regular-season draws remain explicit while postseason ties are rejected',()=>{
 const regular=sportCase('nfl',{seasonType:'REGULAR',homeScore:24,awayScore:24});
 const r=run(regular);assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY');assert.equal(r.frequencies.draw.hits,10000);assert.equal(r.tieMeaning,'REGULAR_SEASON_TIE_SETTLEMENT_RULE_REQUIRED');
 const postseason=sportCase('nfl',{seasonType:'POSTSEASON',homeScore:24,awayScore:24});
 assert.equal(run(postseason).reason,'INSUFFICIENT_SCORE_HISTORY');
 assert.equal(run({...regular,fixture:{...regular.fixture,seasonType:undefined}}).reason,'NFL_SEASON_TYPE_REQUIRED');
 assert.equal(run({...regular,fixture:{...regular.fixture,seasonType:'POSTSEASON'}}).reason,'INSUFFICIENT_SCORE_HISTORY');
 const post=sportCase('nfl',{seasonType:'POSTSEASON'});
 assert.equal(run(post).frequencies.draw.hits,0);
});
test('college football, college basketball and WNBA are independently scoped and no final tie is fabricated',()=>{
 for(const sport of ['ncaaf','ncaab','wnba']){
  const x=sportCase(sport),r=run(x);
  assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY',sport);
  assert.equal(r.frequencies.draw.hits,0);
  assert.equal(r.modelId,'weighted-observed-score-pairs-v3');
  assert.equal(r.calibrated,false);
  assert.equal(run({...x,history:x.history.map(h=>({...h,awayScore:h.homeScore}))}).reason,'INSUFFICIENT_SCORE_HISTORY');
 }
});
test('intact observed football score pairs cannot generate unsupported totals or margins',()=>{
 const x=sportCase('nfl',{seasonType:'REGULAR'});
 const r=run({...x,totalLine:42,homeSpread:-10});
 // Observed pairs are 27-21 and 24-17: both margins are smaller than ten.
 assert.equal(r.frequencies.awayCover.hits,10000);
 assert.equal(r.frequencies.spreadPush.hits,0);
 assert.equal(r.frequencies.totalPush.hits,0);
 assert.ok(r.projectedHomeScore>=24&&r.projectedHomeScore<=27);
 assert.ok(r.coverage.effectiveScorePairs>=10);
});

function scopedCase(sport,leagueId,scope,extra={},scores=[[4,2],[3,1]]){
 const target={...fixture,sport,leagueId,scope,...extra};
 const rows=history.map((r,i)=>({...r,sport,leagueId,scope,...extra,homeScore:scores[i%2][0],awayScore:scores[i%2][1]}));
 return {...input,fixture:target,history:rows,totalLine:4.5,homeSpread:-1.5};
}
test('MLB requires explicit nine-inning scope and excludes shortened or wrong-phase history',()=>{
 const x=scopedCase('mlb','mlb','FULL_GAME_INCLUDING_EXTRA_INNINGS',{seasonType:'REGULAR',scheduledInnings:9,shortened:false});
 const r=run(x);
 assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY');assert.equal(r.frequencies.draw.hits,0);assert.equal(r.scheduledInnings,9);
 assert.equal(run({...x,fixture:{...x.fixture,scheduledInnings:7}}).reason,'NINE_INNING_FIXTURE_REQUIRED');
 assert.equal(run({...x,history:x.history.map(h=>({...h,shortened:true}))}).reason,'INSUFFICIENT_SCORE_HISTORY');
 assert.equal(run({...x,history:x.history.map(h=>({...h,shortened:undefined}))}).reason,'INSUFFICIENT_SCORE_HISTORY');
 assert.equal(run({...x,history:x.history.map(h=>({...h,seasonType:'POSTSEASON'}))}).reason,'INSUFFICIENT_SCORE_HISTORY');
 assert.equal(r.venueSettlementVerified,false);
});
test('NHL regulation and final scoreboard score distributions cannot mix',()=>{
 const regulation=scopedCase('nhl','nhl','REGULATION_60_MINUTES',{seasonType:'REGULAR'},[[2,2],[1,1]]);
 const r=run(regulation);assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY');assert.equal(r.frequencies.draw.hits,10000);assert.equal(r.tieMeaning,'REGULATION_HOCKEY_DRAW');
 const final=scopedCase('nhl','nhl','FINAL_SCORE_INCLUDING_OVERTIME_AND_SHOOTOUT_AWARD',{seasonType:'REGULAR'},[[3,2],[1,2]]);
 assert.equal(run(final).frequencies.draw.hits,0);
 assert.equal(run({...final,history:regulation.history}).reason,'INSUFFICIENT_SCORE_HISTORY');
 assert.equal(run({...final,fixture:{...final.fixture,scope:'FULL_GAME_INCLUDING_OVERTIME'}}).status,'BLOCKED');
 const postReg={...regulation,fixture:{...regulation.fixture,seasonType:'POSTSEASON'},history:regulation.history.map(r=>({...r,seasonType:'POSTSEASON'}))};
 assert.equal(run(postReg).frequencies.draw.hits,10000);
});
test('five additional soccer league lanes require their own league history',()=>{
 const lanes=[['soccer-laliga','esp.1'],['soccer-bundesliga','ger.1'],['soccer-serie-a','ita.1'],['soccer-ligue-1','fra.1'],['soccer-mls','usa.1']];
 for(const [sport,leagueId] of lanes){
  const x=scopedCase(sport,leagueId,'REGULATION_INCLUDING_STOPPAGE',{},[[1,1],[2,0]]);
  const r=run(x);assert.equal(r.status,'SCORE_HISTORY_RESEARCH_ONLY',sport);
  assert.equal(r.frequencies.homeWin.hits+r.frequencies.draw.hits+r.frequencies.awayWin.hits,10000);
  assert.equal(run({...x,fixture:{...x.fixture,leagueId:'wrong'}}).reason,'LEAGUE_ID_MISMATCH');
  assert.equal(run({...x,history:x.history.map(r=>({...r,leagueId:'eng.1'}))}).reason,'INSUFFICIENT_SCORE_HISTORY');
 }
});
test('quarter lines are not silently treated as binary whole/half lines',()=>{
 const x=scopedCase('soccer-laliga','esp.1','REGULATION_INCLUDING_STOPPAGE',{},[[1,1],[2,0]]);
 assert.equal(run({...x,totalLine:2.25}).reason,'UNSUPPORTED_SPLIT_LINE');
 assert.equal(run({...x,homeSpread:-0.75}).reason,'UNSUPPORTED_SPLIT_LINE');
 assert.equal(run({...x,totalLine:2,homeSpread:0}).status,'SCORE_HISTORY_RESEARCH_ONLY');
});
