import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
function load(path){const r=ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});assert.equal(r.diagnostics.length,0);const m={exports:{}};new Function('module','exports',r.outputText)(m,m.exports);return m.exports}
const {d1PilotSourceHealth}=load('worker/d1-pilot-source-health.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const secret='source-health-fixture-'.repeat(2);
const names=['nfl_full','nfl_clock','mlb_full','mlb_innings','soccer','cricket','prospective_nfl','capacity'];
const req=(auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/source-health',{method,headers:auth?{authorization:'Bearer '+secret}:{}});
function fixture(hours=1){
 const at=new Date(Date.now()-hours*3600000).toISOString();
 return {version:'source-health-v1',scope:'HISTORICAL_PILOT_ONLY',result:'OBSERVED_WITH_GAPS',finished_at:at,observed_at:at,run_id:'123',commit_sha:'a'.repeat(40),forecast_authorized:false,live_feed_certified:false,
 workflows:Object.fromEntries(names.map(k=>[k,{status:'NO_COLLECTION_ATTEMPT',latest:null,last_success:null,last_success_age_hours:null,success_stale:null}])),
 lanes:Object.fromEntries(names.slice(0,6).map(k=>[k,{status:'MISSING_TABLES',games:null,declared_rows:null,newest_game:null,latest_collected:null,game_age_days:null}]))};
}
function setup(){const db=new DatabaseSync(':memory:'),calls=[];return {db,calls,env:{CRON_SECRET:secret,INTELLIGENCE_DB:{prepare(sql){calls.push(sql);return {bind(){return {async all(){return {results:db.prepare(sql).all()}}}}}}}}}}
function schema(db){db.exec('CREATE TABLE source_health_receipts(receipt_sha TEXT,finished_at TEXT,run_id TEXT,commit_sha TEXT,payload TEXT)')}
function insert(db,r,corrupt=false){const data=JSON.stringify(r);db.prepare('INSERT INTO source_health_receipts VALUES(?,?,?,?,?)').run(createHash('sha256').update(data).digest('hex'),r.finished_at,r.run_id,r.commit_sha,corrupt?'{}':data)}
test('auth before reads and absent evidence',async()=>{const {db,env,calls}=setup();assert.equal((await d1PilotSourceHealth(req(false),env)).status,401);assert.equal((await d1PilotSourceHealth(req(true,'POST'),env)).status,405);assert.equal(calls.length,0);const d=await (await d1PilotSourceHealth(req(),env)).json();assert.equal(d.status,'NO_PUBLISHED_EVIDENCE');assert.equal(d.receipt,null);db.close()});
test('stale receipt and missing coverage never become zeros',async()=>{const {db,env}=setup();schema(db);insert(db,fixture(48));let d=await (await d1PilotSourceHealth(req(),env)).json();assert.equal(d.status,'VERIFIED_SOURCE_HEALTH_RECEIPT');assert.equal(d.receiptStale,true);assert.equal(d.receipt.lanes.cricket.games,null);assert.equal(d.liveFeedCertified,false);insert(db,fixture(1),true);d=await (await d1PilotSourceHealth(req(),env)).json();assert.equal(d.status,'INVALID_LATEST_RECEIPT');assert.equal(d.receipt,null);db.close()});
test('invalid schema rejected despite matching checksum',async()=>{const {db,env}=setup();schema(db);const r=fixture();r.lanes.cricket.games=0;insert(db,r);const d=await (await d1PilotSourceHealth(req(),env)).json();assert.equal(d.status,'INVALID_LATEST_RECEIPT');db.close()});
test('dashboard shell preserves prior panels and parses',async()=>{const html=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();assert.match(html,/Historical source health/);assert.match(html,/id="health-rows"><\/tbody>/);assert.match(html,/Soccer historical intelligence/);assert.match(html,/Prospective NFL accuracy/);assert.doesNotThrow(()=>new Function(js));assert.match(js,/get\('source-health'/);assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/)});

test('populated real-shaped receipt checks dates, catch-up evidence and operational success',async()=>{
 const {db,env}=setup();schema(db);
 const r=fixture(),observed=new Date(r.observed_at);
 const newest=new Date(Date.parse(r.observed_at.slice(0,10))-2*86400000).toISOString().slice(0,10);
 const complete=new Date(observed.getTime()-3*3600000).toISOString();
 const attempt={run_id:46866910530,event:'push',created_at:complete,run_status:'completed',run_conclusion:'success',job_status:'completed',job_conclusion:'success',job_completed_at:complete,evidence_kind:'NFL_RELEASE_TIMELINE_CATCHUP'};
 r.workflows.nfl_clock={status:'COLLECTION_SUCCEEDED',latest:attempt,last_success:attempt,last_success_age_hours:3,success_stale:false};
 r.lanes.nfl_clock={status:'VERIFIED_PARENT_METADATA',games:40,declared_rows:777,newest_game:newest,oldest_game:newest,latest_collected:complete,game_age_days:2};
 insert(db,r);
 let d=await (await d1PilotSourceHealth(req(),env)).json();
 assert.equal(d.status,'VERIFIED_SOURCE_HEALTH_RECEIPT');
 assert.equal(d.receipt.workflows.nfl_clock.lastSuccess.evidenceKind,'NFL_RELEASE_TIMELINE_CATCHUP');
 assert.equal(d.receipt.lanes.nfl_clock.games,40);
 const bad=structuredClone(r);bad.finished_at=new Date(observed.getTime()+1000).toISOString();bad.lanes.nfl_clock.game_age_days=9;insert(db,bad);
 d=await (await d1PilotSourceHealth(req(),env)).json();
 assert.equal(d.status,'INVALID_LATEST_RECEIPT');assert.equal(d.validationReason,'COVERAGE_SCHEMA');assert.equal(d.receipt,null);
 db.close();
});
