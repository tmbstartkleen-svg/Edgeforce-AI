/** Same-venue sampled three-outcome rotation; descriptive, not a fill or settlement model. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sides=['HOME','DRAW','AWAY'];
const fail=reason=>({status:'BLOCKED',reason,sourceAuthenticityCertified:false,settlementEquivalenceVerified:false,executionEligible:false});
const axis=c=>[c?.venue,c?.sourceId,c?.leagueId,c?.eventId,c?.rulesFingerprint,c?.scope,c?.priceKind];
const phase=(t,gs)=>t<gs?'PREGAME':'IN_GAME';
export function replaySoccerThreeWay({fixture,frames,windowStart,windowEnd,now=Date.now(),maxSkewMs=2000,maxReceiptLagMs=30000,maxGapMs=60000}={}){
 const start=time(windowStart),end=time(windowEnd),gs=time(fixture?.startAt),ge=time(fixture?.endAt);
 if(!fixture||!axis(fixture).every(id)||!hash(fixture.rulesFingerprint)||fixture.scope!=='REGULATION_INCLUDING_STOPPAGE'||!['REFERENCE_PRICE','BEST_BID','BEST_ASK'].includes(fixture.priceKind)||!id(fixture.homeId)||!id(fixture.awayId)||fixture.homeId===fixture.awayId||!fixture.contracts||!sides.every(s=>id(fixture.contracts[s]?.marketId)&&id(fixture.contracts[s]?.outcomeId))||new Set(sides.map(s=>JSON.stringify([fixture.contracts[s].marketId,fixture.contracts[s].outcomeId]))).size!==3||![start,end,gs,ge,now].every(Number.isFinite)||!(start<end&&gs<ge&&end<=ge&&end<=now)||!Array.isArray(frames)||frames.length>50000||!Number.isFinite(maxSkewMs)||maxSkewMs<0||maxSkewMs>10000||!Number.isFinite(maxReceiptLagMs)||maxReceiptLagMs<=0||!Number.isFinite(maxGapMs)||maxGapMs<=0)return fail('INVALID_THREE_WAY_CONFIGURATION');
 const key=JSON.stringify(axis(fixture)),byTime=new Map(),barriers=new Set(),seenFrameIds=new Map(),ambiguousFrames=new Set();let rejected=0,duplicates=0,unlocated=0;
 for(const frame of frames){
  const at=time(frame?.capturedAt),frameId=frame?.frameId;
  const bad=()=>{rejected++;if(Number.isFinite(at)&&at>=start&&at<end)barriers.add(at);else unlocated++;};
  if(!id(frameId)||!Number.isFinite(at)||at<start||at>=end||!Array.isArray(frame.quotes)||frame.quotes.length!==3){bad();continue;}
  const q=new Map();let invalid=false;
  for(const r of frame.quotes){
   const s=r?.side,c=fixture.contracts[s],source=time(r?.sourceAt),receipt=time(r?.receivedAt);
   if(!sides.includes(s)||q.has(s)||JSON.stringify(axis(r))!==key||r.marketId!==c?.marketId||r.outcomeId!==c?.outcomeId||r.homeId!==fixture.homeId||r.awayId!==fixture.awayId||!hash(r.evidenceSha256)||typeof r.price!=='number'||!Number.isFinite(r.price)||r.price<0||r.price>1||![source,receipt].every(Number.isFinite)||source<start||source>receipt||receipt>at||at-source>maxReceiptLagMs||phase(source,gs)!==phase(at,gs)){invalid=true;break;}
   q.set(s,{price:r.price,source,receipt,evidenceSha256:r.evidenceSha256});
  }
  if(invalid||q.size!==3){bad();continue;}
  const sources=[...q.values()].map(r=>r.source),receipts=[...q.values()].map(r=>r.receipt);
  if(Math.max(...sources)-Math.min(...sources)>maxSkewMs||Math.max(...receipts)-Math.min(...receipts)>maxSkewMs){bad();continue;}
  const prices=Object.fromEntries(sides.map(s=>[s,q.get(s).price]));
  const signature=JSON.stringify([at,prices,sides.map(s=>q.get(s))]);
  if(seenFrameIds.has(frameId)&&seenFrameIds.get(frameId)!==signature){ambiguousFrames.add(frameId);bad();continue;}
  seenFrameIds.set(frameId,signature);
  if(byTime.has(at)){
   if(byTime.get(at).signature!==signature){barriers.add(at);rejected++;}else duplicates++;
   continue;
  }
  byTime.set(at,{at,frameId,signature,prices,phase:phase(at,gs),sourceMin:Math.min(...sources),sourceMax:Math.max(...sources)});
 }
 const points=[...byTime.values()].filter(p=>!barriers.has(p.at)&&!ambiguousFrames.has(p.frameId)).sort((a,b)=>a.at-b.at);
 const breaks=[...new Set([...barriers,...[...byTime.values()].filter(p=>ambiguousFrames.has(p.frameId)).map(p=>p.at)])].sort((a,b)=>a-b);
 const transitions=[];let segments=points.length?1:0,skipped=0,bi=0;
 for(let i=1;i<points.length;i++){
  const a=points[i-1],b=points[i];
  while(bi<breaks.length&&breaks[bi]<=a.at)bi++;
  if(unlocated||b.at-a.at>maxGapMs||a.phase!==b.phase||b.sourceMin<=a.sourceMax||(bi<breaks.length&&breaks[bi]<b.at)){segments++;skipped++;continue;}
  const delta=Object.fromEntries(sides.map(s=>[s,b.prices[s]-a.prices[s]]));
  const positive=sides.filter(s=>delta[s]>1e-12),negative=sides.filter(s=>delta[s]<-1e-12);
  transitions.push({from:new Date(a.at).toISOString(),to:new Date(b.at).toISOString(),phase:b.phase,elapsedMs:b.at-a.at,delta,positive,negative,oppositeDirectionObserved:positive.length>0&&negative.length>0,rawSumChange:sides.reduce((n,s)=>n+delta[s],0)});
 }
 return {status:'SYNCHRONIZED_SOCCER_SAMPLES_ONLY',fixture,settings:{maxSkewMs,maxReceiptLagMs,maxGapMs},coverage:{inputFrames:frames.length,acceptedFrames:points.length,rejectedFrames:rejected,duplicateFrames:duplicates,unlocatedRejectedFrames:unlocated,barrierTimes:breaks.length,segments,skippedTransitions:skipped},samples:points.map(p=>({capturedAt:new Date(p.at).toISOString(),phase:p.phase,prices:p.prices,rawPriceSum:sides.reduce((n,s)=>n+p.prices[s],0)})),transitions,observedOppositeDirectionCount:transitions.filter(t=>t.oppositeDirectionObserved).length,continuousCoverageVerified:false,sourceAuthenticityCertified:false,settlementEquivalenceVerified:false,probabilityNormalizationApplied:false,fillProbability:null,actualFillsVerified:false,executionEligible:false};
}
