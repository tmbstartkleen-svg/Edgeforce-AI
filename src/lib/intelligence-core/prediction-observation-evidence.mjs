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
 return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value))?value:undefined;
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
