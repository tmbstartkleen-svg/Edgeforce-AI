import test from 'node:test';import assert from 'node:assert/strict';
import {reviewFixtureSettlementPair as review} from '../src/lib/intelligence-core/fixture-settlement-review.mjs';
const now=Date.parse('2026-11-29T20:00:00Z');
const fixture={sport:'soccer',leagueId:'eng.1',eventId:'fixture-1',homeId:'home-1',awayId:'away-1',neutral:false,startAt:'2026-11-29T22:00:00Z'};
const rules={scope:'MATCH_WINNER',period:'REGULATION',outcomeRule:'HOME_WIN',overtimeRule:'EXCLUDED',drawRule:'NO',voidRule:'REFUND',postponementRule:'VOID_24H',resolutionAuthority:'APPROVED_OFFICIAL_RESULT',payoutCurrency:'USD',payoutUnits:'1'};
const left={venue:'kalshi',contractId:'ticker1',sourceEventId:'k-event',outcomeId:'HOME_WIN',polarity:'YES',fixture,rules,reviewId:'review-k',reviewed:true,reviewedAt:'2026-11-29T19:00:00Z',rulesEvidenceSha256:'a'.repeat(64),fixtureEvidenceSha256:'b'.repeat(64)};
const right={...left,venue:'polymarket_us',contractId:'token2',sourceEventId:'p-event',reviewId:'review-p',rulesEvidenceSha256:'c'.repeat(64)};
test('matching reviewed records remain research only and accept equivalent timezone offsets',()=>{
 const r=review(left,{...right,fixture:{...fixture,startAt:'2026-11-29T17:00:00-05:00'}},{now});
 assert.equal(r.consistent,true);assert.equal(r.executionEligible,false);assert.equal(r.settlementEquivalenceCertified,false);assert.equal(r.sourceEvidenceAuthenticityCertified,false);
});
test('different fixtures, league, orientation, neutral status and rematch time reject',()=>{
 for(const change of [{leagueId:'other'},{eventId:'fixture-2'},{homeId:fixture.awayId,awayId:fixture.homeId},{neutral:true},{startAt:'2026-11-30T22:00:00Z'}]){
  assert.equal(review(left,{...right,fixture:{...fixture,...change}},{now}).reason,'CANONICAL_FIXTURE_MISMATCH');
 }
});
test('draw, extra time, void, postponement, payout and resolution rules must agree',()=>{
 for(const [key,value] of [['drawRule','VOID'],['overtimeRule','INCLUDED'],['voidRule','LOSS'],['postponementRule','VOID_48H'],['resolutionAuthority','OTHER']]){
  assert.equal(review(left,{...right,rules:{...rules,[key]:value}},{now}).reason,'SETTLEMENT_RULE_MISMATCH');
 }
 assert.equal(review(left,{...right,rules:{...rules,payoutUnits:'2'}},{now}).consistent,false);
});
test('no review, stale/future review, missing evidence, or wrong proposition cannot qualify',()=>{
 for(const change of [{reviewed:false},{reviewedAt:'2026-11-27T19:00:00Z'},{reviewedAt:'2026-11-30T00:00:00Z'},{rulesEvidenceSha256:''},{reviewedAt:'2026-11-29T19:00:00'}])assert.equal(review(left,{...right,...change},{now}).consistent,false);
 assert.equal(review(left,{...right,outcomeId:'AWAY_WIN'},{now}).reason,'OUTCOME_PROPOSITION_MISMATCH');
 assert.equal(review(left,{...right,polarity:'NO'},{now}).reason,'OUTCOME_PROPOSITION_MISMATCH');
 assert.equal(review(left,left,{now}).reason,'DISTINCT_VENUES_REQUIRED');
});
