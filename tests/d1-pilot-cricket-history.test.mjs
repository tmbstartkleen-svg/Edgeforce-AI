import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
function load(file){
 const r=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(r.diagnostics.length,0);
 const mod={exports:{}};new Function('module','exports',r.outputText)(mod,mod.exports);return mod.exports;
}
const {d1PilotCricketHistory}=load('worker/d1-pilot-cricket-history.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const secret='cricket-fixture-secret-'.repeat(2);
const day=n=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
const req=(query='',auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/cricket-history?'+query,{method,headers:auth?{authorization:'Bearer '+secret}:{}});
function canonical(v){if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(v!==null&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';return JSON.stringify(v)}
function setup(){
 const db=new DatabaseSync(':memory:'),calls=[];
 const env={CRON_SECRET:secret,INTELLIGENCE_DB:{prepare(sql){calls.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
 return {db,env,calls};
}
function schema(db){
 db.exec("CREATE TABLE cricsheet_active_matches(game_id TEXT,snapshot_hash TEXT,game_date TEXT);CREATE TABLE cricsheet_match_revisions(game_id TEXT,snapshot_hash TEXT,game_date TEXT,game_json TEXT,league TEXT,verification TEXT);CREATE TABLE cricsheet_player_revisions(game_id TEXT,snapshot_hash TEXT,player_id TEXT,game_date TEXT,name TEXT,team TEXT,roles TEXT,row_hash TEXT)");
}
const bat=(runs=0)=>({batting_delivery_events:3,batter_runs:runs,boundary_fours:0,boundary_sixes:0});
const bowl={bowling_delivery_events:6,legal_deliveries:6,bowler_wickets:1};
const batting=(phase,runs)=>({batting:{totals:bat(runs),phases:{[phase]:bat(runs)}}});
function insert(db,id,age,roles,league='IPL',active=true,hash='a'.repeat(64),state='VERIFIED'){
 const game_id='cricsheet:'+id,game_date=day(age),player_id='cricsheet:1234abcd',name='Player One',team='Team A';
 const game_json=JSON.stringify({game_id,date:game_date,league,innings:[{team},{team:'Team B'}]});
 const row_hash=createHash('sha256').update(canonical({game_id,game_date,player_id,name,team,roles})).digest('hex');
 db.prepare('INSERT INTO cricsheet_match_revisions VALUES(?,?,?,?,?,?)').run(game_id,hash,game_date,game_json,league,state);
 db.prepare('INSERT INTO cricsheet_player_revisions VALUES(?,?,?,?,?,?,?,?)').run(game_id,hash,player_id,game_date,name,team,JSON.stringify(roles),row_hash);
 if(active)db.prepare('INSERT INTO cricsheet_active_matches VALUES(?,?,?)').run(game_id,hash,game_date);
}
test('auth and missing table fail closed',async()=>{
 const {db,env,calls}=setup();
 assert.equal((await d1PilotCricketHistory(req('',false),env)).status,401);
 assert.equal((await d1PilotCricketHistory(req('',true,'POST'),env)).status,405);
 assert.equal(calls.length,0);
 assert.equal((await d1PilotCricketHistory(req(),env)).status,503);db.close();
});
test('verified active directory and history: real zeros distinct from absent phases',async()=>{
 const {db,env}=setup();schema(db);
 insert(db,12345,5,batting('overs_1_6',0));
 insert(db,12346,4,batting('overs_7_15',2),'MLC');
 insert(db,12347,3,{bowling:{totals:bowl,phases:{overs_16_20:bowl}}});
 insert(db,12345,5,batting('overs_16_20',6),'IPL',false,'b'.repeat(64));
 insert(db,12348,2,batting('overs_1_6',0),'IPL',true,'a'.repeat(64),'PENDING');
 insert(db,12349,731,batting('overs_1_6',0));
 const summary=await (await d1PilotCricketHistory(req(),env)).json();
 assert.equal(summary.playerGameRows,3);assert.equal(summary.uniquePlayers,1);
 const search=await (await d1PilotCricketHistory(req('mode=search&q=player'),env)).json();
 assert.equal(search.players[0].id,'cricsheet:1234abcd');
 assert.equal(search.players[0].recordedGames,3);
 const q='mode=history&player_id=cricsheet:1234abcd&metric=batter_runs&interval=overs_1_6';
 const d=await (await d1PilotCricketHistory(req(q),env)).json();
 assert.equal(d.recordedGames,3);assert.equal(d.roleEligibleGames,2);
 assert.equal(d.observedGames,1);assert.equal(d.distribution.mean,0);
 assert.equal(d.missingMetricGames,1);assert.equal(d.coverage,.5);
 assert.equal(d.phases[2].distribution.mean,null);assert.equal(d.phases[2].distribution.n,0);
 assert.equal(d.games.filter(x=>x.value===null).length,2);
 assert.equal(d.forecastAuthorized,false);
 const mlc=await (await d1PilotCricketHistory(req(q+'&league=MLC'),env)).json();
 assert.equal(mlc.recordedGames,1);assert.equal(mlc.observedGames,0);assert.equal(mlc.distribution.mean,null);
 db.close();
});
test('tampered role payload and invalid metric cannot produce results',async()=>{
 const {db,env}=setup();schema(db);insert(db,12345,5,batting('overs_1_6',0));
 db.exec("UPDATE cricsheet_player_revisions SET roles='{}'");
 const q='mode=history&player_id=cricsheet:1234abcd&metric=';
 assert.equal((await d1PilotCricketHistory(req(q+'batter_runs'),env)).status,503);
 assert.equal((await d1PilotCricketHistory(req(q+'invalid'),env)).status,400);
 db.close();
});
test('dashboard includes cricket without replacing existing panels',async()=>{
 const html=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.match(html,/Cricket historical/);assert.match(html,/id="cricket-league"/);
 assert.match(html,/Prospective NFL accuracy/);assert.match(html,/Soccer historical intelligence/);
 assert.doesNotThrow(()=>new Function(js));assert.match(js,/cricket-history/);
 assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/);
});
