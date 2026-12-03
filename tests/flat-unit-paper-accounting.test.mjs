import test from 'node:test';
import assert from 'node:assert/strict';
import {reconcileFlatUnitPaper} from '../scripts/lib/flat-unit-paper-accounting.mjs';
const scope={sport:'nba',marketKey:'points',modelVersion:'v1',protocolId:'p1',benchmarkId:'b1'};
const d='a'.repeat(64),asOf='2026-12-02T20:00:00Z';
const row=(n,result)=>({...scope,predictionId:'p'+n,eventId:'e'+n,selectionId:'s',lockDigest:d,
 trainedThrough:'2026-12-01T12:00:00Z',lockedAt:'2026-12-02T12:00:00Z',scheduledStart:'2026-12-02T14:00:00Z',
 modelProbability:.6,benchmarkProbability:null,benchmarkDigest:null,benchmarkObservedAt:null,result,
 resultDigest:result==='PENDING'?null:d,resultObservedAt:result==='PENDING'?null:'2026-12-02T17:00:00Z'});
const paper=(f,odds=150)=>({predictionId:f.predictionId,eventId:f.eventId,selectionId:f.selectionId,lockDigest:d,
 receiptId:'r'+f.predictionId,mode:'PAPER_ONLY',currency:'USD',stakeCents:100,americanOdds:odds,receiptDigest:d,quoteDigest:d,
 acceptedAt:'2026-12-02T12:01:00Z',quoteObservedAt:'2026-12-02T12:00:00Z',
 result:f.result,resultDigest:f.resultDigest,settledAt:f.result==='PENDING'?null:'2026-12-02T18:00:00Z',
 grossReturnCents:f.result==='PENDING'?null:f.result==='VOID'?100:f.result==='LOSS'?0:100+Math.round(odds>0?odds:10000/Math.abs(odds)),
 feeCents:f.result==='PENDING'?null:2,costDigest:f.result==='PENDING'?null:d});
const run=(rows,paperRows=rows.map(f=>paper(f)))=>reconcileFlatUnitPaper({scope,asOf,expectedLocks:rows.length,rows,paperRows});
test('reconciles gross return and explicit costs; pending is not a loss',()=>{
 const rows=[row(1,'WIN'),row(2,'LOSS'),row(3,'VOID'),row(4,'PENDING')];
 const r=run(rows);
 assert.equal(r.totals.accepted,4);assert.equal(r.totals.settledStakeCents,300);
 assert.equal(r.totals.pendingStakeCents,100);assert.equal(r.totals.grossReturnCents,350);
 assert.equal(r.totals.feeCents,6);assert.equal(r.totals.netProfitCents,44);
 assert.equal(r.totals.settledNetRoi,44/300);assert.equal(r.totals.voided,1);
 assert.equal(r.days[0].netProfitCents,44);assert.equal(r.realExecutionCertified,false);
 assert.equal(r.profitabilityCertified,false);
});
test('negative American odds are reconciled to nearest US cent',()=>{
 const f=row(1,'WIN');assert.equal(run([f],[paper(f,-110)]).totals.netProfitCents,89);
});
test('rejects incomplete receipts, altered contracts, duplicate receipts, cash or timestamps',()=>{
 const rows=[row(1,'WIN'),row(2,'LOSS')],p=rows.map(f=>paper(f));
 for(const patch of [{eventId:'wrong'},{receiptId:p[1].receiptId},{stakeCents:200},{feeCents:null},
 {grossReturnCents:251},{settledAt:'2026-12-02T16:00:00Z'},{acceptedAt:'2026-12-02T14:00:00Z'},
 {quoteObservedAt:'2026-12-02T12:02:00Z'},{mode:'LIVE'},{result:'LOSS'}]){
  assert.throws(()=>run(rows,[{...p[0],...patch},p[1]]));
 }
 assert.throws(()=>run(rows,[p[0]]),/INCOMPLETE_PAPER_INVENTORY/);
});
test('empty and pending cohorts withhold ROI',()=>{
 assert.equal(run([]).totals.settledNetRoi,null);
 const f=row(1,'PENDING');
 assert.equal(run([f]).totals.netProfitCents,null);
 assert.throws(()=>run([f],[{...paper(f),grossReturnCents:0}]),/PENDING_PAPER_CASH_FLOW/);
});
