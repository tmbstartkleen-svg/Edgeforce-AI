import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareHistoricalPlayerImport,reconcileHistoricalPlayerGame} from '../src/lib/intelligence-core/player-history-reconciliation.mjs';

const now=Date.parse('2026-12-01T21:00:00Z'),at=n=>new Date(now+n).toISOString();
const scope={sourceId:'reviewed-feed',upstreamId:'upstream',sport:'basketball',identityNamespace:'nba',vendorPlayerId:'p-1',profileId:'canonical-1',league:'NBA',sourceEventId:'game-1'};
const {profileId,...fixture}=scope;
const approvedSources=[{sourceId:scope.sourceId,upstreamId:scope.upstreamId,enabled:true,sourceType:'PLAY_BY_PLAY'}];
const identityReviews=[{...scope,revision:0,status:'REVIEWED',reviewerRef:'reviewer',evidenceRef:'identity',reviewedAt:at(-100000),recordedAt:at(-90000)}];
const common={scope,approvedSources,identityReviews};
const quarter=(ordinal,elapsedMs=1000)=>({type:'QUARTER',ordinal,clockBasis:'PERIOD_ELAPSED_MS',elapsedMs,durationMs:720000});
const game={type:'GAME',ordinal:1,clockBasis:'SEQUENCE_ONLY',elapsedMs:null,durationMs:null};
const metric=(key,value,semantics='DELTA',unit='count')=>({key,value,semantics,unit});
const envelope=(observation,kind,phase,stats,patch={})=>JSON.stringify({version:1,...fixture,sourceObservationId:observation,sourceRevision:0,sourcePublishedAt:kind==='ACTION'?at(-20000):at(-8000),sourceEvidenceRef:'source-'+observation,kind,sequence:1,phase,stats,...patch});
const payloads=[
 envelope('a','ACTION',quarter(1),[metric('points',2),metric('assists',1),metric('new_metric',.5,'RATE','ratio')]),
 envelope('b','ACTION',quarter(1,120000),[metric('points',3)],{sequence:2}),
 envelope('c','ACTION',quarter(2),[metric('points',2),metric('assists',0)]),
 envelope('q1','PERIOD_TOTAL',quarter(1,720000),[metric('points',5,'PERIOD_TOTAL'),metric('assists',1,'PERIOD_TOTAL')]),
 envelope('q2','PERIOD_TOTAL',quarter(2,720000),[metric('points',2,'PERIOD_TOTAL'),metric('assists',0,'PERIOD_TOTAL')]),
 envelope('total','GAME_TOTAL',game,[metric('points',7,'GAME_TOTAL'),metric('assists',1,'GAME_TOTAL'),metric('field_goal_pct',.5,'RATE','ratio')])
];
const prepare=(p=payloads,extra={})=>prepareHistoricalPlayerImport({...common,payloads:p,importedAtMs:now-5000,...extra});
const coverage={...scope,version:1,reviewed:true,evidenceRef:'game-coverage-review',reviewerRef:'reviewer',
 completedAt:at(-10000),reviewedAt:at(-2000),recordedAt:at(-1000),
 phases:[{type:'QUARTER',ordinal:1,clockBasis:'PERIOD_ELAPSED_MS',durationMs:720000,actionIds:['a','b']},{type:'QUARTER',ordinal:2,clockBasis:'PERIOD_ELAPSED_MS',durationMs:720000,actionIds:['c']}],
 metrics:[{key:'points',unit:'count',precision:0,absenceMeansZero:false,definitionEvidenceRef:'points-v1'},
 {key:'assists',unit:'count',precision:0,absenceMeansZero:true,definitionEvidenceRef:'assists-v1'}]};
const reconcile=(p=payloads,c=coverage,extra={})=>reconcileHistoricalPlayerGame({...common,rows:prepare(p).rows,asOfMs:now,coverage:c,...extra});
const edit=(p,patch)=>JSON.stringify({...JSON.parse(p),...patch});

