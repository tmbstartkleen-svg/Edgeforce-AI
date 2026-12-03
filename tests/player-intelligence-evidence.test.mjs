import test from 'node:test';import assert from 'node:assert/strict';
import {auditPlayerIntelligence,reviewExactPlayerContext} from '../src/lib/intelligence-core/player-intelligence-evidence.mjs';
test('player data gate rejects stale, missing identity, and duplicate evidence',()=>{
 const now=Date.parse('2026-10-19T21:00:00Z');
 const a={kind:'injury',providerId:'p',upstreamId:'u',eventId:'e',athleteId:'a',observedAt:'2026-10-19T20:59:00Z'};
 const out=auditPlayerIntelligence([a,a,{...a,kind:'lineup',observedAt:'2026-10-17T20:59:00Z'},
  {...a,kind:'prop',athleteId:''},{...a,kind:'player-stat',providerId:''}],{now});
 assert.equal(out.accepted,1);assert.equal(out.duplicates,1);assert.equal(out.stale,1);
 assert.equal(out.missingIdentity,1);assert.equal(out.missingSource,1);
 assert.equal(out.betRecommendationAuthorized,false);assert.equal(out.propOddsVerified,false);
});

const base={eventId:'e',athleteId:'a',teamId:'t',providerId:'p',upstreamId:'u',
 observedAt:'2026-10-19T20:59:00Z',sourceUpdatedAt:'2026-10-19T20:30:00Z'};
const review=records=>reviewExactPlayerContext({eventId:'e',athleteId:'a',teamId:'t',records,asOf:'2026-10-19T21:00:00Z'});
test('exact player context distinguishes current reports from independent verification',()=>{
 const r=review([{...base,kind:'injury',status:'AVAILABLE'},{...base,kind:'lineup',status:'STARTER'},
 {...base,kind:'restriction',status:'NONE_REPORTED'}]);
 assert.equal(r.status,'CONTEXT_OBSERVED_RESEARCH_ONLY');
 assert.equal(r.fields.injury.reportedStatus,'AVAILABLE');
 assert.equal(r.healthIndependentlyVerified,false);
 assert.equal(r.modelProbability,null);
 assert.equal(r.executableSelection,false);
});
test('stale source updates cannot be refreshed by local ingestion timestamps',()=>{
 const r=review([{...base,kind:'injury',status:'AVAILABLE',sourceUpdatedAt:'2026-10-19T12:00:00Z'},
 {...base,kind:'lineup',status:'STARTER',teamId:'wrong'},
 {...base,kind:'restriction',status:'RESTRICTED',minutesLimit:0}]);
 assert.deepEqual(r.rejected.map(x=>x.reason),['STALE_SOURCE','IDENTITY_MISMATCH','INVALID_MINUTES_LIMIT']);
 assert.equal(r.status,'CONTEXT_INCOMPLETE');
});
test('conflicting current reports and contradictory context cannot establish readiness',()=>{
 const r=review([{...base,kind:'injury',status:'AVAILABLE'},
 {...base,kind:'injury',status:'OUT',providerId:'p2'}]);
 assert.equal(r.fields.injury.status,'CONFLICTING_REPORTS');
 assert.equal(r.fields.injury.reportedStatus,null);
 const c=review([{...base,kind:'injury',status:'OUT'},{...base,kind:'lineup',status:'STARTER'},
 {...base,kind:'restriction',status:'RESTRICTED',minutesLimit:20}]);
 assert.equal(c.status,'CONFLICTING_CONTEXT');
 assert.equal(c.fields.restriction.minutesLimit,20);
});
test('newer source update supersedes older report from same source only',()=>{
 const r=review([{...base,kind:'injury',status:'OUT',sourceUpdatedAt:'2026-10-19T20:00:00Z'},
 {...base,kind:'injury',status:'AVAILABLE'}]);
 assert.equal(r.fields.injury.reportedStatus,'AVAILABLE');
 assert.equal(r.fields.injury.sourceCount,1);
});
