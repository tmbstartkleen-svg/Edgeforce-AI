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
// Secondary estimand: give each paired event one vote regardless of market count.
function eventBalanced(rows){
 const byEvent=new Map();
 for(const r of [...rows].sort((a,b)=>a.predictionId.localeCompare(b.predictionId))){
  const group=byEvent.get(r.eventId)||[];
  group.push(r);byEvent.set(r.eventId,group);
 }
 const groups=[...byEvent.values()];
 const n=groups.length;
 const average=key=>{
  if(!n)return null;
  const summaries=groups.map(g=>metrics(g,key));
  return Object.fromEntries(Object.keys(summaries[0]).map(k=>[k,summaries.reduce((sum,m)=>sum+m[k],0)/n]));
 };
 const model=average('modelProbability'),benchmark=average('benchmarkProbability');
 const maxEventShare=rows.length?Math.max(...groups.map(g=>g.length))/rows.length:null;
 return {weighting:'EQUAL_EVENT_WEIGHT',events:n,pairedSelections:rows.length,maxEventShare,
  model,benchmark,brierImprovement:n?benchmark.brier-model.brier:null,
  logLossImprovement:n?benchmark.logLoss-model.logLoss:null,
  brierSkill:n&&benchmark.brier>0?1-model.brier/benchmark.brier:null,
  status:n>=100&&rows.length>=200?'DESCRIPTIVE_REVIEW_ONLY':'INSUFFICIENT_PAIRED_SAMPLE',
  interval:null,independenceCertified:false};
}
// Prespecified descriptive paired bootstrap. Resample whole observed UTC
// calendar weeks, never individual selections. Cross-week dependence, selection
// bias and missing observations are not removed by this calculation.
const DAY=86400000,WEEK=7*DAY,REPLICATES=2000;
function weekUncertainty(rows,eventCount){
 const blocks=new Map();
 // Canonical order makes resampling reproducible even if input rows are shuffled.
 for(const r of [...rows].sort((a,b)=>a.predictionId<b.predictionId?-1:a.predictionId>b.predictionId?1:0)){
  const week=Math.floor((time(r.scheduledStart)+3*DAY)/WEEK);
  const y=r.result==='WIN'?1:0;
  const d=(r.benchmarkProbability-y)**2-(r.modelProbability-y)**2;
  const block=blocks.get(week)||{sum:0,n:0};
  block.sum+=d;block.n++;blocks.set(week,block);
 }
 const observed=[...blocks].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);
 const k=observed.length,largest=rows.length?Math.max(...observed.map(b=>b.n))/rows.length:null;
 const result={method:'UTC_WEEK_PAIRED_CLUSTER_BOOTSTRAP_V1',status:'INSUFFICIENT_BLOCK_SAMPLE',observedWeeks:k,maxWeekShare:largest,nominalLevel:.95,replicates:0,interval:null};
 if(rows.length<200||eventCount<100||k<20)return result;
 if(k>520)return {...result,status:'BLOCK_COUNT_LIMIT'};
 if(largest>.2)return {...result,status:'CONCENTRATED_BLOCK_SAMPLE'};
 const blockMeans=observed.map(b=>b.sum/b.n);
 if(Math.max(...blockMeans)-Math.min(...blockMeans)<1e-12)return {...result,status:'DEGENERATE_BLOCK_VARIATION'};
 // Fixed seed, bounded work, ratio of sums to keep the observation-weighted estimand.
 let seed=0x2c9277b5;
 const next=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296};
 const draws=[];
 for(let i=0;i<REPLICATES;i++){
  let sum=0,n=0;
  for(let j=0;j<k;j++){const b=observed[Math.floor(next()*k)];sum+=b.sum;n+=b.n;}
  draws.push(sum/n);
 }
 draws.sort((a,b)=>a-b);
 const q=p=>{const i=(draws.length-1)*p,lo=Math.floor(i),hi=Math.ceil(i);return draws[lo]+(draws[hi]-draws[lo])*(i-lo)};
 return {...result,status:'DESCRIPTIVE_INTERVAL_ONLY',replicates:REPLICATES,interval:{lower:q(.025),upper:q(.975)}};
}
// Cohorts use the UTC scheduled event date, not the result arrival date.
 // Reports are as-of snapshots: late settlement can revise earlier cohorts.
