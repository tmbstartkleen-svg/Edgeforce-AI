import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {finiteStat,rawHistoryEvidence,selectHistoricalGames,summarizeRecentWindows} from '../src/lib/intelligence-core/recent-player-history.mjs';
const now=Date.parse('2026-11-30T04:00:00Z');
const game=i=>({eventId:'e'+i,source:'provider',completed:true,statDate:new Date(now-(i+1)*86400000).toISOString(),observedAt:new Date(now-i*86400000).toISOString(),stats:{points:i===0?0:10+i}});
test('missing values are not zero, explicit zero is preserved',()=>{
 for(const x of [null,undefined,'',false,[],{},'NaN','  '])assert.equal(finiteStat(x),undefined);
 assert.equal(finiteStat(0),0);assert.equal(finiteStat('0'),0);
});
test('requires matching original event, explicit completion and observation time',()=>{
 const r=rawHistoryEvidence({eventId:'e1',completed:true,sourceUrl:'https://example.com/e1',observedAt:'2026-11-29T00:00:00Z'},'e1');
 assert.equal(r.completed,true);assert.equal(rawHistoryEvidence({eventId:'e2',completed:true},'e1').completed,false);
});
test('future, uncompleted, undated and cross-provider records are not pooled',()=>{
 assert.equal(selectHistoricalGames([game(0),{...game(1),completed:false},{...game(2),observedAt:'2026-12-01T00:00:00Z'},{...game(3),statDate:'2026-11-25T00:00:00'}],now).length,1);
 assert.equal(selectHistoricalGames([game(0),{...game(1),source:'other'}],now).length,0);
});
test('identical repetitions collapse; conflicting event values are quarantined',()=>{
 const a=game(0),b=game(1);assert.equal(selectHistoricalGames([a,a,b],now).length,2);
 assert.deepEqual(selectHistoricalGames([a,{...a,stats:{points:9}},b],now).map(r=>r.eventId),['e1']);
});
test('last 3/5/10/20 windows do not replace missing recent values with older values',()=>{
 const rows=Array.from({length:20},(_,i)=>game(i));rows[1]={...rows[1],stats:{}};
 const w=summarizeRecentWindows(rows,'points',now);
 assert.equal(w[3].observed,2);assert.equal(w[3].mean,6);assert.equal(w[3].complete,false);
 assert.equal(w[5].observed,4);assert.equal(w[10].observed,9);assert.equal(w[20].observed,19);
});
test('runtime paths use strict history selection and reject legacy feature snapshots',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const w=read('src/lib/playerWarehouse.ts'),frame=read('src/lib/playerFeatureFrames.ts');
 assert.match(w,/features->>'historyEvidenceVersion'='SOURCE_DATED_V1'/);assert.match(w,/\['LAST_3',3\]/);
 assert.match(frame,/selectHistoricalGames\(games,asOf\)/);assert.match(frame,/if\(v3.length!==3\)return null/);
});
