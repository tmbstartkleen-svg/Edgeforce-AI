'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
import type {ScoreboardReview,ArchivedMovementReview} from '@/lib/intelligence-core/in-game-evidence.mjs';
import type {FixtureAlignmentReport} from '@/lib/intelligence-core/fixture-linked-movement.mjs';
import './sportsbook-trading-workspace.css';
type Report={ok:true;mode:'IN_GAME_EVIDENCE_REVIEW';generatedAt:string;windowMs:number;
 scoreLane:{status:string;report:ScoreboardReview|null};marketLane:{status:string;report:ArchivedMovementReview|null;rejected:number|null};
 fixtureAlignment:FixtureAlignmentReport;fixtureMappingStatus:FixtureAlignmentReport['status'];joinedMarkets:number;liveCoverageCertified:false;executable:false;externalRequests:0;ordersPlaced:0};
const label=(s:string)=>s.replaceAll('_',' ');
const stamp=(s:string)=>new Date(s).toLocaleString();
const odds=(n:number)=>n>0?'+'+n:String(n);
const PAGE=30;
const stateLabel:Record<string,string>={IN_PROGRESS_REPORTED:'In progress reported',BREAK_REPORTED:'Break reported',FINAL_REPORTED:'Final reported',SCHEDULED_REPORTED:'Scheduled reported',INTERRUPTED_REPORTED:'Interrupted reported',UNKNOWN_REPORTED:'Unknown status'};
export default function InGameReview({operatorToken}:{operatorToken:string}){
 const [report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [auto,setAuto]=useState(false),[sport,setSport]=useState('ALL'),[query,setQuery]=useState('');
 const [state,setState]=useState('ALL'),[scorePage,setScorePage]=useState(0),[marketPage,setMarketPage]=useState(0),[alignmentPage,setAlignmentPage]=useState(0);
 const requests=useRef(createOperationsRequestScope());
 useEffect(()=>{const scope=requests.current;return()=>scope.reset()},[operatorToken]);
 const load=useCallback(async()=>{
  if(!operatorToken.trim()||busy)return;
  const request=requests.current.begin();setBusy(true);setError('');
  try{
   const response=await fetch('/api/operations/in-game-review',{headers:{authorization:'Bearer '+operatorToken.trim()},cache:'no-store',signal:request.signal});
   const data=await response.json();
   if(!response.ok||data?.ok!==true||data?.mode!=='IN_GAME_EVIDENCE_REVIEW'||data?.fixtureAlignment?.mode!=='REVIEWED_FIXTURE_COLLECTION_ALIGNMENT'||data.fixtureAlignment.externallyVerified!==false||data.fixtureAlignment.lookaheadCertified!==false||data.fixtureAlignment.causalityCertified!==false||data.liveCoverageCertified!==false||data.executable!==false||!Array.isArray(data.fixtureAlignment.rows)||data.joinedMarkets!==data.fixtureAlignment.rows.length)
    throw Error('In-game evidence is unavailable or authorization was not accepted.');
   if(request.isCurrent())setReport(data);
  }catch(e){if(request.isCurrent()){setReport(null);setError(request.signal.aborted?'Request timed out. Refresh the archive.':e instanceof Error?e.message:'Unable to read archived evidence.');}}
  finally{request.finish();if(request.isCurrent())setBusy(false)}
 },[operatorToken,busy]);
 useEffect(()=>{if(!auto)return;const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!busy)void load()},60000);return()=>clearInterval(timer)},[auto,busy,load]);
 const score=report?.scoreLane.report,market=report?.marketLane.report;
 const allScores=score?.games??[],allMovement=market?.series??[];
 const alignment=report?.fixtureAlignment;
 const sports=[...new Set([...allScores.map(g=>g.sport.toUpperCase()),...allMovement.map(m=>m.sport?.toUpperCase()||'UNCLASSIFIED')])].sort();
 const search=query.trim().toLowerCase();
 const games=allScores.filter(g=>(sport==='ALL'||g.sport.toUpperCase()===sport)&&
  (state==='ALL'||g.reportedState===state)&&[g.eventId,g.league,...g.teams.map(t=>t.name)].join(' ').toLowerCase().includes(search));
 const moves=allMovement.filter(m=>(sport==='ALL'||(m.sport?.toUpperCase()||'UNCLASSIFIED')===sport)&&
  [m.eventId,m.marketKey,m.selection,m.bookmaker,m.playerId,m.lineKey].join(' ').toLowerCase().includes(search));
 const aligned=(alignment?.rows??[]).filter(r=>(sport==='ALL'||r.sport.toUpperCase()===sport)&&
  [r.scoreEventId,r.oddsEventId,r.marketKey,r.selection,r.bookmaker,...r.teams.map(t=>t.name)].join(' ').toLowerCase().includes(search));
 const alignmentPages=Math.max(1,Math.ceil(aligned.length/PAGE)),ap=Math.min(alignmentPage,alignmentPages-1);
 const scorePages=Math.max(1,Math.ceil(games.length/PAGE)),marketPages=Math.max(1,Math.ceil(moves.length/PAGE));
 const sp=Math.min(scorePage,scorePages-1),mp=Math.min(marketPage,marketPages-1);
 const recentInProgress=allScores.filter(g=>g.freshness==='RECENT_COLLECTION'&&g.reportedState==='IN_PROGRESS_REPORTED').length;
 return <section className="eftrade" aria-label="In-game evidence scanner">
  <div className="eftrade-banner"><div><span>EDGEFORCE / GAME STATE INTELLIGENCE</span><h2>In-Game <em>Monitor.</em></h2><p>Review recent collected scoreboard states and exact-market price changes. This is not a live execution feed.</p></div><div className="eftrade-source"><b>ARCHIVE REVIEW</b><small>{report?stamp(report.generatedAt):'No evidence loaded'}</small></div></div>
  <div className="eftrade-board">
   <div className="eftrade-toolbar"><div><h3>Game &amp; market evidence</h3><small>Separate source namespaces · latest 20-minute archive window</small></div><button className="eftrade-secondary" disabled={busy||!operatorToken.trim()} onClick={()=>void load()}>{busy?'Reading…':'↻ Refresh archives'}</button></div>
   <div className="eftrade-filters"><label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/> Auto refresh (60s, visible tab only)</label><span className="eftrade-chip">{alignment?.joinedMarkets?'REVIEWED REFERENCE ALIGNMENT':'NO APPROVED FIXTURE JOIN'}</span></div>
   <div className="eftrade-filterrow"><select aria-label="Filter sport" value={sport} onChange={e=>{setSport(e.target.value);setScorePage(0);setMarketPage(0);setAlignmentPage(0)}}><option value="ALL">All observed sports</option>{sports.map(s=><option key={s}>{s}</option>)}</select><input aria-label="Search archived evidence" placeholder="Search teams, event IDs, markets, books…" value={query} onChange={e=>{setQuery(e.target.value);setScorePage(0);setMarketPage(0);setAlignmentPage(0)}}/></div>
   {error&&<p className="eftrade-warn eftrade-meta" role="alert">{error}</p>}
   {!report&&<p className="eftrade-meta">Load the two existing archives. Unavailable or missing data is never replaced with sample games.</p>}
  </div>
  {report&&<>
   <div className="efops-grid eftrade-portfolio-stats">{([['Recent in-progress reports',score&&score.status!=='TRUNCATED_WINDOW'?recentInProgress:'—'],['Score states',score&&score.status!=='TRUNCATED_WINDOW'?allScores.length:'—'],['Price movement series',market?allMovement.length:'—'],['Reviewed aligned series',alignment?.joinedMarkets??'—']] as const).map(([title,n])=><div className="efops-stat" key={title}><span>{title}</span><strong>{n}</strong><small>As of archive review time</small></div>)}</div>
   <div className="eftrade-board">
    <div className="eftrade-toolbar"><div><h3>Scoreboard observations</h3><small>Scores not odds · time denotes collection, not a scoring play</small></div><select aria-label="Filter reported game state" value={state} onChange={e=>{setState(e.target.value);setScorePage(0)}}><option value="ALL">All reported states</option>{Object.entries(stateLabel).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></div>
    <p className="eftrade-meta">{label(report.scoreLane.status)}{score?' · '+score.rowsRead+' archive rows · '+score.excluded+' rejected evidence items · '+score.conflicts+' conflicting fixtures':''}</p>
    {score?.status==='TRUNCATED_WINDOW'&&<p className="eftrade-warn eftrade-meta">Score query limit reached. State totals withheld to avoid incomplete coverage.</p>}
    <div className="eftrade-table"><table><thead><tr><th>League / fixture</th><th>Teams / score</th><th>Reported state</th><th>Collected at</th><th>Source</th></tr></thead><tbody>{games.slice(sp*PAGE,(sp+1)*PAGE).map(g=><tr key={g.key}><td><b>{g.league}</b><small>{g.eventId}</small></td><td>{g.teams.map(t=><div className="eftrade-legline" key={t.name}><span>{t.name}</span><b>{t.score??'—'}</b></div>)}</td><td>{stateLabel[g.reportedState]}<small>{g.rawStatus??'Unspecified'}</small></td><td>{stamp(g.observedAt)}<small className={g.freshness==='STALE_COLLECTION'?'eftrade-warn':''}>{g.freshness==='RECENT_COLLECTION'?'Recent at review time':'Stale at review time'}</small></td><td>{g.sourceId}<small>{g.upstreamId}</small></td></tr>)}</tbody></table></div>
    {!games.length&&<p className="eftrade-meta">No matching accepted scoreboard states.</p>}
    <div className="eftrade-matrixnav"><span>{games.length} results · page {sp+1}/{scorePages}</span><button className="eftrade-secondary" disabled={sp===0} onClick={()=>setScorePage(sp-1)}>Previous</button><button className="eftrade-secondary" disabled={sp+1>=scorePages} onClick={()=>setScorePage(sp+1)}>Next</button></div>
   </div>
   {alignment&&<div className="eftrade-board eftrade-ingame-movement">
    <div className="eftrade-toolbar"><div><h3>Reviewed fixture alignment</h3><small>Collection-time reference only · no event-causality claim</small></div></div>
    <p className="eftrade-meta">{label(alignment.status)} · {alignment.configuredMappings} configured mappings · {alignment.examinedSeries} examined series · {alignment.joinedMarkets} aligned series</p>
    <div className="eftrade-table"><table><thead><tr><th>Fixture / mapping</th><th>Score snapshots</th><th>Market / book</th><th>Odds shift</th><th>Collection window</th></tr></thead><tbody>{aligned.slice(ap*PAGE,(ap+1)*PAGE).map(r=><tr key={r.marketSeriesKey}><td><b>{r.teams.map(t=>t.name).join(' vs ')}</b><small>{r.mappingId} · {r.sport}</small><small>Score ID {r.scoreEventId} · odds ID {r.oddsEventId}</small></td><td>{r.teams.map(t=><div className="eftrade-legline" key={t.name}><span>{t.name}</span><b>{t.before} → {t.after}</b></div>)}</td><td>{label(r.marketKey)}<small>{r.selection} · {r.bookmaker}</small><small>{r.oddsSourceId}</small></td><td>{odds(r.firstOdds)} → {odds(r.lastOdds)}<small>{r.movementPp>0?'+':''}{r.movementPp.toFixed(2)} pp</small></td><td><small>Scores {stamp(r.firstScoreCollectedAt)} → {stamp(r.lastScoreCollectedAt)}</small><small>Quotes {stamp(r.firstQuoteObservedAt)} → {stamp(r.lastQuoteObservedAt)}</small></td></tr>)}</tbody></table></div>
    {!aligned.length&&<p className="eftrade-meta">No qualifying alignment. Server-reviewed fixture mappings and distinct, timely score snapshots are required.</p>}
    {!!Object.keys(alignment.withheld).length&&<p className="eftrade-meta">Withheld series: {Object.entries(alignment.withheld).map(([reason,count])=>label(reason)+' ('+count+')').join(' · ')}</p>}
    <div className="eftrade-matrixnav"><span>{aligned.length} series · page {ap+1}/{alignmentPages}</span><button className="eftrade-secondary" disabled={ap===0} onClick={()=>setAlignmentPage(ap-1)}>Previous</button><button className="eftrade-secondary" disabled={ap+1>=alignmentPages} onClick={()=>setAlignmentPage(ap+1)}>Next</button></div>
   </div>}
   <div className="eftrade-board eftrade-ingame-movement">
    <div className="eftrade-toolbar"><div><h3>Archived market movement</h3><small>Unjoined to game states · same market, selection, provider and book</small></div></div>
    <p className="eftrade-meta">{label(report.marketLane.status)}{market?' · '+market.rowsRead+' accepted archive inputs · '+market.conflicts+' conflicting series':''}{report.marketLane.rejected!==null?' · '+report.marketLane.rejected+' rejected inputs':''}</p>
    <div className="eftrade-table"><table><thead><tr><th>Sport / event</th><th>Market / selection</th><th>Sportsbook / source</th><th>First → latest odds</th><th>Implied shift</th><th>Observed window</th></tr></thead><tbody>{moves.slice(mp*PAGE,(mp+1)*PAGE).map(m=><tr key={m.key}><td>{m.sport?.toUpperCase()||'Unclassified'}<small>{m.eventId}</small></td><td><b>{label(m.marketKey)}</b><small>{m.selection} · {m.currency}</small><small>{[m.lineKey,m.periodKey,m.playerId,m.statKey].filter(Boolean).join(' · ')}</small></td><td>{m.bookmaker}<small>{m.providerId}</small></td><td>{odds(m.firstOdds)} → {odds(m.latestOdds)}</td><td>{m.movementPp>0?'+':''}{m.movementPp.toFixed(2)} pp</td><td>{stamp(m.lastObservedAt)}<small>From {stamp(m.firstObservedAt)} · {m.observations} timestamps</small></td></tr>)}</tbody></table></div>
    {!moves.length&&<p className="eftrade-meta">No matching accepted price series. At least two distinct observations are required.</p>}
    <div className="eftrade-matrixnav"><span>{moves.length} series · page {mp+1}/{marketPages}</span><button className="eftrade-secondary" disabled={mp===0} onClick={()=>setMarketPage(mp-1)}>Previous</button><button className="eftrade-secondary" disabled={mp+1>=marketPages} onClick={()=>setMarketPage(mp+1)}>Next</button></div>
   </div>
  </>}
  <p className="eftrade-disclosure">The scoreboard and sportsbook archives use separate event namespaces. No match is inferred from names, shared IDs or scheduled start. Reviewed mappings are server configuration assertions. Alignments compare collected score snapshots to archived quote intervals; they do not establish the time or causal effect of scoring events, historical receipt timing, or verified in-game offers. No actionable signal, fee-adjusted profit, or live coverage is certified.</p>
 </section>
}
