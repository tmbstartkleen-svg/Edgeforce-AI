/** Pure aggregate projection of explicit Gambly read/export responses. No remote writer. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=20000;
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
const fail=reason=>({status:'BLOCKED',reason,remoteWriterConfigured:false,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false});
function unwrap(x){
 if(obj(x)&&typeof x.text==='string'&&Object.keys(x).length===1){
  if(x.text.length>16*1024*1024)return null;
  try{return JSON.parse(x.text);}catch{return null;}
 }
 return x;
}
function validMetrics(m,max){
 if(!obj(m)||!count(m.n)||m.n>max)return false;
 for(const k of ['brier','log_loss','accuracy','ece']){
  const v=m[k];
  if(m.n===0?v!==null:!(typeof v==='number'&&Number.isFinite(v)&&v>=0&&(k==='log_loss'||v<=1)))return false;
 }
 return true;
}
export function projectGamblyReadOnlyStatus({evaluation,exportLedger,capturedAt,asOf,maxAgeMs=3600000}={}){
 const capture=time(capturedAt),now=time(asOf);
 if(![capture,now].every(Number.isFinite)||capture>now||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||now-capture>maxAgeMs)return fail('MISSING_OR_STALE_CAPTURE_TIME');
 const e=unwrap(evaluation),x=unwrap(exportLedger),l=e?.market_ledger,c=l?.calibration,b=e?.nba_baseline?.metrics;
 if(!obj(l)||l.version!=='monte-market-ledger/1'||x?.schema!==l.version||!Array.isArray(x.records)||x.records.length>20000||!Array.isArray(l.records)||!count(l.total)||!count(l.shown)||l.shown!==l.records.length||l.shown>l.total||x.records.length!==l.total)return fail('LEDGER_SCHEMA_OR_COUNT_MISMATCH');
 if(![l.reported_bets,l.settled,l.prospective,c?.eligible_forecasts].every(count)||[l.reported_bets,l.settled,l.prospective,c.eligible_forecasts].some(n=>n>l.total)||c.eligible_forecasts>l.prospective||!validMetrics(c.metrics,c.eligible_forecasts)||!validMetrics(c.verified_metrics,c.metrics.n))return fail('CALIBRATION_COUNT_OR_METRIC_MISMATCH');
 if(!obj(b)||![b.saved,b.graded,b.pending].every(count)||b.graded+b.pending!==b.saved||b.saved>2000)return fail('NBA_BASELINE_COUNT_MISMATCH');
 if(b.graded===0&&(b.brier!==null||b.log_loss!==null))return fail('EMPTY_BASELINE_METRICS_NOT_NULL');
 if(l.edgeforce_sync!=='EXPORT_ONLY_NO_REMOTE_WRITER_CONFIGURED')return fail('UNREVIEWED_SYNC_MODE');
 const audit=l.last_audit;
 if(audit!==null&&audit!==undefined&&(!obj(audit)||typeof audit.id!=='string'||!audit.id.trim()||!Number.isFinite(time(audit.created_at))||time(audit.created_at)>capture))return fail('INVALID_LAST_AUDIT');
 // Never echo raw records, IDs, performance amounts, or unverified nonempty metric values.
 return {status:l.total===0?'EMPTY_EXPORT_ONLY':'NONEMPTY_EXPORT_REVIEW_REQUIRED',schema:l.version,capturedAt:new Date(capture).toISOString(),captureAgeMs:now-capture,source:'CALLER_SUPPLIED_GAMBLY_READ_AND_EXPORT',ledger:{total:l.total,exported:x.records.length,reportedBets:l.reported_bets,settled:l.settled,prospective:l.prospective,declaredEligibleForecasts:c.eligible_forecasts,declaredScored:c.metrics.n,declaredVerifiedScored:c.verified_metrics.n},nbaBaseline:{saved:b.saved,graded:b.graded,pending:b.pending},lastAuditAt:audit?.created_at??null,brier:null,logLoss:null,roi:null,remoteWriterConfigured:false,remoteWritesPerformed:0,sourceAuthenticityCertified:false,recordIdentityReconciled:l.total===0,calibrationEligible:false,executionEligible:false};
}
