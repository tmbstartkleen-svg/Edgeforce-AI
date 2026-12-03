import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {historyWindow,historyReceiptQuery,planHistory,historyBatchSize,approvedRecentCoverage} from '../scripts/lib/daily-sports-backfill.mjs';
import {SCHEMA,receiptStatement} from '../scripts/lib/daily-sports-store.mjs';
const today='2026-12-02',asOf='2026-12-02T14:00:00.000Z';
const plan=(rows=[],overrides={})=>planHistory({today,asOf,retentionDays:730,rows,...overrides});
const receipt=(day,ok,lastAttempt='2026-11-29T14:00:00.000Z')=>({day,ok,lastAttempt});
test('rolling history window excludes current three-day reconciliation and stays inside retention',()=>{
 assert.deepEqual(historyWindow(today,730),{from:'2024-12-03',to:'2026-11-29'});
 assert.deepEqual(historyWindow(today,365),{from:'2025-12-03',to:'2026-11-29'});
 assert.deepEqual(plan().days,['2026-11-29','2026-11-28']);
 assert.throws(()=>historyWindow(today,731));
 assert.throws(()=>historyWindow('2026-02-30',730));
});
test('checked partitions are not repeated; failed partitions retry after cooldown without starving new dates',()=>{
 const rows=[receipt('2026-11-29',1),receipt('2026-11-28',0,'2026-12-02T13:00:00Z'),receipt('2026-11-27',0),receipt('2026-11-26',0,'2026-11-28T14:00:00Z')];
 const p=plan(rows);
 assert.deepEqual(p.days,['2026-11-26','2026-11-25']);
 assert.equal(p.checkedOk,1);
 assert.equal(p.retryEligible,2);
 assert.equal(p.attemptedWithoutOk,3);
 assert.deepEqual(plan(rows,{maxDays:1}).days,['2026-11-25']);
});
test('malformed, duplicate, out-of-window and future receipts fail closed',()=>{
 const valid=receipt('2026-11-29',1);
 for(const rows of [[valid,valid],[receipt('2026-11-30',1)],[receipt('2024-12-02',1)],[receipt('2026-11-29',2)],[receipt('2026-11-29',1,'bad')],[receipt('2026-11-29',1,'2026-12-03T00:00:00Z')]])assert.throws(()=>plan(rows),/INVALID_HISTORY_RECEIPT/);
 assert.throws(()=>plan([],{maxDays:5}));
});
test('no missing or retryable partitions means no further requests',()=>{
 const w=historyWindow(today,365),rows=[];
 for(let d=w.from;d<=w.to;d=new Date(Date.parse(d)+86400000).toISOString().slice(0,10))rows.push(receipt(d,1));
 const p=plan(rows,{retentionDays:365});
 assert.equal(p.checkedOk,362);
 assert.deepEqual(p.days,[]);
});
test('receipt query is league scoped, grouped and correctly distinguishes successful and failed attempts',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec('CREATE TABLE player_game_stats(stat_date TEXT,athlete_id TEXT)');
 for(const s of SCHEMA)db.exec(s);
 const add=(run,league,day,status,at)=>{const s=receiptStatement(run,league,day,at,status,0,0,0);db.prepare(s.sql).run(...s.params)};
 add('a','nba','2026-11-29','OK','2026-11-30T12:00:00Z');
 add('b','nba','2026-11-29','FAILED','2026-12-01T12:00:00Z');
 add('b','nba','2026-11-28','FAILED','2026-11-30T12:00:00Z');
 add('a','nfl','2026-11-27','OK','2026-11-30T12:00:00Z');
 add('b','nba','2026-11-30','OK','2026-12-01T12:00:00Z');
 const q=historyReceiptQuery('nba',historyWindow(today,730));
 const rows=db.prepare(q.sql).all(...q.params).map(x=>({...x}));
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(x=>[x.day,x.ok]),[['2026-11-29',1],['2026-11-28',0]]);
 assert.deepEqual(plan(rows).days,['2026-11-28','2026-11-27']);
 assert.throws(()=>historyReceiptQuery("nba' OR 1=1",historyWindow(today,730)));
 db.close();
});

test('adaptive historical rate grows only with verified healthy recent collection and headroom',()=>{
 const limits={games:1400,reads:200000,writes:15000};
 const healthy={games:219,reads:3300,writes:3032,limits,scoreboardsOk:true,capacityStatus:'OK'};
 assert.equal(historyBatchSize(healthy),4);
 assert.equal(historyBatchSize({...healthy,games:351}),2);
 assert.equal(historyBatchSize({...healthy,writes:3751}),2);
 assert.equal(historyBatchSize({...healthy,reads:50001}),2);
 assert.equal(historyBatchSize({...healthy,games:1400}),0);
 assert.equal(historyBatchSize({...healthy,scoreboardsOk:false}),0);
 assert.equal(historyBatchSize({...healthy,capacityStatus:'WARN'}),0);
 assert.throws(()=>historyBatchSize({...healthy,reads:-1}));
});
test('four-date planning keeps retry load bounded and prioritizes unseen days',()=>{
 assert.deepEqual(plan([],{maxDays:4}).days,['2026-11-29','2026-11-28','2026-11-27','2026-11-26']);
 const rows=[receipt('2026-11-29',0),receipt('2026-11-28',0),receipt('2026-11-27',0)];
 assert.deepEqual(plan(rows,{maxDays:4}).days,['2026-11-29','2026-11-26','2026-11-25','2026-11-24']);
});

test('unapproved scoreboards do not veto approved historical coverage',()=>{
 const feeds=[{id:'nba',scoreSource:'a'},{id:'cbb',scoreSource:'b'}];
 const days=['2026-12-01','2026-12-02'];
 const approved=new Set(['a']);
 const ok=days.map(day=>({league:'nba',day,status:'OK'}));
 const excluded=days.map(day=>({league:'cbb',day,status:'NOT_APPROVED'}));
 assert.equal(approvedRecentCoverage(feeds,days,[...ok,...excluded],approved),true);
 assert.equal(approvedRecentCoverage(feeds,days,[...ok,...excluded],new Set(['a','b'])),false);
 assert.equal(approvedRecentCoverage(feeds,days,[ok[0],...excluded],approved),false);
 assert.equal(approvedRecentCoverage(feeds,days,[...ok,ok[0]],approved),false);
 assert.equal(approvedRecentCoverage(feeds,days,[ok[0],{...ok[1],status:'PARTIAL'}],approved),false);
 assert.equal(approvedRecentCoverage(feeds,days,[...ok,...excluded],new Set()),false);
});
