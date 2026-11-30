/** Polymarket US retail historical display-price reference, never Global or executable quotes.
 * Contract: https://docs.polymarket.us/api-reference/price-history/get-price-history.md
 */
const validSlug=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9-]{0,179}$/.test(x);
const unix=x=>Number.isSafeInteger(x)&&x>=1767225600&&x<1798761600;
const price=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const flags={calibrationEligible:false,executionEligible:false,fillEvidence:false,liveAvailabilityVerified:false,completeCoverageVerified:false};
const range=(start,end)=>unix(start)&&unix(end)&&end>start&&end-start<=86400;
export function usHistoryUrl({slug,start,end}={}){
 if(!validSlug(slug)||!range(start,end))throw Error('INVALID_US_HISTORY_REQUEST');
 const u=new URL('https://gateway.polymarket.us/v1/price-history');
 u.searchParams.set('symbol',slug);
 u.searchParams.set('timestamp.startTimestamp',String(start));
 u.searchParams.set('timestamp.endTimestamp',String(end));
 u.searchParams.set('fidelity','1');
 return u.toString();
}
export function normalizeUSDisplayHistory({mapping,start,end,body,receiptSha256,sourceUrl}={}){
 const bad=reason=>({ok:false,reason,observations:[],...flags});
 if(!mapping||mapping.venue!=='POLYMARKET_US'||!validSlug(mapping.slug)||typeof mapping.eventId!=='string'||!/^[A-Za-z0-9_.:-]{1,128}$/.test(mapping.eventId)||!hash(mapping.rulesHash)||!hash(mapping.identityEvidenceHash)||mapping.reviewStatus!=='VERIFIED_EVENT_AND_RULES'||!range(start,end)||!hash(receiptSha256))return bad('INVALID_US_HISTORY_IDENTITY');
 if(sourceUrl!==usHistoryUrl({slug:mapping.slug,start,end}))return bad('US_HISTORY_SOURCE_MISMATCH');
 if(!Array.isArray(body?.history)||body.history.length>10000)return bad('INVALID_US_HISTORY_RESPONSE');
 const seen=new Set(),rows=[];
 for(const p of body.history){
  if(!unix(p?.timestamp)||p.timestamp<start||p.timestamp>end||seen.has(p.timestamp)||!price(p.longPrice)||!price(p.shortPrice))return bad('INVALID_OR_DUPLICATE_US_DISPLAY_POINT');
  seen.add(p.timestamp);
  // Display prices may sum to >1; never infer executable bid/ask, trades, volume or fills.
  rows.push({venue:'POLYMARKET_US',eventId:mapping.eventId,marketSlug:mapping.slug,observedAtUnix:p.timestamp,yesDisplayPrice:p.longPrice,noDisplayPrice:p.shortPrice,observedDisplaySum:p.longPrice+p.shortPrice,bid:null,ask:null,volume:null,availableNotBeforeUnix:null,receiptSha256,identityEvidenceHash:mapping.identityEvidenceHash,rulesHash:mapping.rulesHash,classification:'RETROSPECTIVE_US_DISPLAY_PRICE_ONLY',...flags});
 }
 rows.sort((a,b)=>a.observedAtUnix-b.observedAtUnix);
 return {ok:true,reason:rows.length?'DISPLAY_PRICES_ONLY':'EMPTY_HISTORY_UNVERIFIED',observations:rows,...flags};
}
