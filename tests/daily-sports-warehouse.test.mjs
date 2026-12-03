import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {PILOT_DB,FEEDS,easternDay,planDays,capacity,accountCapacity,collectionCheckpoint,warehouseSourceReadiness,normalizeEvent,normalizeBoxScore,scoreboardUrl,summaryUrl} from '../scripts/lib/daily-sports-warehouse.mjs';
import {SCHEMA,gameStatements,playerStatements,pendingStatement,readbackStatement,verifiedPlayers,completeStatement,stateStatement,receiptStatement} from '../scripts/lib/daily-sports-store.mjs';
const feed=FEEDS.find(f=>f.id==='nba');
const at='2026-12-01T14:00:00.000Z';
const raw={id:'401234567',date:'2026-12-01T01:00:00.000Z',status:{type:{name:'STATUS_FINAL',completed:true,state:'post'}},competitions:[{competitors:[{homeAway:'home',team:{id:'1',displayName:'Home'},score:'25'},{homeAway:'away',team:{id:'2',displayName:'Away'},score:'18'}]}]};
const event=normalizeEvent(raw,feed,'2026-11-30',at);
const box={header:{id:raw.id,competitions:[{status:raw.status}]},boxscore:{players:[{team:{id:'1'},statistics:[{name:'offensive',labels:['PTS','REB','AST','MIN','FG','3PT'],athletes:[{athlete:{id:'12',displayName:'Test Athlete'},stats:['25','8','5','32:30','10-16','3-7']},{athlete:{id:'14',displayName:'Inactive'},didNotPlay:true,stats:[]}]}]}]}};
box.boxscore.players.push({team:{id:'2'},statistics:[{name:'offensive',labels:['PTS','REB','AST','MIN'],athletes:[{athlete:{id:'15',displayName:'Away Athlete'},stats:['18','4','3','29:00']}]}]});
const players=normalizeBoxScore(box,event,feed).players;
const db=()=>{
 const d=new DatabaseSync(':memory:');
 d.exec("CREATE TABLE teams(id TEXT PRIMARY KEY,sport TEXT,league TEXT,name TEXT,metadata TEXT); CREATE TABLE events(id TEXT PRIMARY KEY,provider_event_id TEXT UNIQUE,sport TEXT,league TEXT,home_team_id TEXT,away_team_id TEXT,start_time TEXT,status TEXT); CREATE TABLE athletes(id TEXT PRIMARY KEY,sport TEXT,league TEXT,full_name TEXT,metadata TEXT); CREATE TABLE player_game_stats(id INTEGER PRIMARY KEY AUTOINCREMENT,athlete_id TEXT,event_id TEXT,stat_date TEXT,stats TEXT,source TEXT,UNIQUE(athlete_id,event_id));");
 for(const s of SCHEMA)d.exec(s);
 return d;
};
const write=(d,s)=>d.prepare(s.sql).run(...(s.params||[]));
const read=(d,s)=>d.prepare(s.sql).all(...(s.params||[]));
test('Eastern date, retention and capacity boundaries',()=>{
 assert.equal(easternDay(new Date('2026-12-01T01:00:00Z')),'2026-11-30');
 assert.deepEqual(planDays({today:'2026-12-01',retentionDays:730}),['2026-11-29','2026-11-30','2026-12-01']);
 assert.throws(()=>planDays({today:'2026-12-01',retentionDays:365,from:'2025-01-01',to:'2025-01-02'}));
 assert.throws(()=>planDays({today:'2026-12-01',from:'2026-11-01',to:'2026-11-08'}));
 assert.throws(()=>planDays({today:'2026-12-01',retentionDays:7}));
 assert.equal(capacity(399999999,400000000).status,'WARN');
 assert.equal(capacity(400000000,400000000).status,'STOP');
 assert.equal(capacity(1,4000000000).status,'STOP');
 assert.throws(()=>capacity(null,1));
});
test('documented D1 pagination and complete inventory safeguards',async()=>{
 const rows=[{uuid:PILOT_DB,file_size:360448},{uuid:'other',file_size:500}];
 const single={result:rows,result_info:{page:1,count:2,per_page:100,total_count:2}};
 assert.equal((await accountCapacity(async()=>single)).accountBytes,360948);
 const multi=async page=>({result:[rows[page-1]],result_info:{page,count:1,per_page:1,total_count:2}});
 assert.equal((await accountCapacity(multi)).databaseCount,2);
 await assert.rejects(()=>accountCapacity(async()=>({...single,result:[rows[0]]})),/CAPACITY_PAGINATION_UNVERIFIED/);
 await assert.rejects(()=>accountCapacity(async()=>({...single,result:[rows[0],rows[0]]})),/CAPACITY_LIST_UNVERIFIED/);
 await assert.rejects(()=>accountCapacity(async()=>({...single,result_info:{...single.result_info,total_pages:2}})),/CAPACITY_PAGINATION_UNVERIFIED/);
 const guarded=await accountCapacity(async()=>({...single,result:[{...rows[0],file_size:400000000},rows[1]]}));
 assert.equal(guarded.status,'STOP');
});
test('provider scoped identities and completed-game evidence',()=>{
 assert.equal(event.gameDate,'2026-11-30');
 assert.equal(event.eventId,'espn:nba:event:401234567');
 assert.equal(event.completed,true);
 assert.equal(event.home.score,25);
 assert.match(scoreboardUrl(feed,event.gameDate),/dates=20261130/);
 assert.match(summaryUrl(feed,event),/event=401234567$/);
 const scheduled=structuredClone(raw);scheduled.status.type={name:'STATUS_SCHEDULED',completed:false,state:'pre'};
 assert.equal(normalizeEvent(scheduled,feed,event.gameDate,at).home.score,null);
 const bad=structuredClone(raw);bad.competitions[0].competitors[0].score='';
 assert.equal(normalizeEvent(bad,feed,event.gameDate,at).completed,false);
 assert.equal(normalizeEvent({...raw,id:'fake'},feed,event.gameDate,at),null);
});
test('boxscore normalization never invents missing stats',()=>{
 const normalized=normalizeBoxScore(box,event,feed);
 assert.equal(normalized.status,'OK');
 assert.equal(players.length,2);
 assert.equal(players[0].stats.points,25);
 assert.equal(players[0].stats.rebounds,8);
 assert.equal(players[0].stats.assists,5);
 assert.equal(players[0].stats.minutes,32.5);
 assert.equal(players[0].stats.fg_made,10);
 assert.equal(players[0].stats.fg_attempted,16);
 assert.equal(players[0].stats['3pt_made'],3);
 assert.equal(normalizeBoxScore({...box,header:{...box.header,id:'8'}},event,feed).status,'IDENTITY_UNVERIFIED');
 assert.equal(normalizeBoxScore({header:box.header},event,feed).status,'UNSUPPORTED_BOXSCORE');
 assert.equal(normalizeBoxScore(box,{...event,completed:false},feed).status,'IDENTITY_UNVERIFIED');
});
test('SQLite persistence is idempotent, retains finals and verifies player records exactly',()=>{
 const d=db();
 for(const s of gameStatements(event,feed))write(d,s);
 for(const s of gameStatements(event,feed))assert.equal(Number(write(d,s).changes),0);
 const downgrade={...event,completed:false,status:'STATUS_SCHEDULED',home:{...event.home,score:null},away:{...event.away,score:null}};
 for(const s of gameStatements(downgrade,feed))write(d,s);
 assert.equal(d.prepare('SELECT completed FROM warehouse_game_evidence').get().completed,1);
 assert.equal(d.prepare('SELECT status FROM events').get().status,'STATUS_FINAL');
 const pending=read(d,pendingStatement(feed.id,'2025-12-01'));
 assert.equal(pending.length,1);
 assert.equal(pending[0].homeScore,25);
 assert.equal(pending[0].awayScore,18);
 for(const s of playerStatements(event,feed,players,summaryUrl(feed,event),at))write(d,s);
 assert.equal(d.prepare('SELECT stats_state FROM warehouse_game_evidence').get().stats_state,'VERIFYING');
 const rows=read(d,readbackStatement(event.eventId,feed.statSource));
 assert.equal(verifiedPlayers(rows,players,event.gameDate),true);
 assert.equal(verifiedPlayers(rows,[{...players[0],stats:{...players[0].stats,points:999}},players[1]],event.gameDate),false);
 assert.equal(verifiedPlayers([],players,event.gameDate),false);
 assert.equal(Number(write(d,completeStatement(event.eventId,at,2)).changes),1);
 assert.equal(read(d,pendingStatement(feed.id,'2025-12-01')).length,0);
 assert.equal(d.prepare('SELECT count(*) AS n FROM player_game_stats').get().n,2);
 assert.equal(d.prepare('SELECT count(*) AS n FROM athletes').get().n,2);
 assert.equal(d.prepare('SELECT count(*) AS n FROM teams').get().n,2);
 d.close();
});
test('unsupported or partial stats remain incomplete and receipts do not duplicate',()=>{
 const d=db();
 for(const s of gameStatements(event,feed))write(d,s);
 write(d,stateStatement(event.eventId,'UNSUPPORTED_BOXSCORE',at));
 assert.equal(read(d,pendingStatement(feed.id,'2025-12-01')).length,1);
 const s=receiptStatement('run1',feed.id,event.gameDate,at,'OK',1,1,0);
 assert.equal(Number(write(d,s).changes),1);
 assert.equal(Number(write(d,s).changes),0);
 assert.throws(()=>playerStatements(event,feed,[],summaryUrl(feed,event),at));
 assert.throws(()=>playerStatements(event,feed,[...players,...players],summaryUrl(feed,event),at));
 d.close();
});

