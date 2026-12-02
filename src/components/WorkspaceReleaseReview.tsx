'use client';
import {useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
type ReleaseReport={ok:true;mode:'WORKSPACE_RELEASE_REVIEW';status:'NOT_CERTIFIED';generatedAt:string;deploymentCommit:string|null;checks:{id:string;binding:string;status:string}[];flags:Record<string,boolean>;schemaBlockers:string[];featureBlockers:string[];evidenceBlockers:string[];schemaProbePassed:boolean;paperBindingAliasDetected:boolean;paperPhysicalIsolationCertified:false;liveCoverageCertified:false;launchCertified:false;productionPromotionAuthorized:false;executable:false;oddsApiCreditsSpent:0;externalProviderRequests:0;ordersPlaced:0;writesPerformed:0;scope:'SCHEMA_AND_CONFIGURATION_ONLY'};
const pretty=(s:string)=>s.replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2');
export default function WorkspaceReleaseReview({operatorToken}:{operatorToken:string}){
 const [report,setReport]=useState<ReleaseReport|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const requests=useRef(createOperationsRequestScope());
 useEffect(()=>{const scope=requests.current;return()=>scope.reset()},[]);
 async function audit(){
  if(!operatorToken.trim()||busy)return;
  const request=requests.current.begin();setBusy(true);setError('');setReport(null);
  try{
   const response=await fetch('/api/operations/workspace-release-review',{headers:{authorization:'Bearer '+operatorToken.trim()},cache:'no-store',signal:request.signal});
   const data=await response.json();
   if(!response.ok||data?.ok!==true||data.mode!=='WORKSPACE_RELEASE_REVIEW'||data.scope!=='SCHEMA_AND_CONFIGURATION_ONLY'||data.status!=='NOT_CERTIFIED'||data.launchCertified!==false||data.productionPromotionAuthorized!==false||data.liveCoverageCertified!==false||data.paperPhysicalIsolationCertified!==false||data.executable!==false||data.ordersPlaced!==0||data.writesPerformed!==0||data.externalProviderRequests!==0||data.oddsApiCreditsSpent!==0)throw Error('Release evidence unavailable or incompatible.');
   if(request.isCurrent())setReport(data);
  }catch(e){if(request.isCurrent())setError(request.signal.aborted?'Release audit timed out. Retry manually.':e instanceof Error?e.message:'Release review unavailable.')}
  finally{request.finish();if(request.isCurrent())setBusy(false)}
 }
 return <section className="efops-panel" aria-label="Workspace release review">
  <div className="efops-panel-head"><div><h2>Workspace Release Readiness</h2><p>Schema and configuration checks across the operations workspaces.</p></div><button className="efops-action" disabled={!operatorToken.trim()||busy} onClick={()=>void audit()}>{busy?'Checking…':'Run release audit'}</button></div>
  <p>Read-only, zero-row schema probes. No provider polling, migrations, actual wager submissions or production promotion.</p>
  {!operatorToken.trim()&&<p>Enter your operator token above to run the protected audit.</p>}
  {error&&<p className="efops-error" role="alert">{error}</p>}
  {report&&<>
   <p role="status"><strong>Launch not certified</strong> · {new Date(report.generatedAt).toLocaleString()} · Deployment commit: {report.deploymentCommit??'Unavailable'}</p>
   <div className="efops-grid"><div className="efops-stat"><span>Readable schema groups</span><strong>{report.checks.filter(c=>c.status==='SCHEMA_READABLE').length} / {report.checks.length}</strong><small>Schema access only</small></div><div className="efops-stat"><span>Schema blockers</span><strong>{report.schemaBlockers.length}</strong><small>Binding or query failure</small></div><div className="efops-stat"><span>Feature blockers</span><strong>{report.featureBlockers.length}</strong><small>Configuration is not certification</small></div><div className="efops-stat"><span>Independent evidence required</span><strong>{report.evidenceBlockers.length}</strong><small>Not resolved by schema checks</small></div></div>
   <div className="efops-tablebox"><h3>Storage contracts</h3><table><thead><tr><th>Workspace</th><th>Binding</th><th>Schema probe</th></tr></thead><tbody>{report.checks.map(c=><tr key={c.id}><td>{pretty(c.id)}</td><td>{c.binding}</td><td>{pretty(c.status)}</td></tr>)}</tbody></table></div>
   <div className="efops-tablebox"><h3>Configured feature gates</h3><table><thead><tr><th>Feature</th><th>Configuration</th></tr></thead><tbody>{Object.entries(report.flags).map(([name,value])=><tr key={name}><td>{pretty(name)}</td><td>{value?'Enabled / present':'Disabled / absent'}</td></tr>)}</tbody></table></div>
   <h3>Release blockers</h3>
   {[['Schema checks',report.schemaBlockers],['Feature configuration',report.featureBlockers],['Independent evidence and acceptance',report.evidenceBlockers]].map(([title,items])=><div key={String(title)}><h4>{title as string}</h4>{(items as string[]).length?<ul>{(items as string[]).map(s=><li key={s}>{pretty(s)}</li>)}</ul>:<p>No blockers in this audit category.</p>}</div>)}
   {report.paperBindingAliasDetected&&<p className="efops-error">Paper binding aliases another database binding. Paper access is blocked; separate objects alone do not prove physical isolation.</p>}
   <p>Even when every schema probe succeeds, data freshness, licensing, actual database isolation, calibrated model performance, sportsbook routing and visual acceptance still require separate evidence.</p>
  </>}
 </section>
}
