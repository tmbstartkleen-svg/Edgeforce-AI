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