test('one-sided boxscore cannot be certified complete',()=>{
 for(const index of [0,1]){
  const one=structuredClone(box);one.boxscore.players=[one.boxscore.players[index]];
  const result=normalizeBoxScore(one,event,feed);
  assert.equal(result.status,'PARTIAL');
  assert.deepEqual(result.missingTeams,[index===0?event.away.id:event.home.id]);
 }
 const empty=structuredClone(box);empty.boxscore.players[1].statistics[0].athletes=[];
 assert.equal(normalizeBoxScore(empty,event,feed).status,'PARTIAL');
 const unusable=structuredClone(box);unusable.boxscore.players[1].statistics[0].athletes[0].stats=['-','-','-','-'];
 assert.equal(normalizeBoxScore(unusable,event,feed).status,'PARTIAL');
 assert.equal(normalizeBoxScore({...box,boxscore:{players:[]}},event,feed).status,'NO_PLAYER_STATS');
 assert.deepEqual(normalizeBoxScore(box,event,feed).missingTeams,[]);
});

test('basketball player points must reconcile to both persisted final scores',()=>{
 assert.equal(normalizeBoxScore(box,event,feed).status,'OK');
 for(const side of ['home','away']){
  const wrong={...event,[side]:{...event[side],score:event[side].score+1}};
  assert.equal(normalizeBoxScore(box,wrong,feed).status,'SCORE_MISMATCH');
  const missing={...event,[side]:{...event[side],score:null}};
  assert.equal(normalizeBoxScore(box,missing,feed).status,'SCORE_UNVERIFIED');
 }
 for(const points of ['-','-1','25.5']){
  const changed=structuredClone(box);
  changed.boxscore.players[0].statistics[0].athletes[0].stats[0]=points;
  assert.equal(normalizeBoxScore(changed,event,feed).status,'SCORE_UNVERIFIED');
 }
 const changed=structuredClone(box);changed.boxscore.players[0].statistics[0].athletes[0].stats[0]='24';
 assert.equal(normalizeBoxScore(changed,event,feed).status,'SCORE_MISMATCH');
 const d=db();
 for(const s of gameStatements(event,feed))write(d,s);
 for(const status of ['SCORE_UNVERIFIED','SCORE_MISMATCH']){
  write(d,stateStatement(event.eventId,status,at));
  assert.equal(read(d,pendingStatement(feed.id,'2025-12-01')).length,1);
 }
 d.close();
});

