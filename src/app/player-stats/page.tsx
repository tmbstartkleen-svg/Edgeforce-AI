'use client';

import {playerStatHitRate} from '@/lib/playerStatHitRate';
import {answerStatQuestion} from '@/lib/playerStatQuestions';
import {researchPlayerProp} from '@/lib/playerPropResearch';
import {assessPlayerEvidence} from '@/lib/playerEvidenceStatus';
import {simulatePlayerPropResearch} from '@/lib/playerPropMonteResearch';
import {PregameEntryComparisonPanel} from '@/components/PregameEntryComparisonPanel';
import {MarketEntryAccuracyPanel} from '@/components/MarketEntryAccuracyPanel';
import {GuaranteedPayoutResearchPanel} from '@/components/GuaranteedPayoutResearchPanel';

import {useEffect,useMemo,useState} from 'react';

type Player={id:string;name:string;sport?:string;team?:string;position?:string;games?:number};
type Game={event_id?:string;stat_date?:string;opponent?:string|null;home_away?:string|null;team?:string|null;minutes?:number|null;stats?:Record<string,unknown>;source?:string};
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v))?Number(v):null;
const label=(key:string)=>key.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());

export default function PlayerStatsExplorer(){
 const [players,setPlayers]=useState<Player[]>([]);
 const [query,setQuery]=useState('');
 const [question,setQuestion]=useState('');
 const [propStat,setPropStat]=useState('points');
 const [propLine,setPropLine]=useState('20.5');
 const [expectedMinutes,setExpectedMinutes]=useState('');
 const [monteResult,setMonteResult]=useState<ReturnType<typeof simulatePlayerPropResearch>|null>(null);
 const [propSide,setPropSide]=useState<'over'|'under'>('over');
 const [sport,setSport]=useState('');
 const [selected,setSelected]=useState<Player|null>(null);
 const [history,setHistory]=useState<Game[]>([]);
 const [windowSize,setWindowSize]=useState(10);
 const [loading,setLoading]=useState(false);
 const [source,setSource]=useState('');
 const [playerSource,setPlayerSource]=useState('');
 const [error,setError]=useState('');
 useEffect(()=>{
  let cancelled=false;
  fetch('/api/players?limit=500',{cache:'no-store'})
   .then(r=>{if(!r.ok)throw Error('Player directory unavailable');return r.json()})
   .then(d=>{if(!cancelled){setPlayers(Array.isArray(d.players)?d.players:[]);setSource(d.source||'unknown')}})
   .catch(e=>{if(!cancelled)setError(String(e.message||e))});
  return ()=>{cancelled=true};
 },[]);
 useEffect(()=>{
  if(!selected)return;
  let cancelled=false;
  fetch('/api/player/'+encodeURIComponent(selected.id),{cache:'no-store'})
   .then(r=>{if(!r.ok)throw Error('Player history unavailable');return r.json()})
   .then(d=>{if(!cancelled){setHistory(Array.isArray(d.history)?d.history:[]);setPlayerSource(d.source||'unknown')}})
   .catch(e=>{if(!cancelled)setError(String(e.message||e))})
   .finally(()=>{if(!cancelled)setLoading(false)});
  return ()=>{cancelled=true};
 },[selected]);
 const sports=useMemo(()=>Array.from(new Set(players.map(p=>p.sport).filter((s):s is string=>Boolean(s)))).sort(),[players]);
 const visible=useMemo(()=>players.filter(p=>(!sport||p.sport===sport)&&[p.name,p.team,p.position].some(v=>(v||'').toLowerCase().includes(query.toLowerCase()))).slice(0,60),[players,sport,query]);
 const researchHistory=useMemo(()=>history.map(g=>({...g,stats:{...(g.stats||{}),...(g.minutes!==null&&g.minutes!==undefined&&Number.isFinite(Number(g.minutes))?{minutes:Number(g.minutes)}:{})}})),[history]);
 const recent=researchHistory.slice(0,windowSize);
 const evidence=useMemo(()=>assessPlayerEvidence(researchHistory),[researchHistory]);
 const minutesInputValid=!expectedMinutes.trim()||(Number.isFinite(Number(expectedMinutes))&&Number(expectedMinutes)>0&&Number(expectedMinutes)<=60);
 const propResearch=useMemo(()=>researchPlayerProp(researchHistory,propStat,propLine.trim()?Number(propLine):NaN,expectedMinutes.trim()?Number(expectedMinutes):undefined,windowSize),[researchHistory,propStat,propLine,expectedMinutes,windowSize]);
 const hitRate=useMemo(()=>playerStatHitRate(researchHistory,propStat,propLine.trim()?Number(propLine):NaN,propSide,windowSize),[researchHistory,propStat,propLine,propSide,windowSize]);
 const answer=useMemo(()=>question.trim()&&selected?answerStatQuestion(researchHistory,question):null,[researchHistory,question,selected]);
 const stats=useMemo(()=>{
  const values=new Map<string,number[]>();
  for(const game of recent)for(const [key,raw] of Object.entries(game.stats||{})){
   const value=num(raw);if(value===null)continue;
   values.set(key,[...(values.get(key)||[]),value]);
  }
  return Array.from(values.entries()).map(([key,items])=>({key,average:items.reduce((a,b)=>a+b,0)/items.length,count:items.length})).sort((a,b)=>a.key.localeCompare(b.key));
 },[recent]);
 return <main style={{maxWidth:1150,margin:'0 auto',padding:'clamp(12px,3vw,24px)',color:'inherit'}}>
  <h1>Player Stats Explorer</h1>
  <section style={{padding:16,border:"1px solid #8885",borderRadius:10,marginBottom:16}}><h2>Verified NFL Player Intelligence</h2><p>Open the isolated historical warehouse to search actual stored player records and review game-clock intervals. Operator authentication is required. This source is separate from the directory below.</p><a href="https://edgeforce-d1-pilot.tmbstartkleen.workers.dev/player-intelligence" target="_blank" rel="noopener noreferrer">Open verified player intelligence</a></section>
  <PregameEntryComparisonPanel comparison={null}/>
  <MarketEntryAccuracyPanel report={null}/>
  <GuaranteedPayoutResearchPanel/>
  <p>Search players, inspect game logs, and compare recent per-game averages. All figures come from the EdgeForce player warehouse; no synthetic stats are shown.</p>
  <div style={{display:'flex',gap:12,flexWrap:'wrap',marginBottom:18}}>
   <input aria-label="Search players" placeholder="Search player or team" value={query} onChange={e=>setQuery(e.target.value)} style={{padding:10,flex:2,minWidth:200,color:'#111'}}/>
   <select aria-label="Sport" value={sport} onChange={e=>setSport(e.target.value)} style={{padding:10,flex:1,minWidth:130,color:'#111'}}><option value="">All sports</option>{sports.map(s=><option key={s}>{s}</option>)}</select>
  </div>
  <p style={{fontSize:13}}>Data source: {source||'loading'} {source==='demo'?'— demo data; not verified live statistics':''}</p>
  {error&&<p role="alert" style={{color:'#dc2626'}}>{error}</p>}
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,280px),1fr))',gap:24}}>
   <section><h2>Players</h2><div style={{maxHeight:560,overflow:'auto'}}>{visible.map(p=><button key={p.id} onClick={()=>{setSelected(p);setHistory([]);setPlayerSource('');setMonteResult(null);setLoading(true);setError('')}} style={{display:'block',width:'100%',textAlign:'left',padding:12,marginBottom:6,border:'1px solid #8885',borderRadius:8,background:selected?.id===p.id?'#166534':'transparent',color:'inherit',cursor:'pointer'}}><strong>{p.name}</strong><div style={{fontSize:13}}>{[p.team,p.sport,p.position].filter(Boolean).join(' · ')}</div></button>)}{!visible.length&&<p>No matching players in the loaded directory.</p>}</div></section>
   <section><h2>{selected?selected.name:'Select a player'}</h2>{selected&&<><p>{[selected.team,selected.sport,selected.position].filter(Boolean).join(' · ')}</p><div style={{marginBottom:16}}><label htmlFor="stat-question">Ask about this player&apos;s statistics</label><input id="stat-question" placeholder="Average points in last 10 games?" value={question} onChange={e=>setQuestion(e.target.value)} style={{width:'100%',padding:10,color:'#111',boxSizing:'border-box'}}/>{answer&&<div aria-live="polite" style={{padding:12,border:'1px solid #8885',borderRadius:8,marginTop:8}}>{answer.status==='ok'?<><strong>{answer.average.toFixed(2)} per game</strong><p>{answer.sampleSize} recorded games · Total {answer.total.toFixed(1)} · Range {answer.min}–{answer.max}</p></>:<p>{answer.message}</p>}</div>}</div><label>Sample window <select value={windowSize} onChange={e=>{setWindowSize(Number(e.target.value));setMonteResult(null)}} style={{padding:8,color:'#111'}}>{[5,10,20,50].map(n=><option key={n} value={n}>Last {n} games</option>)}</select></label>{loading?<p>Loading game logs…</p>:!history.length?<p>No verified game logs available for this player.</p>:<><p>Available games in window: {recent.length}. Each average uses only games where that statistic was recorded.</p><div style={{overflowX:'auto'}}><table style={{width:'100%',borderCollapse:'collapse'}}><thead><tr><th style={{textAlign:'left'}}>Statistic</th><th>Average</th><th>Games</th></tr></thead><tbody>{stats.map(s=><tr key={s.key}><td style={{padding:8,borderBottom:'1px solid #8885'}}>{label(s.key)}</td><td style={{textAlign:'center'}}>{s.average.toFixed(2)}</td><td style={{textAlign:'center'}}>{s.count}</td></tr>)}</tbody></table></div><h3>Historical prop hit rate</h3><p>Descriptive game-log history only; this is not a calibrated future probability or betting recommendation.</p><div style={{display:'flex',gap:8,flexWrap:'wrap'}}><select aria-label="Prop statistic" value={propStat} onChange={e=>{setPropStat(e.target.value);setMonteResult(null)}} style={{padding:8,color:'#111'}}>{stats.map(s=><option key={s.key} value={s.key}>{label(s.key)}</option>)}</select><select aria-label="Prop side" value={propSide} onChange={e=>{setPropSide(e.target.value as 'over'|'under');setMonteResult(null)}} style={{padding:8,color:'#111'}}><option value="over">Over</option><option value="under">Under</option></select><input aria-label="Prop line" type="number" step="0.5" value={propLine} onChange={e=>{setPropLine(e.target.value);setMonteResult(null)}} style={{width:90,padding:8,color:'#111'}}/></div><p>{hitRate.status==='ok'?`${hitRate.hits} hits / ${hitRate.misses} misses / ${hitRate.pushes} pushes · ${hitRate.hitRate===null?'No decisions':(hitRate.hitRate*100).toFixed(1)+'% historical hit rate'}`:'No valid recorded games for this statistic and line.'}</p><div style={{display:'flex',gap:3,alignItems:'end',height:65,overflowX:'auto'}}>{hitRate.observations.map((o,i)=><div key={i} title={`${o.date||'Unknown'}: ${o.value}`} style={{flex:1,minWidth:3,maxWidth:28,height:`${Math.max(4,Math.min(100,o.value/Math.max(1,...hitRate.observations.map(v=>v.value))*100))}%`,background:o.hit===null?'#a3a3a3':o.hit?'#16a34a':'#dc2626'}}/>)}</div><h3>Data verification</h3><p>{evidence.recordedGames} recorded games · {evidence.latestGameDate?`Latest: ${evidence.latestGameDate.slice(0,10)}`:'Latest date unavailable'} · {evidence.uniqueSources.length?evidence.uniqueSources.join(', '):'Source unknown'}</p><p><strong>Live forecast readiness: Not verified</strong></p><ul>{evidence.warnings.map((warning,i)=><li key={i}>{warning}</li>)}</ul><h3>Monte research inputs</h3><p>Optional projected minutes (enter only if verified). This is not a live Monte simulation or calibrated win probability.</p><input aria-label="Projected minutes" type="number" min="1" max="60" placeholder="Projected minutes" value={expectedMinutes} onChange={e=>{setExpectedMinutes(e.target.value);setMonteResult(null)}} style={{padding:8,color:'#111'}}/>{!minutesInputValid&&<p role="alert" style={{color:'#dc2626'}}>Projected minutes must be greater than 0 and no more than 60, or left blank.</p>}<p>{propResearch.status==='ok'?`Observed mean: ${propResearch.observedMean?.toFixed(2)} · Observed SD: ${propResearch.observedStdDev?.toFixed(2)} · Research projection: ${propResearch.projectedMean?.toFixed(2)} (${propResearch.sampleSize} games)`:'Insufficient recorded data for a research projection (minimum five games).'}</p><p style={{fontSize:12}}>Injuries, opponent adjustments and predictive probability remain unverified. No betting signal is generated.</p><h3>Monte · exploratory simulation</h3><button type="button" disabled={loading||!minutesInputValid||propResearch.status!=='ok'||playerSource!=='database'||!propLine.trim()||!Number.isFinite(Number(propLine))} onClick={()=>setMonteResult(simulatePlayerPropResearch(researchHistory,propStat,propLine.trim()?Number(propLine):NaN,{runs:10000,window:windowSize,expectedMinutes:expectedMinutes.trim()?Number(expectedMinutes):undefined,seed:selected?.id||'player'}))} style={{padding:12,borderRadius:8,background:'#166534',color:'#fff',cursor:'pointer'}}>Run 10,000 bootstrap samples</button>{monteResult&&<div aria-live="polite"><p><strong>{monteResult.status==='ok'&&(propSide==='over'?monteResult.simulatedOverRate:monteResult.simulatedUnderRate)!==null?(((propSide==='over'?monteResult.simulatedOverRate:monteResult.simulatedUnderRate)??0)*100).toFixed(1)+'% simulated '+propSide+' frequency':'Simulation unavailable'}</strong> · {monteResult.runs.toLocaleString()} samples</p><p style={{fontSize:12}}>{monteResult.warning}</p></div>}<h3>Recent games</h3><div style={{maxHeight:220,overflow:'auto'}}>{recent.map((g,i)=><div key={g.event_id||i} style={{padding:8,borderBottom:'1px solid #8885'}}>{g.stat_date?new Date(g.stat_date).toLocaleDateString():'Unknown date'} · {g.opponent?'vs '+g.opponent+' · ':''}{g.home_away?g.home_away+' · ':''}{g.source||'Unknown source'} · {Object.keys(g.stats||{}).length} stats</div>)}</div></>}</>}</section>
  </div>
 </main>;
}
