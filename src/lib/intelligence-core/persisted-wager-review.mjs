import {observedTimestamp} from './prediction-observation-evidence.mjs';
/** Read-only accounting of persisted straight-wager records.
 * Stored returns and probability assertions are not receipts, independently
 * calibrated probabilities, or proof that an actual wager was accepted.
 */
const nonempty=x=>typeof x==='string'&&x.trim().length>0&&x.length<=500;
const cents=x=>{
 if(typeof x!=='string'||!/^\d{1,8}(?:\.\d{1,2}0*)?$/.test(x))return null;
 const [whole,decimal='']=x.split('.');
 const n=Number(whole)*100+Number(decimal.slice(0,2).padEnd(2,'0'));
 return Number.isSafeInteger(n)&&n<=1000000000?n:null;
};
const prob=x=>{
 if(typeof x!=='string'||!/^\d+(?:\.\d+)?$/.test(x))return null;
 const n=Number(x);return Number.isFinite(n)&&n>=0&&n<=1?n:null;
};
const time=x=>observedTimestamp(x)?Date.parse(x):null;
const odds=x=>Number.isSafeInteger(x)&&Math.abs(x)>=100&&Math.abs(x)<=1000000?x:null;
const decimal=a=>a>0?1+a/100:1+100/-a;
const outcomes=['win','loss','push','open'];
function summarize(rows){
 const settled=rows.filter(r=>r.result!=='open'),open=rows.filter(r=>r.result==='open');
 const sum=(rs,f)=>rs.reduce((s,r)=>s+f(r),0);
 const stake=sum(settled,r=>r.stakeCents),returned=sum(settled,r=>r.returnedCents);
 const models=rows.filter(r=>r.binaryScenarioEvCents!==null);
 const modeledStake=sum(models,r=>r.stakeCents),modeledEv=sum(models,r=>r.binaryScenarioEvCents);
 return {records:rows.length,settled:settled.length,open:open.length,
  wins:settled.filter(r=>r.result==='win').length,losses:settled.filter(r=>r.result==='loss').length,
  pushes:settled.filter(r=>r.result==='push').length,settledStakeCents:stake,storedReturnedCents:returned,
  storedNetCents:settled.length?returned-stake:null,storedRoiPct:stake>0?100*(returned-stake)/stake:null,
  openStakeCents:sum(open,r=>r.stakeCents),modeledRecords:models.length,
  modeledStakeCents:modeledStake,binaryScenarioEvCents:models.length?modeledEv:null,
  binaryScenarioEvPct:modeledStake>0?100*modeledEv/modeledStake:null};
}
export function reviewPersistedStraightWagers(input,{now=Date.now(),startMs,maxRows=500}={}){
 if(!Array.isArray(input)||!Number.isSafeInteger(now)||!Number.isSafeInteger(startMs)||startMs<=0||startMs>=now||
  now-startMs>90*86400000||!Number.isInteger(maxRows)||maxRows<1||maxRows>500)
  throw new TypeError('INVALID_PORTFOLIO_REVIEW');
 const base={mode:'PERSISTED_STRAIGHT_WAGER_REVIEW',asOf:new Date(now).toISOString(),
  startAt:new Date(startMs).toISOString(),rowsRead:input.length,receiptVerified:false,
  settlementVerified:false,modelCalibrationCertified:false,bankrollCertified:false,
  exhaustiveCoverage:false,ordersPlaced:0,externalRequests:0};
 // Never present aggregate totals from a silently truncated read.
 if(input.length>maxRows)return {...base,status:'TRUNCATED_WINDOW',accepted:0,excluded:0,
  rejectionReasons:{},totals:null,bySport:[],byBook:[],curve:[],rows:[]};
 const counts=new Map();
 for(const r of input)if(nonempty(r?.id))counts.set(r.id,(counts.get(r.id)||0)+1);
 const rows=[],rejectionReasons={};
 const reject=reason=>{rejectionReasons[reason]=(rejectionReasons[reason]||0)+1};
 for(const r of input){
  if(!r||!nonempty(r.id)||counts.get(r.id)!==1){reject('INVALID_OR_DUPLICATE_ID');continue;}
  if(r.legCount!==1||r.actualLegCount!==1||!nonempty(r.selection)||!nonempty(r.marketType)){
   reject('NOT_EXACTLY_ONE_RECORDED_LEG');continue;
  }
  if(!['manual','api','uploaded-screenshot'].includes(r.source)||!['confirmed','partial'].includes(r.confidence)){
   reject('UNSUPPORTED_RECORD_PROVENANCE');continue;
  }
  const placed=time(r.placedAt),settled=time(r.settledAt),stake=cents(r.stake),returned=cents(r.returned);
  if(placed===null||placed<startMs||placed>now||stake===null||stake<=0||returned===null||!outcomes.includes(r.result)){
   reject('INVALID_TIME_AMOUNT_OR_RESULT');continue;
  }
  if(r.result==='open'?(r.settledAt!==null||returned!==0):
   (settled===null||settled<placed||settled>now||!nonempty(r.settlementSource)||
    (r.result==='loss'&&returned!==0)||(r.result==='push'&&returned!==stake)||(r.result==='win'&&returned<=stake))){
   reject('INCONSISTENT_STORED_SETTLEMENT');continue;
  }
  const offered=odds(r.offeredOdds),combined=odds(r.combinedOdds);
  const p=prob(r.modelProbability),legP=prob(r.legModelProbability);
  // Only matching explicit odds and probabilities; do not infer either from prices.
  // Model timestamp/validation are unknown, so this is descriptive binary arithmetic.
  const binaryScenarioEvCents=offered!==null&&combined===offered&&p!==null&&legP===p?
   Math.round(stake*(p*decimal(offered)-1)):null;
  rows.push({id:r.id,source:r.source,confidence:r.confidence,placedAt:r.placedAt,settledAt:r.settledAt,
   sport:nonempty(r.sport)?r.sport:'Unclassified',book:nonempty(r.sportsbook)?r.sportsbook:'Unspecified',
   selection:r.selection,marketType:r.marketType,eventId:nonempty(r.eventId)?r.eventId:null,
   result:r.result,settlementSource:r.settlementSource??null,stakeCents:stake,returnedCents:returned,
   storedNetCents:r.result==='open'?null:returned-stake,offeredOdds:offered,
   binaryScenarioEvCents});
 }
 const group=field=>{
  const map=new Map();
  for(const r of rows){const list=map.get(r[field])||[];list.push(r);map.set(r[field],list);}
  return [...map].map(([label,items])=>({label,...summarize(items)})).sort((a,b)=>b.records-a.records||a.label.localeCompare(b.label));
 };
 // Same settlement time is aggregated, not arbitrarily ordered within a timestamp.
 const byTime=new Map();
 for(const r of rows)if(r.result!=='open'){
  const ms=Date.parse(r.settledAt);byTime.set(ms,(byTime.get(ms)||0)+r.storedNetCents);
 }
 let cumulative=0;
 const curve=[...byTime].sort((a,b)=>a[0]-b[0]).map(([ms,net])=>({settledAt:new Date(ms).toISOString(),storedCumulativeNetCents:cumulative+=net}));
 return {...base,status:rows.length?'STORED_RECORDS_ONLY':'NO_ACCEPTED_RECORDS',accepted:rows.length,excluded:input.length-rows.length,
  rejectionReasons,totals:rows.length?summarize(rows):null,bySport:group('sport'),byBook:group('book'),curve,
  rows:rows.sort((a,b)=>Date.parse(b.placedAt)-Date.parse(a.placedAt)||a.id.localeCompare(b.id))};
}
