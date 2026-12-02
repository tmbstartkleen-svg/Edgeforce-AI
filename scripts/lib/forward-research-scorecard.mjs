// Research-only binary forecast comparison. No live model approval or order execution.
// Callers must independently establish immutable forecast and settlement provenance.
const keys=['sport','marketKey','modelVersion','protocolId','benchmarkId'];
const nonblank=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=200;
const probability=x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<1;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function time(x){
 if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(x))throw Error('INVALID_TIMESTAMP');
 const d=new Date(x);
 if(!Number.isFinite(d.getTime())||d.toISOString()!==(x.length===20?x.slice(0,-1)+'.000Z':x))throw Error('INVALID_TIMESTAMP');
 return d.getTime();
}
const ratio=(a,b)=>b?a/b:null;
function metrics(rows,key){
 if(!rows.length)return null;
 let brier=0,logLoss=0,mean=0,wins=0;
 for(const r of rows){
  const p=r[key],y=r.result==='WIN'?1:0;
  brier+=(p-y)**2;
  logLoss-=y?Math.log(p):Math.log1p(-p);
  mean+=p;wins+=y;
 }
 return {brier:brier/rows.length,logLoss:logLoss/rows.length,meanProbability:mean/rows.length,observedRate:wins/rows.length};
}
export function scoreForwardResearch({scope,asOf,expectedLocks,rows}){
 if(!scope||!keys.every(k=>nonblank(scope[k]))||!Array.isArray(rows)||!Number.isSafeInteger(expectedLocks)||expectedLocks<0||expectedLocks>20000||rows.length!==expectedLocks)throw Error('INCOMPLETE_OR_INVALID_COHORT');
 const end=time(asOf),ids=new Set(),selections=new Set(),scored=[],paired=[];
 let pending=0,voided=0;
 for(const r of rows){
  if(!r||!keys.every(k=>r[k]===scope[k])||!nonblank(r.predictionId)||!nonblank(r.eventId)||!nonblank(r.selectionId)||!sha(r.lockDigest)||!probability(r.modelProbability))throw Error('INVALID_FORECAST_IDENTITY');
  const selection=JSON.stringify([r.eventId,r.selectionId]);
  if(ids.has(r.predictionId)||selections.has(selection))throw Error('DUPLICATE_FORECAST');
  ids.add(r.predictionId);selections.add(selection);
  const locked=time(r.lockedAt),trained=time(r.trainedThrough),start=time(r.scheduledStart);
  if(trained>=locked||locked>=start||locked>end)throw Error('FORECAST_TIME_ORDER');
  const hasBenchmark=r.benchmarkProbability!==null;
  if(hasBenchmark){
   if(!probability(r.benchmarkProbability)||!sha(r.benchmarkDigest)||time(r.benchmarkObservedAt)>locked)throw Error('INVALID_BENCHMARK');
  }else if(r.benchmarkDigest!==null||r.benchmarkObservedAt!==null)throw Error('INVALID_BENCHMARK');
  if(r.result==='PENDING'){
   if(r.resultObservedAt!==null||r.resultDigest!==null)throw Error('PENDING_OUTCOME_PROVENANCE');
   pending++;continue;
  }
  if(!['WIN','LOSS','VOID'].includes(r.result)||!sha(r.resultDigest))throw Error('INVALID_OUTCOME');
  const observed=time(r.resultObservedAt);
  if(observed<start||observed>end)throw Error('OUTCOME_TIME_ORDER');
  if(r.result==='VOID'){voided++;continue;}
  scored.push(r);if(hasBenchmark)paired.push(r);
 }
 const modelAll=metrics(scored,'modelProbability'),modelPaired=metrics(paired,'modelProbability'),benchmark=metrics(paired,'benchmarkProbability');
 const eventCount=new Set(scored.map(r=>r.eventId)).size;
 const pairedEventCount=new Set(paired.map(r=>r.eventId)).size;
 return {
  mode:'RESEARCH_ONLY',scope:Object.fromEntries(keys.map(k=>[k,scope[k]])),asOf,
  locked:rows.length,settled:scored.length,pending,voided,
  events:eventCount,paired:paired.length,pairedEvents:pairedEventCount,
  settlementCoverage:ratio(scored.length+voided,rows.length),benchmarkCoverage:ratio(paired.length,scored.length),
  modelAll,modelPaired,benchmark,
  pairedBrierImprovement:modelPaired&&benchmark?benchmark.brier-modelPaired.brier:null,
  pairedLogLossImprovement:modelPaired&&benchmark?benchmark.logLoss-modelPaired.logLoss:null,
  brierSkill:modelPaired&&benchmark&&benchmark.brier>0?1-modelPaired.brier/benchmark.brier:null,
  // Same-event selections may be correlated. Counts do not establish independence.
  sampleStatus:paired.length>=200&&pairedEventCount>=100?'DESCRIPTIVE_REVIEW_ONLY':'INSUFFICIENT_PAIRED_SAMPLE',
  provenanceCertified:false,profitabilityCertified:false,modelAuthorized:false
 };
}
