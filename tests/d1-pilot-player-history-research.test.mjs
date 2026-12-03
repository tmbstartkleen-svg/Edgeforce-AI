import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
const require=createRequire(import.meta.url);
const loaded=new Map();
function load(file){
 if(loaded.has(file))return loaded.get(file).exports;
 const source=fs.readFileSync(file,'utf8');
 const out=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
 assert.equal(out.diagnostics.length,0);
 const mod={exports:{}};loaded.set(file,mod);
 new Function('require','module','exports',out.outputText)(id=>id.startsWith('.')?load(path.resolve(path.dirname(file),id+'.ts')):require(id),mod,mod.exports);
 return mod.exports;
}
const {d1PilotPlayerHistoryResearch,parseHistoryRequest,buildHistoryResearch}=load(path.resolve('worker/d1-pilot-player-history-research.ts'));
const PID='00-0000001',SECRET='fixture-only-secret-'.repeat(3),hash='a'.repeat(64);
const D=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const day=n=>new Date(Date.parse(D)-86400000*n).toISOString().slice(0,10);
const url=(suffix='')=>new URL('https://example.invalid/api/operations/d1-pilot/player-history-research?player_id='+PID+'&metric=passing_yards&as_of='+D+suffix);
const req=(suffix='',auth=true,method='GET')=>new Request(url(suffix),{method,headers:auth?{authorization:'Bearer '+SECRET}:{}});
function setup(){
 const db=new DatabaseSync(':memory:');const queries=[];
 db.exec("CREATE TABLE nflverse_games(game_id TEXT PRIMARY KEY,game_date TEXT,home_team TEXT,away_team TEXT,snapshot_hash TEXT,verification TEXT); CREATE TABLE nflverse_player_games(game_id TEXT,player_id TEXT,game_date TEXT,stats TEXT,row_hash TEXT,team TEXT,opponent TEXT); CREATE TABLE nflverse_timeline_games(game_id TEXT,game_date TEXT,weekly_snapshot_hash TEXT,verification TEXT,version TEXT); CREATE TABLE nflverse_player_timeline(game_id TEXT,player_id TEXT,game_date TEXT,metrics TEXT,row_hash TEXT);");
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 for(let i=0;i<=13;i++){
  const g='2026_'+String(i).padStart(2,'0')+'_KC_BUF',date=day(i),total=i===1?0:100+i;
  run('INSERT INTO nflverse_games VALUES(?,?,?,?,?,?)',g,date,'BUF','KC',hash,i===13?'PENDING':'VERIFIED');
  run('INSERT INTO nflverse_player_games VALUES(?,?,?,?,?,?,?)',g,PID,date,JSON.stringify(i===12?{}:{passing_yards:total}),hash,'BUF','KC');
  if(i!==12){
   run('INSERT INTO nflverse_timeline_games VALUES(?,?,?,?,?)',g,date,i===11?'b'.repeat(64):hash,'VERIFIED','nflverse-clock-v1');
   run('INSERT INTO nflverse_player_timeline VALUES(?,?,?,?,?)',g,PID,date,JSON.stringify({passing_yards:{bins:[total,...Array(12).fill(0)],total}}),hash);
  }
 }
 const env={CRON_SECRET:SECRET,INTELLIGENCE_DB:{prepare(sql){queries.push(sql);return {bind(...args){return {async all(){return {results:db.prepare(sql).all(...args)}}}}}}}};
 return {db,env,queries};
}
test('requires secret, GET, validated player identity and bounded requests before database access',async()=>{
 const {db,env,queries}=setup();
 assert.equal((await d1PilotPlayerHistoryResearch(req('',false),env)).status,401);
 assert.equal((await d1PilotPlayerHistoryResearch(req('',true,'POST'),env)).status,405);
 assert.equal((await d1PilotPlayerHistoryResearch(req('&window=999'),env)).status,400);
 assert.equal((await d1PilotPlayerHistoryResearch(req('&interval=__proto__'),env)).status,400);
 assert.equal((await d1PilotPlayerHistoryResearch(req('&line=NaN'),env)).status,400);
 assert.equal(queries.length,0);db.close();
});
test('verified game logs feed the existing Monte research engine reproducibly',async()=>{
 const {db,env,queries}=setup();
 const response=await d1PilotPlayerHistoryResearch(req('&window=20&line=108'),env);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('Cache-Control'),'no-store');
 const result=await response.json();
 assert.equal(result.eligibleRecordedGames,12);
 assert.equal(result.observedGames,11);
 assert.equal(result.missingMetricGames,1);
 assert.equal(result.sampleMinimum,0);
 assert.equal(result.exactHistoricalCounts.above,3);
 assert.equal(result.exactHistoricalCounts.equal,1);
 assert.equal(result.exactHistoricalCounts.below,7);
 assert.equal(result.simulation.status,'ok');
 assert.equal(result.simulation.runs,10000);
 assert.equal(result.modelAuthorized,false);
 assert.equal(result.forecastAuthorized,false);
 assert.deepEqual((await (await d1PilotPlayerHistoryResearch(req('&window=20&line=108'),env)).json()).simulation,result.simulation);
 assert.ok(queries.every(sql=>sql.startsWith('SELECT')));db.close();
});
test('interval observations omit stale parent revisions and absent metrics',async()=>{
 const {db,env}=setup();
 const r=await (await d1PilotPlayerHistoryResearch(req('&interval=q1&line=108'),env)).json();
 assert.equal(r.observedGames,10);
 assert.equal(r.missingMetricGames,2);
 assert.equal(r.coverage,10/12);
 assert.equal(r.exactHistoricalCounts.above,2);
 assert.equal(r.simulation.status,'ok');
 const small=await (await d1PilotPlayerHistoryResearch(req('&interval=q1&window=5&line=108'),env)).json();
 assert.equal(small.status,'descriptive_only');
 assert.equal(small.simulation,null);
 assert.ok(small.reasons.includes('INSUFFICIENT_RECORDED_SAMPLES'));
 db.close();
});
test('missing tables and corrupt reconciled totals fail closed',async()=>{
 const {db,env}=setup();
 db.exec("UPDATE nflverse_player_timeline SET metrics='{}' WHERE game_id='2026_01_KC_BUF'");
 let r=await (await d1PilotPlayerHistoryResearch(req('&interval=q1&line=108'),env)).json();
 assert.equal(r.observedGames,9);assert.equal(r.simulation,null);
 db.exec("UPDATE nflverse_player_timeline SET metrics='{\"passing_yards\":{\"bins\":[99,0,0,0,0,0,0,0,0,0,0,0,0],\"total\":0}}' WHERE game_id='2026_01_KC_BUF'");
 assert.equal((await d1PilotPlayerHistoryResearch(req('&interval=q1'),env)).status,503);
 db.exec("DROP TABLE nflverse_timeline_games;DROP TABLE nflverse_player_timeline");
 r=await (await d1PilotPlayerHistoryResearch(req('&interval=q1'),env)).json();
 assert.equal(r.timelineTablesAvailable,false);assert.equal(r.observedGames,0);
 db.exec("DROP TABLE nflverse_games");
 assert.equal((await d1PilotPlayerHistoryResearch(req(),env)).status,503);
 db.close();
});
test('performance curve uses a fixed reconciled cohort at every checkpoint',async()=>{
 const {db,env}=setup();
 const r=await (await d1PilotPlayerHistoryResearch(req('&pattern=1'),env)).json();
 const p=r.performancePattern;
 assert.equal(r.observedGames,11);
 assert.equal(p.matchedTimelineGames,10);
 assert.equal(p.weeklyMetricGames,11);
 assert.equal(p.missingTimelineGames,2);
 assert.equal(p.coverage,10/12);
 assert.equal(p.checkpoints.length,12);
 assert.equal(p.checkpoints[0].elapsedMinutes,5);
 assert.equal(p.checkpoints[11].elapsedMinutes,60);
 assert.ok(p.checkpoints.every(x=>x.cumulative.n===10&&x.intervalIncrement.n===10));
 assert.equal(p.checkpoints[0].cumulative.mean, p.pairedFullGame.mean);
 assert.equal(p.checkpoints[0].cumulative.min,0);
 assert.equal(p.checkpoints[1].intervalIncrement.mean,0);
 assert.equal(p.overtimeIncrement.mean,0);
 assert.equal(p.status,'DESCRIPTIVE_SAMPLE');
 assert.equal(r.forecastAuthorized,false);
 const legacy=await (await d1PilotPlayerHistoryResearch(req(),env)).json();
 assert.equal(legacy.performancePattern,null);
 assert.equal((await d1PilotPlayerHistoryResearch(req('&pattern=other'),env)).status,400);
 db.close();
});
test('cumulative yardage may fall and overtime stays separate',async()=>{
 const {db,env}=setup();
 db.prepare("UPDATE nflverse_player_timeline SET metrics=? WHERE game_id=?").run(JSON.stringify({passing_yards:{bins:[10,-4,...Array(10).fill(0),95],total:101}}),'2026_02_KC_BUF');
 // Change the weekly observed total to 101 so the same game still reconciles.
 db.prepare("UPDATE nflverse_player_games SET stats=? WHERE game_id=?").run(JSON.stringify({passing_yards:101}),'2026_02_KC_BUF');
 // Narrow to the five latest games; all five have matching timelines.
 const d=await (await d1PilotPlayerHistoryResearch(req('&pattern=1&window=5'),env)).json();
 const p=d.performancePattern;
 assert.equal(p.status,'SMALL_SAMPLE');
 assert.equal(p.checkpoints[1].intervalIncrement.min,-4);
 assert.ok(p.checkpoints[1].cumulative.mean<p.checkpoints[0].cumulative.mean);
 assert.equal(p.overtimeIncrement.max,95);
 assert.equal(p.pairedFullGame.mean,p.regulationTotal.mean+p.overtimeIncrement.mean);
 db.close();
});
test('pattern marks absent timelines without manufacturing zero curves',async()=>{
 const {db,env}=setup();
 db.exec("DROP TABLE nflverse_timeline_games;DROP TABLE nflverse_player_timeline");
 const d=await (await d1PilotPlayerHistoryResearch(req('&pattern=1'),env)).json();
 assert.equal(d.observedGames,11);
 assert.equal(d.performancePattern.status,'NO_VERIFIED_TIMELINE_SAMPLES');
 assert.equal(d.performancePattern.checkpoints[0].cumulative.mean,null);
 assert.equal(d.performancePattern.checkpoints[0].cumulative.n,0);
 db.close();
});
test('route is confined to pilot worker',()=>{
 assert.match(fs.readFileSync('worker/d1-standalone.ts','utf8'),/d1PilotPlayerHistoryResearch/);
 assert.doesNotMatch(fs.readFileSync('worker/index.ts','utf8'),/d1PilotPlayerHistoryResearch/);
});

