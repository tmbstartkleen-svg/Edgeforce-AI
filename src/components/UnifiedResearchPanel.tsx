'use client';
import offline from '@/lib/intelligence-core/offline-research-coverage.json';
import {useEffect,useState} from 'react';
import {releaseEvidence as r,releaseCoverage} from '@/lib/intelligence-core/dashboard-release-evidence.mjs';
import {researchSnapshot as s,summarizeReferenceWindows,type OutcomeFilter,type Horizon} from '@/lib/intelligence-core/unified-research-snapshot.mjs';
const fmt=(n:number)=>n.toLocaleString('en-US');
export default function UnifiedResearchPanel({onNavigate,operatorToken}:{onNavigate:(view:'markets'|'gambly-evidence'|'prediction-arbs')=>void;operatorToken:string}){
 const [outcome,setOutcome]=useState<OutcomeFilter>('ALL'),[seconds,setSeconds]=useState<Horizon>(60);
 const [warehouse,setWarehouse]=useState<{recordCount:number;pendingRecordCount:number;verifiedAt:string;counts:Record<string,number>;batches:{label:string;artifact:number;recordCount:number;status:'CERTIFIED'|'MARKER_PENDING';verifiedAt:string|null}[]}|null>(null);
 const [warehouseStatus,setWarehouseStatus]=useState('Not connected');
 useEffect(()=>{
  let active=true;setWarehouse(null);setWarehouseStatus(operatorToken?'Checking warehouse…':'Operator authentication required');
  if(!operatorToken)return;
  const controller=new AbortController();
  fetch('/api/operations/research-warehouse',{headers:{Authorization:'Bearer '+operatorToken},cache:'no-store',signal:controller.signal})
   .then(async res=>{const j=await res.json();if(!res.ok||j.ok!==true||j.countsReconciled!==true||j.importCertificatePresent!==true||j.calibrationEligible!==false||j.executionEligible!==false||!Number.isSafeInteger(j.recordCount)||!Number.isSafeInteger(j.pendingRecordCount)||j.pendingRecordCount<0||!j.counts||!Array.isArray(j.batches))throw Error('Warehouse not available');if(active){setWarehouse(j);setWarehouseStatus(j.pendingRecordCount>0?'Certified scope + pending records':'Database verified');}})
   .catch(()=>{if(active){setWarehouse(null);setWarehouseStatus('Warehouse connection unavailable');}});
  return()=>{active=false;controller.abort();};
 },[operatorToken]);
 const w=summarizeReferenceWindows({outcome,seconds}),coverage=releaseCoverage();
 const stats=[['Historical action records',fmt(s.actions),'Four basketball fixtures'],['Observed minute buckets',fmt(s.minuteBuckets),'Not verified minute-close states'],['Historical price samples',fmt(s.priceSamples),'One independent game'],['Matched action-price pairs',fmt(s.matchedActionPricePairs),'Retrospective only']];
 return <section aria-label="Unified EdgeForce research">
  <div className="efops-panel"><div className="efops-panel-head"><h2>Offline research coverage</h2><span className="efops-pill">SOURCE AUDIT · DATED</span></div>
   <p>Reviewed {offline.asOf} · {offline.scope} No database requests are required to render this section.</p>
   <div className="efops-grid">{[['Source-audited fixtures',offline.games],['Basketball derived records',offline.records.basketballDerivedRecords],['Football and hockey stat lines',offline.records.footballHockeyStatLines],['Soccer historical prices',offline.records.soccerPriceRows],['Soccer action-price associations',offline.records.soccerActionPairs]].map(([label,value])=><div className="efops-stat" key={String(label)}><span>{label}</span><strong>{fmt(Number(value))}</strong></div>)}</div>
   <div className="efops-tablebox"><table><thead><tr><th>League</th><th>Audited fixtures</th></tr></thead><tbody>{Object.entries(offline.gamesBySport).map(([sport,count])=><tr key={sport}><td>{sport.toUpperCase()}</td><td>{fmt(count)}</td></tr>)}</tbody></table></div>
   <p>{offline.excluded.basketballFixtures} basketball fixture and {offline.excluded.footballHockeyStatRows} stat rows excluded. Source-audited batches overlap existing warehouse references; do not add these counts to certified warehouse totals.</p>
   <p>Live authentication, D1 persistence, calibration and execution are unverified for this manifest. Soccer prices are Polymarket Global historical references, not Polymarket US quotes.</p>
   <p><a className="efops-research-source" href={'https://github.com/tmbstartkleen-svg/Edgeforce-AI/commit/'+offline.runnerCommit} target="_blank" rel="noreferrer">Pinned audit runner</a> · {offline.sources.map(x=>x.artifactId).join(' / ')}</p>
  </div>
  <div className="efops-panel"><div className="efops-panel-head"><h2>Persistent research warehouse</h2><span className="efops-pill">{warehouseStatus}</span></div>
   {warehouse?<><p>Latest persistent certificate {warehouse.verifiedAt}. Counts are restricted to reviewed artifacts and are not live feeds or calibrated model results.</p><div className="efops-grid"><div className="efops-stat"><span>Persistently certified records</span><strong>{fmt(warehouse.recordCount)}</strong></div><div className="efops-stat"><span>Records awaiting certification marker</span><strong>{fmt(warehouse.pendingRecordCount)}</strong><small>Excluded from certified totals</small></div></div><div className="efops-grid">{Object.entries(warehouse.counts).map(([kind,count])=><div className="efops-stat" key={kind}><span>{kind.replaceAll('_',' ')}</span><strong>{fmt(count)}</strong></div>)}</div><div className="efops-tablebox"><table><thead><tr><th>Reviewed batch</th><th>Records</th><th>Certification</th><th>Artifact</th></tr></thead><tbody>{warehouse.batches.map(b=><tr key={b.artifact}><td>{b.label}</td><td>{fmt(b.recordCount)}</td><td>{b.status==='CERTIFIED'?'Certified':'Marker pending'}</td><td>{b.artifact}</td></tr>)}</tbody></table></div></>:<p>Remote readback is unavailable; the dated evidence below is not a substitute for a current database connection.</p>}
  </div>
  <div className="efops-panel"><div className="efops-panel-head"><h2>Unified research evidence</h2><span className="efops-pill">DATED SNAPSHOT</span></div>
   <p>Reviewed {r.asOf} · {r.scope}. Dated reference data, not a live market feed.</p>
   <div className="efops-grid">{[['Historical fixture references',fmt(r.historical.fixtures),'Not verified training games'],['Partitions attempted',fmt(coverage.attempted)+' / '+fmt(r.historical.total),coverage.attemptedPercent.toFixed(2)+'% attempted, not certified coverage'],['Empty partitions',fmt(r.historical.emptyUnverified),'Unverified source responses'],['Player-game identity pairs',fmt(r.integration.playerFixtureReferences),'Not verified individual stat totals']].map(([label,value,note])=><div className="efops-stat" key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>)}</div>
   <p>{fmt(r.historical.nonempty)} nonempty partitions · {fmt(coverage.unattempted)} unattempted · {r.historical.identityConflicts} detected fixture identity conflicts. Full-year completeness is unverified.</p>
   <div className="efops-grid">{stats.map(([label,value,note])=><div className="efops-stat" key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>)}</div>
   <div className="efops-panel-head"><button className="efops-action" onClick={()=>onNavigate('markets')}>Sports network evidence</button><button className="efops-action" onClick={()=>onNavigate('gambly-evidence')}>Gambly personnel evidence</button><button className="efops-action" onClick={()=>onNavigate('prediction-arbs')}>MarketFlow / exchange research</button></div>
   <p>{fmt(s.playerReferences)} player-reference actions and {fmt(s.scoringActions)} scoring actions. Player references are not verified player-stat deltas.</p>
  </div>
  <div className="efops-panel"><div className="efops-panel-head"><h2>Observed market movement · Miami–Detroit</h2><div><label>Contract <select value={outcome} onChange={e=>setOutcome(e.target.value as OutcomeFilter)}><option value="ALL">Both outcomes</option><option>Heat</option><option>Pistons</option></select></label><label> Window <select value={seconds} onChange={e=>setSeconds(Number(e.target.value) as Horizon)}><option value={60}>1 minute</option><option value={120}>2 minutes</option><option value={300}>5 minutes</option></select></label></div></div>
   <p>{w.complete} evaluable windows · {w.missingOrRightCensored} missing or right-censored · {w.contracts} correlated contracts in one game. Rates describe overlapping gross endpoint changes, not fill probabilities or net returns.</p>
   <div className="efops-research-bars">{w.thresholds.map((n,i)=><div className="efops-research-bar" key={i}><strong>{i+1}%+</strong><div className="efops-research-track"><div style={{width:((w.rates[i]??0)*100)+'%'}}/></div><span>{n} / {w.complete} · {w.rates[i]===null?'Unavailable':(w.rates[i]!*100).toFixed(1)+'%'}</span></div>)}</div>
   <p>Increased: {w.up} · Decreased: {w.down} · Unchanged: {w.unchanged}. No interpolation across missing samples.</p>
  </div>
  <div className="efops-panel"><h2>Calibration and paper-trading readiness</h2><div className="efops-grid">{[['Training fixtures',s.verifiedTrainingGames+' / '+s.requiredTrainingGames],['Holdout fixtures',s.verifiedHoldoutGames+' / '+s.requiredHoldoutGames],['Historical net ROI','Unavailable'],['Calibrated Brier score','Unavailable']].map(([label,value])=><div className="efops-stat" key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
   <p>Log loss: unavailable. No verified historical fills. Live stream, independent training, chronological validation and model promotion are not certified.</p>
   <h3>Operational acceptance</h3><p>Research only. Public Polymarket discovery did not identify an eligible NBA market; zero verified WebSocket connections. Kalshi authenticated stream, live Gambly ingestion, production shared storage, prospective prediction attestation and continuous dashboard refresh are not certified. Verified prospective paper round trips: {r.performance.verifiedPaperRoundTrips}. Production promotion remains disabled.</p>
   <h3>Synthetic verification — not historical results</h3><p>{fmt(s.syntheticTrials)} test trials; {s.syntheticReplay.entries} entries, {s.syntheticReplay.exits} exits, {s.syntheticReplay.wins} win, {s.syntheticReplay.losses} loss, {s.syntheticReplay.unfilledExits} unresolved exit. Capital reconciliation passed. Execution disabled.</p>
  </div>
  <div className="efops-panel"><h2>Source evidence</h2><p>These CI run records support the dated snapshot. Downloadable CI artifacts have limited retention.</p><div className="efops-tablebox"><table><thead><tr><th>Evidence</th><th>Workflow run</th><th>Artifact ID</th><th>Commit</th></tr></thead><tbody>{[...s.sources,...r.sources].map(x=><tr key={x.runId}><td>{x.label}</td><td><a className="efops-research-source" href={'https://github.com/tmbstartkleen-svg/Edgeforce-AI/actions/runs/'+x.runId} target="_blank" rel="noreferrer">{x.runId}</a></td><td>{x.artifactId}</td><td>{x.head.slice(0,12)}</td></tr>)}</tbody></table></div></div>
 </section>;
}
