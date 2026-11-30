/** Matched-event retrospective model comparison; no promotion or order execution. */
import {inspectChronologicalLedger} from './chronological-forecast-ledger.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const model=r=>JSON.stringify([r.modelId,r.modelVersion,r.modelArtifactSha256]);
const lane=c=>JSON.stringify([c.providerId,c.sport,c.leagueId,c.marketId,c.scope,c.rulesFingerprint,c.athleteId,c.statKey,c.line,c.outcomes]);
const event=c=>JSON.stringify([c.providerId,c.sport,c.leagueId,c.eventId]);
const fail=reason=>({status:'BLOCKED',reason,promotionEligible:false,executionEligible:false});
function loss(p,actual){
 const b=p.reduce((s,v,i)=>s+(v-Number(i===actual))**2,0);
 return {brier:p.length===2?b/2:b,logLoss:-Math.log(Math.max(1e-15,Math.min(1-1e-15,p[actual])))};
}
function summary(rows,side,outcomes){
 const n=rows.length,losses=rows.map(r=>loss(r[side],r.actual));
 const bins=outcomes.map((outcome,i)=>{
  const cells=Array.from({length:10},()=>({count:0,p:0,y:0}));
  for(const r of rows){const p=r[side][i],b=cells[Math.min(9,Math.floor(p*10))];b.count++;b.p+=p;b.y+=Number(r.actual===i);}
  return {outcome,ece:n?cells.reduce((s,c)=>s+(c.count?Math.abs(c.p-c.y)/n:0),0):null};
 });
 return {n,brierScore:mean(losses.map(x=>x.brier)),logLoss:mean(losses.map(x=>x.logLoss)),meanClasswiseECE:mean(bins.filter(x=>x.ece!==null).map(x=>x.ece)),classwiseECE:bins};
}
function report(rows,outcomes){
 const champion=summary(rows,'champion',outcomes),challenger=summary(rows,'challenger',outcomes);
 return {pairedEvents:rows.length,champion,challenger,brierDifference:rows.length?challenger.brierScore-champion.brierScore:null,logLossDifference:rows.length?challenger.logLoss-champion.logLoss:null,forecastHashes:rows.map(r=>({eventKey:r.eventKey,champion:r.championHash,challenger:r.challengerHash}))};
}
export function compareChampionChallenger(entries,{now=Date.now(),expectedHeadHash,championAnchorHash,challengerAnchorHash,baselineFrom,recentFrom,recentUntil,minPairedEvents=100,minCoverage=.9,maxIssuanceGapMs=300000,brierDriftThreshold=.03,eceDriftThreshold=.05}={}){
 const from=time(baselineFrom),split=time(recentFrom),end=time(recentUntil);
 if(![expectedHeadHash,championAnchorHash,challengerAnchorHash].every(hash)||![from,split,end,now].every(Number.isFinite)||!(from<split&&split<end&&end<=now)||!Number.isInteger(minPairedEvents)||minPairedEvents<20||!Number.isFinite(minCoverage)||minCoverage<.5||minCoverage>1||!Number.isFinite(maxIssuanceGapMs)||maxIssuanceGapMs<0||maxIssuanceGapMs>3600000||![brierDriftThreshold,eceDriftThreshold].every(x=>Number.isFinite(x)&&x>0&&x<=1))return fail('INVALID_COMPARISON_CONFIGURATION');
 const audit=inspectChronologicalLedger(entries,{now,expectedHeadHash});if(!audit.ok)return fail(audit.reason);
 const forecasts=entries.filter(e=>e.record.kind==='FORECAST'),settlements=new Map(entries.filter(e=>e.record.kind==='SETTLEMENT').map(e=>[e.record.forecastHash,e.record]));
 const a=forecasts.find(e=>e.entryHash===championAnchorHash),b=forecasts.find(e=>e.entryHash===challengerAnchorHash);
 if(!a||!b||model(a.record)===model(b.record)||lane(a.record.contract)!==lane(b.record.contract))return fail('MODEL_OR_SCOPE_ANCHOR_MISMATCH');
 const l=lane(a.record.contract),am=model(a.record),bm=model(b.record),outcomes=a.record.contract.outcomes;
 const pool=new Map();
 for(const e of forecasts){
  const r=e.record,t=time(r.issuedAt),m=model(r);
  if(lane(r.contract)!==l||![am,bm].includes(m)||t<from||t>=end)continue;
  const k=event(r.contract),pair=pool.get(k)??{};
  const side=m===am?'a':'b';
  if(pair[side])return fail('REPEATED_EVENT_IN_COMPARISON_LANE');
  pair[side]=e;pool.set(k,pair);
 }
 const windows={baseline:{candidateEvents:0,missingForecast:0,timingMismatch:0,pending:0,refunds:0,settlementMismatch:0,rows:[]},recent:{candidateEvents:0,missingForecast:0,timingMismatch:0,pending:0,refunds:0,settlementMismatch:0,rows:[]}};
 for(const [eventKey,p] of pool){
  const f=p.a?.record,g=p.b?.record;
  const ta=f?time(f.issuedAt):null,tb=g?time(g.issuedAt):null;
  const window=Math.min(ta??Infinity,tb??Infinity)<split?windows.baseline:windows.recent;
  window.candidateEvents++;
  if(!f||!g){window.missingForecast++;continue;}
  if(Math.abs(ta-tb)>maxIssuanceGapMs||(ta<split)!==(tb<split)||time(f.startAt)!==time(g.startAt)){window.timingMismatch++;continue;}
  const s=settlements.get(p.a.entryHash),q=settlements.get(p.b.entryHash);
  // Freeze baseline labels at the recent-window boundary. Recent labels use audit time.
  const cutoff=window===windows.baseline?split:now;
  if(!s||!q||time(s.observedAt)>=cutoff||time(q.observedAt)>=cutoff){window.pending++;continue;}
  if(s.disposition!==q.disposition||s.outcome!==q.outcome||time(s.completedAt)!==time(q.completedAt)){window.settlementMismatch++;continue;}
  if(s.disposition!=='RESULT'){window.refunds++;continue;}
  window.rows.push({eventKey,championHash:p.a.entryHash,challengerHash:p.b.entryHash,champion:f.probabilities,challenger:g.probabilities,actual:outcomes.indexOf(s.outcome)});
 }
 const describe=w=>{
  const {rows,...counts}=w,coverage=w.candidateEvents?rows.length/w.candidateEvents:null;
  return {...counts,coverage,adequate:rows.length>=minPairedEvents&&coverage>=minCoverage&&w.settlementMismatch===0,...report(rows,outcomes)};
 };
 const baseline=describe(windows.baseline),recent=describe(windows.recent);
 const adequate=baseline.adequate&&recent.adequate;
 const drift=side=>{
  const old=baseline[side],current=recent[side],brier=old.brierScore===null||current.brierScore===null?null:current.brierScore-old.brierScore,ece=old.meanClasswiseECE===null||current.meanClasswiseECE===null?null:current.meanClasswiseECE-old.meanClasswiseECE;
  return {brierChange:brier,eceChange:ece,flag:adequate?(brier>=brierDriftThreshold||ece>=eceDriftThreshold?'DEGRADATION_REVIEW':'NO_THRESHOLD_BREACH'):'INSUFFICIENT_EVIDENCE'};
 };
 const comparison=adequate?(recent.brierDifference<0&&recent.logLossDifference<0?'CHALLENGER_LOWER_PAIRED_LOSSES_REVIEW_ONLY':recent.brierDifference>0&&recent.logLossDifference>0?'CHAMPION_LOWER_PAIRED_LOSSES_REVIEW_ONLY':'MIXED_OR_TIED_METRICS'):'INSUFFICIENT_PAIRED_EVIDENCE';
 return {status:'RETROSPECTIVE_MODEL_COMPARISON_ONLY',ledgerHead:audit.headHash,champion:{modelId:a.record.modelId,version:a.record.modelVersion,artifact:a.record.modelArtifactSha256},challenger:{modelId:b.record.modelId,version:b.record.modelVersion,artifact:b.record.modelArtifactSha256},outcomes,brierDefinition:outcomes.length===2?'BINARY_MEAN_SQUARED_ERROR':'MULTICLASS_SUM_SQUARED_ERROR',thresholds:{minPairedEvents,minCoverage,maxIssuanceGapMs,brierDriftThreshold,eceDriftThreshold},baseline,recent,drift:{champion:drift('champion'),challenger:drift('challenger')},comparison,sourceAuthenticityCertified:false,prospectiveEvaluationCertified:false,independentFinalHoldoutCertified:false,statisticalSignificanceEstablished:false,promotionEligible:false,executionEligible:false};
}
