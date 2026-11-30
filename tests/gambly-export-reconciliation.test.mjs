import test from 'node:test';import assert from 'node:assert/strict';
import {reconcileGamblyExports as reconcile,reviewGamblyMappingProposals as review} from '../src/lib/intelligence-core/gambly-export-reconciliation.mjs';
const h='a'.repeat(64),zero='0'.repeat(64),base=Date.parse('2026-11-30T20:00:00Z'),iso=s=>new Date(base+s*1000).toISOString();
const ex=records=>({schema:'monte-market-ledger/1',records});
const run=(a,b,patch={})=>reconcile({previousExport:ex(a),currentExport:ex(b),previousCapturedAt:iso(-60),currentCapturedAt:iso(0),asOf:iso(10),...patch});
const candidate={kind:'FORECAST',contract:{providerId:'p',sport:'nba',leagueId:'nba',eventId:'e',marketId:'m',scope:'FULL',rulesFingerprint:h,outcomes:['HOME','AWAY']},modelId:'model',modelVersion:'1',modelArtifactSha256:h,trainingCutoff:iso(-60),issuedAt:iso(-5),startAt:iso(600),probabilities:[.6,.4],trainingEvidence:[{providerId:'p',sport:'nba',leagueId:'nba',eventId:'older',completedAt:iso(-1000),observedAt:iso(-900),evidenceSha256:h}]};
test('empty exports reconcile without claiming record identity or synchronization',()=>{
 const r=run([],[]);assert.equal(r.status,'EXPORT_CONTENT_RECONCILED_REVIEW_ONLY');assert.equal(r.currentRecordCount,0);assert.equal(r.admittedRecords,0);assert.equal(r.recordIdentityReconciled,false);
});
test('content digest ignores object key order and export row order; duplicate occurrences preserved',()=>{
 const a={id:'private',n:1},b={id:'second',n:2},r=run([a,b],[{n:2,id:'second'},{n:1,id:'private'},a]);
 assert.equal(r.added.length,1);assert.equal(r.added[0].occurrences,1);assert.equal(r.duplicateContentGroups,1);assert.equal(r.unchanged.length,2);assert.ok(!JSON.stringify(r).includes('private'));
 assert.equal(run([a,b],[b,a]).previousContentDigest,run([a,b],[b,a]).currentContentDigest);
});
test('changed contents report removal and addition, not inferred mutation',()=>{
 const r=run([{id:'x',n:1}],[{id:'x',n:2}]);assert.equal(r.added.length,1);assert.equal(r.removed.length,1);assert.equal(r.mutationsInferred,false);
});
function proposalReview(records,make,patch={}){
 const e=run([],records),d=e.added[0]?.recordDigest;
 const p={recordDigest:d,mappingEvidenceSha256:h,reviewId:'r',reviewedAt:iso(5),candidate};
 return review({exportLedger:ex(records),capturedAt:iso(0),asOf:iso(10),expectedExportDigest:e.currentContentDigest,proposals:make(p),ledgerEntries:[],expectedLedgerHead:zero,...patch});
}
test('valid explicit candidate gets structural review only, no ledger entry',()=>{
 const r=proposalReview([{arbitrary:'unverified'}],p=>[p]);assert.equal(r.proposals.length,1);assert.equal(r.proposals[0].status,'REVIEW_REQUIRED_NOT_ADMITTED');assert.equal(r.admittedRecords,0);assert.equal(r.sourceToCandidateMappingVerified,false);
});
test('duplicate content or proposals, retroactive forecasts and wrong digest withheld',()=>{
 assert.equal(proposalReview([{x:1},{x:1}],p=>[p]).withheld[0].reason,'MISSING_OR_AMBIGUOUS_EXPORT_CONTENT');
 assert.equal(proposalReview([{x:1}],p=>[p,p]).withheld.length,2);
 assert.equal(proposalReview([{x:1}],p=>[{...p,candidate:{...candidate,issuedAt:iso(-500),trainingCutoff:iso(-600)}}]).withheld[0].reason,'FORECAST_NOT_ELIGIBLE_FOR_CURRENT_LOCAL_RECEIPT');
 assert.equal(proposalReview([{x:1}],p=>[p],{expectedExportDigest:h}).status,'BLOCKED');
});
test('invalid export and future/stale capture blocked',()=>{
 assert.equal(run([],[],{currentExport:{schema:'wrong',records:[]}}).status,'BLOCKED');
 assert.equal(run([],[],{asOf:iso(-1)}).status,'BLOCKED');
 assert.equal(run([],[],{asOf:iso(4000)}).status,'BLOCKED');
});
