import test from 'node:test';import assert from 'node:assert/strict';import {joinAuthorizedSoccerMarkets} from '../src/lib/intelligence-core/soccer-market-identity-join.mjs';
const now=Date.parse('2026-10-14T20:00:00Z');
const market={id:'m1',leagueId:'eng.1',eventId:'123',sourceBook:'DraftKings',sourceProviderId:'licensed'};
const score={leagueId:'eng.1',eventId:'123',sourceApproved:true,observedAt:'2026-10-14T19:59:00Z'};
const quote={leagueId:'eng.1',eventId:'123',marketId:'m1',book:'DraftKings',providerId:'licensed',licensed:true,providerApproved:true,observedAt:'2026-10-14T19:59:00Z'};
test('requires approved fresh scoreboard and licensed matching bookmaker quote',()=>{
 const x=joinAuthorizedSoccerMarkets({markets:[market],scores:[score],quotes:[quote],now});
 assert.equal(x.approved,1);assert.equal(x.results[0].reason,'VERIFIED_EVIDENCE');
});
test('rejects missing, mismatched or stale evidence',()=>{
 assert.equal(joinAuthorizedSoccerMarkets({markets:[market],scores:[score],quotes:[],now}).approved,0);
 assert.equal(joinAuthorizedSoccerMarkets({markets:[market],scores:[{...score,observedAt:'2026-10-14T19:50:00Z'}],quotes:[quote],now}).approved,0);
 assert.equal(joinAuthorizedSoccerMarkets({markets:[market],scores:[score],quotes:[{...quote,licensed:false}],now}).approved,0);
 assert.equal(joinAuthorizedSoccerMarkets({markets:[{...market,eventId:'124'}],scores:[score],quotes:[quote],now}).approved,0);
 assert.equal(joinAuthorizedSoccerMarkets({markets:[{...market,leagueId:''}],scores:[score],quotes:[quote],now}).approved,0);
});

test('provider ID must match the quoted authorized provider',()=>{const r=joinAuthorizedSoccerMarkets({markets:[{...market,sourceProviderId:'different'}],scores:[score],quotes:[quote],now});assert.equal(r.approved,0)});

test('withheld evidence is never described as verified, even with missing IDs',()=>{
 for(const m of [{...market,sourceProviderId:'different'},{...market,sourceProviderId:undefined},{...market,sourceProviderId:null},{...market,sourceBook:''},{...market,id:''},{...market,id:'different'}]){
  const r=joinAuthorizedSoccerMarkets({markets:[m],scores:[score],quotes:[quote],now});
  assert.equal(r.approved,0);assert.equal(r.withheld,1);
  assert.equal(r.results[0].eligible,false);assert.equal(r.results[0].reason,'NO_FRESH_LICENSED_QUOTE');
 }
 const r=joinAuthorizedSoccerMarkets({markets:[null],scores:[score],quotes:[quote],now});
 assert.equal(r.results[0].reason,'MISSING_CANONICAL_FIXTURE_ID');
});
test('compound identifiers cannot collide at delimiter boundaries',()=>{
 const r=joinAuthorizedSoccerMarkets({markets:[{...market,leagueId:'a:b',eventId:'c'}],scores:[{...score,leagueId:'a',eventId:'b:c'}],quotes:[{...quote,leagueId:'a:b',eventId:'c'}],now});
 assert.equal(r.results[0].reason,'NO_FRESH_APPROVED_SCORE');
 const q=joinAuthorizedSoccerMarkets({markets:[{...market,sourceProviderId:'a',sourceBook:'b:c'}],scores:[score],quotes:[{...quote,providerId:'a:b',book:'c'}],now});
 assert.equal(q.results[0].reason,'NO_FRESH_LICENSED_QUOTE');
});
test('freshness requires explicit timezone, valid clock, and no future observations',()=>{
 for(const observedAt of ['2026-10-14T19:59:00','not-a-date','2026-10-14T20:00:01Z']){
  const r=joinAuthorizedSoccerMarkets({markets:[market],scores:[score],quotes:[{...quote,observedAt}],now});
  assert.equal(r.results[0].reason,'NO_FRESH_LICENSED_QUOTE');
 }
 assert.equal(joinAuthorizedSoccerMarkets({markets:[market],scores:[score],quotes:[{...quote,observedAt:'2026-10-14T14:59:00-05:00'}],now}).approved,1);
 assert.throws(()=>joinAuthorizedSoccerMarkets({now:NaN}),/INVALID_SOCCER_JOIN_INPUT/);
 assert.throws(()=>joinAuthorizedSoccerMarkets({maxAgeMs:Infinity}),/INVALID_SOCCER_JOIN_INPUT/);
 assert.throws(()=>joinAuthorizedSoccerMarkets({maxAgeMs:-1}),/INVALID_SOCCER_JOIN_INPUT/);
});
test('duplicate observations do not increase fixture approvals or certify inventory',()=>{
 const r=joinAuthorizedSoccerMarkets({markets:[market],scores:[score,score],quotes:[quote,quote],now});
 assert.equal(r.approved,1);assert.equal(r.fullDraftKingsInventoryCertified,false);
});

test('impossible timestamps cannot normalize into apparently fresh scoreboard or quote evidence',()=>{
 const clock=Date.parse('2026-03-01T00:01:00Z');
 const valid='2026-03-01T00:00:00Z',invalid='2026-02-29T00:00:00Z';
 const r=joinAuthorizedSoccerMarkets({markets:[market],scores:[{...score,observedAt:invalid}],quotes:[{...quote,observedAt:valid}],now:clock});
 assert.equal(r.results[0].reason,'NO_FRESH_APPROVED_SCORE');
 const q=joinAuthorizedSoccerMarkets({markets:[market],scores:[{...score,observedAt:valid}],quotes:[{...quote,observedAt:invalid}],now:clock});
 assert.equal(q.results[0].reason,'NO_FRESH_LICENSED_QUOTE');
 assert.equal(joinAuthorizedSoccerMarkets({markets:[market],scores:[{...score,observedAt:valid}],quotes:[{...quote,observedAt:valid}],now:clock}).approved,1);
});
