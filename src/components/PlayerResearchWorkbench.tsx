'use client';
import { useState } from 'react';
import type {RecentAppearanceAudit} from '@/lib/intelligence-core/player-streak-evidence.mjs';
import { buildPlayerResearchSnapshot } from '@/lib/intelligence-core/player-research-snapshot.mjs';
import { normalizeStoredPlayerHistory } from '@/lib/intelligence-core/stored-player-history.mjs';

type Result = ReturnType<typeof buildPlayerResearchSnapshot>;
type ArchiveReview={
 query?:{id:string;stat:string;threshold:number};
 ok:boolean;error?:string;status?:string;player?:{name?:string};
 archivedRows?:number;excludedArchiveRows?:Array<{eventId:string|null;reasons:string[]}>;
 caveat?:string;streak?:{
   last5:{observed:number;hits:number;hitRate:number|null};
   last10:{observed:number;hits:number;hitRate:number|null};
   consecutive:number;verifiedGames:number;status:string;
   recentAppearanceAudit?:RecentAppearanceAudit;
 };
};

function RecentEvidence({audit,withhold}:{audit?:RecentAppearanceAudit;withhold:boolean}){
 if(!audit?.appearanceContext?.workload)return <p role="status">Chronological evidence unavailable.</p>;
 return <div>
  <h3>Recent known appearances</h3>
  <p>Missing observations are not replaced by older games. Complete team schedule and current health are not certified.</p>
  {withhold&&<p role="status">The input audit is incomplete. Window rates and workload summaries are withheld.</p>}
  <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left'}}><thead><tr><th>Window</th><th>Observed hits</th><th>Usable / known</th><th>Observed rate</th></tr></thead><tbody>
   {([['Last 5',audit.last5],['Last 10',audit.last10]] as const).map(([label,w])=><tr key={label}><td>{label}</td><td>{withhold?'Unavailable':w.hits}</td><td>{w.usableAppearances}/{w.knownAppearances} (of {w.requested})</td><td>{withhold||!w.complete||w.hitRate===null?'Unavailable':(100*w.hitRate).toFixed(1)+'%'}</td></tr>)}
  </tbody></table></div>
  <h3>Recorded playing minutes</h3>
  <div style={{overflowX:'auto'}}><table style={{width:'100%',textAlign:'left'}}><thead><tr><th>Window</th><th>Minute records</th><th>Average minutes</th><th>Total minutes</th></tr></thead><tbody>
   {Object.entries(audit.appearanceContext.workload).map(([label,w])=><tr key={label}><td>{label.replace('last','Last ')}</td><td>{w.observedMinutes}/{w.requested}</td><td>{withhold||!w.complete||w.averageMinutes===null?'Unavailable':w.averageMinutes.toFixed(1)}</td><td>{withhold||!w.complete||w.totalMinutes===null?'Unavailable':w.totalMinutes.toFixed(1)}</td></tr>)}
  </tbody></table></div>
  <p>Observed consecutive UTC date pairs: {withhold?'Unavailable':audit.appearanceContext.observedConsecutiveDatePairs}. Date gaps are not verified recovery intervals.</p>
  <p>Current injury status, lineup, and minutes restrictions: not independently verified.</p>
 </div>;
}