test('soccer full-time results retain zero goals and update previously incomplete events',()=>{
 const soccer=FEEDS.find(f=>f.id==='soccer-epl');
 const fixture=structuredClone(raw);
 fixture.status.type={name:'STATUS_FULL_TIME',completed:true,state:'post'};
 fixture.competitions[0].competitors[0].score='0';
 fixture.competitions[0].competitors[1].score='0';
 const final=normalizeEvent(fixture,soccer,event.gameDate,at);
 assert.equal(final.completed,true);
 assert.equal(final.status,'STATUS_FINAL');
 assert.equal(final.home.score,0);
 assert.equal(final.away.score,0);
 const d=db();
 for(const s of gameStatements({...final,completed:false,status:'STATUS_FULL_TIME',home:{...final.home,score:null},away:{...final.away,score:null}},soccer))write(d,s);
 for(const s of gameStatements(final,soccer))write(d,s);
 const persisted=d.prepare('SELECT completed,home_score,away_score FROM warehouse_game_evidence').get();
 assert.equal(persisted.completed,1);
 assert.equal(persisted.home_score,0);
 assert.equal(persisted.away_score,0);
 assert.equal(d.prepare('SELECT status FROM events').get().status,'STATUS_FINAL');
 assert.equal(read(d,pendingStatement(soccer.id,'2025-12-01')).length,1);
 for(const s of gameStatements(final,soccer))assert.equal(Number(write(d,s).changes),0);
 d.close();
});
test('soccer full-time certification rejects ambiguous or incomplete results',()=>{
 const soccer=FEEDS.find(f=>f.id==='soccer-epl');
 const fixture=structuredClone(raw);
 fixture.status.type={name:'STATUS_FULL_TIME',completed:true,state:'post'};
 assert.equal(normalizeEvent(fixture,feed,event.gameDate,at).completed,false);
 for(const type of [
  {name:'STATUS_FULL_TIME',completed:false,state:'post'},
  {name:'STATUS_FULL_TIME',completed:true,state:'in'},
  {name:'STATUS_FINAL_PEN',completed:true,state:'post'},
  {name:'STATUS_FINAL_AET',completed:true,state:'post'},
  {name:'STATUS_CANCELED',completed:true,state:'post'}]){
  const candidate={...fixture,status:{type}};
  assert.equal(normalizeEvent(candidate,soccer,event.gameDate,at).completed,false);
 }
 fixture.competitions[0].competitors[0].score='';
 const missing=normalizeEvent(fixture,soccer,event.gameDate,at);
 assert.equal(missing.completed,false);
 assert.equal(missing.status,'FINAL_UNVERIFIED');
});
test('soccer boxscore status uses the same sport-specific final gate',()=>{
 const soccer=FEEDS.find(f=>f.id==='soccer-epl');
 const fixture=structuredClone(raw);
 fixture.status.type={name:'STATUS_FULL_TIME',completed:true,state:'post'};
 const match=normalizeEvent(fixture,soccer,event.gameDate,at);
 const summary=structuredClone(box);
 summary.header.competitions[0].status=fixture.status;
 assert.equal(normalizeBoxScore(summary,match,soccer).status,'OK');
 assert.equal(normalizeBoxScore(summary,event,feed).status,'FINAL_UNVERIFIED');
 summary.header.competitions[0].status={type:{name:'STATUS_FINAL_PEN',completed:true,state:'post'}};
 assert.equal(normalizeBoxScore(summary,match,soccer).status,'FINAL_UNVERIFIED');
});

