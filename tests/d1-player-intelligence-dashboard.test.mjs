import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
const require=createRequire(import.meta.url);
function load(file){
 const source=fs.readFileSync(path.resolve(file),'utf8');
 const out=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(out.diagnostics.length,0);
 const mod={exports:{}};new Function('require','module','exports',out.outputText)(require,mod,mod.exports);return mod.exports;
}
const {d1PilotPlayerDirectory}=load('worker/d1-pilot-player-directory.ts');
const {playerIntelligenceAsset}=load('worker/player-intelligence-dashboard.ts');
const SECRET='fixture-only-token-'.repeat(3);
const D=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const day=n=>new Date(Date.parse(D)-86400000*n).toISOString().slice(0,10);
const req=(q='',auth=true,method='GET')=>new Request('https://example.invalid/api/operations/d1-pilot/player-directory?'+q,{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
function setup(){
 const db=new DatabaseSync(':memory:');const queries=[];
 db.exec("CREATE TABLE nflverse_games(game_id TEXT PRIMARY KEY,game_date TEXT,verification TEXT); CREATE TABLE nflverse_player_games(game_id TEXT,player_id TEXT,player_name TEXT,team TEXT,position TEXT,game_date TEXT)");
 const games=[[1,day(1),'VERIFIED'],[2,day(2),'VERIFIED'],[3,day(3),'PENDING'],[4,day(0),'VERIFIED'],[5,day(731),'VERIFIED']];
 const insG=db.prepare("INSERT INTO nflverse_games VALUES(?,?,?)"),insP=db.prepare("INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?)");
 for(const [id,date,verified] of games){insG.run('g'+id,date,verified);insP.run('g'+id,'00-0000001',"Fixture O'Brien",id===1?'KC':'BUF','QB',date);}
 insP.run('g1','00-0000002','Fixture Runner','BUF','RB',day(1));
 insP.run('g2','00-0000003','Invalid Date','BUF','RB',day(9));
 const env={CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){queries.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
 return {db,env,queries};
}
test('authentication and validation precede database access',async()=>{
 const {db,env,queries}=setup();
 assert.equal((await d1PilotPlayerDirectory(req('',false),env)).status,401);
 assert.equal((await d1PilotPlayerDirectory(req('',true,'POST'),env)).status,405);
 assert.equal((await d1PilotPlayerDirectory(req('mode=search&q=%25'),env)).status,400);
 assert.equal((await d1PilotPlayerDirectory(req('mode=other'),env)).status,400);
 assert.equal(queries.length,0);db.close();
});
test('summary counts only verified, matching, prior-date stored games',async()=>{
 const {db,env}=setup();
 const d=await (await d1PilotPlayerDirectory(req(),env)).json();
 assert.equal(d.ok,true);assert.equal(d.playerGameRows,3);assert.equal(d.uniquePlayers,2);assert.equal(d.verifiedGamesWithPlayerRows,2);
 assert.equal(d.oldest,day(2));assert.equal(d.newest,day(1));assert.equal(d.previewCountsIncluded,false);assert.equal(d.forecastAuthorized,false);db.close();
});
test('search identifies latest recorded team and counts earlier verified rows',async()=>{
 const {db,env}=setup();
 const d=await (await d1PilotPlayerDirectory(req("mode=search&q="+encodeURIComponent("O'Brien")),env)).json();
 assert.equal(d.players.length,1);assert.equal(d.players[0].id,'00-0000001');assert.equal(d.players[0].lastRecordedTeam,'KC');assert.equal(d.players[0].recordedGames,2);
 const e=await (await d1PilotPlayerDirectory(req('mode=search&q=missing'),env)).json();assert.deepEqual(e.players,[]);
 const f=await (await d1PilotPlayerDirectory(req('mode=search&q=BUF'),env)).json();assert.equal(f.players.length,1);assert.equal(f.players[0].id,'00-0000002');db.close();
});
test('shell serves no embedded token or data, and JavaScript parses',async()=>{
 const page=playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence'));
 assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
 const html=await page.text();assert.match(html,/type="password"/);assert.match(html,/id="records">—/);assert.doesNotMatch(html,/fixture-only-token/);
 const script=await playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence/app.js')).text();
 assert.doesNotThrow(()=>new Function(script));assert.doesNotMatch(script,/localStorage|sessionStorage|innerHTML/);assert.match(script,/redirect:'error'/);
 assert.equal(playerIntelligenceAsset(new Request('https://example.invalid/player-intelligence',{method:'POST'})).status,405);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotPlayerDirectory|playerIntelligenceAsset/);
});
