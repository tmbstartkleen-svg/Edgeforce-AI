/** Archived-price stake planning and manually reported placement accounting.
 * No actual bet submission, receipt verification, or certified return.
 */
const text=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=4000;
const validOdds=n=>Number.isSafeInteger(n)&&Math.abs(n)>=100&&Math.abs(n)<=1000000;
const validCents=n=>Number.isSafeInteger(n)&&n>0&&n<=10000000;
const fraction=a=>a>0?[100+a,100]:[-a+100,-a];
const payout=(cents,odds)=>{
 const [n,d]=fraction(odds);
 return Number(BigInt(cents)*BigInt(n)/BigInt(d));
};
export function parseStakeCents(input){
 if(typeof input!=='string'||!/^\d{1,6}(?:\.\d{1,2})?$/.test(input))return null;
 const [whole,decimal='']=input.split('.');
 const cents=Number(whole)*100+Number(decimal.padEnd(2,'0'));
 return validCents(cents)?cents:null;
}
export function parseAmericanOdds(input){
 if(typeof input!=='string'||!/^[-+]?\d{3,7}$/.test(input))return null;
 const n=Number(input);return validOdds(n)?n:null;
}
export function validateSlipMarket(m){
 if(!m||m.venueType!=='SPORTSBOOK'||m.currency!=='USD'||!text(m.marketIdentity)||
  !text(m.eventId)||!text(m.marketKey)||!text(m.settlementKey)||
  !Array.isArray(m.outcomes)||![2,3].includes(m.outcomes.length)||
  !m.outcomes.every(text)||new Set(m.outcomes).size!==m.outcomes.length||
  !Array.isArray(m.stakes)||m.stakes.length!==m.outcomes.length)return false;
 const selected=new Set();
 for(const leg of m.stakes){
  if(!leg||!text(leg.bookmaker)||!text(leg.selection)||!m.outcomes.includes(leg.selection)||
   selected.has(leg.selection)||!validOdds(leg.odds)||!Number.isSafeInteger(leg.observedAt)||leg.observedAt<=0)return false;
  selected.add(leg.selection);
 }
 return new Set(m.stakes.map(x=>x.bookmaker.toLowerCase())).size>=2;
}
export function slipMarketKey(m){
 if(!validateSlipMarket(m))return null;
 return JSON.stringify([m.marketIdentity,m.sport??null,m.currency,[...m.outcomes].sort()]);
}
export function slipQuoteKey(m){
 const key=slipMarketKey(m);
 return key===null?null:JSON.stringify([key,m.stakes.map(x=>[x.selection,x.bookmaker,x.odds,x.observedAt]).sort()]);
}
export function planSportsbookSlip(m,totalCents){
 if(!validateSlipMarket(m)||!validCents(totalCents)||totalCents<m.stakes.length)return null;
 const ordered=[...m.stakes].sort((a,b)=>a.selection.localeCompare(b.selection));
 const implied=ordered.map(x=>{const [n,d]=fraction(x.odds);return d/n;});
 const inverseSum=implied.reduce((s,x)=>s+x,0);
 const allocations=implied.map((x,i)=>{
  const exact=totalCents*x/inverseSum;
  return {i,cents:Math.floor(exact),remainder:exact-Math.floor(exact)};
 });
 let remaining=totalCents-allocations.reduce((s,x)=>s+x.cents,0);
 for(const a of [...allocations].sort((x,y)=>y.remainder-x.remainder||x.i-y.i)){
  if(remaining<=0)break;a.cents++;remaining--;
 }
 if(remaining!==0||allocations.some(x=>x.cents<=0))return null;
 const legs=ordered.map((leg,i)=>({...leg,stakeCents:allocations[i].cents,payoutCents:payout(allocations[i].cents,leg.odds)}));
 const minimumPayoutCents=Math.min(...legs.map(x=>x.payoutCents));
 const minimumNetCents=minimumPayoutCents-totalCents;
 return {legs,totalCents,minimumPayoutCents,minimumNetCents,minimumRoiPct:100*minimumNetCents/totalCents,
  impliedProbabilitySum:inverseSum,preCostOnly:true,executable:false,ordersPlaced:0};
}
/** Records are user assertions, not verified receipts. Never substitutes quoted odds. */
export function summarizeManualPlacements(m,records){
 if(!validateSlipMarket(m)||!Array.isArray(records)||records.length>m.outcomes.length)return null;
 const bySelection=new Map();
 for(const r of records){
  const expected=m.stakes.find(x=>x.selection===r?.selection&&x.bookmaker===r?.bookmaker);
  if(!expected||bySelection.has(r.selection)||r.confirmedByUser!==true||
   !validCents(r.stakeCents)||!validOdds(r.odds))return null;
  bySelection.set(r.selection,r);
 }
 const totalCents=records.reduce((s,x)=>s+x.stakeCents,0);
 const outcomes=m.outcomes.map(selection=>{
  const r=bySelection.get(selection),payoutCents=r?payout(r.stakeCents,r.odds):0;
  return {selection,payoutCents,netCents:payoutCents-totalCents,recorded:!!r};
 });
 return {recordedLegs:records.length,requiredLegs:m.outcomes.length,totalCents,outcomes,
  minimumNetCents:Math.min(...outcomes.map(x=>x.netCents)),
  fullyReported:records.length===m.outcomes.length,receiptVerified:false,
  settlementVerified:false,preCostOnly:true,ordersPlaced:0};
}
