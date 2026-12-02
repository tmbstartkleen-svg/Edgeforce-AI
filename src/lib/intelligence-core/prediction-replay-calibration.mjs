import {runWarehouseReplayBatch,replayStoredTradeWindow} from './prediction-dip-replay.mjs';

/** Chronological holdout research. Never changes a live policy or certifies fills.
 * Fixed, caller-supplied candidate policies; no tuning against holdout data.
 * Use a later, disjoint market sample to avoid fitting the same contracts.
 */
export async function evaluateReplayCalibration(plan,loadRows,now=Date.now()){
 const {training,evaluation,candidates,minCompleted=6,minCoverage=.8}=plan??{};
 if(!training||!evaluation||!Array.isArray(training.scopes)||!Array.isArray(evaluation.scopes)||
  !Array.isArray(candidates)||candidates.length<1||candidates.length>6||
  typeof loadRows!=='function'||!Number.isSafeInteger(now)||now<=0||
  !Number.isInteger(minCompleted)||minCompleted<2||minCompleted>24||
  typeof minCoverage!=='number'||!Number.isFinite(minCoverage)||minCoverage<=0||minCoverage>1)
  throw new TypeError('INVALID_CALIBRATION_PLAN');
 function freezeSample(sample){
  const w=sample.window;
  if(!w||!Number.isSafeInteger(w.startMs)||!Number.isSafeInteger(w.endMs)||
   w.startMs<=0||w.endMs<=w.startMs||w.endMs>now||w.endMs-w.startMs>7*86400000||
   !Number.isInteger(w.maxRows)||w.maxRows<1||w.maxRows>5000||
   sample.scopes.length<1||sample.scopes.length>12||sample.scopes.length*(w.maxRows+1)>12000)
   throw new TypeError('INVALID_CALIBRATION_SAMPLE');
  const seen=new Set();
  const scopes=sample.scopes.map(s=>{
   if(!s||!['Kalshi','Polymarket'].includes(s.venue)||typeof s.marketId!=='string'||
    !s.marketId.trim()||s.marketId.trim()!==s.marketId||s.marketId.length>200)
    throw new TypeError('INVALID_CALIBRATION_SCOPE');
   const k=JSON.stringify([s.venue,s.marketId]);
   if(seen.has(k))throw new TypeError('DUPLICATE_CALIBRATION_SCOPE');
   seen.add(k);return Object.freeze({venue:s.venue,marketId:s.marketId});
  });
  return {scopes:Object.freeze(scopes),window:Object.freeze({startMs:w.startMs,endMs:w.endMs,maxRows:w.maxRows}),seen};
 }
 const train=freezeSample(training),test=freezeSample(evaluation);
 if(train.window.endMs>test.window.startMs)throw new TypeError('OVERLAPPING_CALIBRATION_WINDOWS');
 if([...train.seen].some(k=>test.seen.has(k)))throw new TypeError('OVERLAPPING_CALIBRATION_MARKETS');
 if(train.scopes.length*(train.window.maxRows+1)+test.scopes.length*(test.window.maxRows+1)>24000)
  throw new TypeError('CALIBRATION_READ_BUDGET_EXCEEDED');
 const ids=new Set(),signatures=new Set();
 const policies=candidates.map(c=>{
  const p=c?.policy,id=c?.id;
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id)||ids.has(id)||!p||
   ![p.triggerDrop,p.targetGain,p.stopDrop].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<1)||
   ![p.entryCost,p.exitCost].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)||
   !Number.isFinite(p.maxGapMs)||p.maxGapMs<=0)throw new TypeError('INVALID_CALIBRATION_CANDIDATE');
  const policy=Object.freeze({triggerDrop:p.triggerDrop,targetGain:p.targetGain,stopDrop:p.stopDrop,
   entryCost:p.entryCost,exitCost:p.exitCost,maxGapMs:p.maxGapMs});
  const sig=JSON.stringify(policy);
  if(signatures.has(sig))throw new TypeError('DUPLICATE_CALIBRATION_POLICY');
  signatures.add(sig);ids.add(id);
  return Object.freeze({id,policy});
 });
 // Cost and continuity assumptions must stay identical between candidate policies.
 if(policies.some(c=>['entryCost','exitCost','maxGapMs'].some(k=>c.policy[k]!==policies[0].policy[k])))
  throw new TypeError('INCONSISTENT_CALIBRATION_ASSUMPTIONS');
 const criteria=Object.freeze({minCompleted,minCoverage});
 const base={mode:'CHRONOLOGICAL_DISJOINT_MARKET_HOLDOUT',criteria,
  trainingWindow:train.window,evaluationWindow:test.window,
  executable:false,fillVerified:false,feeVerified:false,portfolioReturnCertified:false,
  outOfSampleCertified:false,livePolicyChanged:false};
 const grade=report=>{
  const t=report.totals;
  const coverage=t.marketsWithValidatedRows/t.requestedMarkets;
  const reasons=[];
  if(coverage<minCoverage)reasons.push('INSUFFICIENT_MARKET_COVERAGE');
  if(t.completed<minCompleted)reasons.push('INSUFFICIENT_COMPLETED_SCENARIOS');
  if(t.truncatedMarkets||t.unavailableMarkets||t.invalidReports)reasons.push('INCOMPLETE_OR_INVALID_WAREHOUSE');
  if(t.unresolved)reasons.push('UNRESOLVED_POSITIONS');
  if(!Number.isFinite(t.completedOnlyRoi))reasons.push('RETURN_UNAVAILABLE');
  return {eligible:reasons.length===0,coverage,reasons};
 };
 // Read each training scope once, freeze an isolated copy, and replay every
 // candidate against that identical snapshot. Never retry missing scopes per candidate.
 const cache=new Map();
 async function load(scope,policy,window){
  const key=JSON.stringify([scope.venue,scope.marketId,window.startMs,window.endMs,window.maxRows]);
  if(!cache.has(key)){
   let rows=null;
   try{
    const response=await loadRows(scope,window);
    if(response?.status==='WAREHOUSE_READ'&&Array.isArray(response.rows)&&response.rows.length<=window.maxRows+1)
     rows=structuredClone(response.rows);
   }catch{/* Preserve unavailable evidence consistently across policies. */}
   cache.set(key,rows);
  }
  const rows=cache.get(key);
  return rows===null?{status:'WAREHOUSE_UNAVAILABLE',report:null}:
   {status:'WAREHOUSE_READ',report:replayStoredTradeWindow(rows,scope,policy,window)};
 }
 const trainingResults=[];
 for(const c of policies){
  const report=await runWarehouseReplayBatch(train.scopes,c.policy,train.window,load,now);
  trainingResults.push({id:c.id,policy:c.policy,report,...grade(report)});
 }
 const ranked=trainingResults.filter(x=>x.eligible&&x.report.totals.completedOnlyRoi>0)
  .sort((a,b)=>b.report.totals.completedOnlyRoi-a.report.totals.completedOnlyRoi||
   b.report.totals.completed-a.report.totals.completed||a.id.localeCompare(b.id));
 if(!ranked.length)return {...base,status:'NO_QUALIFYING_TRAINING_POLICY',
  training:trainingResults,selected:null,evaluation:null};
 const selected=Object.freeze({id:ranked[0].id,policy:ranked[0].policy});
 // The holdout is read once, AFTER selection. There is no re-selection.
 const report=await runWarehouseReplayBatch(test.scopes,selected.policy,test.window,load,now);
 const evaluationGrade=grade(report);
 const status=!evaluationGrade.eligible?'HOLDOUT_INCONCLUSIVE':
  report.totals.completedOnlyRoi>0?'POSITIVE_REFERENCE_HOLDOUT':'NONPOSITIVE_REFERENCE_HOLDOUT';
 return {...base,status,training:trainingResults,selected,evaluation:{report,...evaluationGrade}};
}
