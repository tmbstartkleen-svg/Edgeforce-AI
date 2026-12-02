import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
function load(file){
 const result=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(result.diagnostics.length,0);
 const mod={exports:{}};new Function('module','exports',result.outputText)(mod,mod.exports);return mod.exports;
}
const {d1PilotProspective}=load('worker/d1-pilot-prospective.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const SECRET='prospective-test-credential-'.repeat(2);
const stamp=hours=>new Date(Date.now()-hours*3600000).toISOString().replace(/\.\d+Z$/,'Z');
const req=(auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/prospective-calibration',{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
function setup(){
 const db=new DatabaseSync(':memory:'),calls=[];
 return {db,calls,env:{CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){calls.push(sql);return {bind(){return {async all(){return {results:db.prepare(sql).all()}}}}}}}}};
}
function schema(db){db.exec('CREATE TABLE prospective_nfl_receipts(receipt_sha TEXT,finished_at TEXT,run_id TEXT,commit_sha TEXT,payload TEXT)')}
function fixture(hours=1,scored=false){
 const n=Number(scored);
 return {version:'prospective-nfl-receipt-v1',model_version:'nfl-prospective-elo-v1',result:'COLLECTED',finished_at:stamp(hours),source_fetched_at:stamp(hours+.1),
 run_id:'123',commit_sha:'a'.repeat(40),source_sha:'b'.repeat(64),research_only:true,model_authorized:false,forecast_authorized:false,
 actual_start_independently_certified:false,independent_result_certification:false,minimum_lock_lead_minutes:60,history_through:'2026-11-30',history_games:529,
 eligible_candidates:14,locked_total:14,new_locked:0,lock_window_closed:0,outcome_revisions_total:n,new_outcomes:n,corrected_outcomes:0,
 unscored:{AWAITING_RESULT:14-n},accuracy:{evaluated_games:n,model:{multiclass_brier:n ? .3:null,log_loss:n ? .5:null},
 baseline:{multiclass_brier:n ? .6:null,log_loss:n ? .9:null},outcomes:n?{home:1}:{},status:'INSUFFICIENT_PROSPECTIVE_SAMPLE',
 brier_definition:'SUM_OVER_THREE_OUTCOMES_RANGE_0_TO_2',log_loss_clip:1e-6}};
}
function insert(db,r,corrupt=false){
 const data=JSON.stringify(r),sha=createHash('sha256').update(data).digest('hex');
 db.prepare('INSERT INTO prospective_nfl_receipts VALUES(?,?,?,?,?)').run(sha,r.finished_at,r.run_id,r.commit_sha,corrupt?'{}':data);
}
test('auth before reads, missing receipt is explicit',async()=>{
 const {db,env,calls}=setup();
 assert.equal((await d1PilotProspective(req(false),env)).status,401);
 assert.equal((await d1PilotProspective(req(true,'POST'),env)).status,405);
 assert.equal(calls.length,0);
 const d=await (await d1PilotProspective(req(),env)).json();
 assert.equal(d.status,'NO_PUBLISHED_EVIDENCE');
 assert.equal(d.receipt,null);
 assert.equal(d.forecastAuthorized,false);db.close();
});
test('newest verified receipt preserves unscored states and null scores',async()=>{
 const {db,env}=setup();schema(db);insert(db,fixture(2,true));insert(db,fixture(1));
 const d=await (await d1PilotProspective(req(),env)).json();
 assert.equal(d.status,'VERIFIED_PROSPECTIVE_AGGREGATE_RECEIPT');
 assert.equal(d.receipt.lockedTotal,14);
 assert.equal(d.receipt.accuracy.evaluatedGames,0);
 assert.equal(d.receipt.accuracy.model.multiclass_brier,null);
 assert.equal(d.receipt.unscored.AWAITING_RESULT,14);
 assert.equal(d.collectionEvidenceStale,false);db.close();
});
test('old evidence marked stale; invalid latest cannot silently fall back',async()=>{
 const {db,env}=setup();schema(db);insert(db,fixture(48,true));
 let d=await (await d1PilotProspective(req(),env)).json();
 assert.equal(d.collectionEvidenceStale,true);
 assert.equal(d.receipt.accuracy.evaluatedGames,1);
 insert(db,fixture(1),true);
 d=await (await d1PilotProspective(req(),env)).json();
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');assert.equal(d.receipt,null);db.close();
});
test('reject inconsistent counts even if digest matches',async()=>{
 const {db,env}=setup();schema(db);const bad=fixture(1,true);bad.unscored.AWAITING_RESULT=14;insert(db,bad);
 const d=await (await d1PilotProspective(req(),env)).json();
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');db.close();
});
test('dashboard shell includes prospective aggregate panel but no estimates',async()=>{
 const html=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.match(html,/Prospective NFL accuracy/);assert.match(html,/id="prospective-rows"><\/tbody>/);
 assert.doesNotThrow(()=>new Function(js));assert.match(js,/get\('prospective-calibration'/);
 assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotProspective/);
});

test('older receipt is readable; matched-only scores remain a distinct cohort',async()=>{
 const {db,env}=setup();schema(db);insert(db,fixture(2,true));
 let d=await(await d1PilotProspective(req(),env)).json();
 assert.equal(d.receipt.reconciliation,null);
 const r=fixture(1,true);
 r.scoreboard_reconciliation={version:'nfl-scoreboard-reconciliation-v1',status:'RECONCILED_ALL',eligible:1,matched:1,counts:{AGREED:1},checked_at:r.finished_at,independent_result_certification:false,matched_accuracy:structuredClone(r.accuracy)};
 insert(db,r);d=await(await d1PilotProspective(req(),env)).json();
 assert.equal(d.receipt.reconciliation.matched,1);assert.equal(d.receipt.reconciliation.accuracy.model.multiclass_brier,.3);
 const bad=structuredClone(r);bad.finished_at=stamp(.5);bad.source_fetched_at=stamp(.6);bad.scoreboard_reconciliation.checked_at=bad.finished_at;
 bad.scoreboard_reconciliation.matched_accuracy.model.multiclass_brier=.1;
 insert(db,bad);d=await(await d1PilotProspective(req(),env)).json();
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');assert.equal(d.receipt,null);db.close();
});
test('unmatched outcomes stay excluded from reconciliation scores',async()=>{
 const {db,env}=setup();schema(db);const r=fixture(1,true);
 r.scoreboard_reconciliation={version:'nfl-scoreboard-reconciliation-v1',status:'RECONCILIATION_PARTIAL',eligible:1,matched:0,counts:{SCORE_DISAGREEMENT:1},checked_at:r.finished_at,independent_result_certification:false,matched_accuracy:fixture(1).accuracy};
 insert(db,r);const d=await(await d1PilotProspective(req(),env)).json();
 assert.equal(d.receipt.accuracy.evaluatedGames,1);
 assert.equal(d.receipt.reconciliation.accuracy.evaluatedGames,0);
 assert.equal(d.receipt.reconciliation.accuracy.model.multiclass_brier,null);
 db.close();
});
