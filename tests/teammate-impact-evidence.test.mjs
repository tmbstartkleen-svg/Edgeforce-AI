import test from 'node:test';
import assert from 'node:assert/strict';
import {compareTeammateHistory} from '../src/lib/intelligence-core/teammate-impact-evidence.mjs';
const base={athleteId:'a',teammateId:'b',teamId:'t',stat:'rebounds',asOf:'2026-12-02T00:00:00Z'};
const row=(i,participation,value)=>({athleteId:'a',teammateId:'b',teamId:'t',eventId:'e'+i,
 gameDate:'2026-11-01T00:00:00Z',observedAt:'2026-11-02T00:00:00Z',completed:true,
 athleteParticipation:'PLAYED',teammateRosterConfirmed:true,teammateParticipation:participation,
 providerId:'p',upstreamId:'u',participationEvidenceId:'proof'+i,stats:{rebounds:value},minutes:30});
const sample=()=>Array.from({length:20},(_,i)=>row(i,i<10?'PLAYED':'DID_NOT_PLAY',i<10?5:8));
test('explicit participation groups report descriptive differences only',()=>{
 const r=compareTeammateHistory({...base,rows:sample()});
 assert.equal(r.withTeammate.games,10);
 assert.equal(r.withoutTeammate.games,10);
 assert.equal(r.observedMeanDifference,3);
 assert.equal(r.status,'DESCRIPTIVE_COMPARISON_ONLY');
 assert.equal(r.causalEffectEstablished,false);
 assert.equal(r.modelProbability,null);
});
test('unconfirmed absences and conflicting observations cannot inflate sample',()=>{
 const rows=sample();
 rows[10].teammateRosterConfirmed=false;
 rows.push({...rows[11],teammateParticipation:'PLAYED'});
 rows.push({...rows[12]});
 const r=compareTeammateHistory({...base,rows});
 assert.equal(r.withoutTeammate.games,8);
 assert.equal(r.conflictingOrIncompleteEvents,2);
 assert.equal(r.observedMeanDifference,null);
 assert.equal(r.status,'INSUFFICIENT_COMPARABLE_HISTORY');
});
test('future observations, different teams and missing metrics are excluded',()=>{
 const rows=sample();
 rows[0].observedAt='2026-12-03T00:00:00Z';
 rows[1].teamId='other';
 rows[2].stats={};
 const r=compareTeammateHistory({...base,rows});
 assert.equal(r.withTeammate.games,7);
 assert.equal(r.rejected.INVALID_TEMPORAL_EVIDENCE,1);
 assert.equal(r.rejected.IDENTITY_MISMATCH,1);
 assert.equal(r.rejected.MISSING_STAT,1);
});
