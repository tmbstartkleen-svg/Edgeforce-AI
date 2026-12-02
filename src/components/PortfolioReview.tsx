'use client';
import {useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
import type {PersistedWagerReport,PersistedWagerTotals} from '@/lib/intelligence-core/persisted-wager-review.mjs';
import './sportsbook-trading-workspace.css';

const money=(n:number|null)=>n===null?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const percent=(n:number|null)=>n===null?'—':n.toFixed(2)+'%';
const timestamp=(s:string|null)=>s?new Date(s).toLocaleString():'—';
const positive=(n:number|null)=>n!==null&&n>0?'eftrade-positive':n!==null&&n<0?'eftrade-warn':'';
const messages:Record<string,string>={PERSISTED_WAGER_DATABASE_UNAVAILABLE:'The existing wager database is not configured in this environment.',PERSISTED_WAGER_READ_FAILED:'Persisted wager history or its schema is unavailable.',UNAUTHORIZED:'Operator authorization was not accepted.'};
function Breakdown({title,items}:{title:string;items:Array<PersistedWagerTotals&{label:string}>}){
 return <div className="eftrade-board"><div className="eftrade-toolbar"><h3>{title}</h3><small>Accepted stored records only</small></div><div className="eftrade-table"><table><thead><tr><th>Group</th><th>Settled / open</th><th>Stored net</th><th>Stored ROI</th><th>Open stake</th></tr></thead><tbody>{items.map(x=><tr key={x.label}><td>{x.label}</td><td>{x.settled} / {x.open}</td><td className={positive(x.storedNetCents)}>{money(x.storedNetCents)}</td><td>{percent(x.storedRoiPct)}</td><td>{money(x.openStakeCents)}</td></tr>)}</tbody></table></div>{!items.length&&<p className="eftrade-meta">No accepted group records.</p>}</div>
}
export default function PortfolioReview({operatorToken}:{operatorToken:string}){
 const [days,setDays]=useState('30'),[report,setReport]=useState<PersistedWagerReport|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [filter,setFilter]=useState('ALL'),[page,setPage]=useState(0);
 const requests=useRef(createOperationsRequestScope());
 useEffect(()=>{const scope=requests.current;return()=>scope.reset()},[operatorToken]);
 async function load(){
  if(!operatorToken.trim()||busy)return;
  const request=requests.current.begin();setBusy(true);setError('');setReport(null);setPage(0);
  try{
   const response=await fetch('/api/operations/portfolio-review?days='+days,{headers:{authorization:'Bearer '+operatorToken.trim()},cache:'no-store',signal:request.signal});
   const data=await response.json();
   if(!response.ok||data?.ok!==true||data?.source!=='EXISTING_PERSISTED_WAGER_LEDGER'||data?.report?.mode!=='PERSISTED_STRAIGHT_WAGER_REVIEW'||data.report.receiptVerified!==false)
    throw Error(messages[data?.error]||'The persisted portfolio report is unavailable.');
   if(request.isCurrent())setReport(data.report);
  }catch(e){if(request.isCurrent())setError(request.signal.aborted?'Request timed out. Refresh to retry.':e instanceof Error?e.message:'Unable to read persisted history.')}
  finally{request.finish();if(request.isCurrent())setBusy(false)}
 }
 const t=report?.totals;
 const rows=(report?.rows||[]).filter(r=>filter==='ALL'||r.result===filter);
 const pages=Math.max(1,Math.ceil(rows.length/30)),current=Math.min(page,pages-1);
 return <section className="eftrade" aria-label="Portfolio EV and history">
  <div className="eftrade-banner"><div><span>EDGEFORCE / PERFORMANCE INTELLIGENCE</span><h2>Portfolio <em>EV.</em></h2><p>Review persistent straight-wager history, stored outcomes, open exposure and model assumptions.</p></div><div className="eftrade-source"><b>RECORD REVIEW ONLY</b><small>{report?timestamp(report.asOf):'No report loaded'}</small></div></div>
  <div className="eftrade-board"><div className="eftrade-toolbar"><div><h3>Performance ledger</h3><small>No sportsbook connection or new wagers</small></div><button className="eftrade-secondary" onClick={()=>void load()} disabled={busy||!operatorToken.trim()}>{busy?'Reading…':'Load stored history'}</button></div>
   <div className="eftrade-filterrow"><label className="eftrade-label">Placement-date window<select value={days} disabled={busy} onChange={e=>{requests.current.reset();setDays(e.target.value);setReport(null);setError('');setPage(0)}}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></label></div>
   {error&&<p className="eftrade-warn eftrade-meta" role="alert">{error}</p>}
   {!report&&!busy&&<p className="eftrade-meta">Load the existing ledger to inspect persisted records. No historical screenshots or sample figures substitute for a failed database read.</p>}
   {report&&<p className="eftrade-meta">{report.rowsRead} rows read · {report.accepted} accepted · {report.excluded} withheld · {timestamp(report.startAt)} through {timestamp(report.asOf)}.</p>}
   {report?.status==='TRUNCATED_WINDOW'&&<p className="eftrade-warn eftrade-meta">More than 500 matching records. Totals withheld; select a shorter window.</p>}
   {report?.status==='NO_ACCEPTED_RECORDS'&&<p className="eftrade-meta">No accepted straight-wager records. Results are unavailable, not zero.</p>}
  </div>
  {report&&t&&<>
   <div className="efops-grid eftrade-portfolio-stats">
    {([['Stored settled net',money(t.storedNetCents)],['Stored settled ROI',percent(t.storedRoiPct)],['Open recorded stake',money(t.openStakeCents)],['Settled W–L–P',t.wins+'–'+t.losses+'–'+t.pushes],['Settled stake',money(t.settledStakeCents)],['Stored returned amount',money(t.storedReturnedCents)],['Binary model scenario EV',money(t.binaryScenarioEvCents)],['Model scenario coverage',t.modeledRecords+' / '+t.records]] as const).map(([title,value])=><div className="efops-stat" key={title}><span>{title}</span><strong>{value}</strong><small>Stored assertions only</small></div>)}
   </div>
   <div className="eftrade-board"><div className="eftrade-toolbar"><h3>Cumulative stored settlement net</h3><small>Not a bankroll or verified equity curve</small></div>
    {report.curve.length>1?(()=>{const data=report.curve,ys=data.map(x=>x.storedCumulativeNetCents),lo=Math.min(0,...ys),hi=Math.max(0,...ys),span=hi-lo||1;
     const x=(i:number)=>16+i*568/Math.max(1,data.length-1),y=(v:number)=>144-(v-lo)*128/span;
     return <div className="eftrade-curve"><svg viewBox="0 0 600 160" role="img" aria-label="Cumulative stored settlement net, equally spaced settlement timestamps"><path d={'M16 '+y(0)+' H584'} stroke="#53636c" strokeDasharray="5 4" fill="none"/><polyline points={ys.map((v,i)=>x(i)+','+y(v)).join(' ')} fill="none" stroke="#a4f536" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/></svg><div className="eftrade-legline"><span>{timestamp(data[0].settledAt)}</span><b>{money(ys[ys.length-1])}</b><span>{timestamp(data[data.length-1].settledAt)}</span></div><small>Settlement observations spaced equally; zero baseline shown.</small></div>;
    })():<p className="eftrade-meta">Not enough distinct settlement timestamps for a curve.</p>}
   </div>
   <div className="eftrade-portfolio-splits"><Breakdown title="By sport" items={report.bySport}/><Breakdown title="By sportsbook label" items={report.byBook}/></div>
   <div className="eftrade-board"><div className="eftrade-toolbar"><h3>Persistent wager history</h3><select aria-label="Filter wager results" value={filter} onChange={e=>{setFilter(e.target.value);setPage(0)}}><option value="ALL">All results</option><option value="open">Open</option><option value="win">Win</option><option value="loss">Loss</option><option value="push">Push</option></select></div>
    <div className="eftrade-table"><table><thead><tr><th>Placed / sport</th><th>Selection / market</th><th>Book</th><th>Stake / odds</th><th>Result / stored net</th><th>Provenance</th></tr></thead><tbody>{rows.slice(current*30,(current+1)*30).map(r=><tr key={r.id}><td>{timestamp(r.placedAt)}<small>{r.sport}</small></td><td><b>{r.selection}</b><small>{r.marketType}</small></td><td>{r.book}</td><td>{money(r.stakeCents)}<small>{r.offeredOdds===null?'Odds unavailable':r.offeredOdds>0?'+'+r.offeredOdds:r.offeredOdds}</small></td><td>{r.result.toUpperCase()}<small className={positive(r.storedNetCents)}>{money(r.storedNetCents)}</small></td><td>{r.source}<small>{r.confidence} (stored label)</small><small>{r.settlementSource??'Settlement unavailable'}</small></td></tr>)}</tbody></table></div>
    <div className="eftrade-matrixnav"><span>{rows.length} records · page {current+1}/{pages}</span><button className="eftrade-secondary" disabled={current===0} onClick={()=>setPage(current-1)}>Previous</button><button className="eftrade-secondary" disabled={current+1>=pages} onClick={()=>setPage(current+1)}>Next</button></div>
   </div>
  </>}
  {!!report?.excluded&&<p className="eftrade-warn eftrade-meta">Excluded evidence: {Object.entries(report.rejectionReasons).map(([reason,n])=>reason.replaceAll('_',' ')+' ('+n+')').join(' · ')}</p>}
  <p className="eftrade-disclosure">Straight wagers only. Settled ROI uses stored returns minus stakes, not independently verified receipts. Model EV is a binary scenario from matching stored probability and price assertions, without certified pre-wager timing, calibration, push probabilities or additional costs. This report is not exhaustive and cannot certify actual profit, bankroll, or future performance.</p>
 </section>
}
