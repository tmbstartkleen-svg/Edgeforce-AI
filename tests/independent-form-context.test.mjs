import test from 'node:test';import assert from 'node:assert/strict';
import {historyHalfLifeDays,historyWeight,weightedMean,describeIndependentForm as describe} from '../src/lib/intelligence-core/independent-form-context.mjs';
const cutoff=Date.parse('2026-11-30T04:00:00Z'),day=86400000,stamp=t=>new Date(t).toISOString();
const row=(eventId,a,b,resultA,days)=>({eventId,a,b,resultA,completedAt:stamp(cutoff-days*day),observedAt:stamp(cutoff-days*day+3600000)});
const options={sport:'nba',cutoff,targetStart:cutoff+day,participantA:'a',participantB:'b'};
test('sport-specific decay and no future observations',()=>{
 assert.equal(historyHalfLifeDays('nba'),60);assert.equal(historyWeight(stamp(cutoff-60*day),cutoff,'nba'),.5);
 assert.equal(historyWeight(stamp(cutoff+day),cutoff,'nba'),0);
 assert.ok(historyWeight(stamp(cutoff-60*day),cutoff,'mma')>.5);
 const w=weightedMean([{v:10,w:1},{v:30,w:.5}],x=>x.v,x=>x.w);
 assert.ok(Math.abs(w-50/3)<1e-9);
});
test('observed opponent results shape ratings without future data or order dependence',()=>{
 const rows=[row('e1','a','c',1,5),row('e2','b','d',0,5),row('e3','a','b',1,2),row('e4','a','b',0,-1)];
 const x=describe(rows,options);
 assert.deepEqual(x,describe(rows.slice().reverse(),options));assert.ok(x.ratingDifference>0);
 assert.equal(x.participantA.ratedGames,2);assert.equal(x.participantB.ratedGames,2);
 assert.ok(x.participantA.opponentRatingMean!==null);
 assert.equal(x.participantA.lastFiveResultRate,1);assert.equal(x.participantB.lastFiveResultRate,0);
});
test('rest is only time since recorded completion; missing history never becomes zero rest',()=>{
 const x=describe([row('e1','a','c',1,5)],options);
 assert.equal(x.participantA.hoursSinceRecordedCompletion,144);
 assert.equal(x.participantB.hoursSinceRecordedCompletion,null);
 assert.equal(x.participantB.lastFiveResultRate,null);
 assert.equal(x.participantA.completeScheduleVerified,false);assert.equal(x.restAdjustmentApplied,false);assert.equal(x.availabilityApplied,false);
});
test('same receipt-time batch does not feed another game a new rating',()=>{
 const rows=[row('e1','a','b',1,1),row('e2','a','c',1,1)];
 const x=describe(rows,options);
 assert.equal(x.participantA.opponentRatingMean,1500);
 assert.deepEqual(x,describe(rows.slice().reverse(),options));
});
