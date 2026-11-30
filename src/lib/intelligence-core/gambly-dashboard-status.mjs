/** Server-side aggregate read projection; no raw receipt payloads or trading metrics. */
import {createGamblyReceiptStore} from './gambly-receipt-store.mjs';
const flags={readOnly:true,sourceAuthenticityCertified:false,remoteWriterConfigured:false,calibrationEligible:false,executionEligible:false,oddsApiCalls:0,brier:null,logLoss:null,roi:null};
const result=(status,extra={})=>({ok:true,status,...flags,receiptCount:null,latestCaptureAt:null,reportedLedgerCount:null,reportedProspective:null,reportedEligible:null,reportedScored:null,...extra});
export async function readGamblyDashboardStatus({enabled,client,now=Date.now(),maxAgeMs=3600000}={}){
 if(enabled!==true)return result('DISABLED');
 if(!client||typeof client.query!=='function')return result('DATABASE_UNAVAILABLE');
 if(!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)return result('INVALID_CLOCK');
 try{
  const r=await createGamblyReceiptStore(client).read();
  if(r.status!=='RECEIPT_CHAIN_RESEARCH_ONLY')return result('RECEIPT_STORE_UNAVAILABLE_OR_INVALID');
  if(!r.latest)return result('NO_STORED_RECEIPTS',{receiptCount:r.sequence});
  const p=r.latest,t=Date.parse(p.capturedAt);
  if(!Number.isFinite(t)||t>now)return result('INVALID_CAPTURE_TIME');
  const stale=now-t>maxAgeMs;
  return result(stale?'STALE_RECEIPT':p.sourceStatus==='EMPTY_EXPORT_ONLY'?'EMPTY_EXPORT_RECEIPT':'NONEMPTY_EXPORT_REVIEW_REQUIRED',{receiptCount:r.sequence,latestCaptureAt:p.capturedAt,reportedLedgerCount:p.total,reportedProspective:p.prospective,reportedEligible:p.declaredEligible,reportedScored:p.declaredScored});
 }catch{return result('RECEIPT_STORE_UNAVAILABLE_OR_INVALID');}
}