export default function PlayerResearchWorkbench() {
 const [playerId,setPlayerId]=useState('');
 const [sport,setSport]=useState('nba');
 const [stat,setStat]=useState('assists');
 const [threshold,setThreshold]=useState('6');
 const [raw,setRaw]=useState('[]');
 const [result,setResult]=useState<Result|null>(null);
 const [error,setError]=useState('');
 const [loadInfo,setLoadInfo]=useState('');
 const [fetching,setFetching]=useState(false);
 const [archiveReview,setArchiveReview]=useState<ArchiveReview|null>(null);
 async function loadExistingHistory() {
  setLoadInfo('');setError('');setResult(null);
  const id=playerId.trim();
  if(!id || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)){setError('Enter a valid player ID before loading.');return;}
  setFetching(true);
  try {
   const response=await fetch('/api/player/'+encodeURIComponent(id),{cache:'no-store'});
   if(!response.ok)throw new Error('Player history unavailable (HTTP '+response.status+').');
   const payload=await response.json();
   const normalized=normalizeStoredPlayerHistory(payload,id);
   setRaw(JSON.stringify(normalized.rows,null,2));
   setLoadInfo(normalized.rows.length+' archived rows loaded; '+normalized.status+'. Historical rows without independent provenance remain ineligible for verified streaks.');
  } catch(e) {setError(e instanceof Error?e.message:'Unable to load history.');}
  finally {setFetching(false);}
 }
 async function inspectArchivedStreak(){
  const id=playerId.trim();
  const value=Number(threshold);
  setError('');setArchiveReview(null);
  if(!/^[a-zA-Z0-9:_-]{1,100}$/.test(id)||!Number.isFinite(value)||value<0||value>10000){
   setError('Enter a valid player ID and threshold before inspecting the archive.');return;
  }
  setFetching(true);
  try{
   const params=new URLSearchParams({stat,threshold:String(value)});
   const response=await fetch('/api/player/'+encodeURIComponent(id)+'/streak?'+params.toString(),{cache:'no-store'});
   const data:ArchiveReview=await response.json();
   if(!response.ok||!data.ok){setError(data.status||data.error||'Archive evidence unavailable.');return;}
   setArchiveReview({...data,query:{id,stat,threshold:value}});
  }catch{setError('Archive streak endpoint unavailable.')}
  finally{setFetching(false)}
 }
 function analyze() {
  setError('');setResult(null);
  try {
   const games:unknown=JSON.parse(raw);
   if (!Array.isArray(games)) throw new Error('Game-log JSON must be an array.');
   if (!playerId.trim()) throw new Error('Enter an exact athlete identifier.');
   const value=Number(threshold);
   if (!Number.isFinite(value) || value<0) throw new Error('Threshold must be a positive number or zero.');
   setResult(buildPlayerResearchSnapshot({
    playerId:playerId.trim(),sport,games,stat,threshold:value,
    asOf:new Date().toISOString(),
   }));
  } catch(e) {setError(e instanceof Error?e.message:'Cannot analyze this game log.');}
 }
 const css={input:{display:'block',width:'100%',padding:10,borderRadius:8,background:'#101d2a',color:'#fff',border:'1px solid #3e5564'} as const,label:{display:'block',marginBottom:12} as const};
 return <section style={{maxWidth:920,margin:'auto',padding:'24px',color:'#e8f1fa'}}>
  <h1>Player Stat Research</h1>
  <p>Read-only workbench. Paste independently sourced, completed player game logs to review historical streaks. Uploaded JSON is user-supplied and is <strong>not authenticated by EdgeForce</strong>; source fields alone do not certify ESPN data.</p>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(180px,1fr))',gap:12}}>
   <label style={css.label}>Sport<select style={css.input} value={sport} onChange={e=>setSport(e.target.value)}><option value="nba">NBA</option><option value="nfl">NFL</option><option value="ncaab">College basketball</option><option value="nhl">NHL</option><option value="mlb">MLB</option><option value="soccer">Soccer</option></select></label>
   <label style={css.label}>Exact player ID<input style={css.input} value={playerId} onChange={e=>setPlayerId(e.target.value)} placeholder="Athlete ID"/></label>
   <label style={css.label}>Statistic<input style={css.input} value={stat} onChange={e=>setStat(e.target.value)} placeholder="assists"/></label>
   <label style={css.label}>At least<input style={css.input} type="number" min="0" step="0.5" value={threshold} onChange={e=>setThreshold(e.target.value)}/></label>
  </div>
  <button style={{padding:'10px 18px',background:'#244c68',color:'white',border:0,borderRadius:8,cursor:'pointer',marginBottom:12,marginRight:8}} type="button" disabled={fetching} onClick={()=>void loadExistingHistory()}>{fetching?'Loading history…':'Load existing player history'}</button>
  <button style={{padding:'10px 18px',background:'#155d60',color:'white',border:0,borderRadius:8,cursor:'pointer',marginBottom:12}} type="button" disabled={fetching} onClick={()=>void inspectArchivedStreak()}>Inspect archived streaks</button>
  {archiveReview?.streak&&<div style={{background:'#142736',border:'1px solid #355767',padding:16,borderRadius:12,marginBottom:14}} role="status">
   <h2>Archived final-game streak evidence</h2>
   <p>{archiveReview.player?.name||archiveReview.query?.id} · {archiveReview.query?.stat} at least {archiveReview.query?.threshold}</p>
   <RecentEvidence audit={archiveReview.streak.recentAppearanceAudit} withhold={(archiveReview.excludedArchiveRows?.length??0)>0}/>
   <p>Archived rows: {archiveReview.archivedRows??0}. Excluded rows: {archiveReview.excludedArchiveRows?.length??0}.</p>
   <p style={{fontSize:13}}>{archiveReview.caveat} This read-only report is not a calibrated forecast or a wager recommendation.</p>
  </div>}

  {loadInfo&&<p role="status">{loadInfo}</p>}
  <label style={css.label}>Sourced game-log JSON<textarea style={{...css.input,minHeight:160,fontFamily:'monospace'}} spellCheck={false} value={raw} onChange={e=>setRaw(e.target.value)} aria-label="Sourced game log JSON"/></label>
  <p style={{fontSize:13}}>Required per row: playerId, eventId, upstreamId, observedAt, date, completed=true, sourceUrl and stats keyed by the statistic selected. No data is fetched or stored.</p>
  <button style={{padding:'10px 18px',background:'#177e66',color:'white',border:0,borderRadius:8,cursor:'pointer'}} type="button" onClick={analyze}>Analyze historical record</button>
  {error&&<p role="alert" style={{color:'#ffb8b8'}}>{error}</p>}
  {result&&<article style={{background:'#101d2a',padding:20,marginTop:20,borderRadius:12}} aria-live="polite">
   <h2>{result.status.replaceAll('_',' ')}</h2>
   <p>Source audit: {result.audit.accepted} accepted observations; {result.audit.rejected} rejected. Streak gate: {result.streak.acceptedCount} accepted, {result.streak.rejectedCount} rejected.</p>
   <RecentEvidence audit={result.streak.recentAppearanceAudit} withhold={result.reasons.length>0}/>
   {result.reasons.length>0&&<p>Incomplete research: {result.reasons.join(', ')}</p>}
   <p><strong>Betting probability: unavailable.</strong> These historical hit rates are not calibrated forecasts, recommended bets or authorized bet slips.</p>
  </article>}
 </section>;
}
