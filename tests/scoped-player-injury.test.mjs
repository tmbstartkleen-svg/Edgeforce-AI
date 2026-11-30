import test from 'node:test';import assert from 'node:assert/strict';
import {normalizeScopedInjuryReports as normalize,resolveUniquePlayer,injuryForMarket} from '../src/lib/intelligence-core/scoped-player-injury.mjs';
const now=Date.parse('2026-11-30T04:00:00Z'),reportedAt='2026-11-30T03:00:00Z';
const raw={playerId:'p1',eventId:'e1',teamId:'t1',sport:'NBA',playerName:'Alex Doe',team:'Team A',status:'Out',reportedAt};
const athlete={id:'internal1',sourceId:'p1',sourceProviderId:'src',sourceTeamId:'t1',sport:'NBA',normalizedName:'alex doe',team:'Team A'};
const market={sourceProviderId:'src',sourceEventId:'e1',sport:'NBA',playerContext:{team:'Team A'}};
test('requires real source timestamp, status and identity; no synthetic event or unknown status',()=>{
 assert.equal(normalize([raw],'src',now).length,1);
 for(const x of [{eventId:undefined},{teamId:undefined},{reportedAt:'2026-11-30T03:00:00'},{reportedAt:'2026-12-01T03:00:00Z'},{status:'not listed'},{playerId:undefined}])assert.equal(normalize([{...raw,...x}],'src',now).length,0);
});
test('same name across teams or sports never selects the wrong athlete',()=>{
 assert.equal(resolveUniquePlayer([athlete,{...athlete,id:'2',team:'Team B'}],{name:'Alex Doe',sport:'NBA',team:'Team A'}).id,'internal1');
 assert.equal(resolveUniquePlayer([athlete,{...athlete,id:'2'}],{name:'Alex Doe',sport:'NBA',team:'Team A'}),undefined);
 assert.equal(resolveUniquePlayer([athlete],{name:'Alex Doe',sport:'NBA'}),undefined);
});
test('requires exact provider, event, athlete and team identity',()=>{
 const reports=normalize([raw],'src',now);
 assert.equal(injuryForMarket(reports,athlete,market,now).availability,0);
 for(const x of [{sourceEventId:'e2'},{sourceProviderId:'other'},{playerContext:{team:'Team B'}}])assert.equal(injuryForMarket(reports,athlete,{...market,...x},now),undefined);
 for(const x of [{sourceId:'p2'},{sourceTeamId:'t2'},{sourceProviderId:undefined}])assert.equal(injuryForMarket(reports,{...athlete,...x},market,now),undefined);
});
test('return to play supersedes older absence and simultaneous conflicts are withheld',()=>{
 const active={...raw,status:'Available',reportedAt:'2026-11-30T03:30:00Z'};
 assert.equal(injuryForMarket(normalize([raw,active],'src',now),athlete,market,now).availability,1);
 assert.equal(injuryForMarket(normalize([raw,{...raw,status:'Active'}],'src',now),athlete,market,now),undefined);
});
