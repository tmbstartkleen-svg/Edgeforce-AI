import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {resolveRosterReference as resolve,profileMatchesTeam} from '../src/lib/intelligence-core/roster-evidence.mjs';
const now=Date.parse('2026-11-30T04:00:00Z'),scope={providerId:'p',athleteId:'a',sport:'NBA',now};
const row={providerId:'p',athleteId:'a',sport:'NBA',teamId:'1',team:'Team A',status:'ACTIVE',observedAt:'2026-11-30T03:00:00Z',evidenceKind:'EXPLICIT_ROSTER_REPORT'};
test('historical appearances cannot establish current roster',()=>{
 assert.equal(resolve([{...row,evidenceKind:'HISTORICAL_APPEARANCE'}],scope).ok,false);
 const r=resolve([row],scope);assert.equal(r.ok,true);assert.equal(r.currentRosterIndependentlyVerified,false);
});
test('newer explicit roster replaces prior team; equal-time conflicts fail closed',()=>{
 const transfer={...row,team:'Team B',teamId:'2',observedAt:'2026-11-30T03:30:00Z'};
 assert.equal(resolve([transfer,row],scope).roster.teamId,'2');
 assert.equal(resolve([row,{...transfer,observedAt:row.observedAt}],scope).reason,'CONFLICTING_LATEST_ROSTER');
});
test('missing, cross-provider and future records are not roster evidence',()=>{
 for(const x of [{providerId:'other'},{athleteId:'other'},{teamId:''},{observedAt:'2026-12-01T03:00:00Z'},{observedAt:'2026-11-28T03:00:00Z'}])assert.equal(resolve([{...row,...x}],scope).ok,false);
});
test('prior-team and other-sport profiles cannot carry over',()=>{
 const p={sport:'NBA',teamKey:'team a'};assert.equal(profileMatchesTeam(p,'NBA','Team A'),true);
 assert.equal(profileMatchesTeam(p,'NBA','Team B'),false);assert.equal(profileMatchesTeam(p,'NFL','Team A'),false);
});
test('warehouse and depth chart distinguish historical and current records',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const warehouse=read('src/lib/playerWarehouse.ts'),depth=read('src/lib/startingLineupIntelligence.ts'),frame=read('src/lib/playerFeatureFrames.ts');
 assert.match(warehouse,/'HISTORICAL_APPEARANCE'/);assert.match(warehouse,/currentRosterVerified:false/);
 assert.match(depth,/rosterEvidenceVersion'='TEAM_SCOPED_V1'/);assert.match(depth,/profileMatchesTeam\(storedProfile/);
 assert.match(frame,/resolveUniquePlayer\(targetAthletes/);
});
