/** V291: append-only forecast evidence journal. Hashes detect edits, not trusted time.
 * Research records only. No order placement, fills, or model activation.
 */
import {createHash} from 'node:crypto';
import {forecastDigest} from './chronological-calibration-evidence.mjs';
const H=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const p=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const ms=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString()===x?Date.parse(x):NaN;
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const copy=x=>JSON.parse(JSON.stringify(x));
const ZERO='0'.repeat(64);
const FLAGS={executionEligible:false,calibrationEligible:false,prospectiveAvailabilityVerified:false,fillEvidence:false,productionPromotionEligible:false};
const fail=(reason,details={})=>({...details,ok:false,reason,brier:null,logLoss:null,netRoi:null,...FLAGS});
const key=r=>JSON.stringify([r.sport,r.marketKey,r.eventId,r.selectionId,r.modelVersion]);
const cohortKey=r=>JSON.stringify([r.sport,r.marketKey,r.eventId,r.modelVersion]);
function validForecast(r){
 if(!r||![r.sport,r.marketKey,r.eventId,r.selectionId,r.modelVersion].every(id)||!p(r.probability)||!p(r.baselineProbability)||![r.featureDigest,r.baselineDigest,r.forecastDigest].every(H)||r.forecastDigest!==forecastDigest(r))return false;
 if(!['eventStartAt','predictionAt','featureAvailableAt','baselineAvailableAt'].every(k=>Number.isFinite(ms(r[k]))))return false;
 if('outcome' in r||'settledAt' in r||'settlementDigest' in r)return false;
 return ms(r.featureAvailableAt)<=ms(r.predictionAt)&&ms(r.baselineAvailableAt)<=ms(r.predictionAt)&&ms(r.predictionAt)<ms(r.eventStartAt);
}
function recordDigest(r){return sha([r.sequence,r.previousHash,r.recordedAt,r.kind,r.payload]);}
export function createForecastJournal(){
 return {schema:'EDGEFORCE_V291_FORECAST_JOURNAL_V1',classification:'LOCAL_REFERENCE_ONLY',records:[],headHash:ZERO,...FLAGS};
}
function validate(j){
 if(j?.schema!=='EDGEFORCE_V291_FORECAST_JOURNAL_V1'||j.classification!=='LOCAL_REFERENCE_ONLY'||Object.entries(FLAGS).some(([k,v])=>j[k]!==v)||!Array.isArray(j.records)||j.records.length>20000)throw Error('INVALID_JOURNAL');
 let last=ZERO,previousTime=-Infinity;const forecasts=new Map(),settlements=new Map(),cohorts=new Set();
 for(let i=0;i<j.records.length;i++){
  const r=j.records[i],t=ms(r?.recordedAt);
  if(!r||r.sequence!==i+1||r.previousHash!==last||!H(r.recordHash)||r.recordHash!==recordDigest(r)||!Number.isFinite(t)||t<previousTime)throw Error('JOURNAL_CHAIN_OR_CLOCK_INVALID');
  const v=r.payload;
  if(r.kind==='FORECAST'){
   if(!validForecast(v)||t<ms(v.predictionAt)||t>=ms(v.eventStartAt)||forecasts.has(key(v))||cohorts.has(cohortKey(v)))throw Error('INVALID_OR_DUPLICATE_FORECAST');
   forecasts.set(key(v),{forecast:v,recordHash:r.recordHash,recordedAt:r.recordedAt});cohorts.add(cohortKey(v));
  }else if(r.kind==='SETTLEMENT'){
   if(!v||![v.sport,v.marketKey,v.eventId,v.selectionId,v.modelVersion].every(id)||!H(v.forecastRecordHash)||!H(v.settlementDigest)||![0,1].includes(v.outcome)||!Number.isFinite(ms(v.settledAt)))throw Error('INVALID_SETTLEMENT');
   const f=forecasts.get(key(v));
   if(!f||f.recordHash!==v.forecastRecordHash||settlements.has(key(v))||ms(v.settledAt)<=ms(f.forecast.eventStartAt)||ms(v.settledAt)>t)throw Error('SETTLEMENT_WITHOUT_MATCHING_PRIOR_FORECAST');
   settlements.set(key(v),v);
  }else throw Error('UNKNOWN_RECORD_KIND');
  last=r.recordHash;previousTime=t;
 }
 if(j.headHash!==last)throw Error('HEAD_HASH_MISMATCH');
 return {forecasts,settlements};
}
function append(j,kind,payload,recordedAt){
 validate(j);
 if(j.records.length>=20000)throw Error('JOURNAL_FULL');
 const r={sequence:j.records.length+1,previousHash:j.headHash,recordedAt,kind,payload:copy(payload)};
 r.recordHash=recordDigest(r);
 const next={...copy(j),records:[...copy(j.records),r],headHash:r.recordHash};
 validate(next);return next;
}
export function recordForecast(j,forecast,recordedAt){return append(j,'FORECAST',forecast,recordedAt);}
export function recordSettlement(j,settlement,recordedAt){return append(j,'SETTLEMENT',settlement,recordedAt);}
export function summarizeForecastJournal(j){
 try{
  const {forecasts,settlements}=validate(j);
  const cohorts=new Map();
  for(const [k,{forecast:f}] of forecasts){
   const name=JSON.stringify([f.sport,f.marketKey,f.modelVersion]);const a=cohorts.get(name)??{sport:f.sport,marketKey:f.marketKey,modelVersion:f.modelVersion,recorded:0,settled:0,unsettled:0};
   a.recorded++;if(settlements.has(k))a.settled++;else a.unsettled++;cohorts.set(name,a);
  }
  return {ok:true,classification:'LOCAL_REFERENCE_ONLY',forecastRecords:forecasts.size,settlementRecords:settlements.size,unsettledRecords:forecasts.size-settlements.size,headHash:j.headHash,cohorts:[...cohorts.values()],independentTimeAttestationVerified:false,verifiedTrainingGames:0,verifiedHoldoutGames:0,brier:null,logLoss:null,netRoi:null,...FLAGS};
 }catch(e){return fail(String(e.message??'INVALID_JOURNAL'));}
}
export function assessProspectiveReadiness({calibrationReport,manifestSummary}={}){
 if(calibrationReport?.reason!=='NO_VERIFIED_PROSPECTIVE_FORECAST_COHORT'||calibrationReport.prospectiveAvailabilityVerified!==false||calibrationReport.calibrationEligible!==false||calibrationReport.verifiedTrainingGames!==0||calibrationReport.verifiedHoldoutGames!==0||!Number.isSafeInteger(manifestSummary?.after?.distinctFixtureReferences)||manifestSummary.after.completeCoverageVerified!==false)return fail('UNVERIFIED_SOURCE_REPORTS');
 return fail('NO_ATTESTED_PROSPECTIVE_RECORDS_OR_BOOK_REPLAY',{historicalFixtureReferences:manifestSummary.after.distinctFixtureReferences,verifiedTrainingGames:0,verifiedHoldoutGames:0,verifiedPaperRoundTrips:0,verifiedFillEvidence:false,localJournalFormatImplemented:true});
}
