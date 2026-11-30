import test from 'node:test';import assert from 'node:assert/strict';
import {projectGamblyReadOnlyStatus as project} from '../src/lib/intelligence-core/gambly-readonly-status.mjs';
const capturedAt='2026-11-30T20:00:00Z',asOf='2026-11-30T20:01:00Z';
const m={n:0,brier:null,log_loss:null,accuracy:null,ece:null};
const evaluation={market_ledger:{version:'monte-market-ledger/1',total:0,shown:0,records:[],reported_bets:0,settled:0,prospective:0,calibration:{eligible_forecasts:0,metrics:m,verified_metrics:m},last_audit:{id:'private-audit',created_at:'2026-11-29T16:01:12.005Z'},edgeforce_sync:'EXPORT_ONLY_NO_REMOTE_WRITER_CONFIGURED'},nba_baseline:{metrics:{saved:0,graded:0,pending:0,brier:null,log_loss:null}}};
const exportLedger={schema:'monte-market-ledger/1',records:[]};
const run=(patch={})=>project({evaluation,exportLedger,capturedAt,asOf,...patch});
test('actual observed empty schema remains null and export only',()=>{
 const r=run();assert.equal(r.status,'EMPTY_EXPORT_ONLY');assert.equal(r.ledger.total,0);assert.equal(r.brier,null);assert.equal(r.remoteWritesPerformed,0);assert.equal(r.calibrationEligible,false);assert.ok(!JSON.stringify(r).includes('private-audit'));
});
test('connector text envelopes accepted; malformed and stale blocked',()=>{
 assert.equal(run({evaluation:{text:JSON.stringify(evaluation)},exportLedger:{text:JSON.stringify(exportLedger)}}).status,'EMPTY_EXPORT_ONLY');
 assert.equal(run({evaluation:{text:'bad'}}).status,'BLOCKED');
 assert.equal(run({asOf:'2026-11-30T22:00:00Z'}).status,'BLOCKED');
});
test('count drift and impossible zero-sample score fail closed',()=>{
 assert.equal(run({exportLedger:{...exportLedger,records:[{}]}}).status,'BLOCKED');
 const e=structuredClone(evaluation);e.market_ledger.calibration.metrics.brier=0;
 assert.equal(run({evaluation:e}).status,'BLOCKED');
});
test('nonempty response withheld pending record review, private records not echoed',()=>{
 const e=structuredClone(evaluation);e.market_ledger.total=1;e.market_ledger.shown=1;e.market_ledger.records=[{private:'SECRET_TEST'}];
 const r=run({evaluation:e,exportLedger:{...exportLedger,records:[{private:'SECRET_TEST'}]}});
 assert.equal(r.status,'NONEMPTY_EXPORT_REVIEW_REQUIRED');assert.equal(r.recordIdentityReconciled,false);assert.equal(r.brier,null);assert.ok(!JSON.stringify(r).includes('SECRET_TEST'));
});
test('unknown sync mode and mismatched baseline count blocked',()=>{
 const e=structuredClone(evaluation);e.market_ledger.edgeforce_sync='WRITER_READY';assert.equal(run({evaluation:e}).status,'BLOCKED');
 const q=structuredClone(evaluation);q.nba_baseline.metrics.saved=1;assert.equal(run({evaluation:q}).status,'BLOCKED');
});
