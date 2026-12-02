import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {reviewPlayerTimeline} from '../src/lib/intelligence-core/player-timeline-evidence.mjs';

const now=Date.parse('2026-12-01T21:00:00Z');
const at=n=>new Date(now+n).toISOString();
const key={sourceId:'licensed-pbp',upstreamId:'upstream-a',sport:'basketball',identityNamespace:'nba',vendorPlayerId:'player-17'};
const scope={...key,profileId:'canonical-17',league:'NBA',sourceEventId:'game-201'};
const approvedSources=[{sourceId:key.sourceId,upstreamId:key.upstreamId,sourceType:'PLAY_BY_PLAY',enabled:true}];
const mapping={...key,profileId:scope.profileId,revision:0,status:'REVIEWED',reviewerRef:'reviewer-1',evidenceRef:'identity-record-17',reviewedAt:at(-10000),recordedAt:at(-9000)};
const {profileId,...fixture}=scope;
const phase={type:'QUARTER',ordinal:1,clockBasis:'PERIOD_ELAPSED_MS',elapsedMs:180000,durationMs:720000};
const metric=(key,value,semantics='DELTA',unit='count')=>({key,value,semantics,unit});
function receipt(observation='play-1',revision=0,patch={},rowPatch={}){
 const payload={version:1,...fixture,sourceObservationId:observation,sourceRevision:revision,sourcePublishedAt:at(-3000),sourceEvidenceRef:'raw-reference-1',kind:'ACTION',sequence:1,phase,stats:[metric('points',2),metric('shot_attempts',1),metric('new_provider_metric',null,'UNCLASSIFIED','provider-unit')],...patch};
 const payloadJson=JSON.stringify(payload);
 return {...fixture,sourceObservationId:observation,sourceRevision:revision,sourcePublishedAt:payload.sourcePublishedAt,receivedAt:at(-2000),payloadJson,payloadSha256:createHash('sha256').update(payloadJson).digest('hex'),...rowPatch};
}
const review=(rows,options={})=>reviewPlayerTimeline({scope,approvedSources,identityReviews:[mapping],rows,asOfMs:now,...options});
test('all-stat timeline preserves unknown metric keys, nulls, exact units and source clock',()=>{
 const r=review([receipt()]);
 assert.equal(r.status,'REFERENCE_OBSERVATIONS_ONLY');
 assert.equal(r.scope.profileId,profileId);
 assert.equal(r.observations.length,1);
 assert.deepEqual(r.observations[0].stats,[metric('points',2),metric('shot_attempts',1),metric('new_provider_metric',null,'UNCLASSIFIED','provider-unit')]);
 assert.deepEqual(r.observations[0].phase,phase);
 assert.equal(r.completeGameCertified,false);
 assert.equal(r.sourceAuthenticityCertified,false);
 assert.equal(r.executable,false);
});
test('same-name players, other leagues, events and providers cannot enter a scoped history',()=>{
 const rows=[receipt(),receipt('other',0,{}, {vendorPlayerId:'player-18'}),receipt('other',0,{}, {sourceEventId:'game-202'}),receipt('other',0,{}, {league:'WNBA'}),receipt('other',0,{}, {upstreamId:'different'})];
 const r=review(rows);
 assert.equal(r.observations.length,1);
 assert.equal(r.rejections.OUTSIDE_EXACT_SOURCE_FIXTURE,4);
 assert.equal(review(rows,{identityReviews:[]}).status,'IDENTITY_NOT_REVIEWED');
 assert.equal(review(rows,{approvedSources:[{...approvedSources[0],enabled:false}]}).status,'SOURCE_NOT_APPROVED');
});
test('identity decisions are resolved as of cutoff; later revocation or reassignment never rewrites earlier review',()=>{
 const revoke={...mapping,revision:1,status:'REVOKED',reviewedAt:at(1000),recordedAt:at(2000)};
 assert.equal(review([receipt()],{identityReviews:[revoke,mapping]}).observations.length,1);
 assert.equal(review([receipt()],{identityReviews:[revoke,mapping],asOfMs:now+3000}).status,'IDENTITY_NOT_REVIEWED');
 assert.equal(review([receipt()],{identityReviews:[mapping,{...mapping,profileId:'wrong'}]}).status,'CONFLICTING_IDENTITY_REVIEW');
 assert.equal(review([receipt()],{identityReviews:[{...mapping,recordedAt:at(1000)}]}).status,'IDENTITY_NOT_REVIEWED');
});
test('late corrections and retractions are applied only when actually received',()=>{
 const a=receipt();
 const b=receipt('play-1',1,{sourcePublishedAt:at(-1000),stats:[metric('points',3)]},{receivedAt:at(2000)});
 const c=receipt('play-1',2,{sourcePublishedAt:at(2500),kind:'RETRACTION',phase:null,stats:[]},{receivedAt:at(3000)});
 assert.equal(review([a,b,c]).observations[0].stats[0].value,2);
 assert.equal(review([c,b,a],{asOfMs:now+2000}).observations[0].stats[0].value,3);
 const retracted=review([c,b,a],{asOfMs:now+4000});
 assert.equal(retracted.retractedChains,1);assert.equal(retracted.observations.length,0);
});
test('duplicate receipts are idempotent and corruption or conflicting revisions cannot revive older evidence',()=>{
 const a=receipt(),duplicate={...a,receivedAt:at(-1000)};
 assert.equal(review([duplicate,a]).observations.length,1);
 assert.equal(review([duplicate,a]).observations[0].receivedAt,a.receivedAt);
 const conflict=receipt('play-1',0,{stats:[metric('points',3)]});
 assert.equal(review([a,conflict]).withheldChains,1);
 const corrupt=receipt('play-1',1,{}, {payloadSha256:'0'.repeat(64)});
 const r=review([a,corrupt]);
 assert.equal(r.observations.length,0);assert.equal(r.withheldChains,1);
 assert.equal(r.rejections.INVALID_TIMELINE_RECEIPT,1);
});
test('clock errors, null-coercion, duplicate metrics, receipt-order errors and invalid calendar timestamps are rejected',()=>{
 for(const row of [
  receipt('a',0,{phase:{...phase,elapsedMs:720001}}),
  receipt('a',0,{stats:[metric('points','2')]}),
  receipt('a',0,{stats:[metric('points',1),metric('points',2)]}),
  receipt('a',0,{sourcePublishedAt:at(-1000)}),
  receipt('a',0,{}, {receivedAt:'2026-11-31T21:00:00Z'}),
  receipt('a',0,{vendorPlayerId:'wrong'}),
  receipt('a',0,{phase:{type:'INNING',ordinal:1,clockBasis:'SEQUENCE_ONLY',elapsedMs:0,durationMs:null}})
 ]){
  const r=review([row]);assert.equal(r.observations.length,0);assert.equal(r.withheldChains,1);
 }
 assert.equal(review([receipt(),receipt('play-2')],{maxRows:1}).status,'TRUNCATED_INPUT');
});
test('sequence-only sports and non-additive statistics retain their own representations',()=>{
 const row=receipt('a',0,{kind:'STAT_SNAPSHOT',phase:{type:'INNING',ordinal:7,clockBasis:'SEQUENCE_ONLY',elapsedMs:null,durationMs:null},stats:[metric('pitching_outs',16,'CUMULATIVE','outs'),metric('batting_average',.312,'RATE','ratio'),metric('rushing_yards',-3,'DELTA','yards')]});
 const r=review([row]);
 assert.equal(r.observations.length,1);assert.equal(r.observations[0].phase.elapsedMs,null);
 assert.equal(r.observations[0].stats[1].semantics,'RATE');
 assert.equal(r.observations[0].stats[2].value,-3);
});
test('staged identity schema is additive and outside automatic production migration sequence',()=>{
 const sql=readFileSync(new URL('../db/player-timeline/v1.sql',import.meta.url),'utf8');
 assert.match(sql,/legacy_athlete_id text unique references athletes\(id\)/);
 assert.match(sql,/primary key\(source_id,upstream_id,sport,identity_namespace,vendor_player_id,revision\)/);
 assert.match(sql,/check\(source_published_at <= received_at\)/);
 const code=sql.split('\n').filter(x=>!x.trim().startsWith('--')).join('\n');
 assert.doesNotMatch(code,/\b(?:DROP|UPDATE|DELETE|ALTER)\b/i);
});
