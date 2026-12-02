/** Strict reference observations. No inferred identities or executable prices. */
export function observedProbability(value){
 if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+(?:\.\d+)?$/.test(value.trim())))return undefined;
 const n=Number(value);
 return Number.isFinite(n)&&n>=0&&n<=1?n:undefined;
}
export function observedIdentity(value){
 return typeof value==='string'&&value.trim()?value.trim():undefined;
}
export function observedTimestamp(value){
 if(typeof value!=='string')return undefined;
 const parts=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
 if(!parts||!Number.isFinite(Date.parse(value)))return undefined;
 // Date.parse can silently normalize impossible dates (e.g. February 30).
 const [year,month,day,hour,minute,second]=parts.slice(1).map(v=>Number(v??0));
 const leap=year%4===0&&(year%100!==0||year%400===0);
 const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
 if(month<1||month>12||day<1||day>days[month-1]||hour>23||minute>59||second>59)return undefined;
 return value;
}
export function referenceBook(bidValue,askValue){
 const bid=observedProbability(bidValue),ask=observedProbability(askValue);
 return bid!==undefined&&ask!==undefined&&bid>ask?{bid:undefined,ask:undefined}:{bid,ask};
}
function array(value){
 if(Array.isArray(value))return value;
 if(typeof value==='string'){try{const x=JSON.parse(value);return Array.isArray(x)?x:[]}catch{return []}}
 return [];
}
export function explicitBinaryPrices(outcomesValue,pricesValue){
 const outcomes=array(outcomesValue).map(x=>typeof x==='string'?x.trim().toLowerCase():'');
 const prices=array(pricesValue);
 if(outcomes.length!==2||prices.length!==2||new Set(outcomes).size!==2||!outcomes.includes('yes')||!outcomes.includes('no'))return null;
 const yes=observedProbability(prices[outcomes.indexOf('yes')]),no=observedProbability(prices[outcomes.indexOf('no')]);
 return yes!==undefined&&no!==undefined?{yes,no}:null;
}

/** Keep source classes separate and withhold ambiguous duplicate observations.
 * Volume/open interest must never decide between contradictory prices.
 */
export function dedupeReferenceContracts(rows,now=Date.now()){
 if(!Array.isArray(rows)||!Number.isFinite(now))throw new TypeError('INVALID_REFERENCE_DEDUPE_INPUT');
 const groups=new Map();
 for(const row of rows){
  const key=JSON.stringify([row.venueType??'UNSPECIFIED',row.source.trim().toLowerCase(),row.id]);
  const group=groups.get(key)??[];
  group.push(row);groups.set(key,group);
 }
 const contracts=[];
 let withheldGroups=0;
 const signature=row=>JSON.stringify([row.yesProbability,row.noProbability,row.noProbabilityKind,row.bidProbability,row.askProbability,row.modelProbability]);
 const identity=row=>JSON.stringify([row.title.trim().toLowerCase(),row.sourceEventId??null]);
 const depth=row=>(row.volume??0)+(row.liquidity??0);
 for(const group of groups.values()){
  if(new Set(group.map(identity)).size>1){withheldGroups++;continue;}
  const times=group.map(row=>observedTimestamp(row.sourceObservedAt)?Date.parse(row.sourceObservedAt):null);
  if(times.some(t=>t!==null&&t>now)){withheldGroups++;continue;}
  const latest=times.every(t=>t!==null)?Math.max(...times):null;
  const candidates=latest===null?group:group.filter((_,i)=>times[i]===latest);
  if(new Set(candidates.map(signature)).size>1){withheldGroups++;continue;}
  // Depth is only a tie-break between equivalent reference prices.
  contracts.push(candidates.reduce((best,row)=>depth(row)>depth(best)?row:best));
 }
 return {contracts,withheldGroups};
}

/** A trade's observation time must originate upstream, never from collection time. */
export function observedTradeTimestamp(value,now=Date.now()){
 if(!Number.isFinite(now))return undefined;
 let ms;
 if(typeof value==='number'||(typeof value==='string'&&/^\d+(?:\.\d+)?$/.test(value.trim()))){
  const n=Number(value);
  if(!Number.isFinite(n)||n<=0)return undefined;
  ms=n>=1e12?n:n*1000;
 }else{
  const iso=observedTimestamp(value);
  if(!iso)return undefined;
  ms=Date.parse(iso);
 }
 if(!Number.isFinite(ms)||ms<=0||ms>now)return undefined;
 return new Date(ms).toISOString();
}
/** Numeric quantities are explicit, positive and finite; coercion is not evidence. */
export function observedTradeSize(value){
 if(typeof value!=='number'&&(typeof value!=='string'||!/^\d+(?:\.\d+)?$/.test(value.trim())))return undefined;
 const n=Number(value);
 return Number.isFinite(n)&&n>0?n:undefined;
}
/** Prefer dollar-denominated fields. Only explicitly legacy cent fields use cents. */
export function observedKalshiPrice(dollars,cents){
 if(dollars!==undefined&&dollars!==null)return observedProbability(dollars);
 if(typeof cents!=='number'&&(typeof cents!=='string'||!/^\d+$/.test(cents.trim())))return undefined;
 const n=Number(cents);
 return Number.isInteger(n)&&n>=0&&n<=100?n/100:undefined;
}

