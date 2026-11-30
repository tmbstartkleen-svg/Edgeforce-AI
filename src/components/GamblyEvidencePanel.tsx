'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope,readOperationsResponse} from '@/lib/operations-request.mjs';
import EvidenceNotificationControls from './EvidenceNotificationControls';
type Evidence={ok:boolean;status:string;receiptCount:number|null;latestCaptureAt:string|null;reportedLedgerCount:number|null;reportedProspective:number|null;reportedEligible:number|null;reportedScored:number|null};
const labels:Record<string,string>={DISABLED:'Storage read disabled',DATABASE_UNAVAILABLE:'Database unavailable',NO_STORED_RECEIPTS:'No stored receipts',STALE_RECEIPT:'Stored receipt is stale',EMPTY_EXPORT_RECEIPT:'Stored export was empty',NONEMPTY_EXPORT_REVIEW_REQUIRED:'Nonempty export requires review',RECEIPT_STORE_UNAVAILABLE_OR_INVALID:'Receipt store unavailable or invalid',INVALID_CLOCK:'Invalid clock',INVALID_CAPTURE_TIME:'Invalid capture time'};
const count=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n.toLocaleString():'Unavailable';
export default function GamblyEvidencePanel({token}:{token:string}){
 const requests=useRef(createOperationsRequestScope());
 const [data,setData]=useState<Evidence|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
 const refresh=useCallback(async()=>{
  if(!token.trim())return;
  const request=requests.current.begin();setData(null);setError('');setLoading(true);
  try{
   const response=await fetch('/api/operations/gambly-evidence',{headers:{authorization:'Bearer '+token.trim()},cache:'no-store',signal:request.signal});
   const result=await readOperationsResponse<Evidence>(response);
   if(request.isCurrent())setData(result);
  }catch(e){if(request.isCurrent())setError(request.signal.aborted?'Request timed out. Try again.':e instanceof Error?e.message:'Evidence unavailable.');}
  finally{request.finish();if(request.isCurrent())setLoading(false);}
 },[token]);
 useEffect(()=>{const scope=requests.current;return()=>scope.reset();},[token]);
 return <section className="efops-panel" aria-label="Gambly evidence">
  <div className="efops-panel-head"><h2>Gambly / Monte evidence</h2><button className="efops-action" type="button" disabled={loading||!token.trim()} onClick={()=>void refresh()}>{loading?'Checking…':'Read stored evidence'}</button></div>
  <p>Read-only metadata receipts. No live provider calls, forecast imports or order submission. Stored counts are not independently authenticated calibration evidence.</p>
  {error&&<p className="efops-error" role="alert">{error}</p>}
  {!data&&!error&&!loading&&<p>Read stored evidence to inspect the latest available receipt.</p>}
  {data&&<><div className="efops-status" role="status"><strong>{labels[data.status]??'Unknown evidence status'}</strong><span>Capture: {data.latestCaptureAt??'Unavailable'}</span></div>
   <div className="efops-grid">
    <div className="efops-stat"><span>Stored receipts</span><strong>{count(data.receiptCount)}</strong><small>Not forecasts</small></div>
    <div className="efops-stat"><span>Reported export records</span><strong>{count(data.reportedLedgerCount)}</strong><small>Source-reported</small></div>
    <div className="efops-stat"><span>Reported prospective</span><strong>{count(data.reportedProspective)}</strong><small>Not independently verified</small></div>
    <div className="efops-stat"><span>Reported scored</span><strong>{count(data.reportedScored)}</strong><small>Not certified</small></div>
   </div><p>Verified Brier score: unavailable · Verified ROI: unavailable · Live synchronization: not established.</p></>}
  <EvidenceNotificationControls status={data?.status??null}/>
 </section>;
}
