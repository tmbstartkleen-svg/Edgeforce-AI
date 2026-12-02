'use client';
import {useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
import type {ProviderArchiveReport} from '@/lib/intelligence-core/provider-archive-coverage.mjs';
const stamp=(s:string|null)=>s?new Date(s).toLocaleString():'Unavailable';
const label=(s:string)=>s.replaceAll('_',' ');
export default function ProviderArchiveReview({operatorToken}:{operatorToken:string}){
 const [report,setReport]=useState<ProviderArchiveReport|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const requests=useRef(createOperationsRequestScope());
 useEffect(()=>{const scope=requests.current;return()=>scope.reset()},[operatorToken]);
 async function load(){
  if(!operatorToken.trim()||busy)return;
  const req=requests.current.begin();setBusy(true);setReport(null);setError('');
  try{
   const response=await fetch('/api/operations/provider-archive-review',{headers:{authorization:'Bearer '+operatorToken.trim()},cache:'no-store',signal:req.signal});
   const data=await response.json();
   if(!response.ok||data?.ok!==true||data?.report?.mode!=='PROVIDER_ARCHIVE_COVERAGE'||data.report.liveConnectivityCertified!==false||
    data.report.independentOwnershipCertified!==false||data.report.externalRequests!==0)
    throw Error('Provider archive evidence is unavailable.');
   if(req.isCurrent())setReport(data.report);
  }catch(e){if(req.isCurrent())setError(req.signal.aborted?'Request timed out. Retry the audit.':e instanceof Error?e.message:'Provider review unavailable.')}
  finally{req.finish();if(req.isCurrent())setBusy(false)}
 }
 const t=report?.totals;
 return <section className="efops-panel" aria-label="Provider coverage audit">
  <div className="efops-panel-head"><div><h2>Provider Connectivity Evidence</h2><p>Recent database arrivals, accepted source-dated prices and declared upstream labels.</p></div><button className="efops-action" onClick={()=>void load()} disabled={busy||!operatorToken.trim()}>{busy?'Auditing…':'Audit provider archive'}</button></div>
  <p>Read-only 20-minute receipt window. Credentials, licensing, live connectivity, and independent ownership are not certified by this review. Zero provider calls.</p>
  {error&&<p className="efops-error" role="alert">{error}</p>}
  {report&&<><p>{label(report.status)} · {stamp(report.asOf)} · {report.registryRowsRead} registry rows · {report.archiveRowsRead} archive rows</p>
   {!t&&<p className="efops-error" role="status">Totals withheld: the registry is ambiguous or the bounded query exceeded its limit.</p>}
   {t&&<>
    <div className="efops-grid">{([['Registered sources',t.registered],['Enabled sources',t.enabled],['Sources with accepted evidence',t.withAcceptedEvidence],['Distinct upstream labels',t.distinctUpstreamLabels],['Distinct accepted quotes',t.acceptedDistinctQuotes],['Sports with accepted prices',t.sportsObserved]] as const).map(([key,value])=><div className="efops-stat" key={key}><span>{key}</span><strong>{value}</strong><small>Receipt-window evidence only</small></div>)}</div>
    <p>DraftKings-labelled price evidence: {t.draftKingsLabelObserved?'Observed in accepted sample':'Not observed in accepted sample'}. Not full DraftKings coverage.</p>
    <div className="efops-tablebox"><h3>Registry &amp; source health evidence</h3><table><thead><tr><th>Source / upstream</th><th>Observed status</th><th>Received / accepted</th><th>Last accepted source time</th><th>Last accepted receipt</th><th>Max accepted lag</th><th>Observed books / sports</th></tr></thead><tbody>{report.providers.map(p=><tr key={p.sourceId}><td>{p.sourceId}<br/><small>{p.upstreamId}</small></td><td>{label(p.status)}</td><td>{p.receivedRows} / {p.acceptedDistinctQuotes}<br/><small>{p.rejectedEvidence} rejected evidence items</small></td><td>{stamp(p.lastAcceptedSourceAt)}</td><td>{stamp(p.lastAcceptedReceiptAt)}</td><td>{p.maxAcceptedReceiptLagMs===null?'—':(p.maxAcceptedReceiptLagMs/1000).toFixed(1)+' s'}</td><td>{p.books.join(', ')||'None'}<br/><small>{p.sports.join(', ')||'None'}</small></td></tr>)}</tbody></table>{!report.providers.length&&<p>No registered odds sources.</p>}</div>
    <div className="efops-tablebox"><h3>Coverage by observed sport</h3><table><thead><tr><th>Sport</th><th>Book labels</th><th>Provider labels</th><th>Upstream labels</th><th>Distinct accepted quotes</th></tr></thead><tbody>{report.sportCoverage.map(s=><tr key={s.sport}><td>{s.sport}</td><td>{s.bookLabels.join(', ')}</td><td>{s.sourceLabels.length}</td><td>{s.upstreamLabels.length} (unverified ownership)</td><td>{s.acceptedDistinctQuotes}</td></tr>)}</tbody></table>{!report.sportCoverage.length&&<p>No accepted odds observations in the receipt window.</p>}</div>
    {!!Object.keys(report.rejections).length&&<p>Withheld evidence: {Object.entries(report.rejections).map(([key,n])=>label(key)+' ('+n+')').join(' · ')}</p>}
   </>}
  </>}
 </section>;
}
