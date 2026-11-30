import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {selectEspnAthleteCandidate as select,projectEspnPlayerHistory as project} from '../src/lib/intelligence-core/public-player-source-evidence.mjs';
const athlete={id:'123',name:'Alex Doe',league:'nba',team:'Team A'},observedAt='2026-11-30T04:00:00Z';
const scope={name:'Alex Doe',league:'nba',team:'Team A'};
test('exact league and team are required even with one name match',()=>{
 assert.equal(select([athlete],scope).id,'123');
 for(const change of [{team:'Team B'},{league:'wnba'},{name:'Alex Doe Jr'},{team:''}])assert.equal(select([{...athlete,...change}],scope),null);
 assert.equal(select([athlete,{...athlete,id:'456'}],scope),null);
});
const payload={names:['points','rebounds','assists','minutes'],events:{'1':{gameDate:'2026-11-29T20:00:00Z',team:{displayName:'Team A'},status:{type:{completed:true}},links:[{href:'https://www.espn.com/nba/game/_/gameId/1'}]},'2':{gameDate:'2026-11-28T20:00:00Z',team:{displayName:'Team B'},status:{type:{completed:true}},links:[{href:'https://www.espn.com/nba/game/_/gameId/2'}]}},seasonTypes:[{categories:[{events:[{eventId:'1',stats:[20,null,0,31]},{eventId:'2',stats:[30,8,7,32]}]}]}]};
test('project validated stats once, preserve actual zero and receipt time, exclude prior team',()=>{
 const rows=project({payload,athlete,sport:'NBA',team:'Team A',observedAt});
 assert.equal(rows.length,1);assert.deepEqual(rows[0].stats,{points:20,assists:0,minutes:31});
 assert.equal(rows[0].minutes,31);assert.equal(rows[0].observedAt,observedAt);assert.equal(rows[0].currentRosterVerified,false);
});
test('no ingestion when completed evidence, team or source date is unavailable',()=>{
 const f=structuredClone(payload);f.events['1'].status.type.completed=false;
 assert.deepEqual(project({payload:f,athlete,sport:'NBA',team:'Team A',observedAt}),[]);
});
test('bootstrap uses validated projection and source receipt, not reconstructed stats or MLB as ESPN',()=>{
 const s=readFileSync(new URL('../src/lib/publicPlayerBootstrap.ts',import.meta.url),'utf8');
 assert.match(s,/projectEspnPlayerHistory\(/);assert.match(s,/cache.get\(url\)\?\.at/);
 assert.doesNotMatch(s,/function numericStats|fetchMlbPlayer|normalizeSearchName/);
});
