/** Chronological calibration experiment. Not a retraining or deployment approval. */
import {inspectChronologicalLedger} from './chronological-forecast-ledger.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const floor=1e-15;
const temperatures=Object.freeze([1,.5,.67,.8,1.25,1.5,2,3,4]);
const group=r=>JSON.stringify([r.modelId,r.modelVersion,r.modelArtifactSha256,r.contract.providerId,r.contract.sport,r.contract.leagueId,r.contract.marketId,r.contract.scope,r.contract.rulesFingerprint,r.contract.athleteId,r.contract.statKey,r.contract.line,r.contract.outcomes]);
const fail=reason=>({status:'BLOCKED',reason,folds:[],calibrationEligible:false,executionEligible:false});
function transform(p,t){
 if(t===1)return p.slice();
 const a=p.map(v=>Math.log(Math.max(floor,v))/t),m=Math.max(...a);
 const e=a.map(v=>Math.exp(v-m)),s=e.reduce((x,y)=>x+y,0);
 return e.map(v=>v/s);
}
function loss(p,i){return -Math.log(Math.max(floor,Math.min(1-floor,p[i])));}
function metrics(rows,t){
 return {sampleSize:rows.length,brierScore:mean(rows.map(r=>{
  const p=transform(r.probabilities,t),s=p.reduce((sum,v,i)=>sum+(v-Number(i===r.actual))**2,0);
  return p.length===2?s/2:s;
 })),logLoss:mean(rows.map(r=>loss(transform(r.probabilities,t),r.actual)))};
}
function fit(rows){
 let best={temperature:1,trainLogLoss:metrics(rows,1).logLoss};
 for(const t of temperatures.slice(1)){
  const value=metrics(rows,t).logLoss;
  if(value<best.trainLogLoss-1e-12)best={temperature:t,trainLogLoss:value};
 }
 return best;
}
export function evaluateWalkForwardCalibration(entries,{now=Date.now(),expectedHeadHash,groupAnchorHash,windows,minTrainEvents=200,minTestEvents=100,minClassTrainEvents=5}={}){
 if(!hash(expectedHeadHash)||!hash(groupAnchorHash)||!Array.isArray(windows)||windows.length<1||windows.length>24||!Number.isInteger(minTrainEvents)||minTrainEvents<20||!Number.isInteger(minTestEvents)||minTestEvents<10||!Number.isInteger(minClassTrainEvents)||minClassTrainEvents<2||!Number.isFinite(now))return fail('INVALID_WALK_FORWARD_CONFIGURATION');
 const audit=inspectChronologicalLedger(entries,{now,expectedHeadHash});if(!audit.ok)return fail(audit.reason);
 const anchor=entries.find(e=>e.entryHash===groupAnchorHash&&e.record.kind==='FORECAST');
 if(!anchor)return fail('GROUP_ANCHOR_NOT_FOUND');
 const plan=[];
 for(const w of windows){
  const from=time(w?.trainFrom),fitAt=time(w?.fitAt),end=time(w?.testUntil);
  if(![from,fitAt,end].every(Number.isFinite)||!(from<fitAt&&fitAt<end&&end<=now)||(plan.length&&fitAt<plan.at(-1).end))return fail('INVALID_OR_OVERLAPPING_WINDOWS');
  plan.push({from,fitAt,end});
 }
 const settlements=new Map(entries.filter(e=>e.record.kind==='SETTLEMENT').map(e=>[e.record.forecastHash,e.record]));
 const groupRows=entries.filter(e=>e.record.kind==='FORECAST'&&group(e.record)===group(anchor.record));
 const events=new Set(),rows=[];
 for(const e of groupRows){
  const r=e.record,eventKey=JSON.stringify([r.contract.providerId,r.contract.sport,r.contract.leagueId,r.contract.eventId]);
  if(events.has(eventKey))return fail('REPEATED_EVENT_IN_MODEL_GROUP');
  events.add(eventKey);
  const s=settlements.get(e.entryHash);
  rows.push({forecastHash:e.entryHash,eventKey,issued:time(r.issuedAt),settled:s?time(s.observedAt):null,disposition:s?.disposition??'PENDING',probabilities:r.probabilities,actual:s?.disposition==='RESULT'?r.contract.outcomes.indexOf(s.outcome):null});
 }
 const folds=[],aggregate=[];
 for(const w of plan){
  const trainCandidates=rows.filter(r=>r.issued>=w.from&&r.issued<w.fitAt);
  const train=trainCandidates.filter(r=>r.disposition==='RESULT'&&r.settled<w.fitAt);
  const testCandidates=rows.filter(r=>r.issued>=w.fitAt&&r.issued<w.end);
  // Only results observed by the supplied audit time are available; pending and refunds are not binary outcomes.
  const test=testCandidates.filter(r=>r.disposition==='RESULT');
  const counts=anchor.record.contract.outcomes.map((_,i)=>train.filter(r=>r.actual===i).length);
  const coverage={trainCandidates:trainCandidates.length,trainScored:train.length,trainNotAvailableAtFit:trainCandidates.filter(r=>r.settled===null||r.settled>=w.fitAt).length,trainClassCounts:counts,testCandidates:testCandidates.length,testScored:test.length,testPending:testCandidates.filter(r=>r.disposition==='PENDING').length,testPushes:testCandidates.filter(r=>r.disposition==='PUSH').length,testVoids:testCandidates.filter(r=>r.disposition==='VOID').length};
  const reasons=[];
  if(train.length<minTrainEvents)reasons.push('INSUFFICIENT_TRAIN_EVENTS');
  if(counts.some(n=>n<minClassTrainEvents))reasons.push('INSUFFICIENT_TRAIN_CLASS_SUPPORT');
  if(test.length<minTestEvents)reasons.push('INSUFFICIENT_TEST_EVENTS');
  const fitReady=train.length>=minTrainEvents&&counts.every(n=>n>=minClassTrainEvents);
  const fitted=fitReady?fit(train):null;
  const raw=metrics(test,1),calibrated=fitted?metrics(test,fitted.temperature):null;
  if(fitted&&test.length>=minTestEvents)for(const r of test)aggregate.push({r,t:fitted.temperature});
  folds.push({trainFrom:new Date(w.from).toISOString(),fitAt:new Date(w.fitAt).toISOString(),testUntil:new Date(w.end).toISOString(),coverage,status:reasons.length?'INSUFFICIENT_EVIDENCE':'HOLDOUT_DIAGNOSTIC_ONLY',reasons,trainingForecastHashes:train.map(r=>r.forecastHash),testForecastHashes:test.map(r=>r.forecastHash),fitted,raw,calibrated,brierDifference:calibrated?.brierScore!=null?calibrated.brierScore-raw.brierScore:null,logLossDifference:calibrated?.logLoss!=null?calibrated.logLoss-raw.logLoss:null});
 }
 const raw=metrics(aggregate.map(x=>x.r),1);
 const adjusted=aggregate.map(({r,t})=>({...r,probabilities:transform(r.probabilities,t)}));
 const calibrated=metrics(adjusted,1);
 return {status:'WALK_FORWARD_CALIBRATION_RESEARCH_ONLY',ledgerHead:audit.headHash,groupAnchorHash,modelId:anchor.record.modelId,modelVersion:anchor.record.modelVersion,method:'FIXED_GRID_TEMPERATURE_SCALING',candidateTemperatures:[...temperatures],brierDefinition:anchor.record.contract.outcomes.length===2?'BINARY_MEAN_SQUARED_ERROR':'MULTICLASS_SUM_SQUARED_ERROR',thresholds:{minTrainEvents,minTestEvents,minClassTrainEvents},folds,aggregate:{qualifyingTestEvents:aggregate.length,raw,calibrated,brierDifference:aggregate.length?calibrated.brierScore-raw.brierScore:null,logLossDifference:aggregate.length?calibrated.logLoss-raw.logLoss:null},sourceAuthenticityCertified:false,prospectivePlanCertified:false,baseModelRetrained:false,calibrationEligible:false,executionEligible:false};
}
