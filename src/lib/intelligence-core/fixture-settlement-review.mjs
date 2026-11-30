/** Research-only validation of explicit, independently reviewed contract mappings.
 * This verifies consistency of supplied records, NOT authenticity of evidence or fillability.
 * Never generate mappings from title similarity or infer canonical IDs from exchange IDs.
 */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const VENUES=['kalshi','polymarket_us'];
const FIELDS=['scope','period','outcomeRule','overtimeRule','drawRule','voidRule','postponementRule','resolutionAuthority','payoutCurrency','payoutUnits'];
const timestamp=x=>observedTimestamp(x)?Date.parse(x):NaN;
function tuple(f){return [f.sport,f.leagueId,f.eventId,f.homeId,f.awayId,f.neutral,timestamp(f.startAt)]}
function validFixture(f){
 return f&&[f.sport,f.leagueId,f.eventId,f.homeId,f.awayId].every(id)&&f.homeId!==f.awayId&&typeof f.neutral==='boolean'&&Number.isFinite(timestamp(f.startAt));
}
function validRules(r){
 return r&&FIELDS.every(k=>id(r[k]))&&r.payoutCurrency==='USD'&&r.payoutUnits==='1';
}
function validMapping(m,now,maxAgeMs){
 return m&&VENUES.includes(m.venue)&&[m.contractId,m.sourceEventId,m.outcomeId,m.reviewId].every(id)&&
  m.reviewed===true&&hash(m.rulesEvidenceSha256)&&hash(m.fixtureEvidenceSha256)&&
  validFixture(m.fixture)&&validRules(m.rules)&&
  ['YES','NO'].includes(m.polarity)&&Number.isFinite(timestamp(m.reviewedAt))&&
  timestamp(m.reviewedAt)<=now&&now-timestamp(m.reviewedAt)<=maxAgeMs;
}
export function reviewFixtureSettlementPair(left,right,{now=Date.now(),maxAgeMs=86400000}={}){
 const result=(reason,consistent=false)=>({consistent,reason,sourceEvidenceAuthenticityCertified:false,settlementEquivalenceCertified:false,executionEligible:false,ordersPlaced:0});
 if(!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)return result('INVALID_REVIEW_CLOCK');
 if(!validMapping(left,now,maxAgeMs)||!validMapping(right,now,maxAgeMs))return result('MISSING_INVALID_OR_STALE_REVIEW_EVIDENCE');
 if(left.venue===right.venue)return result('DISTINCT_VENUES_REQUIRED');
 if(JSON.stringify(tuple(left.fixture))!==JSON.stringify(tuple(right.fixture)))return result('CANONICAL_FIXTURE_MISMATCH');
 if(left.outcomeId!==right.outcomeId||left.polarity!==right.polarity)return result('OUTCOME_PROPOSITION_MISMATCH');
 if(FIELDS.some(k=>left.rules[k]!==right.rules[k]))return result('SETTLEMENT_RULE_MISMATCH');
 return result('CONSISTENT_REVIEW_RECORDS_AUTHENTICITY_UNVERIFIED',true);
}
