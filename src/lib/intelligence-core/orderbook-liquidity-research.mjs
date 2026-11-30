/** Offline displayed-depth diagnostics. Never treats an observation as an executable quote. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const SCALE=1000000;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=256;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const fail=reason=>({status:'BLOCKED',reason,sourceAuthenticityCertified:false,actualFillsVerified:false,executionEligible:false});
function key(c){
 if(!c||!['kalshi','polymarket_us','polymarket_global'].includes(c.venue)||![c.sourceId,c.eventId,c.marketId,c.outcomeId].every(id)||!hash(c.rulesFingerprint)||c.currency!=='USD'||c.quantityUnit!=='WHOLE_CONTRACTS'||!['DIRECT_BID_ASK','BINARY_COMPLEMENT_ASK'].includes(c.bookBasis)||!Number.isSafeInteger(c.tickMicros)||c.tickMicros<=0||SCALE%c.tickMicros!==0)return null;
 if(c.bookBasis==='BINARY_COMPLEMENT_ASK'&&c.venue!=='kalshi')return null;
 return JSON.stringify([c.venue,c.sourceId,c.eventId,c.marketId,c.outcomeId,c.rulesFingerprint,c.currency,c.quantityUnit,c.bookBasis,c.tickMicros]);
}
function levels(raw,tick,descending){
 if(!Array.isArray(raw)||!raw.length||raw.length>1000)return null;
 const seen=new Set(),out=[];
 for(const l of raw){
  if(!l||!Number.isSafeInteger(l.priceMicros)||l.priceMicros<=0||l.priceMicros>=SCALE||l.priceMicros%tick!==0||!Number.isSafeInteger(l.quantity)||l.quantity<=0||l.quantity>100000000||seen.has(l.priceMicros))return null;
  seen.add(l.priceMicros);out.push({priceMicros:l.priceMicros,quantity:l.quantity});
 }
 return out.sort((a,b)=>descending?b.priceMicros-a.priceMicros:a.priceMicros-b.priceMicros);
}
function depth(ls,best,band){return ls.filter(l=>Math.abs(l.priceMicros-best)<=band).reduce((s,l)=>s+l.quantity,0);}
export function inspectDisplayedLiquidity({contract,snapshot,asOf,maxAgeMs=30000,maxReceiptLagMs=30000,bandMicros=50000}={}){
 const identity=key(contract),at=time(asOf),source=time(snapshot?.sourceAt),receipt=time(snapshot?.receivedAt);
 if(!identity||!Number.isFinite(at)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||!Number.isFinite(maxReceiptLagMs)||maxReceiptLagMs<=0||!Number.isSafeInteger(bandMicros)||bandMicros<0||bandMicros>SCALE)return fail('INVALID_LIQUIDITY_CONFIGURATION');
 if(key(snapshot?.contract)!==identity||!id(snapshot?.snapshotId)||!hash(snapshot?.evidenceSha256)||snapshot?.marketOpen!==true||snapshot?.depthKind!=='AGGREGATED_DISPLAYED_LEVELS')return fail('BOOK_IDENTITY_OR_STATUS_MISMATCH');
 if(![source,receipt].every(Number.isFinite)||source>receipt||receipt>at||at-source>maxAgeMs||receipt-source>maxReceiptLagMs)return fail('BOOK_CHRONOLOGY_OR_STALENESS');
 const bids=levels(snapshot.bids,contract.tickMicros,true),asks=levels(snapshot.asks,contract.tickMicros,false);
 if(!bids||!asks)return fail('INVALID_OR_INCOMPLETE_LEVELS');
 const b=bids[0],a=asks[0];if(b.priceMicros>=a.priceMicros)return fail('LOCKED_OR_CROSSED_BOOK');
 const bidDepth=depth(bids,b.priceMicros,bandMicros),askDepth=depth(asks,a.priceMicros,bandMicros);
 const mid=(b.priceMicros+a.priceMicros)/2;
 const weightedMid=(a.priceMicros*b.quantity+b.priceMicros*a.quantity)/(b.quantity+a.quantity);
 return {status:'DISPLAYED_LIQUIDITY_RESEARCH_ONLY',contract,identity,snapshotId:snapshot.snapshotId,evidenceSha256:snapshot.evidenceSha256,sourceAt:new Date(source).toISOString(),receivedAt:new Date(receipt).toISOString(),asOf:new Date(at).toISOString(),sourceAgeMs:at-source,receiptLagMs:receipt-source,bestBid:b.priceMicros/SCALE,bestAsk:a.priceMicros/SCALE,spread:(a.priceMicros-b.priceMicros)/SCALE,midpoint:mid/SCALE,depthWeightedMidpoint:weightedMid/SCALE,topBidQuantity:b.quantity,topAskQuantity:a.quantity,bandMicros,bidDepth,askDepth,depthImbalance:(bidDepth-askDepth)/(bidDepth+askDepth),bidLevelCount:bids.length,askLevelCount:asks.length,bids,asks,sourceAuthenticityCertified:false,displayedDepthCompleteVerified:false,queuePosition:null,actualFillsVerified:false,executionEligible:false};
}
export function compareDisplayedLiquidity({contract,snapshots,asOf,maxGapMs=60000,maxReceiptLagMs=30000,bandMicros=50000}={}){
 const at=time(asOf);
 if(!key(contract)||!Number.isFinite(at)||!Array.isArray(snapshots)||snapshots.length>10000||!Number.isFinite(maxGapMs)||maxGapMs<=0||!Number.isFinite(maxReceiptLagMs)||maxReceiptLagMs<=0||!Number.isSafeInteger(bandMicros)||bandMicros<0||bandMicros>SCALE)return fail('INVALID_SERIES_CONFIGURATION');
 const groups=new Map(),ids=new Map(),badIds=new Set(),barriers=new Set();let unlocated=0,rejected=0,duplicates=0;
 for(const snapshot of snapshots){
  const source=time(snapshot?.sourceAt),receipt=time(snapshot?.receivedAt);
  const r=inspectDisplayedLiquidity({contract,snapshot,asOf:snapshot?.receivedAt,maxAgeMs:maxReceiptLagMs,maxReceiptLagMs,bandMicros});
  if(r.status==='BLOCKED'||receipt>at){
   rejected++;if(key(snapshot?.contract)===key(contract)){if(Number.isFinite(source))barriers.add(source);else unlocated++;}continue;
  }
  const signature=JSON.stringify([r.sourceAt,r.receivedAt,r.evidenceSha256,r.bids,r.asks]);
  if(ids.has(r.snapshotId)&&ids.get(r.snapshotId)!==signature){badIds.add(r.snapshotId);barriers.add(source);rejected++;continue;}
  ids.set(r.snapshotId,signature);
  if(groups.has(source)){
   if(groups.get(source).signature!==signature){barriers.add(source);rejected++;}else duplicates++;
   continue;
  }
  groups.set(source,{r,source,receipt,signature});
 }
 for(const v of groups.values())if(badIds.has(v.r.snapshotId))barriers.add(v.source);
 const points=[...groups.values()].filter(v=>!barriers.has(v.source)).sort((a,b)=>a.source-b.source);
 const stops=[...barriers].sort((a,b)=>a-b);let cursor=0,segments=points.length?1:0;
 const transitions=[];
 for(let i=1;i<points.length;i++){
  const a=points[i-1],b=points[i];
  while(cursor<stops.length&&stops[cursor]<=a.source)cursor++;
  if(unlocated||b.source-a.source>maxGapMs||b.receipt<=a.receipt||(cursor<stops.length&&stops[cursor]<b.source)){segments++;continue;}
  transitions.push({from:a.r.sourceAt,to:b.r.sourceAt,elapsedMs:b.source-a.source,bidDepthChange:b.r.bidDepth-a.r.bidDepth,askDepthChange:b.r.askDepth-a.r.askDepth,imbalanceChange:b.r.depthImbalance-a.r.depthImbalance,midpointChange:b.r.midpoint-a.r.midpoint,spreadChange:b.r.spread-a.r.spread,depthBandRebased:a.r.bestBid!==b.r.bestBid||a.r.bestAsk!==b.r.bestAsk});
 }
 return {status:'SAMPLED_LIQUIDITY_RESEARCH_ONLY',contract,coverage:{inputSnapshots:snapshots.length,acceptedSnapshots:points.length,rejectedSnapshots:rejected,duplicateSnapshots:duplicates,unlocatedRejectedSnapshots:unlocated,barrierTimes:barriers.size,segments},snapshots:points.map(p=>p.r),transitions,continuousCoverageVerified:false,sourceAuthenticityCertified:false,tradeFlowInferred:false,queuePosition:null,actualFillsVerified:false,executionEligible:false};
}
