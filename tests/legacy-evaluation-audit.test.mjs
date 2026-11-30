import test from 'node:test';import assert from 'node:assert/strict';
import {auditLegacyDailyEvaluation as audit} from '../src/lib/intelligence-core/legacy-evaluation-audit.mjs';
const now=Date.parse('2026-11-30T12:00:00Z');
const row={sport:'NBA',team:'A',p:.8,y:1,ref_odds:-200,event:{id:'e1',sport:'NBA',completed:true,state:'post',start_utc:'2026-11-29T20:00Z',source_received:'2026-11-29T23:00:00Z',source_url:'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261129',raw_sha256:'a'.repeat(64),teams:{home:{id:'a',abbrev:'A',score:'100',winner:true},away:{id:'b',abbrev:'B',score:'90',winner:false}}}};
const run=rows=>audit({settlement:{records:rows}},{now});
test('legacy numbers are diagnostic only even if extra certification fields are supplied',()=>{
 const r=run([{...row,issuedAt:'2026-11-29T01:00:00Z',calibrationEligible:true}]);
 assert.equal(r.distinctScoredEvents,1);assert.ok(Math.abs(r.all.brier-.04)<1e-12);assert.equal(r.all.illustrativeUnitPnl,.5);
 assert.equal(r.certifiedForecasts,0);assert.equal(r.ledgerRecordsCreated,0);assert.equal(r.calibrationEligible,false);
});
test('exact score and team outcome must agree with supplied label',()=>{
 for(const patch of [{y:0},{team:'unknown'},{p:'0.8'},{event:{...row.event,completed:false}},{event:{...row.event,source_url:'https://example.com/apis/site/v2/sports/basketball/nba/scoreboard'}},{event:{...row.event,source_received:'2026-12-01T00:00:00Z'}}]){
  const r=run([{...row,...patch}]);assert.equal(r.distinctScoredEvents,0);assert.equal(r.rejectedRows,1);assert.equal(r.all.brier,null);
 }
});
test('duplicate event groups are excluded, even when rows agree',()=>{
 const r=run([row,row]);assert.equal(r.duplicateEventGroups,1);assert.equal(r.distinctScoredEvents,0);assert.equal(r.all.illustrativeRoi,null);
});
test('missing reference price does not fabricate a return',()=>{
 const r=run([{...row,ref_odds:null}]);assert.equal(r.distinctScoredEvents,1);assert.equal(r.all.pricedSelections,0);assert.equal(r.all.illustrativeRoi,null);
});