test('recent recorded windows keep missing metric slots and withhold unverified boundaries',async()=>{
 const {db,env}=setup();
 let r=await (await d1PilotPlayerHistoryResearch(req('&window=20&line=108'),env)).json();
 assert.equal(r.recentRecordedWindows.last5.complete,true);
 assert.equal(r.recentRecordedWindows.last5.observedGames,5);
 assert.equal(r.recentRecordedWindows.last5.records[0].value,0);
 assert.equal(r.recentRecordedWindows.last10.complete,true);
 db.exec("UPDATE nflverse_player_games SET stats='{}' WHERE game_id='2026_02_KC_BUF'");
 r=await (await d1PilotPlayerHistoryResearch(req('&window=20&line=108'),env)).json();
 assert.equal(r.recentRecordedWindows.last5.observedGames,4);
 assert.equal(r.recentRecordedWindows.last5.records[1].value,null);
 assert.equal(r.recentRecordedWindows.last5.mean,null);
 assert.equal(r.recentRecordedWindows.last5.aboveThreshold,null);
 r=await (await d1PilotPlayerHistoryResearch(req('&window=5'),env)).json();
 assert.equal(r.recentRecordedWindows.last5.boundaryAmbiguous,true);
 assert.equal(r.recentRecordedWindows.last5.complete,false);
 assert.equal(r.recentRecordedWindows.last10.knownRecordedGames,5);
 db.close();
});
