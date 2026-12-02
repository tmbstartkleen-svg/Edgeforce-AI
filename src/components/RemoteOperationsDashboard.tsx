'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {createOperationsRequestScope,readOperationsResponse} from '@/lib/operations-request.mjs';
import './remote-operations-dashboard.css';
import SportsEvidencePanel from './SportsEvidencePanel';
import PredictionArbitrageStudio from './PredictionArbitrageStudio';
import PaperScalpReview from './PaperScalpReview';
import SportsbookTradingWorkspace from './SportsbookTradingWorkspace';
import ArchivedOddsScreen from './ArchivedOddsScreen';
import PortfolioReview from './PortfolioReview';
import InGameReview from './InGameReview';
import ProviderArchiveReview from './ProviderArchiveReview';
import WorkspaceReleaseReview from './WorkspaceReleaseReview';
import type {ArchivedOddsScreen as ArchivedOddsReport} from '@/lib/intelligence-core/market-opportunity-engine.mjs';
import type {SlipMarket} from '@/lib/intelligence-core/sportsbook-slip.mjs';
type Summary={total:number;recent:number;draftKingsRecent:number;independentProvidersRecent:number;mostRecentAt?:string|null};
type MarketRow={sport:string;bookmaker:string;provider:string;quote_count:number;most_recent_at:string};
type AgentRow={agent_id:string;status:string;count:number;most_recent_at:string};
type ModelEdgeCandidate={eventId:string;marketKey:string;selection:string;targetBook:string;odds:number;
 modelProbability:number;breakEvenProbability:number;edgePercentagePoints:number;expectedRoi:number;status:string;
 modelVersion:string;modelCreatedAt:string;validationEvidenceGrade:string;validationEvidenceId:string;sourceObservedAt:number;
 calibration:{sampleSize:number;brierScore:number;logLoss:number;calibrationError:number};
 productionBetRecommendationAuthorized:false};
type ModelEdgeReview={mode:string;modelsExamined:number;eligibleModels:number;calibrationMatched:number;exactQuoteMatches:number;
 candidateCount:number;candidates:ModelEdgeCandidate[];rejectionReasons:Record<string,number>;productionBetRecommendationAuthorized:false};
type OpportunityReview={ok:boolean;status?:string;error?:string;generatedAt?:string;verified?:{acceptedQuotes:number;rowsExamined:number;rejections:Record<string,number>};
 opportunities?:{opportunities:SlipMarket[];lowHold?:SlipMarket[];oddsScreen?:ArchivedOddsReport;evaluatedGroups:number;
  blocked?:{eventId?:string;marketKey:string;bookmaker?:string;selection?:string;reason:string}[]};
 archiveReadLimits?:{quoteCap:number;registryCap:number;quoteCapReached:boolean;registryCapReached:boolean};
 modelEdgeReview?:ModelEdgeReview;modelVerifiedEdges?:unknown[]};
type Snapshot={ok:boolean;status:string;reason?:string;error?:string;generatedAt?:string;build?:string|number;
 blockers?:string[];summary?:Summary;providers?:{id:string;name:string;bookmaker:string;enabled:boolean;credentialConfigured:boolean|null}[];
 marketSummary?:MarketRow[];agentSummary?:AgentRow[];readOnly?:boolean;oddsApiCalls?:number;notes?:string[]};
