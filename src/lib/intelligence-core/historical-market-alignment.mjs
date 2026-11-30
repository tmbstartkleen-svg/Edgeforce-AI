/** V281 historical market observations and conservative retrospective clock joins. No fills or execution. */
const venues=new Set(['POLYMARKET_GLOBAL','KALSHI']);
const unix=x=>Number.isSafeInteger(x)&&x>=1767225600&&x<1798761600;
const price=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const fixed=x=>typeof x==='string'&&/^(?:0(?:\.\d{1,6})?|1(?:\.0{1,6})?)$/.test(x)?Number(x):null;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(x);
const token=x=>typeof x==='string'&&/^\d{1,78}$/.test(x);
const ticker=x=>typeof x==='string'&&/^[A-Z0-9-]{1,128}$/.test(x);
const validRange=(s,e)=>unix(s)&&unix(e)&&e>s&&e-s<=86400;
const blocked=reason=>({ok:false,reason,observations:[],executionEligible:false,calibrationEligible:false,fillEvidence:false});
function validMapping(m){
 return !!m&&venues.has(m.venue)&&safeId(m.sport)&&safeId(m.eventId)&&safeId(m.contractId)&&safeId(m.outcomeId)&&hash(m.rulesHash)&&hash(m.identityEvidenceHash)&&m.reviewStatus==='VERIFIED_EVENT_AND_RULES'&&((m.venue==='POLYMARKET_GLOBAL'&&token(m.contractId))||(m.venue==='KALSHI'&&ticker(m.contractId)&&m.outcomeId==='YES'));
}
function common(m,t,kind){return {venue:m.venue,sport:m.sport,eventId:m.eventId,contractId:m.contractId,outcomeId:m.outcomeId,rulesHash:m.rulesHash,identityEvidenceHash:m.identityEvidenceHash,observedAtUnix:t,availableNotBeforeUnix:t,observationKind:kind,executable:false,fillEvidence:false};}
export function normalizePolyHistory({mapping:m,start,end,body,receiptSha256}={}){
 if(!validMapping(m)||m.venue!=='POLYMARKET_GLOBAL'||!validRange(start,end)||!hash(receiptSha256)||!Array.isArray(body?.history)||body.history.length>5000)return blocked('INVALID_POLY_HISTORY');
 const rows=[],seen=new Set();for(const p of body.history){
  if(!unix(p?.t)||p.t<start||p.t>end||!price(p.p)||seen.has(p.t))return blocked('INVALID_OR_DUPLICATE_POLY_POINT');seen.add(p.t);
  rows.push({...common(m,p.t,'PROVIDER_PRICE_SAMPLE'),price:p.p,bid:null,ask:null,volume:null,receiptSha256});
 }
 rows.sort((a,b)=>a.observedAtUnix-b.observedAtUnix);
 return {ok:true,reason:rows.length?'PRICE_SAMPLES_ONLY':'EMPTY_HISTORY_NOT_CERTIFIED',observations:rows,completeCoverageVerified:false,executionEligible:false,calibrationEligible:false,fillEvidence:false};
}
export function normalizeKalshiCandles({mapping:m,start,end,body,receiptSha256}={}){
 if(!validMapping(m)||m.venue!=='KALSHI'||!validRange(start,end)||!hash(receiptSha256)||body?.ticker!==m.contractId||!Array.isArray(body.candlesticks)||body.candlesticks.length>1441)return blocked('INVALID_KALSHI_HISTORY');
 const rows=[],seen=new Set();for(const c of body.candlesticks){
  const t=c?.end_period_ts;if(!unix(t)||t<start||t>end||t%60!==0||seen.has(t))return blocked('INVALID_OR_DUPLICATE_KALSHI_CANDLE');seen.add(t);
  const p=fixed(c.price?.close),bid=fixed(c.yes_bid?.close),ask=fixed(c.yes_ask?.close);
  if(bid!==null&&ask!==null&&bid>ask)return blocked('CROSSED_CANDLE_CLOSE');
  if(p===null&&bid===null&&ask===null)continue;
  rows.push({...common(m,t,'ONE_MINUTE_CANDLE_CLOSE'),intervalSeconds:60,price:p,bid,ask,volume:null,receiptSha256});
 }
 rows.sort((a,b)=>a.observedAtUnix-b.observedAtUnix);
 return {ok:true,reason:rows.length?'CANDLE_CLOSES_ONLY':'EMPTY_HISTORY_NOT_CERTIFIED',observations:rows,completeCoverageVerified:false,executionEligible:false,calibrationEligible:false,fillEvidence:false};
}
/** A provider-reported historical wall clock is not proof of live availability. This join is retrospective only. */
export function alignHistoricalActions({mapping:m,actions,observations,maxLagSeconds=60}={}){
 if(!validMapping(m)||!Array.isArray(actions)||actions.length>2500||!Array.isArray(observations)||observations.length>5000||!Number.isSafeInteger(maxLagSeconds)||maxLagSeconds<1||maxLagSeconds>60)return blocked('INVALID_ALIGNMENT_INPUT');
 const sorted=[...observations].sort((a,b)=>a.availableNotBeforeUnix-b.availableNotBeforeUnix),seen=new Set();
 for(const o of sorted){
  if(o.venue!==m.venue||o.sport!==m.sport||o.eventId!==m.eventId||o.contractId!==m.contractId||o.outcomeId!==m.outcomeId||o.rulesHash!==m.rulesHash||o.identityEvidenceHash!==m.identityEvidenceHash||!hash(o.receiptSha256)||!unix(o.observedAtUnix)||!unix(o.availableNotBeforeUnix)||o.availableNotBeforeUnix<o.observedAtUnix||o.executable!==false||o.fillEvidence!==false||seen.has(o.availableNotBeforeUnix))return blocked('MISMATCHED_OR_DUPLICATE_OBSERVATION');
  if(o.observationKind!==(m.venue==='KALSHI'?'ONE_MINUTE_CANDLE_CLOSE':'PROVIDER_PRICE_SAMPLE'))return blocked('INVALID_OBSERVATION_KIND');
  if(![o.price,o.bid,o.ask].every(x=>x===null||price(x))||(o.bid!==null&&o.ask!==null&&o.bid>o.ask))return blocked('INVALID_OBSERVATION_PRICE');
  seen.add(o.availableNotBeforeUnix);
 }
 const rows=[],actionIds=new Set();let missing=0,stale=0,unmatched=0;
 for(const a of actions){
  if(a?.eventId!==m.eventId||!safeId(a.playId)||actionIds.has(a.playId))return blocked('MISMATCHED_OR_DUPLICATE_ACTION');actionIds.add(a.playId);
  if(a.wallClockKind!=='PROVIDER_REPORTED_ACTION_TIME'||typeof a.wallClockAt!=='string'){missing++;continue;}
  const at=Date.parse(a.wallClockAt)/1000;if(!Number.isFinite(at)||at<1767225600||at>=1798761600){missing++;continue;}
  // Strictly earlier avoids unknown intra-second ordering.
  let lo=0,hi=sorted.length;while(lo<hi){const mid=(lo+hi)>>1;if(sorted[mid].availableNotBeforeUnix<at)lo=mid+1;else hi=mid;}
  const o=sorted[lo-1];if(!o){unmatched++;continue;}
  const lag=at-o.availableNotBeforeUnix;if(lag>maxLagSeconds){stale++;continue;}
  rows.push({eventId:m.eventId,playId:a.playId,actionWallClockAt:a.wallClockAt,marketObservedAtUnix:o.observedAtUnix,lagSeconds:lag,price:o.price,bid:o.bid,ask:o.ask,venue:m.venue,contractId:m.contractId,classification:'RETROSPECTIVE_REFERENCE_ONLY',liveAvailabilityVerified:false,fillEvidence:false});
 }
 return {ok:true,reason:'RETROSPECTIVE_REFERENCE_ONLY',rows,matchedActions:rows.length,missingActionClock:missing,staleMarketObservation:stale,noEarlierObservation:unmatched,completeCoverageVerified:false,executionEligible:false,calibrationEligible:false,fillEvidence:false};
}
