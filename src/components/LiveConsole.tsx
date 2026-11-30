'use client';
import {useEffect,useState,useRef,useCallback} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
import MarketDrilldown from './MarketDrilldown';
import Sparkline from './Sparkline';

type ConsoleSnapshot={
 source:string;
 alerts:any[];
 decisions:any[];
 positions:any[];
 bankroll:any[];
 modelHealth:any[];
 lineMoves:any[];
};

const empty:ConsoleSnapshot={source:'loading',alerts:[],decisions:[],positions:[],bankroll:[],modelHealth:[],lineMoves:[]};

export default function LiveConsole(){
 const [token,setToken]=useState(''),[unlocked,setUnlocked]=useState(false);
 return unlocked?<><button type="button" onClick={()=>{setUnlocked(false);setToken('')}}>Lock control room</button><PrivateConsole token={token}/></>:<section className="consolePanel"><form onSubmit={e=>{e.preventDefault();if(token.trim())setUnlocked(true)}}><label>Operator token <input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)}/></label><button type="submit" disabled={!token.trim()}>Unlock control room</button></form><p>Private console and bankroll data require operator authorization.</p></section>;
}
function PrivateConsole({token}:{token:string}){
 const [data,setData]=useState<ConsoleSnapshot>(empty);
 const [error,setError]=useState('');
 const [selected,setSelected]=useState<string|null>(null);
 const [curve,setCurve]=useState<any[]>([]);

 const reads=useRef(createOperationsRequestScope()),writes=useRef(createOperationsRequestScope());
 const [ackError,setAckError]=useState(''),[ackBusy,setAckBusy]=useState(false);
 const load=useCallback(async()=>{
  const request=reads.current.begin();const headers={authorization:'Bearer '+token.trim()};
  try{
   const [consoleRes,curveRes]=await Promise.all([
    fetch('/api/console',{cache:'no-store',headers,signal:request.signal}),
    fetch('/api/bankroll/curve',{cache:'no-store',headers,signal:request.signal})
   ]);
   if(!consoleRes.ok)throw new Error('console unavailable');
   if(!curveRes.ok)throw new Error('bankroll evidence unavailable');
   const next=await consoleRes.json(),points=(await curveRes.json()).points||[];
   if(request.isCurrent()){setData(next);setCurve(points);setError('');}
  }catch(e){if(request.isCurrent()){setData(empty);setCurve([]);setSelected(null);setError(e instanceof Error?e.message:'console unavailable');}}
  finally{request.finish();}
 },[token]);

 useEffect(()=>{
  let active=true;
  const run=async()=>{if(active)await load()};
  run();
  const id=setInterval(run,30000);
  const r=reads.current,w=writes.current;
  return()=>{active=false;clearInterval(id);r.reset();w.reset();};
 },[load]);

 const bankroll=data.bankroll?.[0];
 const openRisk=(data.positions||[]).reduce((s:number,p:any)=>s+Number(p.stake||0),0);
 const actionCount=(action:string)=>(data.decisions||[]).filter((d:any)=>d.action===action).length;

 const ack=async(id:string)=>{
  const request=writes.current.begin();setAckBusy(true);setAckError('');
  try{
   const res=await fetch('/api/alerts/'+encodeURIComponent(id)+'/ack',{method:'POST',headers:{authorization:'Bearer '+token.trim()},cache:'no-store',signal:request.signal});
   if(!res.ok)throw Error('Acknowledgement not confirmed. Refresh before retrying.');
   if(request.isCurrent())await load();
  }catch(e){if(request.isCurrent())setAckError(e instanceof Error?e.message:'Acknowledgement unavailable');}
  finally{request.finish();if(request.isCurrent())setAckBusy(false);}
 };

 return <section className="consolePanel">
  <div className="consoleHead">
   <div><div className="eyebrow">PRODUCTION CONTROL ROOM</div><h3>Inspect, acknowledge, simulate, and verify source health</h3></div>
   <div className="consoleSource">{error?error:data.source==='database'?'DATABASE LIVE':'DEMO / NO DATABASE'}</div>
  </div>

  <div className="consoleStats">
   <div><small>OPEN POSITIONS</small><strong>{data.positions?.length||0}</strong></div>
   <div><small>OPEN RISK</small><strong>{'$'+openRisk.toFixed(0)}</strong></div>
   <div><small>ACTIVE ALERTS</small><strong>{data.alerts?.length||0}</strong></div>
   <div><small>DECISIONS</small><strong>{data.decisions?.length||0}</strong></div>
   <div><small>BANKROLL</small><strong>{bankroll?'$'+Number(bankroll.currentBankroll).toFixed(0):'—'}</strong></div>
  </div>

  <div className="equityPanel">
   <div className="eyebrow">BANKROLL / EQUITY CURVE</div>
   <Sparkline label="Bankroll" values={curve.map((x:any)=>Number(x.bankroll||0))}/>
  </div>

  <div className="consoleGrid">
   <div className="consoleCard">
    <div className="eyebrow">DECISION TIMELINE</div>
    {(data.decisions||[]).slice(0,8).map((d:any)=><button className="consoleRow rowButton" key={d.id} onClick={()=>d.marketId&&setSelected(d.marketId)}>
     <span className={'action action-'+String(d.action).toLowerCase()}>{d.action}</span>
     <div><b>{d.marketId||'portfolio'}</b><small>{Array.isArray(d.reasons)?d.reasons.join(' • '):'Decision recorded'}</small></div>
    </button>)}
    {!data.decisions?.length&&<p className="emptyState">No recorded decisions yet.</p>}
   </div>

   <div className="consoleCard">
    <div className="eyebrow">ALERT CENTER</div>{ackError&&<p role="alert">{ackError}</p>}
    {(data.alerts||[]).slice(0,8).map((a:any)=><div className="consoleRow" key={a.id}>
     <span className={'severity severity-'+String(a.severity).toLowerCase()}>{a.severity}</span>
     <div className="grow"><b>{a.type}</b><small>{a.message}</small></div>
     <button className="ackBtn" disabled={ackBusy} onClick={()=>void ack(String(a.id))}>ACK</button>
    </div>)}
    {!data.alerts?.length&&<p className="emptyState">No unresolved alerts.</p>}
   </div>

   <div className="consoleCard">
    <div className="eyebrow">OPEN POSITION MANAGER</div>
    {(data.positions||[]).slice(0,8).map((p:any)=><button className="consoleRow rowButton" key={p.id} onClick={()=>p.eventId&&setSelected(p.eventId)}>
     <span className={'action action-'+String(p.state||'open').toLowerCase()}>{p.state||'OPEN'}</span>
     <div><b>{p.selectionKey||p.marketKey}</b><small>{p.sport+' • $'+Number(p.stake||0).toFixed(2)+' • EV '+Number((p.currentExpectedValue??p.expectedValue??0)*100).toFixed(1)+'%'}</small></div>
    </button>)}
    {!data.positions?.length&&<p className="emptyState">No open database positions.</p>}
   </div>

   <div className="consoleCard">
    <div className="eyebrow">MODEL HEALTH</div>
    {(data.modelHealth||[]).slice(0,8).map((m:any,i:number)=><div className="healthRow" key={i}>
     <div><b>{m.sport+' • '+m.marketKey}</b><small>{'n='+(m.sampleSize||0)+' • Brier '+(m.brierScore==null?'—':Number(m.brierScore).toFixed(3))+' • CLV '+(m.avgClv==null?'—':(Number(m.avgClv)*100).toFixed(1)+'%')}</small></div>
     <span className={Number(m.roi||0)>=0?'lime':'orange'}>{m.roi==null?'—':(Number(m.roi)*100).toFixed(1)+'%'}</span>
    </div>)}
    {!data.modelHealth?.length&&<p className="emptyState">Model scorecards populate after settled history.</p>}
   </div>
  </div>

  <div className="consoleFooter">
   <span>{'OPEN '+actionCount('OPEN')}</span><span>{'HOLD '+actionCount('HOLD')}</span><span>{'REDUCE '+actionCount('REDUCE')}</span><span>{'HEDGE '+actionCount('HEDGE')}</span><span>{'REMOVE '+actionCount('REMOVE')}</span>
  </div>
  {selected&&<MarketDrilldown marketId={selected} onClose={()=>setSelected(null)}/>}
 </section>
}