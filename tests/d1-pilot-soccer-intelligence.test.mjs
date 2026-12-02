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
const {d1PilotSoccerIntelligence}=load('worker/d1-pilot-soccer-intelligence.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const SECRET='soccer-test-credential-'.repeat(2),leagues=['EPL','BUNDESLIGA','LALIGA','SERIE_A','LIGUE_1'];
const targets=['full_time','half_time','second_half','halftime_conditional_full_time'];
const models=['team_goals','league_goals','league_frequency','neutral'];
const stamp=hours=>new Date(Date.now()-hours*3600000).toISOString(),day=n=>stamp(n*24).slice(0,10);
const req=(auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/soccer-intelligence',{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
function setup(){
 const db=new DatabaseSync(':memory:'),calls=[];
 return {db,calls,env:{CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){calls.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}}};
}
function warehouse(db){
 db.exec("CREATE TABLE openfootball_active_matches(game_id TEXT,snapshot_hash TEXT,game_date TEXT);CREATE TABLE openfootball_match_revisions(game_id TEXT,snapshot_hash TEXT,game_date TEXT,league TEXT,verification TEXT,match_json TEXT)");
}
function match(db,id,league,when,half,verification='VERIFIED',active=true,hash='a'){
 const payload=JSON.stringify({game_id:id,league,game_date:when,full_time:[1,0],half_time:half,second_half:half?[0,0]:null});
 db.prepare('INSERT INTO openfootball_match_revisions VALUES(?,?,?,?,?,?)').run(id,hash,when,league,verification,payload);
 if(active)db.prepare('INSERT INTO openfootball_active_matches VALUES(?,?,?)').run(id,hash,when);
}
function schema(db){db.exec('CREATE TABLE soccer_calibration_receipts(receipt_sha TEXT,finished_at TEXT,run_id TEXT,commit_sha TEXT,payload TEXT)')}
function fixture(hours=1){
 const group=n=>({evaluated:n,holdout:n,observed:n,coverage:n?1:null,status:'INSUFFICIENT_RESEARCH_SAMPLE',models:Object.fromEntries(models.map(k=>[k,{multiclass_brier:n ? .6:null,log_loss:n ? 1:null,classwise_ece:n ? .1:null}]))});
 return {version:'soccer-calibration-receipt-v1',evaluation_version:'soccer-walk-forward-v1',result:'RETROSPECTIVE_EVALUATED',
 finished_at:stamp(hours),run_id:'123',commit_sha:'a'.repeat(40),source:'openfootball/football.json',license:'https://creativecommons.org/publicdomain/zero/1.0/',
 cutoff:day(729),before:day(0),latest_source_game:day(30),source_games:6,source_half_time_games:5,evaluation_digest:'b'.repeat(64),
 source_by_league:Object.fromEntries(leagues.map(k=>[k,{matches:k==='EPL'?6:0,halftime:k==='EPL'?5:0}])),
 targets:Object.fromEntries(targets.map(k=>[k,{timing:k==='halftime_conditional_full_time'?'CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME':'PREGAME_HISTORICAL_REPLAY',overall:group(1),by_league:Object.fromEntries(leagues.map(l=>[l,group(l==='EPL'?1:0)]))}])),
 forecast_authorized:false,model_authorized:false,live_feed:false,point_in_time_certified:false,independent_score_verification:false};
}
function insert(db,r,corrupt=false){
 const data=JSON.stringify(r),sha=createHash('sha256').update(data).digest('hex');
 db.prepare('INSERT INTO soccer_calibration_receipts VALUES(?,?,?,?,?)').run(sha,r.finished_at,r.run_id,r.commit_sha,corrupt?'{}':data);
}
test('auth before reads; missing warehouse and receipt are unavailable, not zero',async()=>{
 const {db,env,calls}=setup();
 assert.equal((await d1PilotSoccerIntelligence(req(false),env)).status,401);
 assert.equal((await d1PilotSoccerIntelligence(req(true,'POST'),env)).status,405);
 assert.equal(calls.length,0);
 const d=await (await d1PilotSoccerIntelligence(req(),env)).json();
 assert.equal(d.status,'NO_PUBLISHED_EVIDENCE');
 assert.equal(d.stored.storedMatches,null);assert.equal(d.receipt,null);
 assert.equal(d.forecastAuthorized,false);db.close();
});
test('active scoped metadata and replay counts stay distinct',async()=>{
 const {db,env}=setup();warehouse(db);schema(db);
 match(db,'a','EPL',day(4),[1,0]);
 match(db,'b','EPL',day(3),null);
 match(db,'a','EPL',day(4),null,'VERIFIED',false,'old');
 match(db,'c','LALIGA',day(5),[1,0]);
 match(db,'d','EPL',day(731),[1,0]);
 match(db,'e','EPL',day(0),[1,0]);
 insert(db,fixture());
 const d=await (await d1PilotSoccerIntelligence(req(),env)).json();
 assert.equal(d.stored.status,'VERIFIED_ACTIVE_METADATA');
 assert.equal(d.stored.storedMatches,3);assert.equal(d.stored.storedHalftime,2);
 assert.equal(d.stored.leagues.EPL.matches,2);
 assert.equal(d.stored.leagues.BUNDESLIGA.matches,0);
 assert.equal(d.status,'VERIFIED_SOCCER_AGGREGATE_RECEIPT');
 assert.equal(d.receipt.sourceMatches,6);
 assert.equal(d.sourceAgeDays,30);
 assert.equal(d.receipt.targets.halftime_conditional_full_time.timing,'CONDITIONAL_ON_OBSERVED_HALF_TIME_NOT_PREGAME');
 assert.equal(d.receipt.targets.full_time.byLeague.BUNDESLIGA.models.team_goals.multiclassBrier,null);
 assert.equal(d.liveFeed,false);db.close();
});
test('bad active pointer is not counted; corrupt latest cannot silently fall back',async()=>{
 const {db,env}=setup();warehouse(db);schema(db);
 match(db,'a','EPL',day(4),null,'PENDING');
 insert(db,fixture(2));insert(db,fixture(1),true);
 const d=await (await d1PilotSoccerIntelligence(req(),env)).json();
 assert.equal(d.stored.status,'INVALID_OR_BOUNDED_WAREHOUSE_EVIDENCE');
 assert.equal(d.stored.storedMatches,null);
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');assert.equal(d.receipt,null);db.close();
});
test('reject inconsistent cohort even with matching checksum',async()=>{
 const {db,env}=setup();schema(db);const f=fixture();
 f.targets.full_time.overall.evaluated=2;
 insert(db,f);
 const d=await (await d1PilotSoccerIntelligence(req(),env)).json();
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');db.close();
});
test('dashboard preserves other views and never embeds stored records or credentials',async()=>{
 const h=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.match(h,/Soccer historical intelligence/);assert.match(h,/id="soccer-league"/);
 assert.match(h,/id="soccer-results"><\/tbody>/);assert.match(h,/Prospective NFL accuracy/);
 assert.doesNotThrow(()=>new Function(js));assert.match(js,/get\('soccer-intelligence'/);
 assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotSoccerIntelligence/);
});
