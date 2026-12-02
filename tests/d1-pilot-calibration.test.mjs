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
const {d1PilotCalibration}=load('worker/d1-pilot-calibration.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const SECRET='fixture-only-calibration-'.repeat(2);
function setup(){
 const db=new DatabaseSync(':memory:');const calls=[];
 const env={CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){calls.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
 return {db,env,calls};
}
const req=(auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/calibration',{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
function schema(db){db.exec('CREATE TABLE historical_calibration_receipts(sport TEXT,receipt_sha TEXT,finished_at TEXT,run_id TEXT,commit_sha TEXT,payload TEXT)')}
function fixture(sport,finished='2026-12-02T12:00:00+00:00'){
 const models=Object.fromEntries((sport==='nfl'?['personal','smoothed','neutral']:['personal','smoothed','population','population_shrunk','neutral']).map(k=>[k,{brier:.2,ece:.1}]));
 return {version:'calibration-receipt-v1',sport,result:'RETROSPECTIVE_EVALUATED',finished_at:finished,run_id:'1',commit_sha:'a'.repeat(40),source_games:100,source_player_rows:500,point_in_time_certified:false,forecast_authorized:false,model_authorized:false,
 metrics:Object.fromEntries(Array.from({length:sport==='nfl'?7:10},(_,i)=>['metric'+i,{evaluations:100,games:50,models}]))};
}
function insert(db,r,tamper=false){
 const payload=JSON.stringify(r),sha=createHash('sha256').update(payload).digest('hex');
 db.prepare('INSERT INTO historical_calibration_receipts VALUES(?,?,?,?,?,?)').run(r.sport,sha,r.finished_at,r.run_id,r.commit_sha,tamper?'{}':payload);
}
test('authorization before database access and explicit missing evidence',async()=>{
 const {db,env,calls}=setup();
 assert.equal((await d1PilotCalibration(req(false),env)).status,401);
 assert.equal((await d1PilotCalibration(req(true,'POST'),env)).status,405);
 assert.equal(calls.length,0);
 const result=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(result.reports.nfl.status,'NO_PUBLISHED_EVIDENCE');
 assert.equal(result.reports.mlb.receipt,null);
 assert.equal(result.forecastAuthorized,false);
 db.close();
});
test('latest valid immutable evidence is checksum verified',async()=>{
 const {db,env}=setup();schema(db);
 insert(db,fixture('nfl','2026-12-01T12:00:00+00:00'));
 insert(db,fixture('nfl'));insert(db,fixture('mlb'));
 const result=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(result.reports.nfl.status,'VERIFIED_AGGREGATE_RECEIPT');
 assert.equal(result.reports.nfl.receipt.finished_at,'2026-12-02T12:00:00+00:00');
 assert.equal(result.reports.mlb.receipt.source_games,100);
 assert.equal(result.pointInTimeCertified,false);
 db.close();
});
test('invalid latest does not silently fall back, empty source is explicit',async()=>{
 const {db,env}=setup();schema(db);
 insert(db,fixture('nfl','2026-12-01T12:00:00+00:00'));insert(db,fixture('nfl'),true);
 insert(db,fixture('mlb','2026-12-01T12:00:00+00:00'));
 const empty={...fixture('mlb'),result:'NO_ELIGIBLE_HISTORICAL_GAMES',source_games:0,source_player_rows:0,metrics:{}};
 insert(db,empty);
 const d=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(d.reports.nfl.status,'INVALID_LATEST_RECEIPT');assert.equal(d.reports.nfl.receipt,null);
 assert.equal(d.reports.mlb.receipt.result,'NO_ELIGIBLE_HISTORICAL_GAMES');assert.deepEqual(d.reports.mlb.receipt.metrics,{});
 db.close();
});
test('dashboard is data-free without authentication and script parses',async()=>{
 const html=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.match(html,/Historical calibration evidence/);
 assert.match(html,/id="calibration-rows"><\/tbody>/);
 assert.doesNotThrow(()=>new Function(js));assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/);
 assert.match(js,/get\('calibration'/);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotCalibration/);
});

const cricketTargets={
 runs_full:['batting','batter_runs',null,19.5],fours_full:['batting','boundary_fours',null,1.5],sixes_full:['batting','boundary_sixes',null,.5],wickets_full:['bowling','bowler_wickets',null,.5],
 runs_powerplay:['batting','batter_runs','overs_1_6',9.5],runs_middle:['batting','batter_runs','overs_7_15',9.5],runs_death:['batting','batter_runs','overs_16_20',9.5],
 wickets_powerplay:['bowling','bowler_wickets','overs_1_6',.5],wickets_middle:['bowling','bowler_wickets','overs_7_15',.5],wickets_death:['bowling','bowler_wickets','overs_16_20',.5]};
function cricketFixture(){
 const group=n=>({evaluations:n,games:n,players:n,recorded:2*n,role_eligible:n,observed:n,coverage:1,status:'INSUFFICIENT_RESEARCH_SAMPLE',models:Object.fromEntries(['personal','smoothed','population','population_shrunk','neutral'].map(k=>[k,{brier:.2,ece:.1,mean_probability:.4,observed_rate:.5,log_loss:.7}]))});
 return {...fixture('cricket'),evaluation_version:'cricket-walk-forward-v1',role_conditioned:true,source_games:2,source_player_rows:4,sources:{IPL:{games:1,rows:2,sha256:'b'.repeat(64)},MLC:{games:1,rows:2,sha256:'c'.repeat(64)}},metrics:Object.fromEntries(Object.entries(cricketTargets).map(([key,[role,metric,phase,threshold]])=>[key,{...group(2),role,metric,phase,threshold,by_league:{IPL:group(1),MLC:group(1)}}]))};
}
test('cricket cohort receipt is separate and missing or corrupt evidence fails closed',async()=>{
 const {db,env}=setup();schema(db);
 insert(db,fixture('nfl'));insert(db,fixture('mlb'));
 let d=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(d.reports.cricket.status,'NO_PUBLISHED_EVIDENCE');
 insert(db,cricketFixture());d=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(d.reports.cricket.status,'VERIFIED_AGGREGATE_RECEIPT');
 assert.equal(d.reports.cricket.receipt.metrics.runs_full.by_league.IPL.evaluations,1);
 assert.equal(d.reports.nfl.status,'VERIFIED_AGGREGATE_RECEIPT');
 const bad=cricketFixture();bad.finished_at='2026-12-02T13:00:00+00:00';bad.metrics.runs_full.by_league.IPL.recorded=3;insert(db,bad);
 d=await (await d1PilotCalibration(req(),env)).json();
 assert.equal(d.reports.cricket.status,'INVALID_LATEST_RECEIPT');assert.equal(d.reports.cricket.receipt,null);db.close();
});
test('cricket cohort selector and matched baseline skill are shown',async()=>{
 const h=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 assert.match(h,/id="calibration-cricket-cohort"/);assert.match(h,/Blended Brier skill/);assert.match(h,/Historical source health/);
});
