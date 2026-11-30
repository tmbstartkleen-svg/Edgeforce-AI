import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {readFileSync} from 'node:fs';
import {projectScoreboardFixture,buildFixtureIdentityEvidence,readArchivedFixtureEvidence as read} from '../src/lib/intelligence-core/archived-fixture-evidence.mjs';
const now=Date.parse('2026-11-29T20:00:00Z'),observed_at='2026-11-29T19:58:00Z';
const event={id:'123',date:'2026-11-29T22:00:00Z',competitions:[{neutralSite:false,competitors:[{homeAway:'away',team:{id:'away'}},{homeAway:'home',team:{id:'home'}}]}]};
const source_id='espn-scoreboard-nfl',upstream_id='site.api.espn.com',registrations=[{source_id,upstream_id,enabled:1}];
const pack=(p)=>{const payload=JSON.stringify(p);return {source_id,upstream_id,event_id:'123',observed_at,observation_kind:'score',payload,payload_hash:createHash('sha256').update(payload).digest('hex')}};
const row=()=>pack({fixtureIdentityEvidence:buildFixtureIdentityEvidence(event,'nfl')});
test('uses explicit team orientation, not array order; retains neutral status',()=>{
 const f=projectScoreboardFixture(event,'nfl');assert.equal(f.homeId,'home');assert.equal(f.awayId,'away');assert.equal(f.neutral,false);assert.equal(f.leagueId,'nfl');
 assert.equal(projectScoreboardFixture({...event,competitions:[{...event.competitions[0],neutralSite:true}]},'nfl').neutral,true);
});
test('no inferred IDs, timezones, neutral status, or unsupported competitions',()=>{
 for(const x of [{...event,date:'2026-11-29T22:00:00'},{...event,competitions:[{...event.competitions[0],neutralSite:undefined}]},{...event,competitions:[{...event.competitions[0],competitors:[{homeAway:'home',team:{id:'1'}},{homeAway:'home',team:{id:'2'}}]}]}])assert.equal(projectScoreboardFixture(x,'nfl'),null);
 assert.equal(projectScoreboardFixture(event,'unknown'),null);
});
test('approved matching archive record verifies integrity but not authenticity',()=>{
 const r=read(row(),registrations,{now});assert.equal(r.ok,true);assert.equal(r.payloadIntegrityVerified,true);assert.equal(r.fixture.homeId,'home');assert.equal(r.sourceAuthenticityCertified,false);assert.equal(r.settlementEquivalenceCertified,false);
});
test('tampering, stale archive, source mismatch and missing legacy projection fail closed',()=>{
 const a=row();assert.equal(read({...a,payload:a.payload+' '},registrations,{now}).reason,'PAYLOAD_HASH_MISMATCH');
 assert.equal(read(a,[],{now}).reason,'UNAPPROVED_SOURCE');
 assert.equal(read(a,registrations,{now:now+86400000}).reason,'STALE_OR_FUTURE_OBSERVATION');
 assert.equal(read({...a,event_id:'different'},registrations,{now}).reason,'FIXTURE_IDENTITY_MISMATCH');
 assert.equal(read(pack({fixtureIdentityEvidence:buildFixtureIdentityEvidence(event,'nba')}),registrations,{now}).reason,'SOURCE_SPORT_MISMATCH');
 assert.equal(read(pack({teams:[]}),registrations,{now}).reason,'FIXTURE_PROJECTION_MISSING');
});
test('both existing collectors attach the projection without a new polling path',()=>{
 for(const p of ['worker/d1-multi-sport-collector.ts','worker/d1-nfl-score-collector.ts']){
  const s=readFileSync(new URL('../'+p,import.meta.url),'utf8');assert.match(s,/fixtureIdentityEvidence:buildFixtureIdentityEvidence\(/);assert.match(s,/appendD1Observations/);
 }
});
