'use client';
import {useMemo,useState} from 'react';
import type {ArchivedOddsScreen as OddsReport} from '@/lib/intelligence-core/market-opportunity-engine.mjs';
import './sportsbook-trading-workspace.css';

const PAGE_SIZE=60,BOOKS_PER_PAGE=6;
const label=(s:string)=>s.replaceAll('_',' ').replaceAll('-',' ');
const formatOdds=(n:number)=>n>0?'+'+n:String(n);
const sportLabel=(s:string|null)=>s?.toUpperCase()||'UNCLASSIFIED';
const dateLabel=(n:number)=>Number.isFinite(n)?new Date(n).toLocaleString():'Unavailable';
type ReadLimits={quoteCap:number;registryCap:number;quoteCapReached:boolean;registryCapReached:boolean};
export default function ArchivedOddsScreen({report,loading,onRefresh,limits}:{report?:OddsReport;loading:boolean;onRefresh:()=>void;limits?:ReadLimits}){
 const [sport,setSport]=useState('ALL'),[query,setQuery]=useState(''),[page,setPage]=useState(0);
 const [bookPage,setBookPage]=useState(0),[selectedBook,setSelectedBook]=useState('ALL');
 const rows=useMemo(()=>report?.mode==='ARCHIVED_BOOK_COMPARISON'&&report.executable===false?report.rows:[],[report]);
 const sports=useMemo(()=>[...new Set(rows.map(r=>sportLabel(r.sport)))].sort(),[rows]);
 const books=useMemo(()=>{
  const byKey=new Map<string,string>();
  for(const r of rows)for(const c of r.cells)if(!byKey.has(c.bookKey))byKey.set(c.bookKey,c.bookmaker);
  return [...byKey.entries()].sort(([a],[b])=>a.localeCompare(b));
 },[rows]);
 const filtered=useMemo(()=>rows.filter(r=>(sport==='ALL'||sportLabel(r.sport)===sport)&&
  (selectedBook==='ALL'||r.cells.some(c=>c.bookKey===selectedBook))&&
  [r.eventId,r.marketKey,r.selection,r.lineKey,r.playerId,r.statKey,r.currency].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  .sort((a,b)=>Math.max(...b.cells.map(c=>c.observedAt))-Math.max(...a.cells.map(c=>c.observedAt))||a.key.localeCompare(b.key)),[rows,sport,selectedBook,query]);
 const pageCount=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE)),currentPage=Math.min(page,pageCount-1);
 const bookPageCount=Math.max(1,Math.ceil(books.length/BOOKS_PER_PAGE)),currentBookPage=Math.min(bookPage,bookPageCount-1);
 const visibleBooks=selectedBook==='ALL'?books.slice(currentBookPage*BOOKS_PER_PAGE,(currentBookPage+1)*BOOKS_PER_PAGE):books.filter(([key])=>key===selectedBook);
 const accepted=rows.reduce((n,r)=>n+r.cells.filter(c=>c.status==='ARCHIVED_PRICE').length,0);
 const withheld=rows.reduce((n,r)=>n+r.cells.filter(c=>c.status!=='ARCHIVED_PRICE').length,0);
 const bounded=!!(report?.groupLimitReached||report?.inputLimitReached||limits?.quoteCapReached||limits?.registryCapReached);
 return <section className="eftrade" aria-label="Archived sportsbook odds screen">
  <div className="eftrade-banner"><div><span>EDGEFORCE / SPORTSBOOK NETWORK</span><h2>Odds <em>Screen.</em></h2><p>Compare the latest accepted archived prices for identical markets across observed books.</p></div><div className="eftrade-source"><b>ARCHIVE ONLY</b><small>{report?dateLabel(report.asOfMs):'No snapshot'}</small></div></div>
  <div className="efops-grid">
   {([['Market selections',rows.length],['Observed book labels',books.length],['Accepted price cells',accepted],['Withheld price cells',withheld]] as const).map(([title,value])=><div className="efops-stat" key={title}><span>{title}</span><strong>{report?value.toLocaleString():'—'}</strong><small>Bounded archive, not live availability</small></div>)}
  </div>
  <div className="eftrade-board">
   <div className="eftrade-toolbar"><div><h3>Sportsbook odds comparison</h3><small>Exact event, line, player, period and settlement identity</small></div><button className="eftrade-secondary" disabled={loading} onClick={onRefresh}>{loading?'Refreshing…':'↻ Refresh archive'}</button></div>
   <div className="eftrade-sports"><button className={sport==='ALL'?'active':''} onClick={()=>{setSport('ALL');setPage(0)}} aria-pressed={sport==='ALL'}>All sports</button>{sports.map(s=><button key={s} className={sport===s?'active':''} onClick={()=>{setSport(s);setPage(0)}} aria-pressed={sport===s}>{s}</button>)}</div>
   <div className="eftrade-filterrow"><input aria-label="Search archived odds" placeholder="Search event, market, player, selection…" value={query} onChange={e=>{setQuery(e.target.value);setPage(0)}}/><select aria-label="Filter observed books" value={selectedBook} onChange={e=>{setSelectedBook(e.target.value);setPage(0);setBookPage(0)}}><option value="ALL">All observed books</option>{books.map(([key,book])=><option key={key} value={key}>{book}</option>)}</select></div>
   {bounded&&<p className="eftrade-warn eftrade-meta">Archive query limits reached. Coverage may be incomplete; missing cells are not evidence of unavailable bets.</p>}
   <div className="eftrade-matrixnav"><span>{filtered.length.toLocaleString()} selections · page {currentPage+1}/{pageCount}</span><button className="eftrade-secondary" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)}>Previous</button><button className="eftrade-secondary" disabled={currentPage+1>=pageCount} onClick={()=>setPage(currentPage+1)}>Next</button>{selectedBook==='ALL'&&bookPageCount>1&&<><span>Book columns {currentBookPage+1}/{bookPageCount}</span><button className="eftrade-secondary" disabled={currentBookPage===0} onClick={()=>setBookPage(currentBookPage-1)}>← Books</button><button className="eftrade-secondary" disabled={currentBookPage+1>=bookPageCount} onClick={()=>setBookPage(currentBookPage+1)}>Books →</button></>}</div>
   <div className="eftrade-table eftrade-matrix"><table><thead><tr><th>Sport / event</th><th>Market / selection</th>{visibleBooks.map(([key,book])=><th key={key}>{book}</th>)}</tr></thead><tbody>{filtered.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE).map(r=>{
    const prices=r.cells.filter(c=>c.status==='ARCHIVED_PRICE'&&c.odds!==null);
    const maxOdds=prices.length>1?Math.max(...prices.map(c=>c.odds!)):null;
    return <tr key={r.key}><td><b>{sportLabel(r.sport)}</b><small>{r.eventId}</small></td><td><b>{label(r.marketKey)}</b><small>{r.selection} · {r.currency}</small><small>{[r.lineKey,r.periodKey,r.playerId,r.statKey].filter(Boolean).join(' · ')}</small><small title={r.settlementKey}>{r.settlementKey}</small></td>{visibleBooks.map(([key])=>{
     const cell=r.cells.find(c=>c.bookKey===key);
     if(!cell)return <td key={key}><span className="eftrade-noquote">—</span><small>Not observed</small></td>;
     if(cell.status!=='ARCHIVED_PRICE'||cell.odds===null)return <td key={key}><span className="eftrade-warn">Withheld</span><small>{cell.status==='CONFLICT_WITHHELD'?'Conflicting latest prices':'Future timestamp'}</small></td>;
     const best=maxOdds!==null&&cell.odds===maxOdds;
     return <td key={key}><strong className={best?'eftrade-positive':''}>{formatOdds(cell.odds)}</strong>{best&&<small>Best observed in sample</small>}<small>{dateLabel(cell.observedAt)}</small><small title={cell.upstreamId||''}>{cell.providerId}</small></td>;
    })}</tr>;
   })}</tbody></table></div>
   {!filtered.length&&<div className="eftrade-empty"><strong>{loading?'Reading archive…':'No matching archived odds'}</strong><p>No prices or market names are invented to fill the screen.</p></div>}
   <p className="eftrade-disclosure eftrade-meta">Source registry labels do not prove independent provider ownership. A highlighted price is only the best accepted price in this bounded archive, not a recommendation or an executable offer.</p>
  </div>
 </section>
}
