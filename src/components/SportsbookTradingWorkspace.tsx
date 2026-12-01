'use client';
import {useEffect,useMemo,useState} from 'react';
import {parseStakeCents,parseAmericanOdds,validateSlipMarket,slipQuoteKey,planSportsbookSlip,summarizeManualPlacements,reviewSportsbookHandoff,type SlipMarket,type ManualPlacement} from '@/lib/intelligence-core/sportsbook-slip.mjs';
import './sportsbook-trading-workspace.css';

const money=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const odds=(n:number)=>n>0?'+'+n:String(n);
const stamp=(n:number)=>new Date(n).toLocaleString();
const name=(s:string)=>s.replaceAll('_',' ').replaceAll('-',' ');
const sportName=(s?:string|null)=>s?.toUpperCase()||'UNCLASSIFIED';
const sportSymbol=(s?:string|null)=>/NBA|NCAAB|CBB|WNBA|BASKETBALL/i.test(s||'')?'🏀':/NFL|NCAAF|CFB|FOOTBALL/i.test(s||'')?'🏈':/SOCCER|EPL|UEFA/i.test(s||'')?'⚽':/NHL|HOCKEY/i.test(s||'')?'🏒':/MLB|BASEBALL/i.test(s||'')?'⚾':/TENNIS/i.test(s||'')?'🎾':/UFC|MMA/i.test(s||'')?'🥊':'◆';
type Draft={stake:string;odds:string};
function ReviewSlip({market,current,asOfMs}:{market:SlipMarket;current:boolean;asOfMs:number}){
 const [total,setTotal]=useState('100');
 const [drafts,setDrafts]=useState<Record<string,Draft>>({});
 const [records,setRecords]=useState<ManualPlacement[]>([]);
 const [copyMessage,setCopyMessage]=useState('');
 const cents=parseStakeCents(total);
 const plan=useMemo(()=>cents===null?null:planSportsbookSlip(market,cents),[market,cents]);
 const report=useMemo(()=>summarizeManualPlacements(market,records),[market,records]);
 const routing=useMemo(()=>reviewSportsbookHandoff(market,{asOfMs,current}),[market,asOfMs,current]);
 return <aside className="eftrade-slip" aria-label="Selected opportunity slip">
  <div className="eftrade-sliphead"><span>◆</span><h3>Bet slip review</h3><span className="eftrade-chip">MANUAL</span></div>
  <div className="eftrade-contract"><b>{market.eventId}</b><small>{name(market.marketKey)} {market.lineKey??''} · {market.periodKey??'Period unavailable'}</small>{market.playerId&&<small>Player {market.playerId}</small>}<small>{market.settlementKey}</small></div>
  {!current&&<p className="eftrade-warn" role="status">Selected snapshot is no longer current. Review updated odds before starting another slip. Your records remain attached to the original snapshot.</p>}
  <label className="eftrade-label">Hypothetical total stake ($)<input inputMode="decimal" value={total} onChange={e=>setTotal(e.target.value)} disabled={records.length>0}/></label>
  <div className="eftrade-slipmetrics"><div><small>Minimum net before costs</small><strong className={(plan?.minimumNetCents??0)>0?'eftrade-positive':''}>{plan?money(plan.minimumNetCents):'—'}</strong></div><div><small>Illustrative ROI</small><strong>{plan?plan.minimumRoiPct.toFixed(2)+'%':'—'}</strong></div></div>
  <h4>Sportsbook split</h4>
  {plan?plan.legs.map(leg=>{
   const record=records.find(r=>r.selection===leg.selection);
   const draft=drafts[leg.selection]||{stake:'',odds:''};
   const actualStake=parseStakeCents(draft.stake),actualOdds=parseAmericanOdds(draft.odds);
   return <div className="eftrade-leg" key={leg.selection}>
    <div className="eftrade-legline"><strong>{leg.bookmaker}</strong><strong>{odds(leg.odds)}</strong></div>
    <div className="eftrade-legline"><span>{leg.selection}</span><b>{money(leg.stakeCents)}</b></div>
    <small>Archived {stamp(leg.observedAt)}</small>
    <details className="eftrade-route-evidence"><summary>Routing compatibility · not authorized</summary>{(()=>{const r=routing?.legs.find(x=>x.selection===leg.selection);return r?<><p>{r.referenceComplete?'Complete archived reference only':'Archived reference incomplete'}</p><small>Provider: {r.providerId??'Unverified'}</small><small>Upstream: {r.upstreamId??'Unverified'}</small><small>Archive checksum: {r.archivePayloadSha256??'Unavailable'}</small><p>{r.blockers.map(name).join(' · ')}</p></>:<p>Review timestamp or selection reference unavailable.</p>})()}</details>
    <details><summary>{record?'Recorded manually · '+money(record.stakeCents)+' at '+odds(record.odds):'Record independently placed leg'}</summary>
     <p>Only enter a wager you have already placed independently. This is a personal record, not a verified receipt.</p>
     <div className="eftrade-recordinputs"><label>Actual stake ($)<input inputMode="decimal" value={draft.stake} onChange={e=>setDrafts(x=>({...x,[leg.selection]:{...draft,stake:e.target.value}}))}/></label><label>Actual American odds<input inputMode="text" value={draft.odds} onChange={e=>setDrafts(x=>({...x,[leg.selection]:{...draft,odds:e.target.value}}))}/></label></div>
     <button className="eftrade-secondary" disabled={actualStake===null||actualOdds===null} onClick={()=>{if(actualStake!==null&&actualOdds!==null)setRecords(x=>[...x.filter(r=>r.selection!==leg.selection),{selection:leg.selection,bookmaker:leg.bookmaker,stakeCents:actualStake,odds:actualOdds,confirmedByUser:true}])}}>Record reported placement</button>
     {record&&<button className="eftrade-secondary" onClick={()=>setRecords(x=>x.filter(r=>r.selection!==leg.selection))}>Remove record</button>}
    </details>
   </div>;
  }):<p>Enter a valid hypothetical total with sufficient cents for every outcome.</p>}
  {report&&report.recordedLegs>0&&<section className="eftrade-recordreport">
   <h4>Reported legs · {report.recordedLegs}/{report.requiredLegs}</h4><p className="eftrade-warn">{report.fullyReported?'All legs reported; receipts and settlement unverified.':'Unmatched exposure: not all outcomes are covered.'}</p>
   {report.outcomes.map(o=><div className="eftrade-legline" key={o.selection}><span>{o.selection}</span><b>{money(o.netCents)}</b></div>)}
   <div className="eftrade-legline"><b>Minimum hypothetical net</b><b>{money(report.minimumNetCents)}</b></div>
  </section>}
  {routing&&<div className="eftrade-recordreport"><h4>Selection reference packet</h4><p>Copy the archived market identity and source evidence for an integration review. This packet cannot open or submit a bet.</p><button className="eftrade-secondary" disabled={!routing.referenceComplete} onClick={async()=>{try{await navigator.clipboard.writeText(JSON.stringify(routing,null,2));setCopyMessage('Archived reference copied.')}catch{setCopyMessage('Clipboard unavailable. Review the individual source references instead.')}}}>Copy archived reference</button>{copyMessage&&<p role="status">{copyMessage}</p>}</div>}
  <p className="eftrade-disclosure">No certified bet-slip deep links or automated placement are available from these sources. Shared archived event IDs do not certify matching fixtures across sportsbooks. Native selection IDs, live price and routing authorization are unverified. All values exclude venue costs and void/push differences. Records are temporary and disappear when this workspace is closed.</p>
 </aside>
}
export default function SportsbookTradingWorkspace({arbs,lowHold,loading,onRefresh,generatedAt}:{arbs:unknown[];lowHold:unknown[];loading:boolean;onRefresh:()=>void;generatedAt?:string}){
 const [mode,setMode]=useState<'arb'|'low'>('arb'),[sport,setSport]=useState('ALL'),[book,setBook]=useState('ALL');
 const [query,setQuery]=useState(''),[period,setPeriod]=useState<'ALL'|'BEFORE'|'AFTER'>('ALL'),[sort,setSort]=useState<'roi'|'recent'>('roi');
 const [selected,setSelected]=useState<SlipMarket|null>(null),[auto,setAuto]=useState(false);
 const all=useMemo(()=>[...arbs,...lowHold].filter(validateSlipMarket),[arbs,lowHold]);
 const source=(mode==='arb'?arbs:lowHold).filter(validateSlipMarket);
 const sports=[...new Set(all.map(x=>sportName(x.sport)))].sort();
 const books=[...new Set(all.flatMap(x=>x.stakes.map(l=>l.bookmaker)))].sort();
 const asOf=generatedAt?Date.parse(generatedAt):NaN;
 const filtered=source.filter(x=>{
  if(sport!=='ALL'&&sportName(x.sport)!==sport)return false;
  if(book!=='ALL'&&!x.stakes.some(l=>l.bookmaker===book))return false;
  if(period!=='ALL'){
   if(!Number.isFinite(asOf)||typeof x.eventStartTime!=='number')return false;
   if(period==='BEFORE'?x.eventStartTime<=asOf:x.eventStartTime>asOf)return false;
  }
  return [x.eventId,x.marketKey,x.lineKey,x.playerId,x.sport,...x.stakes.flatMap(l=>[l.bookmaker,l.selection])].join(' ').toLowerCase().includes(query.trim().toLowerCase());
 }).sort((a,b)=>sort==='roi'?b.theoreticalRoiPct-a.theoreticalRoiPct:Math.min(...b.stakes.map(l=>l.observedAt))-Math.min(...a.stakes.map(l=>l.observedAt)));
 useEffect(()=>{if(!auto)return;const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!loading)onRefresh()},60000);return()=>clearInterval(timer)},[auto,loading,onRefresh]);
 const selectedKey=selected?slipQuoteKey(selected):null;
 const current=!!selected&&all.some(x=>slipQuoteKey(x)===selectedKey);
 return <section className="eftrade" aria-label="Sportsbook opportunity finder">
  <div className="eftrade-banner"><div><span>EDGEFORCE / SPORTSBOOK INTELLIGENCE</span><h2>Find the <em>edge.</em></h2><p>Compare archived book prices, evaluate matched outcomes and review stake scenarios.</p></div><div className="eftrade-source"><b>ARCHIVED ODDS</b><small>{generatedAt?'Reviewed '+new Date(generatedAt).toLocaleString():'No review timestamp'}</small></div></div>
  <div className="eftrade-workspace">
   <div className="eftrade-board">
    <div className="eftrade-toolbar"><div><h3>Arbitrage Finder</h3><small>Source-backed review · not live execution</small></div><button className="eftrade-secondary" disabled={loading} onClick={onRefresh}>{loading?'Refreshing…':'↻ Refresh'}</button></div>
    <div className="eftrade-filters"><div className="eftrade-segment"><button className={mode==='arb'?'active':''} aria-pressed={mode==='arb'} onClick={()=>setMode('arb')}>Arbs Only</button><button className={mode==='low'?'active':''} aria-pressed={mode==='low'} onClick={()=>setMode('low')}>Low Hold</button></div><label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> Auto refresh (60s)</label></div>
    <div className="eftrade-sports"><button className={sport==='ALL'?'active':''} aria-pressed={sport==='ALL'} onClick={()=>setSport('ALL')}>All sports</button>{sports.map(s=><button key={s} className={sport===s?'active':''} aria-pressed={sport===s} onClick={()=>setSport(s)}>{sportSymbol(s)} {s}</button>)}</div>
    <div className="eftrade-filterrow"><input aria-label="Search market" placeholder="Search events, props, books…" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Sportsbook filter" value={book} onChange={e=>setBook(e.target.value)}><option value="ALL">All books</option>{books.map(b=><option key={b}>{b}</option>)}</select><select aria-label="Scheduled start filter" value={period} onChange={e=>setPeriod(e.target.value as typeof period)}><option value="ALL">All start times</option><option value="BEFORE">Pre-game scheduled</option><option value="AFTER">Past scheduled start (not live verified)</option></select><select aria-label="Sort opportunities" value={sort} onChange={e=>setSort(e.target.value as typeof sort)}><option value="roi">Highest theoretical ROI</option><option value="recent">Newest oldest-leg quote</option></select></div>
    <div className="eftrade-meta">{filtered.length} matching comparisons · {mode==='low'?'0–2% combined implied hold; may lose money':'Positive pre-cost theoretical margin'} · exact market identity</div>
    <div className="eftrade-table"><table><thead><tr><th>Sport / event</th><th>Market</th><th>Book / outcome / odds</th><th>ROI</th><th>Evidence</th><th>Review</th></tr></thead><tbody>{filtered.slice(0,100).map((m,i)=><tr key={slipQuoteKey(m)??i} className={selectedKey===slipQuoteKey(m)?'selected':''}><td><b>{sportSymbol(m.sport)} {sportName(m.sport)}</b><small>{m.eventId}</small><small>{typeof m.eventStartTime==='number'?stamp(m.eventStartTime):'Start unverified'}</small></td><td>{name(m.marketKey)}<small>{m.lineKey??''} {m.periodKey??''}</small>{m.playerId&&<small>{m.playerId}</small>}</td><td>{m.stakes.map(l=><div className="eftrade-quote" key={l.selection}><b>{l.bookmaker}</b><span>{l.selection}</span><strong>{odds(l.odds)}</strong></div>)}</td><td className={m.theoreticalRoiPct>0?'eftrade-positive':''}>{Number.isFinite(m.theoreticalRoiPct)?m.theoreticalRoiPct.toFixed(2)+'%':'—'}</td><td><span className="eftrade-chip">{m.status==='UNVERIFIED_OPPORTUNITY'?'PROVENANCE REVIEW':m.status==='LOW_HOLD_REVIEW'?'LOW HOLD':'THEORETICAL'}</span><small>{stamp(Math.min(...m.stakes.map(l=>l.observedAt)))}</small></td><td><button className="eftrade-review" onClick={()=>{if(selectedKey!==slipQuoteKey(m)){if(selected&&!window.confirm('Replace this temporary slip and its manual records?'))return;setSelected(structuredClone(m));}}}>Review →</button></td></tr>)}</tbody></table></div>
    {!filtered.length&&<div className="eftrade-empty"><strong>No matching source-backed comparisons</strong><p>Try another filter or refresh the archive. No games, odds or profits are fabricated.</p></div>}
    {filtered.length>100&&<p className="eftrade-meta">Showing first 100; narrow filters to review more.</p>}
   </div>
   {selected?<ReviewSlip key={selectedKey??'unknown'} market={selected} current={current} asOfMs={asOf}/>:<aside className="eftrade-slip eftrade-empty"><h3>Bet slip review</h3><p>Select a comparison to inspect each sportsbook leg and calculate a hypothetical stake split.</p><span className="eftrade-chip">NO EXECUTION</span></aside>}
  </div>
 </section>
}
