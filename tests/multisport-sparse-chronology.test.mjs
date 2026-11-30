import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMultisportChronology as inspect} from '../src/lib/intelligence-core/multisport-sparse-chronology.mjs';
const flags={coverageCertified:false,calibrationEligible:false,asOfFeaturesEligible:false,executionEligible:false,liveAvailabilityVerified:false};
function candidate(id,seconds,clock,homeScore=0,period=1){
 return {playId:String(id),period,teamId:'1',teamMatchesFixture:true,clockDisplay:clock,clockValue:null,providerWallClock:new Date(Date.parse('2026-01-04T18:00:00Z')+seconds*1000).toISOString(),providerWallClockField:'wallclock',homeScore,awayScore:0,typeId:'1',scoringPlay:null,sourcePath:'plays',sourceIndex:id,availableNotBefore:null,playerStatDeltas:null,...flags};
}
function game(candidates,sport='nfl'){return {fixture:{sport,providerEventId:'100',homeId:'1',awayId:'2',providerReportsCompleted:true,providerStatus:'STATUS_FINAL',startAt:'2026-01-04T18:00:00Z'},receivedAt:'2026-11-30T10:00:00Z',identityVerified:true,rawResponseSha256:'a'.repeat(64),finalScore:{home:7,away:0},candidates};}
test('sorts sparse observed events and never claims complete or contemporaneous data',()=>{
 const r=inspect(game([candidate(2,20,'14:40',7),candidate(1,10,'14:50')]));
 assert.equal(r.ok,true);assert.deepEqual(r.actions.map(a=>a.playId),['1','2']);assert.equal(r.lastObservedScoreMatchesFinal,true);assert.equal(r.completeScoreReconstructionVerified,false);assert.equal(r.marketAlignmentEligible,false);assert.equal(r.observedBuckets[0].classification,'OBSERVED_DISPLAY_CLOCK_BUCKET_NOT_MINUTE_CLOSE');
});
test('exact duplicate copies count only once',()=>{const a=candidate(1,10,'14:50');const r=inspect(game([a,{...a,sourcePath:'scoringPlays'},candidate(2,20,'14:40')]));assert.equal(r.ok,true);assert.equal(r.diagnostics.duplicateCopies,1);assert.equal(r.actions.length,2);});
test('conflicting copies excluded, not coalesced',()=>{const a=candidate(1,10,'14:50');const r=inspect(game([a,{...a,homeScore:7},candidate(2,20,'14:40'),candidate(3,30,'14:30')]));assert.equal(r.ok,true);assert.equal(r.diagnostics.conflicts,1);assert.equal(r.actions.length,2);});
test('ambiguous equal timestamps removed',()=>{const r=inspect(game([candidate(1,10,'14:50'),candidate(2,10,'14:50'),candidate(3,20,'14:40'),candidate(4,30,'14:30')]));assert.equal(r.ok,true);assert.equal(r.diagnostics.ambiguousTimestamps,2);assert.equal(r.actions.length,2);});
test('rejects reversals in score, period or observed clock direction',()=>{assert.equal(inspect(game([candidate(1,10,'14:50',7),candidate(2,20,'14:40',0)])).reason,'SCORE_REVERSAL');assert.equal(inspect(game([candidate(1,10,'14:50',0,2),candidate(2,20,'14:40',0,1)])).reason,'PERIOD_REVERSAL');assert.equal(inspect(game([candidate(1,10,'14:50'),candidate(2,20,'14:40'),candidate(3,30,'14:45')])).reason,'CLOCK_DIRECTION_REVERSAL');});
test('rejects fabricated availability and preserves missing timestamps',()=>{const a=candidate(1,10,'14:50');assert.equal(inspect(game([{...a,availableNotBefore:a.providerWallClock},candidate(2,20,'14:40')])).reason,'UNSAFE_SOURCE_FLAGS');const r=inspect(game([{...a,providerWallClock:null},candidate(2,20,'14:40')]));assert.equal(r.ok,false);assert.equal(r.diagnostics.unusable,1);});
test('NHL regulation display clock uses twenty minute period, not football fifteen',()=>{const a=candidate(1,10,'19:50'),b=candidate(2,20,'19:40');assert.equal(inspect(game([a,b],'nhl')).ok,true);assert.equal(inspect(game([a,b],'nfl')).ok,false);});
test('retrospective score cannot exceed final total',()=>{assert.equal(inspect(game([candidate(1,10,'14:50',0),candidate(2,20,'14:40',8)])).reason,'EXCEEDS_FINAL_SCORE');});