test('accepted final score correction invalidates prior player verification without deleting rows',()=>{
 const d=db();
 try{
  for(const s of gameStatements(event,feed))write(d,s);
  for(const s of playerStatements(event,feed,players,summaryUrl(feed,event),at))write(d,s);
  assert.equal(Number(write(d,completeStatement(event.eventId,at,2)).changes),1);
  const later='2026-12-01T15:00:00.000Z';
  for(const s of gameStatements({...event,observedAt:later},feed))write(d,s);
  assert.equal(d.prepare('SELECT stats_state FROM warehouse_game_evidence').get().stats_state,'COMPLETE');
  const correction={...event,observedAt:later,home:{...event.home,score:26}};
  for(const s of gameStatements(correction,feed))write(d,s);
  const row=d.prepare('SELECT stats_state,stats_attempted_at,player_count,home_score FROM warehouse_game_evidence').get();
  assert.equal(row.stats_state,'PENDING');
  assert.equal(row.stats_attempted_at,null);
  assert.equal(row.player_count,0);
  assert.equal(row.home_score,26);
  assert.equal(read(d,pendingStatement(feed.id,'2025-12-01')).length,1);
  assert.equal(d.prepare('SELECT count(*) AS n FROM player_game_stats').get().n,2);
  for(const s of gameStatements(event,feed))write(d,s);
  assert.equal(d.prepare('SELECT home_score FROM warehouse_game_evidence').get().home_score,26);
  assert.equal(Number(write(d,completeStatement(event.eventId,at,2)).changes),0);
 }finally{d.close();}
});

