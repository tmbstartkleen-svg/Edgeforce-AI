import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {reviewPlayerPropSettlement as review} from '../src/lib/intelligence-core/player-prop-settlement-evidence.mjs';
const now=Date.parse('2026-11-30T04:00:00Z'),hash='a'.repeat(64);
const f={providerId:'p',eventId:'e',athleteId:'a',sport:'NBA',teamId:'t',marketId:'m',venue:'book',period:'FULL_GAME',rulesFingerprint:hash,rulesScope:'FULL_GAME_INCLUDING_OVERTIME',statKey:'pra',direction:'OVER',line:30,issuedAt:'2026-11-29T20:00:00Z',startAt:'2026-11-29T21:00:00Z',probability:.6,americanOdds:-120};
const s={...f,completed:true,participation:'PLAYED',venueFinal:true,completedAt:'2026-11-29T23:30:00Z',observedAt:'2026-11-30T00:00:00Z',boxScoreEvidenceSha256:hash,venueEvidenceSha256:hash,reviewId:'review',stats:{points:20,rebounds:8,assists:7},result:'win'};
test('same-game PRA win and unit return are descriptive only',()=>{
 const r=review(f,s,{now});assert.equal(r.ok,true);assert.equal(r.actualValue,35);assert.ok(Math.abs(r.illustrativeUnitPnl-100/120)<1e-10);assert.ok(Math.abs(r.brier-.16)<1e-10);assert.equal(r.calibrationEligible,false);
});
test('exact athlete, provider, event, venue, market, line, side and rules required',()=>{
 for(const patch of [{athleteId:'other'},{providerId:'other'},{eventId:'other'},{venue:'other'},{marketId:'other'},{line:30.5},{direction:'UNDER'},{rulesFingerprint:'b'.repeat(64)},{statKey:'points'}])assert.equal(review(f,{...s,...patch},{now}).ok,false);
});
test('pushes excluded from Brier; losses use frozen odds and probability',()=>{
 const a=review({...f,line:35},{...s,line:35,result:'push'},{now});assert.equal(a.brier,null);assert.equal(a.illustrativeUnitPnl,0);
 const b=review({...f,direction:'UNDER'},{...s,direction:'UNDER',result:'loss'},{now});assert.equal(b.illustrativeUnitPnl,-1);assert.equal(b.brier,.36);
});
test('void/DNP, missing stat components, conflict, bad time and unverified final are withheld',()=>{
 for(const patch of [{participation:'DNP'},{stats:{points:20,rebounds:8}},{result:'loss'},{venueFinal:false},{observedAt:'2026-12-01T00:00:00Z'},{boxScoreEvidenceSha256:''}])assert.equal(review(f,{...s,...patch},{now}).ok,false);
 assert.equal(review({...f,issuedAt:f.startAt},s,{now}).ok,false);
});
test('generic provider settlement is quarantined and legacy profiles excluded',()=>{
 const read=p=>readFileSync(new URL('../src/lib/'+p,import.meta.url),'utf8');
 const w=read('playerWarehouse.ts'),c=read('playerCalibration.ts');
 assert.match(w,/EXACT_PLAYER_PROP_EVIDENCE_REQUIRED/);assert.doesNotMatch(w,/update player_prop_predictions/);
 assert.match(w,/on conflict \(market_id,venue,observed_hour\) do nothing/);
 assert.match(c,/raw->>'settlementEvidenceVersion'='AUTHENTICATED_PROP_V1'/);assert.match(c,/metadata->>'settlementEvidenceVersion'='AUTHENTICATED_PROP_V1'/);
 assert.doesNotMatch(c,/row.modelProbability\|\|.5/);
});