/** Contract outcome and transaction side are independent.
 * A SELL of YES has negative flow but still observes a YES contract price.
 * Team names and other unmapped labels must not become binary price evidence.
 */
export function binaryTradeEvidence(outcome,side,price,size){
 const normalized=typeof outcome==='string'?outcome.trim().toUpperCase():'';
 const action=typeof side==='string'?side.trim().toUpperCase():'';
 const p=observedProbability(price),q=observedTradeSize(size);
 if((normalized!=='YES'&&normalized!=='NO')||(action!=='BUY'&&action!=='SELL')||p===undefined||q===undefined)return undefined;
 const notional=p*q;
 if(!Number.isFinite(notional))return undefined;
 const aligned=(normalized==='YES')===(action==='BUY');
 return {outcome:normalized,side:action,direction:aligned?'YES':'NO',yesPrice:normalized==='YES'?p:1-p,signedYesFlow:aligned?notional:-notional};
}
export function observedYesTradePrice(outcome,price){
 const normalized=typeof outcome==='string'?outcome.trim().toUpperCase():'';
 const p=observedProbability(price);
 return p===undefined?undefined:normalized==='YES'?p:normalized==='NO'?1-p:undefined;
}

/** Descriptive historical price path, never a fill or profitability forecast.
 * Same-time price conflicts are unordered; long gaps break continuity.
 */
export function summarizeObservedDipPath(trades,now=Date.now(),maxGapMs=30*60*1000){
 if(!Array.isArray(trades)||!Number.isFinite(now)||!Number.isFinite(maxGapMs)||maxGapMs<=0)
  throw new TypeError('INVALID_DIP_PATH_INPUT');
 const byTime=new Map();
 let excluded=0;
 for(const trade of trades){
  const price=observedYesTradePrice(trade?.outcome,trade?.price);
  const timestamp=observedTradeTimestamp(trade?.timestamp,now);
  if(price===undefined||!timestamp){excluded++;continue;}
  const ms=Date.parse(timestamp);
  const prices=byTime.get(ms)??new Set();
  prices.add(price);byTime.set(ms,prices);
 }
 const segments=[];
 let segment=[],ambiguousTimes=0,gapBreaks=0;
 const finish=()=>{if(segment.length)segments.push(segment);segment=[];};
 for(const [ms,prices] of [...byTime.entries()].sort((a,b)=>a[0]-b[0])){
  // Do not fabricate within-timestamp ordering or choose an arbitrary print.
  if(prices.size!==1){ambiguousTimes++;finish();continue;}
  if(segment.length&&ms-segment[segment.length-1].ms>maxGapMs){gapBreaks++;finish();}
  segment.push({ms,price:[...prices][0]});
 }
 finish();
 const samples=segments.reduce((sum,rows)=>sum+rows.length,0);
 function largestDip(complement){
  let best=null;
  for(const rows of segments){
   let peak=null,current=null;
   for(const row of rows){
    const point={ms:row.ms,price:complement?1-row.price:row.price};
    if(!peak||point.price>peak.price)peak=point;
    const drop=peak.price-point.price;
    if(drop>0&&(!best||drop>best.drawdown)){
     current={peakAt:new Date(peak.ms).toISOString(),peakPrice:peak.price,
      troughAt:new Date(point.ms).toISOString(),troughPrice:point.price,
      drawdown:drop,postTroughHigh:point.price,recoveredFraction:0};
     best=current;
    }else if(current&&current===best){
     current.postTroughHigh=Math.max(current.postTroughHigh,point.price);
     current.recoveredFraction=Math.min(1,(current.postTroughHigh-current.troughPrice)/current.drawdown);
    }
   }
  }
  return best;
 }
 return {status:segments.some(rows=>rows.length>=2)?'OBSERVED_REFERENCE_PATH':'INSUFFICIENT_CONTIGUOUS_OBSERVATIONS',
  samples,segments:segments.length,excluded,ambiguousTimes,gapBreaks,maxGapMs,
  yesDip:largestDip(false),impliedNoDip:largestDip(true),executable:false};
}
