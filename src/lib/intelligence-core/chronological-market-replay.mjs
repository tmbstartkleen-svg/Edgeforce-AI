/** Sampled price paths only. No continuous coverage, fills, or trading signals inferred. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const identity=c=>c&&[c.venue,c.sourceId,c.eventId,c.marketId,c.outcomeId,c.rulesFingerprint,c.priceKind].every(id)&&hash(c.rulesFingerprint)&&['BEST_BID','BEST_ASK','TRADE_PRINT','REFERENCE_PRICE'].includes(c.priceKind)?JSON.stringify([c.venue,c.sourceId,c.eventId,c.marketId,c.outcomeId,c.rulesFingerprint,c.priceKind]):null;
const fail=reason=>({status:'BLOCKED',reason,continuousCoverageVerified:false,actualFillsVerified:false,executionEligible:false});
export function replaySampledMarketPath({contract,observations,windowStart,windowEnd,gameStart,gameEnd,now=Date.now(),maxGapMs=60000,maxReceiptLagMs=30000,dipThreshold=.1,recoveryThreshold=.05}={}){
 const key=identity(contract),start=time(windowStart),end=time(windowEnd),gs=time(gameStart),ge=time(gameEnd);
 if(!key||![start,end,gs,ge,now].every(Number.isFinite)||!(start<end&&gs<ge&&end<=now&&end<=ge)||!Array.isArray(observations)||observations.length>50000||![maxGapMs,maxReceiptLagMs].every(x=>Number.isFinite(x)&&x>0)||![dipThreshold,recoveryThreshold].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<=1))return fail('INVALID_REPLAY_CONFIGURATION');
 const byTime=new Map(),conflicts=new Set(),barriers=new Set();let rejected=0,duplicates=0;
 for(const r of observations){
  const source=time(r?.sourceAt),receipt=time(r?.receivedAt);
  if(identity(r?.contract)!==key||![source,receipt].every(Number.isFinite)||source<start||source>end||receipt<source||receipt>now||receipt-source>maxReceiptLagMs||!hash(r.evidenceSha256)||typeof r.price!=='number'||!Number.isFinite(r.price)||r.price<0||r.price>1){
   rejected++;
   // A malformed observation of this exact contract at a known in-window time is a discontinuity.
   if(identity(r?.contract)===key&&Number.isFinite(source)&&source>=start&&source<=end)barriers.add(source);
   continue;
  }
  const value={sourceAt:new Date(source).toISOString(),receivedAt:new Date(receipt).toISOString(),source,receipt,price:r.price,evidenceSha256:r.evidenceSha256};
  if(byTime.has(source)){
   const old=byTime.get(source);
   if(old.price!==value.price){conflicts.add(source);barriers.add(source);}
   else {duplicates++;if(receipt<old.receipt)byTime.set(source,value);}
  }else byTime.set(source,value);
 }
 const points=[...byTime.values()].filter(p=>!conflicts.has(p.source)&&!barriers.has(p.source)).sort((a,b)=>a.source-b.source);
 const stops=[...barriers].sort((a,b)=>a-b),segments=[];let current=[],cursor=0,breaks=0;
 const phase=t=>t<gs?'PREGAME':t<ge?'IN_GAME':'END_BOUNDARY';
 for(const p of points){
  const prev=current.at(-1);
  while(cursor<stops.length&&prev&&stops[cursor]<=prev.source)cursor++;
  const barrier=prev&&cursor<stops.length&&stops[cursor]<p.source;
  if(prev&&(barrier||p.source-prev.source>maxGapMs||p.receipt<prev.receipt||phase(p.source)!==phase(prev.source))){segments.push(current);current=[];breaks++;}
  current.push(p);
 }
 if(current.length)segments.push(current);
 const episodes=[];
 for(const s of segments){
  let peak=s[0],active=null;
  for(const p of s.slice(1)){
   if(!active){
    if(p.price>=peak.price){peak=p;continue;}
    if(peak.price-p.price+1e-12>=dipThreshold)active={phase:phase(p.source),peak,detected:p,trough:p};
   }else{
    if(p.price<active.trough.price)active.trough=p;
    if(p.price-active.trough.price+1e-12>=recoveryThreshold){
     episodes.push({phase:active.phase,peakAt:active.peak.sourceAt,detectedAt:active.detected.sourceAt,troughAt:active.trough.sourceAt,recoveredAt:p.sourceAt,peakPrice:active.peak.price,troughPrice:active.trough.price,recoveredPrice:p.price,drop:active.peak.price-active.trough.price,recovery:p.price-active.trough.price,observedRecoveryMs:p.source-active.trough.source,observedReceiptRecoveryMs:p.receipt-active.trough.receipt,status:'SAMPLED_RECOVERY_OBSERVED'});
     active=null;peak=p;
    }
   }
  }
  if(active)episodes.push({phase:active.phase,peakAt:active.peak.sourceAt,detectedAt:active.detected.sourceAt,troughAt:active.trough.sourceAt,recoveredAt:null,peakPrice:active.peak.price,troughPrice:active.trough.price,recoveredPrice:null,drop:active.peak.price-active.trough.price,recovery:null,observedRecoveryMs:null,observedReceiptRecoveryMs:null,status:'RIGHT_CENSORED_SEGMENT_END'});
 }
 const recovered=episodes.filter(e=>e.status==='SAMPLED_RECOVERY_OBSERVED');
 return {status:'SAMPLED_PRICE_RESEARCH_ONLY',contract,coverage:{inputRows:observations.length,acceptedPoints:points.length,rejectedRows:rejected,duplicateRows:duplicates,conflictingTimes:conflicts.size,barrierTimes:barriers.size,segments:segments.length,segmentBreaks:breaks,firstSampleAt:points[0]?.sourceAt??null,lastSampleAt:points.at(-1)?.sourceAt??null},settings:{maxGapMs,maxReceiptLagMs,dipThreshold,recoveryThreshold},episodes,observedDips:episodes.length,observedRecoveries:recovered.length,censoredEpisodes:episodes.length-recovered.length,meanObservedRecoveryMs:recovered.length?recovered.reduce((s,e)=>s+e.observedRecoveryMs,0)/recovered.length:null,continuousCoverageVerified:false,sourceAuthenticityCertified:false,settlementEquivalenceVerified:false,fillProbability:null,actualFillsVerified:false,executionEligible:false};
}
