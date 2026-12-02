import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
function load(file){
 const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(code.diagnostics.length,0);
 const module={exports:{}};new Function('module','exports',code.outputText)(module,module.exports);return module.exports;
}
const {d1PilotMlbHistory}=load('worker/d1-pilot-mlb-history.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const SECRET='fixture-only-'.repeat(4),PID='retrosheet:testa001',hash='a'.repeat(64),other='b'.repeat(64),TH='c'.repeat(64);
const D=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const day=n=>new Date(Date.parse(D)-86400000*n).toISOString().slice(0,10);
const req=(q='',auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/mlb-history?'+q,{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
const hist=(extra='')=>'mode=history&player_id='+encodeURIComponent(PID)+'&metric=b_h'+extra;
function setup(){
 const db=new DatabaseSync(':memory:');const queries=[];
 db.exec("CREATE TABLE retrosheet_active_games(game_id TEXT,snapshot_hash TEXT,game_date TEXT);CREATE TABLE retrosheet_game_revisions(game_id TEXT,snapshot_hash TEXT,game_date TEXT,verification TEXT,game_json TEXT);CREATE TABLE retrosheet_player_revisions(game_id TEXT,snapshot_hash TEXT,player_id TEXT,game_date TEXT,team TEXT,stats TEXT,row_hash TEXT);CREATE TABLE retrosheet_active_innings(game_id TEXT,parent_snapshot_hash TEXT,timeline_hash TEXT);CREATE TABLE retrosheet_inning_revisions(game_id TEXT,parent_snapshot_hash TEXT,timeline_hash TEXT,game_date TEXT,version TEXT,verification TEXT);CREATE TABLE retrosheet_inning_player_revisions(game_id TEXT,parent_snapshot_hash TEXT,timeline_hash TEXT,player_id TEXT,game_date TEXT,metrics TEXT,row_hash TEXT)");
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 for(let i=1;i<=5;i++){
  const date=day(i),gid='retrosheet:BOS'+date.replaceAll('-','')+'0';
  const game=JSON.stringify({game_id:gid,game_date:date,home_team:'BOS',away_team:'NYA'});
  run('INSERT INTO retrosheet_active_games VALUES(?,?,?)',gid,hash,date);
  run('INSERT INTO retrosheet_game_revisions VALUES(?,?,?,?,?)',gid,hash,date,i===5?'PENDING':'VERIFIED',game);
  run('INSERT INTO retrosheet_player_revisions VALUES(?,?,?,?,?,?,?)',gid,hash,PID,date,'BOS',JSON.stringify({b_pa:i===4?0:3,b_h:i===4?0:i-1}),hash);
  // Inactive revision must never contribute records or innings.
  run('INSERT INTO retrosheet_game_revisions VALUES(?,?,?,?,?)',gid,other,date,'VERIFIED',game);
  run('INSERT INTO retrosheet_player_revisions VALUES(?,?,?,?,?,?,?)',gid,other,PID,date,'BOS',JSON.stringify({b_pa:5,b_h:5}),hash);
  if(i<=3){
   const parent=i===3?other:hash;
   run('INSERT INTO retrosheet_active_innings VALUES(?,?,?)',gid,parent,TH);
   run('INSERT INTO retrosheet_inning_revisions VALUES(?,?,?,?,?,?)',gid,parent,TH,date,'retrosheet-innings-v1','VERIFIED');
   run('INSERT INTO retrosheet_inning_player_revisions VALUES(?,?,?,?,?,?,?)',gid,parent,TH,PID,date,JSON.stringify({b_h:{bins:[i-1,...Array(9).fill(0)],total:i-1}}),hash);
  }
 }
 const env={CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){queries.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
 return {db,env,queries};
}
test('auth, mode, date and identity guards precede any DB access',async()=>{
 const {db,env,queries}=setup();
 assert.equal((await d1PilotMlbHistory(req('',false),env)).status,401);
 assert.equal((await d1PilotMlbHistory(req('',true,'POST'),env)).status,405);
 assert.equal((await d1PilotMlbHistory(req('mode=search&q=%25'),env)).status,400);
 assert.equal((await d1PilotMlbHistory(req(hist('&interval=inning_10')),env)).status,400);
 assert.equal((await d1PilotMlbHistory(req('mode=history&player_id=unknown&metric=b_h'),env)).status,400);
 assert.equal(queries.length,0);db.close();
});
test('directory counts active verified rows and preserves provider identity',async()=>{
 const {db,env}=setup();
 const d=await (await d1PilotMlbHistory(req(),env)).json();
 assert.equal(d.ok,true);assert.equal(d.playerGameRows,4);assert.equal(d.uniquePlayers,1);assert.equal(d.verifiedGamesWithPlayerRows,4);
 assert.equal(d.previewCountsIncluded,false);assert.equal(d.liveFeed,false);
 const s=await (await d1PilotMlbHistory(req('mode=search&q=BOS'),env)).json();
 assert.equal(s.players[0].id,PID);assert.equal(s.players[0].name,null);assert.equal(s.players[0].recordedGames,4);
 assert.equal(s.nameDirectoryAvailable,false);db.close();
});
test('full-game and innings use real role evidence and exclude stale parent',async()=>{
 const {db,env}=setup();
 const d=await (await d1PilotMlbHistory(req(hist()),env)).json();
 assert.equal(d.recordedGames,4);assert.equal(d.roleEligibleGames,3);assert.equal(d.roleExcludedGames,1);assert.equal(d.observedGames,3);assert.equal(d.distribution.mean,1);assert.equal(d.distribution.min,0);
 assert.equal(d.matchedInningGames,2);assert.equal(d.checkpoints.length,9);
 assert.equal(d.checkpoints[0].cumulative.mean,.5);assert.equal(d.checkpoints[8].cumulative.mean,.5);
 assert.equal(d.checkpoints[1].increment.mean,0);
 assert.equal(d.forecastAuthorized,false);
 const t=await (await d1PilotMlbHistory(req(hist('&interval=inning_1')),env)).json();
 assert.equal(t.observedGames,2);assert.equal(t.missingMetricGames,1);assert.equal(t.distribution.mean,.5);db.close();
});
test('missing innings are null, inconsistent sums fail closed',async()=>{
 const {db,env}=setup();
 db.exec("UPDATE retrosheet_inning_player_revisions SET metrics='{\"b_h\":{\"bins\":[99,0,0,0,0,0,0,0,0,0],\"total\":0}}'");
 assert.equal((await d1PilotMlbHistory(req(hist()),env)).status,503);
 db.exec('DROP TABLE retrosheet_active_innings');
 const d=await (await d1PilotMlbHistory(req(hist('&interval=inning_1')),env)).json();
 assert.equal(d.inningsAvailable,false);assert.equal(d.observedGames,0);assert.equal(d.distribution.mean,null);assert.equal(d.checkpoints[0].cumulative.mean,null);db.close();
});
test('dashboard shell and script remain credential-safe and pilot only',async()=>{
 const h=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence')).text();
 assert.match(h,/id="sport"/);assert.match(h,/MLB historical/);assert.match(h,/copyrighted by Retrosheet/);
 const js=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.doesNotThrow(()=>new Function(js));assert.match(js,/mlb-history/);assert.doesNotMatch(js,/localStorage|sessionStorage|innerHTML/);
 assert.match(fs.readFileSync('worker/d1-standalone.ts','utf8'),/d1PilotMlbHistory/);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotMlbHistory/);
});