function displayTime(s?:string|number|null){if(s===undefined||s===null||s==='')return 'Unavailable';const d=new Date(s);return Number.isFinite(d.getTime())?d.toLocaleString():'Unavailable'}
export default function RemoteOperationsDashboard(){
 const [token,setToken]=useState('');const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
 const [error,setError]=useState('');const [loading,setLoading]=useState(false);
 const [opportunityData,setOpportunityData]=useState<OpportunityReview|null>(null);const [opportunityError,setOpportunityError]=useState('');const [opportunityLoading,setOpportunityLoading]=useState(false);
 const [sport,setSport]=useState('ALL');const [view,setView]=useState<'overview'|'markets'|'agents'|'opportunities'|'prediction-arbs'|'odds-screen'|'paper-scalp'|'in-game'|'portfolio'|'release-review'>('opportunities');
 const dashboardRequests=useRef(createOperationsRequestScope());
 const opportunityRequests=useRef(createOperationsRequestScope());
 const [autoRefresh,setAutoRefresh]=useState(false);
 const [sessionRevision,setSessionRevision]=useState(0);
 const clearSession=useCallback(()=>{
  dashboardRequests.current.reset();opportunityRequests.current.reset();setSessionRevision(n=>n+1);
  setSnapshot(null);setOpportunityData(null);setError('');setOpportunityError('');
  setLoading(false);setOpportunityLoading(false);setAutoRefresh(false);setSport('ALL');
 },[]);
 useEffect(()=>{
  const dashboard=dashboardRequests.current;const opportunities=opportunityRequests.current;
  return()=>{dashboard.reset();opportunities.reset()};
 },[]);
 const loadOpportunities=useCallback(async()=>{
  if(!token.trim())return;
  const request=opportunityRequests.current.begin();setOpportunityLoading(true);setOpportunityError('');
  try{
   const response=await fetch('/api/operations/sportsbook-opportunities',{headers:{authorization:'Bearer '+token.trim()},cache:'no-store',signal:request.signal});
   const data=await readOperationsResponse<OpportunityReview>(response);
   if(request.isCurrent())setOpportunityData(data);
  }catch(e){if(request.isCurrent()){setOpportunityError(request.signal.aborted?'Request timed out. Try again.':e instanceof Error?e.message:'Unable to load opportunity evidence.');setOpportunityData(null)}}
  finally{request.finish();if(request.isCurrent())setOpportunityLoading(false)}
 },[token]);
 const refresh=useCallback(async(loadScanner=false)=>{
  if(!token.trim()){setError('Enter the authorized operator token to load private operations data.');return}
  const request=dashboardRequests.current.begin();setLoading(true);setError('');
  try{
   const response=await fetch('/api/operations/remote-dashboard',{headers:{authorization:'Bearer '+token.trim()},cache:'no-store',signal:request.signal});
   const data=await readOperationsResponse<Snapshot>(response);
   if(request.isCurrent()){setSnapshot(data);if(loadScanner)void loadOpportunities();}
  }catch(e){if(request.isCurrent()){
   setError(request.signal.aborted?'Request timed out. Try again.':e instanceof Error?e.message:'Unable to reach the dashboard.');
   setSnapshot(null);setOpportunityData(null);opportunityRequests.current.reset();setOpportunityLoading(false);setAutoRefresh(false);
  }}finally{request.finish();if(request.isCurrent())setLoading(false)}
 },[token,loadOpportunities]);
 useEffect(()=>{
  if(!autoRefresh||!token||!snapshot)return;
  const t=setInterval(()=>{if(document.visibilityState==='visible'&&!loading)void refresh()},60000);
  return()=>clearInterval(t);
 },[autoRefresh,token,snapshot,loading,refresh]);

 const sports=[...new Set((snapshot?.marketSummary||[]).map(x=>x.sport))].sort();
 const markets=(snapshot?.marketSummary||[]).filter(x=>sport==='ALL'||x.sport===sport);
 const stale=!snapshot?.summary?.recent;
 return <div className="efops-app">
  <aside className="efops-side" aria-label="Operations navigation"><div className="efops-brand"><strong>EDGEFORCE</strong><span>INTELLIGENCE OPERATIONS</span></div>
   <div className="efops-side-caption">WORKSPACE</div>
   {(['overview','markets','opportunities','odds-screen','in-game','portfolio','prediction-arbs','paper-scalp','agents','release-review'] as const).map(tab=><button key={tab} aria-current={view===tab?'page':undefined} className={view===tab?'efops-tab active':'efops-tab'} onClick={()=>{setView(tab);if((tab==='opportunities'||tab==='odds-screen')&&snapshot&&token.trim())void loadOpportunities()}}>{tab==='overview'?'▣  Command Center':tab==='markets'?'≡  Sportsbook Coverage':tab==='opportunities'?'◇  Arbitrage Finder / Opportunity Review':tab==='odds-screen'?'▥  Odds Screen':tab==='in-game'?'◉  In-Game Monitor':tab==='portfolio'?'▤  Portfolio EV':tab==='prediction-arbs'?'↔  Kalshi / Polymarket':tab==='paper-scalp'?'◈  Paper Scalping':tab==='release-review'?'▣  Release Readiness':'◈  Agent Monitoring'}</button>)}
   <div className="efops-side-caption">OTHER TOOLS</div>
   <Link className="efops-link" href="/">↗ EdgeForce Dashboard</Link>
   <Link className="efops-link" href="/network">↗ Agent Command Network</Link>
   <Link className="efops-link" href="/network/coverage">↗ Sports Coverage Inspector</Link>
   <div className="efops-foot">Live data only when independently confirmed. Dashboard never calls paid sportsbook providers.</div>
  </aside>
  <main className="efops-main">
   <header className="efops-header"><div><div className="efops-eyebrow">EDGEFORCE / SECURE REMOTE OPERATIONS</div><h1>Sports Intelligence Command Center</h1><p>Source coverage, odds availability and specialist workload — without consuming odds API credits.</p></div><span className="efops-pill">{view==='paper-scalp'?'PAPER REVIEW / HALT ONLY':'READ-ONLY'}</span></header>
   <form className="efops-auth" onSubmit={e=>{e.preventDefault();void refresh(true)}}><label htmlFor="efops-token">Operator authentication</label><div><input id="efops-token" autoComplete="off" type="password" value={token} onChange={e=>{clearSession();setToken(e.target.value)}} placeholder="Enter your configured operator / cron token"/><button type="submit" disabled={loading||!token.trim()}>{loading?'Checking…':'Refresh dashboard'}</button><button type="button" className="efops-quiet" onClick={()=>{clearSession();setToken('')}}>Lock</button></div><small>Token stays in this page memory only. It is never added to the URL or stored in browser storage.</small>{error&&<p className="efops-error" role="alert">{error}</p>}</form>
   {view==='release-review'?<WorkspaceReleaseReview key={sessionRevision} operatorToken={token}/>:!snapshot?<div className="efops-empty"><h2>Connect to view your operational data</h2><p>After authentication, EdgeForce reports actual stored odds, DraftKings-labelled availability, registered providers and recorded agent tasks. Missing information remains explicitly unavailable.</p></div>:<>
    <label className="efops-check"><input type="checkbox" checked={autoRefresh} onChange={e=>setAutoRefresh(e.target.checked)}/> Refresh every minute while this tab is visible</label><div className="efops-status" role="status"><strong>{snapshot.status==='DEGRADED'?'● Data coverage needs attention':snapshot.status==='BLOCKED'?'● Database connection blocked':'● Read-only operational snapshot'}</strong><span>Updated {displayTime(snapshot.generatedAt)} · Build {snapshot.build??'—'}</span></div>
    {view==='overview'&&<><div className="efops-grid">
     <div className="efops-stat"><span>Stored quotes</span><strong>{snapshot.summary?.total.toLocaleString()??'—'}</strong><small>Historical records</small></div>
     <div className="efops-stat"><span>Last 20 minutes</span><strong>{snapshot.summary?.recent.toLocaleString()??'—'}</strong><small>{stale?'No recent stored prices':'Persistence observed'}</small></div>
     <div className="efops-stat"><span>DraftKings-labelled</span><strong>{snapshot.summary?.draftKingsRecent.toLocaleString()??'—'}</strong><small>Last 20 minutes; authenticity not certified</small></div>
     <div className="efops-stat"><span>Provider labels active</span><strong>{snapshot.summary?.independentProvidersRecent??'—'}</strong><small>Not independent-upstream certification</small></div>
    </div><div className="efops-panel"><h2>Launch blockers</h2>{snapshot.blockers?.length?<ul>{snapshot.blockers.map(x=><li key={x}>{x.replaceAll('_',' ')}</li>)}</ul>:<p>No basic storage-count blockers detected. Provider authenticity, full market coverage and independent model calibration are still unverified.</p>}</div><div className="efops-panel"><h2>Configured odds providers</h2><div className="efops-tablebox"><table><thead><tr><th>Provider</th><th>Book label</th><th>Enabled</th><th>Credential</th></tr></thead><tbody>{(snapshot.providers||[]).map(x=><tr key={x.id}><td>{x.name}</td><td>{x.bookmaker}</td><td>{x.enabled?'Yes':'No'}</td><td>{x.credentialConfigured===null?'Not disclosed':x.credentialConfigured?'Configured':'Missing'}</td></tr>)}</tbody></table></div></div></>}
    {view==='markets'&&<><ProviderArchiveReview operatorToken={token}/><SportsEvidencePanel token={token}/></>}
    {view==='markets'&&<div className="efops-panel"><div className="efops-panel-head"><h2>Stored bookmaker coverage — 20 minutes</h2><label>Sport <select value={sport} onChange={e=>setSport(e.target.value)}><option value="ALL">All sports</option>{sports.map(x=><option key={x}>{x}</option>)}</select></label></div><div className="efops-tablebox"><table><thead><tr><th>Sport</th><th>Bookmaker</th><th>Provider</th><th>Quotes</th><th>Last stored</th></tr></thead><tbody>{markets.map((x,i)=><tr key={i}><td>{x.sport}</td><td>{x.bookmaker}</td><td>{x.provider}</td><td>{x.quote_count}</td><td>{displayTime(x.most_recent_at)}</td></tr>)}</tbody></table>{!markets.length&&<p>No stored bookmaker observations match this filter.</p>}</div></div>}
    {view==='opportunities'&&<><SportsbookTradingWorkspace arbs={opportunityData?.opportunities?.opportunities??[]} lowHold={opportunityData?.opportunities?.lowHold??[]} loading={opportunityLoading} onRefresh={loadOpportunities} generatedAt={opportunityData?.generatedAt}/><div className="efops-panel"><div className="efops-panel-head"><h2>Archived-odds opportunity review</h2><button className="efops-tab" style={{width:'auto'}} disabled={opportunityLoading} onClick={()=>void loadOpportunities()}>{opportunityLoading?'Reviewing…':'Refresh evidence'}</button></div>
     <p>Only source-dated D1 sportsbook observations are evaluated. Model +EV research joins stored model and validation assertions with prior calibration records and matching post-forecast quotes for upcoming games.</p>
     {opportunityError&&<p className="efops-error" role="alert">{opportunityError}</p>}
     {opportunityData&&<><div className="efops-grid">
      <div className="efops-stat"><span>Source-validated quotes</span><strong>{opportunityData.verified?.acceptedQuotes??0}</strong><small>Last 20 minutes</small></div>
      <div className="efops-stat"><span>Theoretical opportunities</span><strong>{opportunityData.opportunities?.opportunities.length??0}</strong><small>Not executable confirmation</small></div>
      <div className="efops-stat"><span>Reviewed groups</span><strong>{opportunityData.opportunities?.evaluatedGroups??0}</strong><small>Compatible markets only</small></div>
      <div className="efops-stat"><span>Model +EV review</span><strong>{opportunityData.modelEdgeReview?.candidateCount??0}</strong><small>Review only · never auto-authorized</small></div>
     </div>
     <div className="efops-tablebox"><h3>Excluded pricing evidence</h3>
      <p>The scanner compares the latest stored book prices for exact market identities. Conflicting latest prices are excluded.</p>
      {!!opportunityData.opportunities?.blocked?.length&&<details><summary>Excluded pricing evidence ({opportunityData.opportunities.blocked.length})</summary>
       <ul>{opportunityData.opportunities.blocked.slice(0,10).map((item,i)=><li key={i}>{[item.eventId,item.marketKey,item.bookmaker,item.selection].filter(Boolean).join(' · ')}: {item.reason.replaceAll('_',' ').toLowerCase()}</li>)}</ul>
       {opportunityData.opportunities.blocked.length>10&&<p>Showing 10 of {opportunityData.opportunities.blocked.length} excluded pricing checks.</p>}
      </details>}
     </div>
     <div className="efops-tablebox"><h3>Independent-model edge review</h3>
      <p>Candidate rows require an upcoming event, exact market identity, the latest stored forecast for that model version and contract, prior calibration with complete numeric scores, an unambiguous latest DraftKings price and at least two upstream IDs. The forecast must predate its quotes and be marked independent/out-of-sample. Validation grades and IDs are model-supplied assertions; validation records and upstream ownership are not independently verified here.</p>
      <table><thead><tr><th>Event / market / selection</th><th>Target price</th><th>Model / break-even</th><th>Edge</th><th>Expected ROI</th><th>Validation assertion</th><th>Status</th></tr></thead>
       <tbody>{(opportunityData.modelEdgeReview?.candidates||[]).map((x,i)=><tr key={x.eventId+'|'+x.marketKey+'|'+x.selection+'|'+i}>
        <td>{x.eventId} · {x.marketKey}<br/><small>{x.selection} · model {x.modelVersion}</small></td>
        <td>{x.targetBook} {x.odds>0?'+':''}{x.odds}<br/><small>{displayTime(x.sourceObservedAt)}</small></td>
        <td>{(x.modelProbability*100).toFixed(1)}% / {(x.breakEvenProbability*100).toFixed(1)}%</td>
        <td>{x.edgePercentagePoints>0?'+':''}{x.edgePercentagePoints.toFixed(2)} pp</td>
        <td>{x.expectedRoi>0?'+':''}{x.expectedRoi.toFixed(2)}%</td>
        <td>{x.validationEvidenceGrade}<br/><small>{x.calibration.sampleSize} samples · Brier {x.calibration.brierScore.toFixed(3)} · cal err {(x.calibration.calibrationError*100).toFixed(1)}%</small></td>
        <td>{x.status.replaceAll('_',' ')}<br/><small>Review only · execution NONE</small></td>
       </tr>)}</tbody>
      </table>
      {!opportunityData.modelEdgeReview?.candidateCount&&<p>No stored model/quote candidate passed every evidence gate. No model probability is inferred from sportsbook prices.</p>}
      {!!Object.keys(opportunityData.modelEdgeReview?.rejectionReasons||{}).length&&<p><strong>Blocked evidence:</strong> {Object.entries(opportunityData.modelEdgeReview?.rejectionReasons||{}).slice(0,8).map(([reason,n])=>reason.replaceAll('_',' ')+' ('+n+')').join(' · ')}</p>}
     </div></>}
    </div></>}
    {view==='odds-screen'&&<>{opportunityError&&<p className="efops-error" role="alert">{opportunityError}</p>}<ArchivedOddsScreen report={opportunityData?.opportunities?.oddsScreen} limits={opportunityData?.archiveReadLimits} loading={opportunityLoading} onRefresh={loadOpportunities}/></>}
    {view==='in-game'&&<InGameReview operatorToken={token}/>}
    {view==='portfolio'&&<PortfolioReview operatorToken={token}/>}
    {view==='prediction-arbs'&&<PredictionArbitrageStudio operatorToken={token}/>}
     {view==='paper-scalp'&&<PaperScalpReview operatorToken={token}/>}
    {view==='agents'&&<div className="efops-panel"><h2>Recorded specialist execution</h2><div className="efops-tablebox"><table><thead><tr><th>Specialist</th><th>Status</th><th>Executions</th><th>Last scheduled</th></tr></thead><tbody>{(snapshot.agentSummary||[]).map((x,i)=><tr key={i}><td>{x.agent_id}</td><td>{x.status}</td><td>{x.count}</td><td>{displayTime(x.most_recent_at)}</td></tr>)}</tbody></table>{!snapshot.agentSummary?.length&&<p>No recorded specialist tasks in this period. Registered roles are not proof of running agents.</p>}</div></div>}
    <p className="efops-disclosure">Read-only database snapshot · Zero live sportsbook polling from this dashboard · The presence of a stored quote does not certify an executable offer or positive expected value.</p>
   </>}
  </main></div>
}
