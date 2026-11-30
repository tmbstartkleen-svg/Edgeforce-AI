import test from 'node:test';import assert from 'node:assert/strict';
import {captureEspnRoster as capture,projectEspnRoster as project,readEspnRosterArchive as read,reviewRosterIdentityMapping as review} from '../src/lib/intelligence-core/roster-source-capture.mjs';
const now=Date.parse('2026-11-30T04:00:00Z'),observedAt=new Date(now).toISOString(),scope={sport:'nba',teamId:'4',observedAt};
const athlete={id:'123',displayName:'Example Player',status:{type:'active'}},body={team:{id:'4',displayName:'Example Team'},athletes:[athlete]};
const request=async payload=>capture({sport:'nba',teamId:'4',clock:()=>now,fetchImpl:async(url,opts)=>{assert.equal(url,'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/4/roster');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');return new Response(JSON.stringify(payload));}});
test('capture preserves raw body and hash, one public request only',async()=>{
 const r=await request(body);assert.equal(r.ok,true);assert.equal(r.externalRequestAttempts,1);assert.equal(r.records[0].athleteId,'123');assert.equal(r.currentRosterIndependentlyVerified,false);
 assert.equal(read(r.archive,{now}).payloadIntegrityVerified,true);
 assert.equal(read({...r.archive,rawJson:r.archive.rawJson+' '},{now}).ok,false);
 assert.equal(read(r.archive,{now:now+86400001}).ok,false);
});
test('flat/grouped roster and explicit team binding; no unknown status guessing',()=>{
 assert.equal(project({...body,athletes:[{position:'G',items:[athlete]}]},scope).records.length,1);
 assert.equal(project({athletes:[athlete]},scope).ok,false);
 assert.equal(project({...body,team:{id:'5',displayName:'Other'}},scope).ok,false);
 assert.equal(project({...body,athletes:[{...athlete,status:{type:'unknown'}}]},scope).ok,false);
 assert.equal(project({...body,athletes:[athlete,athlete]},scope).reason,'DUPLICATE_ATHLETE_ID');
 assert.equal(project({...body,athletes:[{...athlete,team:{id:'5'}}]},scope).reason,'ATHLETE_TEAM_CONFLICT');
});
test('missing team response is archived but never promoted to a roster reference',async()=>{
 const r=await request({athletes:[athlete]});assert.equal(r.ok,false);assert.equal(r.reason,'TEAM_IDENTITY_UNCONFIRMED');assert.equal(typeof r.archive.rawJson,'string');
});
test('oversized response and unsupported sport fail closed',async()=>{
 const r=await capture({sport:'nba',teamId:'4',clock:()=>now,fetchImpl:async()=>new Response('x'.repeat(2000001))});assert.equal(r.reason,'RESPONSE_TOO_LARGE');
 await assert.rejects(()=>capture({sport:'unknown',teamId:'4'}),/EXACT_APPROVED/);
});
test('explicit reviewed identity links require source namespaces, hashes, team and athlete bindings',async()=>{
 const {archive}=await request(body);
 const reference={providerId:'other-source',athleteId:'other123',teamId:'other4',name:'Example Player',team:'Example Team',sport:'nba',status:'ACTIVE',observedAt,evidenceSha256:'b'.repeat(64)};
 const mapping={reviewId:'r1',reviewedAt:observedAt,espnEvidenceSha256:archive.payloadSha256,referenceEvidenceSha256:reference.evidenceSha256,referenceProviderId:reference.providerId,referenceAthleteId:reference.athleteId,referenceTeamId:reference.teamId,espnAthleteId:'123',espnTeamId:'4'};
 const r=review({espnArchive:archive,reference,review:mapping,now});assert.equal(r.ok,true);assert.equal(r.crossProviderIdentityCertified,false);
 for(const change of [{referenceAthleteId:'wrong'},{espnTeamId:'5'},{referenceEvidenceSha256:'c'.repeat(64)}])assert.equal(review({espnArchive:archive,reference,review:{...mapping,...change},now}).ok,false);
 assert.equal(review({espnArchive:archive,reference:{...reference,team:'Other'},review:mapping,now}).ok,false);
});
