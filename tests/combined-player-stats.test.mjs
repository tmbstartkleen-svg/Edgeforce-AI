import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {canonicalCombination,inferCombination,combinedStatValue as value,playerStatValue,addDerivedCombinations,describeCombinedHistory as describe} from '../src/lib/intelligence-core/combined-player-stats.mjs';
const now=Date.parse('2026-11-30T04:00:00Z');
test('PRA, PR, PA, RA and stocks use same-game components',()=>{
 const s={PTS:20,REB:8,AST:7,STL:1,BLK:2};
 assert.equal(value(s,'PRA'),35);assert.equal(value(s,'points + rebounds'),28);assert.equal(value(s,'PA'),27);assert.equal(value(s,'RA'),15);assert.equal(value(s,'stocks'),3);
 assert.equal(inferCombination('Average points + rebounds + assists in last 10 games?'),'pra');
 assert.equal(inferCombination('rebounds and assists over 12.5'),'reboundsassists');
 assert.equal(canonicalCombination('player_points_rebounds_assists'),'pra');
 assert.equal(playerStatValue(s,'points'),20);
});
test('no missing component, inconsistent aliases or standalone combo fallback',()=>{
 assert.equal(value({points:20,rebounds:8,pra:35},'pra'),undefined);
 assert.equal(value({points:20,rebounds:8,assists:null},'pra'),undefined);
 assert.equal(value({points:20,pts:21,rebounds:8,assists:7},'pra'),undefined);
 assert.equal(value({points:20,rebounds:8,assists:7,pra:34},'pra'),undefined);
 assert.equal(value({points:0,rebounds:0,assists:0},'pra'),0);
 assert.equal(addDerivedCombinations({pra:30}).pra,undefined);
});
const game=(i,stats)=>({eventId:'e'+i,source:'p',completed:true,statDate:new Date(now-(i+1)*86400000).toISOString(),observedAt:new Date(now-i*86400000).toISOString(),stats});
test('covariance uses aligned vectors: positive correlation increases combined variance',()=>{
 const rows=[game(0,{points:10,rebounds:1}),game(1,{points:20,rebounds:2}),game(2,{points:30,rebounds:3})];
 const r=describe(rows,'PR',now);
 assert.equal(r.pairedGames,3);assert.equal(r.mean,22);assert.equal(r.covariance[0][1],10);assert.equal(r.sampleVariance,121);assert.equal(r.modelProbability,null);
});
test('negative correlation can reduce combined variance; incomplete games are not padded',()=>{
 const rows=[game(0,{points:10,rebounds:30}),game(1,{points:20,rebounds:20}),game(2,{points:30,rebounds:10}),game(3,{points:50})];
 const r=describe(rows,'PR',now);assert.equal(r.pairedGames,3);assert.equal(r.missingGames,1);assert.equal(r.sampleVariance,0);
 assert.equal(describe(rows.slice(2),'PR',now).status,'INSUFFICIENT_PAIRED_HISTORY');
});
test('research, empirical bootstrap and hit rate share the same resolver',()=>{
 const read=p=>readFileSync(new URL('../src/lib/'+p,import.meta.url),'utf8');
 for(const p of ['playerPropResearch.ts','playerPropMonteResearch.ts','playerStatHitRate.ts'])assert.match(read(p),/playerStatValue\(g.stats,stat\)/);
 assert.match(read('playerFeatureFrames.ts'),/inferCombination\(text\)/);
 assert.match(read('playerWarehouse.ts'),/addDerivedCombinations\(row.stats\)/);
});

test('combination parser accepts all six PRA orders and Oxford comma without matching unrelated words',()=>{
 for(const q of ['points + rebounds + assists','points and assists and rebounds','rebounds / points / assists','rebounds & assists & points','assists, points, and rebounds','assists, rebounds, points']){
  assert.equal(inferCombination('Average '+q+' last 10 games?'),'pra',q);
 }
 assert.equal(inferCombination('Average points last 10 games against the rebounds leader?'),undefined);
 assert.equal(inferCombination('blocks + steals over 2.5'),'stealsblocks');
 assert.equal(playerStatValue({points:20},'constructor'),undefined);
 assert.equal(playerStatValue({points:20},''),undefined);
 assert.equal(playerStatValue('invalid','points'),undefined);
});
