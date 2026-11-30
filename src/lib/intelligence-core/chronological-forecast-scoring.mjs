/** Offline diagnostics from a reviewed ledger; neither authentication nor calibration promotion. */
import {inspectChronologicalLedger} from './chronological-forecast-ledger.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const clamp=x=>Math.max(1e-15,Math.min(1-1e-15,x));
const mean=xs=>xs.length?xs.reduce((s,x)=>s+x,0)/xs.length:null;
const fail=reason=>({status:'BLOCKED',reason,groups:[],calibrationEligible:false,sourceAuthenticityCertified:false});
const axis=c=>[c?.providerId,c?.sport,c?.leagueId,c?.eventId,c?.marketId,c?.scope,c?.rulesFingerprint,c?.athleteId??null,c?.statKey??null,c?.line??null,c?.outcomes];
const groupKey=r=>JSON.stringify([r.modelId,r.modelVersion,r.modelArtifactSha256,r.contract.providerId,r.contract.sport,r.contract.leagueId,r.contract.marketId,r.contract.scope,r.contract.rulesFingerprint,r.contract.athleteId,r.contract.statKey,r.contract.line,r.contract.outcomes]);
function brier(p,actual){
 const sum=p.reduce((s,v,i)=>s+(v-Number(i===actual))**2,0);
 return p.length===2?sum/2:sum;
}
function metrics(rows,outcomes,bins){
 const n=rows.length;
 const reliability=outcomes.map((outcome,i)=>{
  const cells=Array.from({length:bins},(_,b)=>({lower:b/bins,upper:(b+1)/bins,count:0,sumP:0,sumY:0}));
  for(const r of rows){const p=r.probabilities[i],cell=cells[Math.min(bins-1,Math.floor(p*bins))];cell.count++;cell.sumP+=p;cell.sumY+=Number(r.actual===i);}
  const result=cells.map(c=>({lower:c.lower,upper:c.upper,count:c.count,meanPredicted:c.count?c.sumP/c.count:null,observedRate:c.count?c.sumY/c.count:null}));
  return {outcome,expectedCalibrationError:n?result.reduce((s,c)=>s+(c.count?c.count/n*Math.abs(c.meanPredicted-c.observedRate):0),0):null,bins:result};
 });
 return {sampleSize:n,distinctEvents:new Set(rows.map(r=>r.eventKey)).size,brierDefinition:outcomes.length===2?'BINARY_MEAN_SQUARED_ERROR':'MULTICLASS_SUM_SQUARED_ERROR',brierScore:mean(rows.map(r=>brier(r.probabilities,r.actual))),logLoss:mean(rows.map(r=>-Math.log(clamp(r.probabilities[r.actual])))),logLossFloor:1e-15,meanClasswiseCalibrationError:n?mean(reliability.map(r=>r.expectedCalibrationError)):null,reliability};
}
function marketVector(row,f,source,now,maxAgeMs){
 if(!row||row.sourceId!==source||!id(row.venue)||!hash(row.evidenceSha256)||JSON.stringify(axis(row.contract))!==JSON.stringify(axis(f.contract))||!Array.isArray(row.decimalOdds)||row.decimalOdds.length!==f.contract.outcomes.length||!row.decimalOdds.every(x=>typeof x==='number'&&Number.isFinite(x)&&x>1&&x<=10000))return null;
 const observed=time(row.observedAt),issued=time(f.issuedAt);
 if(!Number.isFinite(observed)||observed>now||observed>issued||issued-observed>maxAgeMs)return null;
 const implied=row.decimalOdds.map(x=>1/x),sum=implied.reduce((s,x)=>s+x,0);
 if(sum<.95||sum>1.4)return null;
 return {probabilities:implied.map(x=>x/sum),observedAt:new Date(observed).toISOString(),venue:row.venue,evidenceSha256:row.evidenceSha256,overround:sum};
}
export function scoreChronologicalForecasts(entries,{now=Date.now(),expectedHeadHash,marketBenchmarks=[],benchmarkSourceId,bins=10,maxBenchmarkAgeMs=3600000,minDistinctEvents=100}={}){
 if(!hash(expectedHeadHash)||!Number.isInteger(bins)||bins<2||bins>20||!Number.isFinite(maxBenchmarkAgeMs)||maxBenchmarkAgeMs<=0||!Number.isInteger(minDistinctEvents)||minDistinctEvents<20||!Array.isArray(marketBenchmarks)||marketBenchmarks.length>10000||(marketBenchmarks.length&&!id(benchmarkSourceId)))return fail('INVALID_SCORING_CONFIGURATION');
 const audit=inspectChronologicalLedger(entries,{now,expectedHeadHash});if(!audit.ok)return fail(audit.reason);
 const settlements=new Map(),marketRows=new Map(),groups=new Map();
 let unmatchedBenchmarkRows=0;
 for(const e of entries)if(e.record.kind==='SETTLEMENT')settlements.set(e.record.forecastHash,e.record);
 const forecasts=new Map(entries.filter(e=>e.record.kind==='FORECAST').map(e=>[e.entryHash,e.record]));
 for(const row of marketBenchmarks){
  if(!forecasts.has(row?.forecastHash)){unmatchedBenchmarkRows++;continue;}
  const list=marketRows.get(row.forecastHash)??[];list.push(row);marketRows.set(row.forecastHash,list);
 }
 for(const [forecastHash,r] of forecasts){
  const k=groupKey(r),c=r.contract;
  if(!groups.has(k))groups.set(k,{identity:{modelId:r.modelId,modelVersion:r.modelVersion,modelArtifactSha256:r.modelArtifactSha256,providerId:c.providerId,sport:c.sport,leagueId:c.leagueId,marketId:c.marketId,scope:c.scope,rulesFingerprint:c.rulesFingerprint,athleteId:c.athleteId,statKey:c.statKey,line:c.line,outcomes:c.outcomes},forecasts:0,pending:0,pushes:0,voids:0,rows:[],paired:[],benchmarkMissing:0,benchmarkRejected:0});
  const g=groups.get(k);g.forecasts++;
  const s=settlements.get(forecastHash);
  if(!s){g.pending++;continue;}
  if(s.disposition==='PUSH'){g.pushes++;continue;}
  if(s.disposition==='VOID'){g.voids++;continue;}
  const actual=c.outcomes.indexOf(s.outcome),eventKey=JSON.stringify([c.providerId,c.sport,c.leagueId,c.eventId]);
  const row={probabilities:r.probabilities,actual,eventKey,forecastHash};
  g.rows.push(row);
  const candidates=marketRows.get(forecastHash)??[];
  if(!candidates.length){g.benchmarkMissing++;continue;}
  const vectors=candidates.map(b=>marketVector(b,r,benchmarkSourceId,now,maxBenchmarkAgeMs));
  if(vectors.some(v=>!v)||new Set(vectors.map(v=>JSON.stringify(v))).size!==1){g.benchmarkRejected++;continue;}
  g.paired.push({model:row,market:{...row,probabilities:vectors[0].probabilities}});
 }
 const reports=[...groups.values()].map(g=>{
  const outcomes=g.identity.outcomes,model=metrics(g.rows,outcomes,bins);
  const pairedModel=metrics(g.paired.map(p=>p.model),outcomes,bins);
  const pairedMarket=metrics(g.paired.map(p=>p.market),outcomes,bins);
  const distinct=pairedModel.distinctEvents;
  return {identity:g.identity,coverage:{forecasts:g.forecasts,pending:g.pending,pushes:g.pushes,voids:g.voids,scored:g.rows.length,distinctEvents:model.distinctEvents,benchmarkMissing:g.benchmarkMissing,benchmarkRejected:g.benchmarkRejected,pairedEvents:distinct},model,benchmark:{sourceId:benchmarkSourceId??null,method:'PROPORTIONAL_NO_VIG_COMPLETE_OUTCOME_SET',pairedModel,pairedMarket,brierDifference:pairedModel.brierScore===null?null:pairedModel.brierScore-pairedMarket.brierScore,brierSkillScore:pairedMarket.brierScore>0?1-pairedModel.brierScore/pairedMarket.brierScore:null,logLossDifference:pairedModel.logLoss===null?null:pairedModel.logLoss-pairedMarket.logLoss},sampleStatus:model.distinctEvents>=minDistinctEvents&&distinct>=minDistinctEvents?'REVIEW_SAMPLE_THRESHOLD_MET':'INSUFFICIENT_DISTINCT_PAIRED_EVENTS',calibrationEligible:false};
 });
 return {status:'OFFLINE_RELIABILITY_DIAGNOSTICS_ONLY',ledgerHead:audit.headHash,forecasts:audit.forecasts,settlements:audit.settlements,unmatchedBenchmarkRows,groups:reports,minDistinctEvents,sourceAuthenticityCertified:false,marketBenchmarkIndependentlyVerified:false,calibrationEligible:false,executionEligible:false};
}
