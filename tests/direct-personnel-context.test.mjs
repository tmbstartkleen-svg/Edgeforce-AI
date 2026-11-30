import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {directPersonnelBoundary as gate,isPersonnelField} from '../src/lib/intelligence-core/direct-personnel-context.mjs';
test('public team context drops unverified personnel effects and confirmation provenance',()=>{
 const row={features:{injury:.4,goalie:0,starter:0,lineup:0,form:.3,weather:-.2},provenance:[{field:'injury',status:'LIVE'},{field:'starter',status:'CONFIRMED'},{field:'form',status:'LIVE'}]};
 const safe=gate(row);assert.deepEqual(safe.features,{form:.3,weather:-.2});
 assert.deepEqual(safe.provenance,[row.provenance[2]]);assert.equal(safe.withheldFields,4);assert.equal(safe.withheldProvenance,2);assert.equal(safe.personnelSourceAuthenticated,false);
});
test('player rows never leak even generic stats or a projection through direct fusion',()=>{
 for(const row of [{player:{name:'A',availability:0},features:{form:1}},{personnelScoped:true,features:{pace:1}}]){
  const safe=gate(row);assert.deepEqual(safe.features,{});assert.equal(safe.withheldRow,true);
 }
 const safe=gate({features:{weather:1},provenance:[{field:'weather'}]},{kind:'injuries'});
 assert.deepEqual(safe.features,{});assert.deepEqual(safe.provenance,[]);
});
test('nonpersonnel context is retained without manufacturing zeros',()=>{
 const row={features:{weather:0,form:.2,pace:null,rest:NaN},provenance:[{field:'weather'}]};
 const safe=gate(row);assert.deepEqual(safe.features,{weather:0,form:.2});assert.equal(safe.withheldRow,false);
 for(const key of ['playerAvailability','lineupStarterProbability','rosterStatus','roleUsageLift','quarterback','injury_home','bullpen'])assert.equal(isPersonnelField(key),true);
});
test('both direct fusion branches invoke the boundary and cannot merge player context by selection substring',()=>{
 const s=readFileSync(new URL('../src/lib/providers/contextFusion.ts',import.meta.url),'utf8');
 assert.match(s,/directPersonnelBoundary\(row\)/);
 assert.match(s,/directPersonnelBoundary\(row,\{kind:source.kind\}\)/);
 assert.doesNotMatch(s,/selection.includes\(name\)|playerContext=\{\.\.\.playerContext/);
 assert.match(s,/directPersonnelEvidence:/);
 assert.match(s,/s.result.ok&&!s.result.degraded\?normalizeRows/);
});

test('configured safe non-personnel context can override public context without restoring personnel inputs',()=>{
 const publicRow={features:{weather:-.4,injury:1,form:.2},provenance:[{field:'weather'},{field:'injury'}]};
 const configuredRow={features:{weather:.3,starter:1,form:.4},provenance:[{field:'weather'},{field:'starter'}]};
 const merged={...gate(publicRow).features,...gate(configuredRow,{kind:'weather'}).features};
 assert.deepEqual(merged,{weather:.3,form:.4});
 const rejected=gate({features:{weather:1,injury:1}},{kind:'injuries'});
 assert.deepEqual({...merged,...rejected.features},merged);
});
test('release audit checks real gated merge order rather than an obsolete comment',()=>{
 const s=readFileSync(new URL('../scripts/release-audit.mjs',import.meta.url),'utf8');
 assert.match(s,/gatedMerge\(publicBranch,'directPersonnelBoundary\(row\)'\)/);
 assert.match(s,/gatedMerge\(configuredBranch,'directPersonnelBoundary\(row,\{kind:source.kind\}\)'\)/);
 assert.match(s,/configuredStart>publicStart/);
 assert.doesNotMatch(s,/includes\('Configured providers below are authoritative overrides'\)/);
});