test('conflicting player stats are quarantined rather than overwritten',()=>{
 const conflict=structuredClone(box);
 const group=conflict.boxscore.players[0].statistics[0];
 group.athletes.push({...group.athletes[0],stats:['25','9','5','32:30','10-16','3-7']});
 const result=normalizeBoxScore(conflict,event,feed);
 assert.equal(result.status,'PARTIAL');
 assert.ok(result.conflictingStats>0);
 const duplicate=structuredClone(box);
 duplicate.boxscore.players[0].statistics[0].athletes.push(structuredClone(duplicate.boxscore.players[0].statistics[0].athletes[0]));
 assert.equal(normalizeBoxScore(duplicate,event,feed).status,'OK');
});
test('unusable participating player rows cannot silently disappear',()=>{
 const incomplete=structuredClone(box);
 const group=incomplete.boxscore.players[0].statistics[0];
 group.athletes.push({athlete:{id:'99',displayName:'Missing Athlete'},stats:['-','-','-','-','-','-']});
 const result=normalizeBoxScore(incomplete,event,feed);
 assert.equal(result.status,'PARTIAL');
 assert.equal(result.missingPlayerStats,1);
 assert.equal(result.players.length,2);
 const badShooting=structuredClone(box);
 badShooting.boxscore.players[0].statistics[0].athletes[0].stats[4]='11-10';
 assert.equal(normalizeBoxScore(badShooting,event,feed).status,'PARTIAL');
});

test('collector stops before additional requests and periodically refreshes storage evidence',()=>{
 const start=Date.parse(at),state={startedAt:start,checkedAt:start,now:start,writeBatchesSinceCheck:0};
 assert.equal(collectionCheckpoint(state),'CONTINUE');
 assert.equal(collectionCheckpoint({...state,now:start+299999,writeBatchesSinceCheck:49}),'CONTINUE');
 assert.equal(collectionCheckpoint({...state,now:start+300000}),'RECHECK_CAPACITY');
 assert.equal(collectionCheckpoint({...state,writeBatchesSinceCheck:50}),'RECHECK_CAPACITY');
 assert.equal(collectionCheckpoint({...state,now:start+900000}),'STOP_RUNTIME');
 assert.throws(()=>collectionCheckpoint({...state,checkedAt:start+1}),/INVALID_COLLECTION_CHECKPOINT/);
 assert.throws(()=>collectionCheckpoint({...state,writeBatchesSinceCheck:-1}),/INVALID_COLLECTION_CHECKPOINT/);
});

test('warehouse source readiness never treats scoreboard registration as player approval',()=>{
 const feeds=FEEDS.slice(0,2),approved=new Set(feeds.map(f=>f.scoreSource));
 const r=warehouseSourceReadiness(feeds,approved);
 assert.equal(r.approvedScoreboards,2);assert.equal(r.approvedPlayerSources,0);
 assert.equal(r.playerCollectionStatus,'NO_APPROVED_PLAYER_SOURCES');
 assert.deepEqual(r.missingPlayerSources,feeds.map(f=>f.statSource));
 assert.equal(r.sourceRightsIndependentlyVerified,false);
 approved.add(feeds[0].statSource);
 assert.equal(warehouseSourceReadiness(feeds,approved).playerCollectionStatus,'PARTIAL_PLAYER_SOURCE_APPROVAL');
 approved.add(feeds[1].statSource);
 assert.equal(warehouseSourceReadiness(feeds,approved).playerCollectionStatus,'PLAYER_SOURCES_REGISTERED');
});
