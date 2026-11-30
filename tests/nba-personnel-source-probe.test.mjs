import test from 'node:test';import assert from 'node:assert/strict';
import {projectBoxScore,projectInjuries,probeNbaPersonnel} from '../src/lib/intelligence-core/nba-personnel-source-probe.mjs';
const fixture={eventId:'1',homeId:'2',awayId:'3',startAt:'2026-11-29T20:00:00Z'},observed='2026-11-30T12:00:00Z';
const body=()=>({header:{id:'1',competitions:[{status:{type:{name:'STATUS_FINAL',completed:true}},competitors:[{homeAway:'home',team:{id:'2'}},{homeAway:'away',team:{id:'3'}}]}]},boxscore:{players:[{team:{id:'2'},statistics:[{labels:['MIN','PTS','REB','AST'],athletes:[{athlete:{id:'11'},didNotPlay:false,stats:['30','21','4','5']},{athlete:{id:'12'},didNotPlay:true,stats:[]}]}]},{team:{id:'3'},statistics:[{labels:['MIN','PTS'],athletes:[{athlete:{id:'13'},stats:['0','0']}]}]}]}});
test('explicit final score identity and participation are required',()=>{
 const r=projectBoxScore(body(),fixture,observed);assert.equal(r.ok,true);assert.deepEqual(r.records.map(x=>x.participation),['PLAYED','DNP','UNKNOWN']);assert.equal(r.records[0].stats.PTS,21);assert.deepEqual(r.records[1].stats,{});
 const b=body();b.header.id='wrong';assert.equal(projectBoxScore(b,fixture,observed).ok,false);
});
test('injury report does not infer event availability',()=>{
 const r=projectInjuries({injuries:[{team:{id:'2'},injuries:[{athlete:{id:'11'},status:'Out'}]},{team:{id:'8'},injuries:[{athlete:{id:'88'},status:'Out'}]}]},['2','3'],observed);
 assert.equal(r.records.length,1);assert.equal(r.records[0].eventId,null);assert.equal(r.records[0].eventAvailabilityVerified,false);
});
test('unscoped archive cannot initiate any public request',async()=>{
 const r=await probeNbaPersonnel({archive:{},fetchImpl:async()=>{throw Error('unexpected');}});
 assert.equal(r.externalRequestAttempts,0);assert.equal(r.status,'BLOCKED');
});
