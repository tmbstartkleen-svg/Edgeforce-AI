/** Declared chronological holdout of sampled-price targets; not a fill or continuous-path model. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const prob=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const positive=x=>typeof x==='number'&&Number.isFinite(x)&&x>0;
const eventKey=c=>c&&[c.sport,c.leagueId,c.eventId].every(id)?JSON.stringify([c.sport,c.leagueId,c.eventId]):null;
const lane=c=>c&&[c.venue,c.sourceId,c.sport,c.leagueId,c.scope,c.outcomeRole,c.rulesFingerprint,c.priceKind].every(id)&&hash(c.rulesFingerprint)&&['BEST_BID','BEST_ASK','REFERENCE_PRICE'].includes(c.priceKind)?JSON.stringify([c.venue,c.sourceId,c.sport,c.leagueId,c.scope,c.outcomeRole,c.rulesFingerprint,c.priceKind]):null;
const contractKey=c=>lane(c)&&eventKey(c)&&id(c.marketId)&&id(c.outcomeId)?JSON.stringify([lane(c),eventKey(c),c.marketId,c.outcomeId]):null;
const fail=reason=>({status:'BLOCKED',reason,calibrationEligible:false,executionEligible:false});
function grade(rows){
 if(!rows.length)return {n:0,dipBrier:null,jointRecoveryBrier:null,multiclassBrier:null,logLoss:null,meanPredictedDip:null,observedDipRate:null,meanPredictedJointRecovery:null,observedJointRecoveryRate:null,observedRecoveryConditionalOnDip:null,meanObservedRecoveryMs:null,conditionalRecoveryTimeMaeMs:null,conditionalRecoveryTimeN:0};
 let d=0,j=0,m=0,l=0,pd=0,pj=0,yd=0,yj=0,rt=0,mae=0,mn=0;
 for(const r of rows){
  const {dipProbability:p,jointRecoveryProbability:q}=r;
  const y=Number(r.label!=='NO_SAMPLED_DIP'),z=Number(r.label==='SAMPLED_DIP_AND_RECOVERY');
  const v=[1-p,p-q,q],i=z?2:y?1:0;
  d+=(p-y)**2;j+=(q-z)**2;m+=v.reduce((s,x,k)=>s+(x-Number(k===i))**2,0);l-=Math.log(Math.max(1e-15,v[i]));pd+=p;pj+=q;yd+=y;yj+=z;
  if(z){rt+=r.observedRecoveryMs;if(r.predictedRecoveryMs!==null){mae+=Math.abs(r.predictedRecoveryMs-r.observedRecoveryMs);mn++;}}
 }
 const n=rows.length;
 return {n,dipBrier:d/n,jointRecoveryBrier:j/n,multiclassBrier:m/n,logLoss:l/n,meanPredictedDip:pd/n,observedDipRate:yd/n,meanPredictedJointRecovery:pj/n,observedJointRecoveryRate:yj/n,observedRecoveryConditionalOnDip:yd?yj/yd:null,meanObservedRecoveryMs:yj?rt/yj:null,conditionalRecoveryTimeMaeMs:mn?mae/mn:null,conditionalRecoveryTimeN:mn};
}
function sample(raw,c,now,lag){
 const source=time(raw?.sourceAt),receipt=time(raw?.receivedAt);
 return contractKey(raw?.contract)===contractKey(c)&&[source,receipt].every(Number.isFinite)&&source<=receipt&&receipt<=now&&receipt-source<=lag&&hash(raw.evidenceSha256)&&prob(raw.price)?{source,receipt,price:raw.price,evidenceSha256:raw.evidenceSha256}:null;
}
function labelForecast(f,entry,plan,now){
 const issued=time(f?.issuedAt),start=time(entry.gameStart),end=time(entry.gameEnd),deadline=issued+plan.horizonMs;
 if(!f||contractKey(f.contract)!==contractKey(entry.contract)||f.modelId!==plan.modelId||f.modelVersion!==plan.modelVersion||f.modelArtifactSha256!==plan.modelArtifactSha256||f.trainingManifestSha256!==plan.trainingManifestSha256||f.planEvidenceSha256!==plan.planEvidenceSha256||!hash(f.forecastEvidenceSha256)||!Number.isFinite(issued)||issued<time(plan.testFrom)||issued>=time(plan.testUntil)||deadline+plan.maxReceiptLagMs>now||!prob(f.dipProbability)||!prob(f.jointRecoveryProbability)||f.jointRecoveryProbability>f.dipProbability||!(f.predictedRecoveryMs===null||(positive(f.predictedRecoveryMs)&&f.predictedRecoveryMs<=plan.horizonMs)))return {reason:'INVALID_OR_UNMATURED_FORECAST'};
 if(plan.phase==='PREGAME'?!(issued<start&&deadline<start):!(issued>=start&&deadline<end))return {reason:'FORECAST_PHASE_BOUNDARY'};
 const baseline=sample(f.baseline,entry.contract,issued,plan.maxReceiptLagMs);
 if(!baseline||baseline.source>issued||issued-baseline.source>plan.sampleIntervalMs)return {reason:'INVALID_BASELINE'};
 if(!Array.isArray(f.observations)||f.observations.length>2000)return {reason:'INVALID_OBSERVATIONS'};
 const bySource=new Map();
 for(const raw of f.observations){
  const p=sample(raw,entry.contract,now,plan.maxReceiptLagMs);
  if(!p||p.source<=issued||p.source>deadline)return {reason:'INVALID_OR_MIXED_OBSERVATION'};
  const previous=bySource.get(p.source);
  if(previous&&previous.price!==p.price)return {reason:'CONFLICTING_SAMPLE'};
  if(!previous||p.receipt<previous.receipt)bySource.set(p.source,p);
 }
 const buckets=Array.from({length:plan.horizonMs/plan.sampleIntervalMs},()=>[]);
 for(const p of bySource.values()){
  const i=Math.ceil((p.source-issued)/plan.sampleIntervalMs)-1,slotEnd=issued+(i+1)*plan.sampleIntervalMs;
  if(p.receipt>slotEnd+plan.maxReceiptLagMs)return {reason:'LATE_SAMPLE_FOR_SLOT'};
  buckets[i].push(p);
 }
 if(buckets.some(b=>!b.length))return {reason:'INCOMPLETE_SAMPLE_HORIZON'};
 // Exactly one deterministic representative per planned interval: latest source, first receipt.
 const points=buckets.map(b=>b.sort((a,z)=>z.source-a.source||a.receipt-z.receipt)[0]);
 if(points.some((p,i)=>i>0&&p.receipt<=points[i-1].receipt))return {reason:'NONCHRONOLOGICAL_SAMPLE_RECEIPTS'};
 let dip=null,recovery=null;
 for(const p of points){
  if(!dip){if(baseline.price-p.price+1e-12>=plan.dipThreshold)dip=p;}
  else if(p.price-dip.price+1e-12>=plan.recoveryThreshold){recovery=p;break;}
 }
 return {row:{eventId:entry.contract.eventId,forecastEvidenceSha256:f.forecastEvidenceSha256,baselineEvidenceSha256:baseline.evidenceSha256,sampleEvidenceSha256:points.map(p=>p.evidenceSha256),dipProbability:f.dipProbability,jointRecoveryProbability:f.jointRecoveryProbability,predictedRecoveryMs:f.predictedRecoveryMs,label:recovery?'SAMPLED_DIP_AND_RECOVERY':dip?'SAMPLED_DIP_NO_RECOVERY':'NO_SAMPLED_DIP',firstSampledDipAt:dip?new Date(dip.source).toISOString():null,firstSampledRecoveryAt:recovery?new Date(recovery.source).toISOString():null,observedRecoveryMs:recovery?recovery.source-dip.source:null}};
}
export function evaluateSampledDipHoldout({plan,trainingEvents,holdoutEvents,forecasts,asOf,minTrainEvents=200,minTestEvents=100,minCoverage=.9}={}){
 const now=time(asOf),fit=time(plan?.fitAt),frozen=time(plan?.declaredAt),from=time(plan?.testFrom),until=time(plan?.testUntil);
 if(!plan||![now,fit,frozen,from,until].every(Number.isFinite)||!(fit<=frozen&&frozen<from&&from<until&&until+plan.horizonMs+plan.maxReceiptLagMs<=now)||![plan.modelId,plan.modelVersion].every(id)||![plan.modelArtifactSha256,plan.trainingManifestSha256,plan.planEvidenceSha256].every(hash)||!lane(plan.lane)||!['PREGAME','IN_GAME'].includes(plan.phase)||!Number.isSafeInteger(plan.sampleIntervalMs)||plan.sampleIntervalMs<1000||!Number.isSafeInteger(plan.horizonMs)||plan.horizonMs<plan.sampleIntervalMs||plan.horizonMs%plan.sampleIntervalMs!==0||plan.horizonMs/plan.sampleIntervalMs>120||!Number.isSafeInteger(plan.maxReceiptLagMs)||plan.maxReceiptLagMs<0||plan.maxReceiptLagMs>plan.sampleIntervalMs||![plan.dipThreshold,plan.recoveryThreshold].every(x=>positive(x)&&x<=1)||![trainingEvents,holdoutEvents,forecasts].every(Array.isArray)||trainingEvents.length>10000||holdoutEvents.length>2000||forecasts.length>4000||!Number.isInteger(minTrainEvents)||minTrainEvents<20||!Number.isInteger(minTestEvents)||minTestEvents<20||!positive(minCoverage)||minCoverage>1)return fail('INVALID_HOLDOUT_PLAN');
 const train=new Set();
 for(const e of trainingEvents){
  const k=eventKey(e),completed=time(e?.completedAt),received=time(e?.receivedAt);
  if(!k||e.sport!==plan.lane.sport||e.leagueId!==plan.lane.leagueId||train.has(k)||![completed,received].every(Number.isFinite)||!(completed<=received&&received<=fit)||!hash(e.evidenceSha256))return fail('INVALID_OR_DUPLICATE_TRAINING_EVENT');
  train.add(k);
 }
 const expected=new Map();
 for(const e of holdoutEvents){
  const k=eventKey(e?.contract),start=time(e?.gameStart),end=time(e?.gameEnd);
  if(!k||!contractKey(e.contract)||lane(e.contract)!==lane(plan.lane)||expected.has(k)||train.has(k)||!hash(e.fixtureEvidenceSha256)||![start,end].every(Number.isFinite)||start>=end)return fail('INVALID_OVERLAPPING_OR_DUPLICATE_HOLDOUT_EVENT');
  expected.set(k,e);
 }
 const byEvent=new Map(),duplicate=new Set();let unexpected=0;
 for(const f of forecasts){
  const k=eventKey(f?.contract);
  if(!expected.has(k)){unexpected++;continue;}
  if(byEvent.has(k))duplicate.add(k);else byEvent.set(k,f);
 }
 const rows=[],withheld=[];
 for(const [k,e] of expected){
  const f=byEvent.get(k),g=duplicate.has(k)?{reason:'DUPLICATE_FORECAST_EVENT'}:!f?{reason:'MISSING_FORECAST'}:labelForecast(f,e,plan,now);
  if(g.row)rows.push(g.row);else withheld.push({eventId:e.contract.eventId,reason:g.reason});
 }
 const coverage=expected.size?rows.length/expected.size:null;
 return {status:'DECLARED_HOLDOUT_RESEARCH_ONLY',trainingDistinctEvents:train.size,expectedHoldoutEvents:expected.size,scoredDistinctEvents:rows.length,coverage,unexpectedForecastRows:unexpected,duplicateForecastEvents:duplicate.size,withheld,metrics:grade(rows),rows,minimumResearchSampleMet:train.size>=minTrainEvents&&rows.length>=minTestEvents&&coverage>=minCoverage&&unexpected===0&&duplicate.size===0,prospectivePlanAuthenticated:false,trainingLineageAuthenticated:false,sourceAuthenticityCertified:false,continuousPricePathVerified:false,calibrationEligible:false,fillProbability:null,executionEligible:false};
}
