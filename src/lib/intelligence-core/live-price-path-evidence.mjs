/**
 * Retrospective, descriptive quote-path audit. A historical price observation
 * does not establish liquidity, an order fill, future probability or profit.
 */
export function auditLivePricePath({gameId,marketId,outcomeId,sourceId,periods,observations,asOf,maximumGapMs=30000}={}){
 const text=x=>typeof x==='string'&&x.trim().length>0;
 const time=x=>typeof x==='string'?Date.parse(x):NaN;
 const cutoff=time(asOf);
 if(![gameId,marketId,outcomeId,sourceId].every(text)||!Number.isFinite(cutoff)||
    !Number.isInteger(maximumGapMs)||maximumGapMs<1000||maximumGapMs>300000||
    !Array.isArray(periods)||!periods.length||periods.length>50||
    !Array.isArray(observations)||observations.length>20000)throw Error('INVALID_PRICE_PATH_INPUT');
 const windows=periods.map(p=>({id:p.id,start:time(p.start),end:time(p.end)})).sort((a,b)=>a.start-b.start);
 if(windows.some((p,i)=>!text(p.id)||!Number.isFinite(p.start)||!Number.isFinite(p.end)||p.start>=p.end||
    p.end>cutoff||(i>0&&windows[i-1].end>p.start))||
    new Set(windows.map(p=>p.id)).size!==windows.length)throw Error('INVALID_PERIOD_WINDOWS');
 const byTime=new Map(),conflicts=new Set();let rejected=0,duplicate=0;
 for(const r of observations){
  const t=time(r?.observedAt),receipt=time(r?.receivedAt);
  if(r?.gameId!==gameId||r?.marketId!==marketId||r?.outcomeId!==outcomeId||r?.sourceId!==sourceId||
     !Number.isFinite(t)||!Number.isFinite(receipt)||t>receipt||receipt>cutoff||
     !['OPEN','SUSPENDED','CLOSED'].includes(r.status)||
     (r.status==='OPEN'&&(typeof r.price!=='number'||!Number.isFinite(r.price)||r.price<0||r.price>1))){
    rejected++;continue;
  }
  const item={t,status:r.status,price:r.status==='OPEN'?r.price:null};
  const previous=byTime.get(t);
  if(previous){
   if(previous.status!==item.status||previous.price!==item.price)conflicts.add(t);
   else duplicate++;
  }else byTime.set(t,item);
 }
 const sorted=[...byTime.values()].sort((a,b)=>a.t-b.t);
 const reports=windows.map((w,i)=>{
  const rows=sorted.filter(r=>r.t>=w.start&&(r.t<w.end||(i===windows.length-1&&r.t===w.end)));
  const conflict=rows.some(r=>conflicts.has(r.t));
  const open=rows.filter(r=>r.status==='OPEN'&&!conflicts.has(r.t));
  let largestGapMs=w.end-w.start;
  if(rows.length){
   largestGapMs=Math.max(rows[0].t-w.start,w.end-rows[rows.length-1].t);
   for(let j=1;j<rows.length;j++)largestGapMs=Math.max(largestGapMs,rows[j].t-rows[j-1].t);
  }
  const complete=rows.length>=2&&!conflict&&rejected===0&&largestGapMs<=maximumGapMs&&rows.every(r=>r.status==='OPEN');
  let first=null,last=null,minimum=null,maximum=null,recoveredToOpening=null;
  if(complete){
   first=open[0].price;last=open[open.length-1].price;
   minimum=Math.min(...open.map(r=>r.price));maximum=Math.max(...open.map(r=>r.price));
   const trough=open.findIndex(r=>r.price===minimum);
   recoveredToOpening=minimum<first?open.slice(trough+1).some(r=>r.price>=first):null;
  }
  return {periodId:w.id,observations:rows.length,openObservations:open.length,largestGapMs,
   status:complete?'OBSERVED_PATH_RESEARCH_ONLY':'INCOMPLETE_PATH',
   first, last, minimum, maximum, recoveredToOpening, fillProbability:null};
 });
 return {gameId,marketId,outcomeId,sourceId,asOf,maximumGapMs,periods:reports,
  rejected,duplicate,conflictingTimestamps:conflicts.size,
  sourceAuthenticated:false,continuousCoverageCertified:false,executionCertified:false,profitabilityEstablished:false};
}
