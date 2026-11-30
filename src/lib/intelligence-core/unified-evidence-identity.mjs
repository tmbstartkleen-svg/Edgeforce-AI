/** EdgeForce V289: join dated reference artifacts at explicit identity grain.
 * No production persistence, order routing, as-of training or live model eligibility.
 */
import {validateManifest} from './resumable-fixture-manifest.mjs';
import {reviewPersonnel} from './personnel-review.mjs';
const id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const fail=reason=>({ok:false,reason,executionEligible:false,calibrationEligible:false,liveAvailabilityVerified:false});
const referenceFlags={executionEligible:false,calibrationEligible:false,liveAvailabilityVerified:false,fillEvidence:false};
export function integrateReferenceEvidence({manifest,actionArchive,marketArchive,personnelArchive=null}={}){
 let latest;try{latest=validateManifest(manifest);}catch{return fail('INVALID_FIXTURE_MANIFEST');}
 if(actionArchive?.schema!=='V280_BASKETBALL_ACTION_PROBE_V1'||actionArchive.executionEligible!==false||actionArchive.calibrationEligible!==false||!Array.isArray(actionArchive.results)||actionArchive.results.length>4)return fail('INVALID_ACTION_ARCHIVE');
 if(marketArchive?.schema!=='V281_PUBLIC_MARKET_HISTORY_PROBE_V1'||marketArchive.reason!=='HISTORICAL_PRICE_REFERENCE_CAPTURED'||marketArchive.executionEligible!==false||marketArchive.calibrationEligible!==false||marketArchive.venue!=='POLYMARKET_GLOBAL'||marketArchive.marketIdentityCertified!==false||!Array.isArray(marketArchive.observations)||marketArchive.observations.length!==2)return fail('INVALID_MARKET_ARCHIVE');
 const fixtures=new Map();
 for(const a of latest.values())for(const f of a.capture.fixtures){
  const k=f.sport+':'+f.providerEventId;
  const identity=JSON.stringify([f.providerCompetitionId,f.startAt,f.homeId,f.awayId]);
  if(fixtures.has(k)&&fixtures.get(k).identity!==identity)return fail('CONFLICTING_FIXTURE_IDENTITY');
  fixtures.set(k,{f,identity});
 }
 const joined=[],actionsByGame=new Map(),seen=new Set();let actions=0,playerActionReferences=0,distinctPlayerReferences=0;
 for(const g of actionArchive.results){
  if(!g.ok)continue;
  const k=g.sport+':'+g.eventId,f=fixtures.get(k)?.f;
  if(!f||seen.has(k)||g.finalScoreReconciles!==true||!hash(g.rawResponseSha256)||g.executionEligible!==false||g.calibrationEligible!==false||!Array.isArray(g.actions)||g.actions.length>2500)return fail('UNVERIFIED_ACTION_FIXTURE');
  seen.add(k);const playMap=new Map(),players=new Set();let playerActions=0;
  for(const p of g.actions){
   if(p.eventId!==g.eventId||!id(p.playId)||playMap.has(p.playId)||!Array.isArray(p.playerIds)||p.playerIds.some(x=>!id(x))||new Set(p.playerIds).size!==p.playerIds.length||p.playerStatDeltas!==null||p.teamId!==null&&![f.homeId,f.awayId].includes(p.teamId))return fail('ACTION_IDENTITY_MISMATCH');
   playMap.set(p.playId,p);if(p.playerIds.length)playerActions++;p.playerIds.forEach(x=>players.add(x));
  }
  actions+=playMap.size;playerActionReferences+=playerActions;distinctPlayerReferences+=players.size;
  actionsByGame.set(k,playMap);
  joined.push({fixtureKey:k,sport:f.sport,eventId:f.providerEventId,homeId:f.homeId,awayId:f.awayId,actionReferences:playMap.size,playerActionReferences:playerActions,distinctPlayerIdsWithinFixture:players.size,verifiedPlayerStatDeltas:0,marketContracts:0,priceReferences:0,matchedActionPricePairs:0,...referenceFlags});
 }
 const marketKey='nba:'+marketArchive.eventId,marketGame=joined.find(x=>x.fixtureKey===marketKey),plays=actionsByGame.get(marketKey);
 if(!marketGame||!plays)return fail('MARKET_FIXTURE_UNMATCHED');
 const contracts=new Set(),outcomes=new Set();
 for(const s of marketArchive.observations){
  if(typeof s.contractId!=='string'||!/^\d{1,78}$/.test(s.contractId)||contracts.has(s.contractId)||typeof s.outcome!=='string'||!s.outcome||outcomes.has(s.outcome)||!Array.isArray(s.points)||s.points.length>5000||s.alignment?.ok!==true||s.alignment.executionEligible!==false||!Array.isArray(s.alignment.rows)||s.alignment.rows.length>2500||s.alignment.matchedActions!==s.alignment.rows.length)return fail('INVALID_CONTRACT_SERIES');
  contracts.add(s.contractId);outcomes.add(s.outcome);const byTime=new Map();
  for(const p of s.points){
   if(p.eventId!==marketArchive.eventId||p.contractId!==s.contractId||p.outcomeId!==s.outcome||p.venue!==marketArchive.venue||!hash(p.receiptSha256)||p.executable!==false||p.fillEvidence!==false||!Number.isSafeInteger(p.observedAtUnix)||p.availableNotBeforeUnix!==p.observedAtUnix||byTime.has(p.observedAtUnix)||typeof p.price!=='number'||!Number.isFinite(p.price)||p.price<0||p.price>1)return fail('INVALID_PRICE_REFERENCE');
   byTime.set(p.observedAtUnix,p);
  }
  const aligned=new Set();
  for(const row of s.alignment.rows){
   const a=plays.get(row.playId),p=byTime.get(row.marketObservedAtUnix),t=Date.parse(a?.wallClockAt)/1000;
   if(!a||!p||row.eventId!==marketArchive.eventId||row.contractId!==s.contractId||row.venue!==marketArchive.venue||row.actionWallClockAt!==a.wallClockAt||a.wallClockKind!=='PROVIDER_REPORTED_ACTION_TIME'||!Number.isFinite(t)||t<=p.availableNotBeforeUnix||t-p.availableNotBeforeUnix>60||row.lagSeconds!==t-p.availableNotBeforeUnix||row.price!==p.price||row.liveAvailabilityVerified!==false||row.fillEvidence!==false||aligned.has(row.playId))return fail('MISALIGNED_ACTION_PRICE_PAIR');
   aligned.add(row.playId);
  }
  marketGame.marketContracts++;marketGame.priceReferences+=byTime.size;marketGame.matchedActionPricePairs+=aligned.size;
 }
 let personnel={status:'NOT_PROVIDED',rosterRecords:null,playerGameRows:null,matchedTargetFixture:null,asOfFeaturesEligible:false};
 if(personnelArchive!==null){
  const r=reviewPersonnel(personnelArchive);if(!r.ok)return fail('INVALID_PERSONNEL_ARCHIVE');
  const f=fixtures.get('nba:'+personnelArchive.targetEventId)?.f;
  const matches=!!f&&personnelArchive.teamIds.includes(f.homeId)&&personnelArchive.teamIds.includes(f.awayId);
  // A later roster snapshot or final box score is not a historical as-of feature.
  personnel={status:'LOCAL_REFERENCE_ONLY',rosterRecords:r.rosterRecords,playerGameRows:r.playerGameRows,matchedTargetFixture:matches?'nba:'+personnelArchive.targetEventId:null,asOfFeaturesEligible:false};
 }
 return {ok:true,schema:'EDGEFORCE_V289_UNIFIED_REFERENCE_V1',project:'EdgeForce',classification:'RETROSPECTIVE_REFERENCE_ONLY',fixtureReferences:fixtures.size,actionFixtures:joined.length,actionReferences:actions,playerActionReferences,playerFixtureReferences:distinctPlayerReferences,marketFixtureReferences:1,priceReferences:marketGame.priceReferences,matchedActionPricePairs:marketGame.matchedActionPricePairs,personnel,joined,sharedProductionBackendCertified:false,trainingEligible:false,...referenceFlags};
}
