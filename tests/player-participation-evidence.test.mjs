import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {participationEvidence,indexParticipation} from '../src/lib/intelligence-core/player-participation-evidence.mjs';
test('absence requires explicit source status, never missing data or zero minutes',()=>{
 assert.equal(participationEvidence({},undefined),'UNKNOWN');assert.equal(participationEvidence({},0),'UNKNOWN');
 assert.equal(participationEvidence({didNotPlay:true},0),'DNP');assert.equal(participationEvidence({},32),'PLAYED');
 assert.equal(participationEvidence({didNotPlay:true},32),'UNKNOWN');assert.equal(participationEvidence({didNotPlay:'true'},0),'UNKNOWN');
});
test('participation is sport, team, event and athlete scoped, missing and conflicting records are unknown',()=>{
 const row={sport:'NBA',team:'A',eventId:'1',athleteId:'star',participation:'DNP'};
 const lookup=indexParticipation([row,{...row,eventId:'2',participation:'PLAYED'},{...row,eventId:'2',participation:'DNP'}]);
 assert.equal(lookup('NBA','A','1','star'),'DNP');assert.equal(lookup('NBA','A','2','star'),'UNKNOWN');
 assert.equal(lookup('NBA','B','1','star'),'UNKNOWN');assert.equal(lookup('NBA','A','3','star'),'UNKNOWN');
});
test('role model rejects legacy profiles and does not infer absence from missing rows',()=>{
 const s=readFileSync(new URL('../src/lib/lineupRoleRedistribution.ts',import.meta.url),'utf8');
 assert.match(s,/participation\(g.sport,teamKey\(g.team\),g.eventId,absentAthleteId\)==='DNP'/);
 assert.match(s,/metadata->>'participationEvidenceVersion'='EXPLICIT_V1'/);
 assert.match(s,/participationEvidence\(r.raw,num\(r.minutes\)\)/);
 assert.doesNotMatch(s,/!eventPresence/);
});
