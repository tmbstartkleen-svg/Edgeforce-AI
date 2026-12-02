'use client';
import {useEffect,useRef,useState} from 'react';
import {createOperationsRequestScope} from '@/lib/operations-request.mjs';
import type {PaperCapitalReport,PaperCapitalLimits} from '@/lib/fundedPaperScalpSession';
import type {PaperObservationPolicy,PaperScope} from '@/lib/scopedPaperScalpSession';

type Order={id:string;side:string;limitPrice:number;quantity:number;filled:number;status:string};
type Fill={id:string;orderId:string;quantity:number;price:number};
type Review={ok:true;scope:PaperScope;revision:number;sessionStatus:string;lastObservationAt:string|null;lastProcessedAt:string|null;
 capital:PaperCapitalReport;limits:PaperCapitalLimits;policy:PaperObservationPolicy;inventory:number;orderCount:number;fillCount:number;
 completedOrders:number;activeOrders:Order[];recentOrders:Order[];recentFills:Fill[];haltEnabled:boolean;
 feeAssumptions:{buyPerContract:number;sellPerContract:number};fillsVerified:false;realOrdersPlaced:0;mode:'PERSISTED_PAPER_REFERENCE_REVIEW'};
const money=(x:number)=>Number.isFinite(x)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:4}).format(x):'Unavailable';
const stamp=(x:string|null)=>x?new Date(x).toLocaleString():'No observations';
const messages:Record<string,string>={
 PAPER_REVIEW_DISABLED:'Paper-session review is disabled in this environment.',
 ISOLATED_PAPER_DB_UNAVAILABLE:'A dedicated paper database has not been configured.',
 PAPER_SESSION_NOT_FOUND:'No funded paper session exists for these exact identifiers.',
 INVALID_PAPER_SCOPE:'Enter an exact venue, market and outcome identifier.',
 UNAUTHORIZED:'Operator authorization was not accepted.',
 PAPER_HALT_DISABLED:'Operator halt is not enabled in this environment.',
 PAPER_HALT_NOT_COMMITTED:'Halt was not acknowledged. Reload the persisted state before retrying.',
 PAPER_STORE_UNAVAILABLE_OR_INVALID:'The isolated paper store is unavailable or its snapshot failed validation.'
};
export default function PaperScalpReview({operatorToken}:{operatorToken:string}){
 const [venue,setVenue]=useState<PaperScope['venue']>('kalshi');
 const [marketId,setMarketId]=useState(''),[outcomeId,setOutcomeId]=useState('');
 const [review,setReview]=useState<Review|null>(null),[busy,setBusy]=useState(false);
 const [confirm,setConfirm]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
 const requests=useRef(createOperationsRequestScope());
 const reset=()=>{requests.current.reset();setReview(null);setBusy(false);setConfirm(false);setMessage('');setError('')};
 useEffect(()=>{const scope=requests.current;return()=>scope.reset()},[operatorToken]);
 async function run(halt=false){
  if(!operatorToken.trim()||!marketId.trim()||!outcomeId.trim()||busy)return;
  if(halt&&(!confirm||!review?.haltEnabled||review.sessionStatus!=='PAPER_ENABLED'))return;
  const request=requests.current.begin();setBusy(true);setConfirm(false);setError('');setMessage('');setReview(null);
  const query=new URLSearchParams({venue,marketId:marketId.trim(),outcomeId:outcomeId.trim()});
  const url='/api/operations/paper-scalp-review?'+query.toString();
  try{
   const auth={authorization:'Bearer '+operatorToken.trim()};
   if(halt){
    const result=await fetch(url,{method:'POST',headers:{...auth,'x-paper-control':'HALT_PAPER_ONLY'},cache:'no-store',signal:request.signal});
    const body=await result.json();
    if(!result.ok||body?.ok!==true||body?.haltCommitted!==true||body?.realOrdersPlaced!==0)
     throw Error(messages[body?.error]||'Halt was not acknowledged. Reload the persisted state.');
    if(request.isCurrent())setMessage('Paper halt committed. Resting paper orders canceled; inventory retained.');
   }
   const response=await fetch(url,{headers:auth,cache:'no-store',signal:request.signal});
   const body=await response.json();
   if(!response.ok||body?.ok!==true||body.mode!=='PERSISTED_PAPER_REFERENCE_REVIEW'||
    body.scope?.venue!==venue||body.scope?.marketId!==marketId.trim()||body.scope?.outcomeId!==outcomeId.trim()||
    body.realOrdersPlaced!==0||body.fillsVerified!==false)
    throw Error(messages[body?.error]||'Persisted paper-session evidence is unavailable.');
   if(request.isCurrent())setReview(body as Review);
  }catch(e){if(request.isCurrent())setError(request.signal.aborted?'Request timed out. Reload persisted evidence.':e instanceof Error?e.message:'Unable to load persisted paper evidence.')}
  finally{request.finish();if(request.isCurrent())setBusy(false)}
 }
 const metrics=review?[['Starting allocation',review.limits.startingCash],['Available cash',review.capital.availableCash],
  ['Reserved entry capital',review.capital.reservedBuyCost],['Inventory cost',review.capital.inventoryCost],
  ['Hypothetical realized net',review.capital.realizedNet],['Assumed fees',review.capital.assumedFees],
  ['Worst-case loss (session)',review.capital.worstCaseLoss],['Cumulative buy cost',review.capital.grossBuyCost]] as const:[];
 return <section className="efops-panel">
  <div className="efops-panel-head"><h2>Paper Scalping Research</h2><span className="efops-pill">PAPER ONLY</span></div>
  <p>Review an existing funded paper session using exact market and outcome identifiers. No exchange orders, simulated fills or new sessions are created by this panel. Global Polymarket trade data is not interchangeable with Polymarket US.</p>
  <div className="efops-grid">
   <label className="efops-field">Venue<select value={venue} disabled={busy} onChange={e=>{reset();setVenue(e.target.value as PaperScope['venue'])}}><option value="kalshi">Kalshi</option><option value="polymarket_us">Polymarket US</option></select></label>
   <label className="efops-field">Exact market ID<input value={marketId} disabled={busy} onChange={e=>{reset();setMarketId(e.target.value)}} autoComplete="off"/></label>
   <label className="efops-field">Exact outcome ID<input value={outcomeId} disabled={busy} onChange={e=>{reset();setOutcomeId(e.target.value)}} autoComplete="off"/></label>
  </div>
  <button className="efops-action" disabled={busy||!operatorToken.trim()||!marketId.trim()||!outcomeId.trim()} onClick={()=>void run()}>{busy?'Checking persisted session…':'Load paper session'}</button>
  {message&&<p role="status">{message}</p>}{error&&<p className="efops-error" role="alert">{error}</p>}
  {review&&<>
   <p><b>{review.sessionStatus.replaceAll('_',' ')}</b> · Revision {review.revision} · Last processed {stamp(review.lastProcessedAt)} · Last observation {stamp(review.lastObservationAt)}</p>
   <div className="efops-grid">{metrics.map(([name,value])=><div className="efops-stat" key={name}><span>{name}</span><strong>{money(value)}</strong></div>)}
    <div className="efops-stat"><span>Open inventory</span><strong>{review.inventory}</strong><small>Hypothetical contracts</small></div>
    <div className="efops-stat"><span>Assumed fills</span><strong>{review.fillCount}</strong><small>Orders {review.orderCount} · completed {review.completedOrders}</small></div>
   </div>
   <h3>Session limits and assumptions</h3>
   <p>Loss cap {money(review.limits.maxWorstCaseLoss)} · Buy turnover cap {money(review.limits.maxBuyTurnover)} · Buy / sell fee assumptions {money(review.feeAssumptions.buyPerContract)} / {money(review.feeAssumptions.sellPerContract)} per contract · Participation cap {review.policy.participationBps/100}%.</p>
   <h3>Resting paper orders</h3>
   <div className="efops-tablebox"><table><thead><tr><th>Side</th><th>Limit</th><th>Quantity</th><th>Filled</th><th>Status</th></tr></thead><tbody>{review.activeOrders.map(o=><tr key={o.id}><td>{o.side}</td><td>{money(o.limitPrice)}</td><td>{o.quantity}</td><td>{o.filled}</td><td>{o.status}</td></tr>)}</tbody></table>{!review.activeOrders.length&&<p>No resting orders.</p>}</div>
   <h3>Recent simulated orders (up to 20)</h3>
   <div className="efops-tablebox"><table><thead><tr><th>Side</th><th>Limit</th><th>Quantity</th><th>Filled</th><th>Status</th></tr></thead><tbody>{review.recentOrders.map(o=><tr key={o.id}><td>{o.side}</td><td>{money(o.limitPrice)}</td><td>{o.quantity}</td><td>{o.filled}</td><td>{o.status}</td></tr>)}</tbody></table>{!review.recentOrders.length&&<p>No recorded orders.</p>}</div>
   <h3>Recent assumed fills (up to 20)</h3>
   <div className="efops-tablebox"><table><thead><tr><th>Paper order ID</th><th>Quantity</th><th>Price</th></tr></thead><tbody>{review.recentFills.map(f=><tr key={f.id}><td>{f.orderId}</td><td>{f.quantity}</td><td>{money(f.price)}</td></tr>)}</tbody></table>{!review.recentFills.length&&<p>No recorded assumed fills.</p>}</div>
   {review.haltEnabled&&review.sessionStatus==='PAPER_ENABLED'?<>
    <label className="efops-check"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Confirm irreversible halt of this paper session. Cancel resting paper orders and retain inventory.</label>
    <button className="efops-action" disabled={!confirm||busy} onClick={()=>void run(true)}>Halt paper session</button>
   </>:<p>Operator halt is disabled or the session is already halted.</p>}
  </>}
  <p className="efops-disclosure">Session capital is not a certified portfolio bankroll. Returns are hypothetical, based on assumed fills and fees. Live polling, market behavior feed integration and profitability are not certified. Missing evidence is never replaced with sample data.</p>
 </section>;
}
