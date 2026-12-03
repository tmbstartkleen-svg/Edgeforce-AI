'use client';
import {useState} from 'react';

type Offer={priceCents:number;size:number}|null;
type Review={
 ok:boolean;error?:string;asOf?:string;warnings?:string[];
 books?:{kalshi:{yesAsk:Offer;noAsk:Offer}|null;
  polymarketUS:{bestBid:Offer;bestOffer:Offer;bookTime:string|null;open:boolean}|null};
};

const printed=(value:Offer|undefined)=>value
 ?`${value.priceCents.toFixed(2)}¢ / ${value.size.toLocaleString(undefined,{maximumFractionDigits:4})} contracts`
 :'Unavailable';

export default function PredictionOrderbookReview({operatorToken}:{operatorToken:string}){
 const [ticker,setTicker]=useState(''),[slug,setSlug]=useState('');
 const [result,setResult]=useState<Review|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const load=async()=>{
  if(!operatorToken)return;
  setBusy(true);setError('');setResult(null);
  try{
   const params=new URLSearchParams({kalshi:ticker.trim(),polyUs:slug.trim()});
   const response=await fetch('/api/operations/prediction-orderbooks?'+params.toString(),
    {headers:{authorization:'Bearer '+operatorToken},cache:'no-store'});
   const data:Review=await response.json();
   if(!response.ok||!data.ok)setError(data.error||'Order-book comparison unavailable');
   else setResult(data);
  }catch{setError('Cannot reach the exchange order-book review service');}
  finally{setBusy(false);}
 };
 const kalshi=result?.books?.kalshi;
 const poly=result?.books?.polymarketUS;
 return <section className="efops-panel">
  <h2>Kalshi and Polymarket US order books</h2>
  <div className="efops-grid">
   <label className="efops-field">Kalshi market ticker<input value={ticker} onChange={e=>setTicker(e.target.value)} placeholder="KXNBAGAME-…" autoComplete="off"/></label>
   <label className="efops-field">Polymarket US market slug<input value={slug} onChange={e=>setSlug(e.target.value)} placeholder="aec-nba-…" autoComplete="off"/></label>
  </div>
  <button className="efops-action" onClick={()=>void load()} disabled={busy||!ticker.trim()||!slug.trim()||!operatorToken}>{busy?'Loading order books…':'Compare order books'}</button>
  {error&&<p className="efops-error" role="alert">{error}</p>}
  {result&&<>
   <p>Received {result.asOf?new Date(result.asOf).toLocaleString():'unknown'}. {poly?.bookTime&&<>Polymarket US book time {new Date(poly.bookTime).toLocaleString()}.</>}</p>
   {result.warnings?.length ? <p className="efops-error">{result.warnings.join('. ')}</p> : null}
   <div className="efops-tablebox"><table><thead><tr><th>Venue</th><th>Book level</th><th>Price and available size</th></tr></thead><tbody>
    <tr><td>Kalshi</td><td>YES ask</td><td>{printed(kalshi?.yesAsk)}</td></tr>
    <tr><td>Kalshi</td><td>NO ask</td><td>{printed(kalshi?.noAsk)}</td></tr>
    <tr><td>Polymarket US</td><td>Best bid</td><td>{printed(poly?.bestBid)}</td></tr>
    <tr><td>Polymarket US</td><td>Best offer</td><td>{printed(poly?.bestOffer)}</td></tr>
   </tbody></table></div>
   <p>Quoted levels exclude fees. Verify that both contracts cover the same outcome and settlement rules before comparing costs.</p>
  </>}
 </section>
}
