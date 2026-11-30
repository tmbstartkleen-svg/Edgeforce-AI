/** EdgeForce V290: chronological binary-forecast calibration research.
 * A self-reported timestamp or digest is not proof of prospective availability.
 * No model promotion, executable signal, or automatic production adjustment.
 */
import {createHash} from 'node:crypto';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const prob=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const time=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):NaN;
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const flags={trainingCertified:false,calibrationEligible:false,executionEligible:false,productionPromotionEligible:false,prospectiveAvailabilityVerified:false};
const fail=(reason,extra={})=>({ok:false,reason,brier:null,logLoss:null,netRoi:null,...extra,...flags});
const losses=(p,y)=>{const q=Math.min(1-1e-12,Math.max(1e-12,p));return {brier:(p-y)**2,logLoss:-(y*Math.log(q)+(1-y)*Math.log1p(-q))};};
function metrics(rows,getP){
 let b=0,l=0;for(const r of rows){const s=losses(getP(r),r.outcome);b+=s.brier;l+=s.logLoss;}return {sampleSize:rows.length,brier:b/rows.length,logLoss:l/rows.length};
}
// Frozen payload is only a structural integrity check, not an independently timestamped commitment.
export function forecastDigest(r){
 return digest([r.sport,r.marketKey,r.eventId,r.selectionId,r.modelVersion,r.eventStartAt,r.predictionAt,r.featureAvailableAt,r.baselineAvailableAt,r.probability,r.baselineProbability,r.featureDigest,r.baselineDigest]);
}
export function auditCalibrationCohort({sport,marketKey,modelVersion,train,holdout,classification}={}){
 if(!['SYNTHETIC_FIXED_TEST_V1','UNVERIFIED_FORECAST_ARCHIVE'].includes(classification)||!id(sport)||!id(marketKey)||!id(modelVersion)||!Array.isArray(train)||!Array.isArray(holdout)||train.length>10000||holdout.length>10000)return fail('INVALID_COHORT');
 const seen=new Set();let trainLastSettlement=-Infinity,holdoutFirstPrediction=Infinity;
 for(const [role,rows] of [['train',train],['holdout',holdout]]){
  for(const r of rows){
   if(!r||r.sport!==sport||r.marketKey!==marketKey||r.modelVersion!==modelVersion||!id(r.eventId)||!id(r.selectionId)||seen.has(r.eventId)||!prob(r.probability)||!prob(r.baselineProbability)||![0,1].includes(r.outcome)||![r.featureDigest,r.baselineDigest,r.settlementDigest,r.forecastDigest].every(hash)||r.forecastDigest!==forecastDigest(r))return fail('INVALID_OR_DUPLICATE_FORECAST');
   seen.add(r.eventId);
   const p=time(r.predictionAt),s=time(r.eventStartAt),f=time(r.featureAvailableAt),b=time(r.baselineAvailableAt),z=time(r.settledAt);
   if(![p,s,f,b,z].every(Number.isFinite)||f>p||b>p||p>=s||s>=z)return fail('TEMPORAL_LEAKAGE_OR_INVALID_CLOCK');
   if(role==='train')trainLastSettlement=Math.max(trainLastSettlement,z);else holdoutFirstPrediction=Math.min(holdoutFirstPrediction,p);
  }
 }
 if(train.length<200||holdout.length<100)return fail('INSUFFICIENT_INDEPENDENT_FIXTURES',{trainingGames:train.length,holdoutGames:holdout.length});
 if(trainLastSettlement>=holdoutFirstPrediction)return fail('TRAINING_SETTLEMENT_OVERLAPS_HOLDOUT');
 if(classification!=='SYNTHETIC_FIXED_TEST_V1')return fail('INDEPENDENT_PROSPECTIVE_ATTESTATION_REQUIRED',{trainingGames:train.length,holdoutGames:holdout.length,structuralChecksPassed:true});
 // Deliberately synthetic only. Fit a fixed shrinkage grid to the training cohort.
 const prior=train.reduce((n,r)=>n+r.outcome,0)/train.length;
 const weights=[0,.25,.5,.75,1];
 const adjust=(r,w)=>w*r.probability+(1-w)*prior;
 const fits=weights.map(w=>({w,...metrics(train,r=>adjust(r,w))}));
 fits.sort((a,b)=>a.brier-b.brier||a.logLoss-b.logLoss||b.w-a.w);
 const weight=fits[0].w;
 const raw=metrics(holdout,r=>r.probability),candidate=metrics(holdout,r=>adjust(r,weight)),benchmark=metrics(holdout,r=>r.baselineProbability);
 return {ok:true,reason:'SYNTHETIC_CALIBRATION_TEST_ONLY',classification,trainingGames:train.length,holdoutGames:holdout.length,trainingBaseRate:prior,selectedWeight:weight,trainingGrid:fits,holdout:{raw,candidate,benchmark},brierImproved:candidate.brier<raw.brier&&candidate.brier<benchmark.brier,logLossNonworsening:candidate.logLoss<=raw.logLoss&&candidate.logLoss<=benchmark.logLoss,netRoi:null,...flags};
}
export function assessReferenceCalibration(r){
 if(r?.schema!=='EDGEFORCE_V289_UNIFIED_REFERENCE_V1'||r.ok!==true||r.trainingEligible!==false||r.calibrationEligible!==false||r.executionEligible!==false||r.liveAvailabilityVerified!==false||r.fillEvidence!==false||!Number.isSafeInteger(r.fixtureReferences)||!Number.isSafeInteger(r.marketFixtureReferences))return fail('INVALID_REFERENCE_REPORT');
 return fail('NO_VERIFIED_PROSPECTIVE_FORECAST_COHORT',{fixtureReferences:r.fixtureReferences,marketReferenceGames:r.marketFixtureReferences,verifiedTrainingGames:0,verifiedHoldoutGames:0,requiredTrainingGames:200,requiredHoldoutGames:100});
}