test('retrospective import retains exact payload and trusted present receipt rather than historic availability',()=>{
 const r=prepare([...payloads,payloads[0]]);
 assert.equal(r.status,'PREPARED_OFFLINE_BATCH');
 assert.equal(r.inputCount,7);assert.equal(r.rows.length,6);
 assert.equal(r.rows[0].payloadJson,payloads[0]);
 assert.equal(r.rows[0].payloadSha256,createHash('sha256').update(payloads[0]).digest('hex'));
 assert.equal(r.rows[0].receivedAt,at(-5000));
 assert.equal(r.originalLiveReceiptCertified,false);assert.equal(r.rowsWritten,0);assert.equal(r.externalRequests,0);
});
test('import is all or nothing for malformed, future, mismatched or contradictory evidence',()=>{
 for(const extra of [
  'not-json',edit(payloads[0],{vendorPlayerId:'different'}),
  edit(payloads[0],{sourcePublishedAt:at(1)}),
  edit(payloads[0],{receivedAt:at(-30000)}),
  edit(payloads[0],{stats:[metric('points',999)]}),
  edit(payloads[0],{sourceObservationId:'different',phase:{...quarter(1),elapsedMs:900000}})
 ]){
  const r=prepare([...payloads,extra]);assert.equal(r.status,'BLOCKED');assert.deepEqual(r.rows,[]);
 }
 assert.equal(prepare([]).reason,'EMPTY_BATCH');
 assert.equal(prepare(Array(5001).fill(payloads[0])).reason,'BATCH_ROW_LIMIT');
 assert.equal(prepare(['x'.repeat(65537)]).reason,'BATCH_BYTE_LIMIT');
 assert.equal(prepare(payloads,{identityReviews:[]}).status,'BLOCKED');
});
test('period and final totals reconcile separately for each reviewed additive metric; rates stay separate',()=>{
 const r=reconcile();
 assert.equal(r.status,'REFERENCE_TOTALS_MATCHED');
 assert.equal(r.matchedMetrics,2);
 assert.equal(r.reviewedActionCount,3);
 assert.deepEqual(r.metrics[0].byPhase.map(p=>[p.ordinal,p.reconstructed,p.reported]),[[1,5,5],[2,2,2]]);
 assert.equal(r.metrics[0].reported,7);assert.equal(r.metrics[1].reconstructed,1);
 assert.equal(r.nonAdditiveOrUnreviewed.length,2);
 assert.equal(r.completeGameCertified,false);assert.equal(r.independentBoxScoreCertified,false);assert.equal(r.executable,false);
});
test('missing actions, ambiguous sequence, wrong period or late receipt invalidate coverage',()=>{
 assert.equal(reconcile(payloads.filter((_,i)=>i!==1)).reason,'REVIEWED_ACTION_COVERAGE_MISMATCH');
 const ambiguous=payloads.map((p,i)=>i===1?edit(p,{sequence:1}):p);
 assert.equal(reconcile(ambiguous).reason,'AMBIGUOUS_ACTION_SEQUENCE');
 const wrong=payloads.map((p,i)=>i===1?edit(p,{phase:quarter(2)}):p);
 assert.equal(reconcile(wrong).reason,'UNEXPECTED_OR_MISPLACED_ACTION');
 const tooEarly={...coverage,reviewedAt:at(-7000),recordedAt:at(-6000)};
 assert.equal(reconcile(payloads,tooEarly).reason,'COVERAGE_REVIEW_PREDATES_RECEIPT');
 assert.equal(reconcile(payloads,{...coverage,sourceEventId:'other'}).reason,'REVIEWED_COMPLETED_GAME_COVERAGE_REQUIRED');
});
test('wrong totals and missing or invalid stat values withhold only affected metric',()=>{
 const wrongTotal=payloads.map((p,i)=>i===5?edit(p,{stats:[metric('points',8,'GAME_TOTAL'),metric('assists',1,'GAME_TOTAL')]}):p);
 const r=reconcile(wrongTotal);
 assert.equal(r.status,'PARTIAL_REFERENCE_MATCH');assert.equal(r.metrics[0].status,'GAME_TOTAL_MISMATCH');
 assert.equal(r.metrics[1].status,'MATCHED_REFERENCE');
 const wrongPeriod=payloads.map((p,i)=>i===3?edit(p,{stats:[metric('points',6,'PERIOD_TOTAL'),metric('assists',1,'PERIOD_TOTAL')]}):p);
 assert.equal(reconcile(wrongPeriod).metrics[0].byPhase[0].status,'PERIOD_TOTAL_MISMATCH');
 const strict={...coverage,metrics:coverage.metrics.map(m=>({...m,absenceMeansZero:false}))};
 assert.equal(reconcile(payloads,strict).metrics[1].byPhase[0].status,'MISSING_ACTION_METRIC');
 const missing=payloads.map((p,i)=>i===1?edit(p,{stats:[metric('points',3),metric('assists',null)]}):p);
 assert.equal(reconcile(missing).metrics[1].byPhase[0].status,'INVALID_ACTION_METRIC');
 const rate=payloads.map((p,i)=>i===1?edit(p,{stats:[metric('points',3,'CUMULATIVE')]}):p);
 assert.equal(reconcile(rate).metrics[0].byPhase[0].status,'INVALID_ACTION_METRIC');
});
test('a later correction needs a new coverage review and cannot overwrite the old cutoff',()=>{
 const correction=edit(payloads[0],{sourceRevision:1,sourcePublishedAt:at(-500),stats:[metric('points',3),metric('assists',1)]});
 const newReceipt=prepare([correction],{importedAtMs:now}).rows;
 const rows=[...prepare().rows,...newReceipt];
 assert.equal(reconcileHistoricalPlayerGame({...common,rows,asOfMs:now-1000,coverage}).status,'REFERENCE_TOTALS_MATCHED');
 assert.equal(reconcileHistoricalPlayerGame({...common,rows,asOfMs:now,coverage}).reason,'COVERAGE_REVIEW_PREDATES_RECEIPT');
});