function dailyCohorts(rows){
 const byDay=new Map();
 for(const r of [...rows].sort((a,b)=>a.predictionId.localeCompare(b.predictionId))){
  const day=new Date(time(r.scheduledStart)).toISOString().slice(0,10);
  const group=byDay.get(day)||[];
  group.push(r);byDay.set(day,group);
 }
 return [...byDay.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([day,group])=>{
  const settled=group.filter(r=>r.result==='WIN'||r.result==='LOSS');
  const paired=settled.filter(r=>r.benchmarkProbability!==null);
  const pending=group.filter(r=>r.result==='PENDING').length;
  const voided=group.filter(r=>r.result==='VOID').length;
  const modelAll=metrics(settled,'modelProbability');
  const modelPaired=metrics(paired,'modelProbability');
  const benchmark=metrics(paired,'benchmarkProbability');
  return {day,locked:group.length,settled:settled.length,pending,voided,
   wins:settled.filter(r=>r.result==='WIN').length,losses:settled.filter(r=>r.result==='LOSS').length,
   events:new Set(group.map(r=>r.eventId)).size,paired:paired.length,
   pairedEvents:new Set(paired.map(r=>r.eventId)).size,
   settlementCoverage:ratio(settled.length+voided,group.length),
   benchmarkCoverage:ratio(paired.length,settled.length),
   modelAll,modelPaired,benchmark,
   pairedBrierImprovement:modelPaired&&benchmark?benchmark.brier-modelPaired.brier:null,
   pairedLogLossImprovement:modelPaired&&benchmark?benchmark.logLoss-modelPaired.logLoss:null,
   status:pending?'PENDING_RESULTS':'DECLARED_COHORT_SETTLED',
   flatUnitNetRoi:null,roiStatus:'ACCEPTED_PAPER_PRICE_AND_COST_LEDGER_REQUIRED'};
 });
}
export function scoreForwardResearch({scope,asOf,expectedLocks,rows}){
 if(!scope||!keys.every(k=>nonblank(scope[k]))||!Array.isArray(rows)||!Number.isSafeInteger(expectedLocks)||expectedLocks<0||expectedLocks>20000||rows.length!==expectedLocks)throw Error('INCOMPLETE_OR_INVALID_COHORT');
 const end=time(asOf),ids=new Set(),selections=new Set(),eventStarts=new Map(),scored=[],paired=[];
 let pending=0,voided=0;
 for(const r of rows){
  if(!r||!keys.every(k=>r[k]===scope[k])||!nonblank(r.predictionId)||!nonblank(r.eventId)||!nonblank(r.selectionId)||!sha(r.lockDigest)||!probability(r.modelProbability))throw Error('INVALID_FORECAST_IDENTITY');
  const selection=JSON.stringify([r.eventId,r.selectionId]);
  if(ids.has(r.predictionId)||selections.has(selection))throw Error('DUPLICATE_FORECAST');
  ids.add(r.predictionId);selections.add(selection);
  const locked=time(r.lockedAt),trained=time(r.trainedThrough),start=time(r.scheduledStart);
  if(trained>=locked||locked>=start||locked>end)throw Error('FORECAST_TIME_ORDER');
  if(eventStarts.has(r.eventId)&&eventStarts.get(r.eventId)!==start)throw Error('CONFLICTING_EVENT_START');
  eventStarts.set(r.eventId,start);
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
  pairedBrierUncertainty:weekUncertainty(paired,pairedEventCount),
  eventBalancedComparison:eventBalanced(paired),
  daily:{cohortDateBasis:'SCHEDULED_EVENT_DATE_UTC',asOf,days:dailyCohorts(rows),
   immutableDailyHistoryCertified:false,completeInventoryIndependentlyVerified:false,
   paperRoiCertified:false},
  // Same-event selections may be correlated. Counts do not establish independence.
  sampleStatus:paired.length>=200&&pairedEventCount>=100?'DESCRIPTIVE_REVIEW_ONLY':'INSUFFICIENT_PAIRED_SAMPLE',
  provenanceCertified:false,profitabilityCertified:false,modelAuthorized:false
 };
}
