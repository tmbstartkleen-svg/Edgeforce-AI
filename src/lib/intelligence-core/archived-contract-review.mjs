/** Offline bridge between stored fixture evidence and venue-specific contract/rule reviews.
 * Hash and identifier agreement are necessary, not proof of upstream authenticity.
 * The caller must supply independently reviewed rule normalization and approved records.
 */
import {createHash} from 'node:crypto';
import {readArchivedFixtureEvidence} from './archived-fixture-evidence.mjs';
import {reviewFixtureSettlementPair} from './fixture-settlement-review.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const sha=x=>createHash('sha256').update(x,'utf8').digest('hex');
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const fixtureKey=x=>x&&JSON.stringify([x.sport,x.leagueId,x.eventId,x.homeId,x.awayId,x.neutral,time(x.startAt)]);
const KALSHI_HOSTS=new Set(['api.elections.kalshi.com','external-api.kalshi.com']);
function sourceMatches(venue,sourceUrl,contractId,sourceEventId){
 try{
  const u=new URL(sourceUrl);
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash)return false;
  if(venue==='kalshi')return KALSHI_HOSTS.has(u.hostname)&&u.pathname==='/trade-api/v2/markets/'+encodeURIComponent(contractId);
  if(venue==='polymarket_us')return u.hostname==='gateway.polymarket.us'&&u.pathname==='/v1/events/slug/'+encodeURIComponent(sourceEventId);
 }catch{}
 return false;
}
function selectMarket(venue,body,review){
 if(venue==='kalshi'){
  const m=body?.market;
  if(!m||m.ticker!==review.contractId||m.event_ticker!==review.sourceEventId||review.sourceOutcomeId!==review.polarity)return null;
  return m;
 }
 if(venue==='polymarket_us'){
  const e=body?.event;
  if(e?.slug!==review.sourceEventId||!Array.isArray(e.markets))return null;
  const markets=e.markets.filter(m=>m?.slug===review.contractId);
  if(markets.length!==1||!Array.isArray(markets[0].marketSides))return null;
  const sides=markets[0].marketSides.filter(s=>(typeof s?.id==='string'||Number.isSafeInteger(s?.id))&&String(s.id)===review.sourceOutcomeId&&s.identifier===review.contractId&&typeof s.long==='boolean');
  if(sides.length!==1)return null;
  // Long/short is not automatically an outcome proposition; reviewer must bind the raw side.
  if(sides[0].long!==review.sourceSideLong)return null;
  return markets[0];
 }
 return null;
}
function ruleText(m,fields){
 if(!Array.isArray(fields)||!fields.length||fields.length>8||new Set(fields).size!==fields.length)return null;
 const entries=[];
 for(const field of fields){
  if(typeof field!=='string'||!/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(field)||!Object.hasOwn(m,field)||typeof m[field]!=='string'||!m[field].trim())return null;
  entries.push([field,m[field]]);
 }
 return JSON.stringify(entries);
}
function validateVenue(archive,review,fixture,{now,maxAgeMs}){
 const fail=reason=>({ok:false,reason});
 if(!archive||!review||!['kalshi','polymarket_us'].includes(review.venue)||archive.venue!==review.venue||![review.contractId,review.sourceEventId,review.sourceOutcomeId,review.reviewId].every(id))return fail('INVALID_VENUE_REVIEW');
 if(!sourceMatches(review.venue,archive.sourceUrl,review.contractId,review.sourceEventId))return fail('VENUE_SOURCE_URL_MISMATCH');
 const observed=time(archive.observedAt),reviewed=time(review.reviewedAt);
 if(!Number.isFinite(observed)||!Number.isFinite(reviewed)||observed>reviewed||reviewed>now||now-observed>maxAgeMs)return fail('STALE_OR_UNORDERED_VENUE_EVIDENCE');
 if(typeof archive.rawJson!=='string'||Buffer.byteLength(archive.rawJson,'utf8')>1000000||sha(archive.rawJson)!==archive.payloadSha256||archive.payloadSha256!==review.rulesEvidenceSha256)return fail('VENUE_PAYLOAD_HASH_MISMATCH');
 let body;try{body=JSON.parse(archive.rawJson)}catch{return fail('INVALID_VENUE_JSON')}
 const market=selectMarket(review.venue,body,review);
 if(!market)return fail('VENUE_CONTRACT_EVENT_OR_OUTCOME_MISMATCH');
 const text=ruleText(market,review.ruleFields);
 if(!text||sha(text)!==review.ruleTextSha256)return fail('RULE_TEXT_HASH_MISMATCH');
 if(fixtureKey(review.fixture)!==fixtureKey(fixture.fixture)||review.fixtureEvidenceSha256!==fixture.fixtureEvidenceSha256)return fail('ARCHIVED_FIXTURE_REVIEW_MISMATCH');
 return {ok:true,review,venuePayloadSha256:archive.payloadSha256,ruleTextSha256:review.ruleTextSha256};
}
export function reviewArchivedContractPair({fixtureRow,registrations,leftArchive,leftReview,rightArchive,rightReview,now=Date.now(),maxAgeMs=86400000}={}){
 const fail=(reason,detail)=>({ok:false,reason,detail,consistent:false,sourceAuthenticityCertified:false,settlementEquivalenceCertified:false,executionEligible:false,ordersPlaced:0});
 const fixture=readArchivedFixtureEvidence(fixtureRow,registrations,{now,maxAgeMs});
 if(!fixture.ok)return fail('FIXTURE_EVIDENCE_REJECTED',fixture.reason);
 const a=validateVenue(leftArchive,leftReview,fixture,{now,maxAgeMs});
 if(!a.ok)return fail('LEFT_VENUE_EVIDENCE_REJECTED',a.reason);
 const b=validateVenue(rightArchive,rightReview,fixture,{now,maxAgeMs});
 if(!b.ok)return fail('RIGHT_VENUE_EVIDENCE_REJECTED',b.reason);
 const pair=reviewFixtureSettlementPair(a.review,b.review,{now,maxAgeMs});
 if(!pair.consistent)return fail('PAIR_REVIEW_REJECTED',pair.reason);
 return {ok:true,reason:'ARCHIVE_AND_REVIEW_CONSISTENCY_VERIFIED',consistent:true,fixture:fixture.fixture,fixtureEvidenceSha256:fixture.fixtureEvidenceSha256,venuePayloadHashes:[a.venuePayloadSha256,b.venuePayloadSha256],ruleTextHashes:[a.ruleTextSha256,b.ruleTextSha256],sourceAuthenticityCertified:false,settlementEquivalenceCertified:false,executionEligible:false,ordersPlaced:0};
}
