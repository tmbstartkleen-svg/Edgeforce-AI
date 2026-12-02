import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {validatedQuote} from './market-opportunity-engine.mjs';
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=160&&x.trim()===x;
const at=x=>observedTimestamp(x)?Date.parse(x):null;
const sorted=s=>[...s].sort();
const windowMs=1200000,registryCap=200,rowCap=1000;
/** Bounded receipt-window audit; checks archived evidence, never polls providers.
 * Upstream identifiers are labels, not proof of independent operator ownership.
 * No counts are published from truncated windows or ambiguous registries.
 */
export function reviewProviderArchive(registry,rows,{now=Date.now(),normalize}={}){
 if(!Array.isArray(registry)||!Array.isArray(rows)||typeof normalize!=='function'||!Number.isSafeInteger(now)||now<=windowMs||now>8.64e15)
  throw Error('INVALID_PROVIDER_ARCHIVE_REVIEW');
 const base={mode:'PROVIDER_ARCHIVE_COVERAGE',asOf:new Date(now).toISOString(),windowMs,
  registryRowsRead:registry.length,archiveRowsRead:rows.length,registryCap,rowCap,
  credentialValidityCertified:false,liveConnectivityCertified:false,independentOwnershipCertified:false,
  fullMarketCoverageCertified:false,executable:false,externalRequests:0,oddsApiCreditsSpent:0};
 const empty=status=>({...base,status,totals:null,providers:[],sportCoverage:[],rejections:{}});
 if(registry.length>registryCap||rows.length>rowCap)return empty('TRUNCATED_WINDOW');
 const sources=new Map();
 for(const s of registry){
  if(!s||!validId(s.source_id)||!validId(s.upstream_id)||s.source_type!=='ODDS'||![0,1].includes(s.enabled)||sources.has(s.source_id))
   return empty('INVALID_REGISTRY');
  sources.set(s.source_id,{sourceId:s.source_id,upstreamId:s.upstream_id,enabled:s.enabled===1,
   receivedRows:0,acceptedRows:0,rejectedRows:0,lastAcceptedSourceMs:null,lastAcceptedReceiptMs:null,
   maxAcceptedReceiptLagMs:null,books:new Set(),sports:new Set(),events:new Set()});
 }
 const rejections={},cells=new Map(),conflicts=new Set(),seen=new Map();
 const reject=(reason,p)=>{rejections[reason]=(rejections[reason]||0)+1;if(p)p.rejectedRows++;};
 for(const row of rows){
  const p=sources.get(row?.source_id);
  if(p)p.receivedRows++;
  if(!p||!p.enabled||row.upstream_id!==p.upstreamId){reject('UNREGISTERED_DISABLED_OR_MISMATCHED_SOURCE',p);continue;}
  const receipt=at(row.ingested_at),observed=at(row.source_observed_at);
  if(receipt===null||observed===null||receipt<now-windowMs||receipt>now||observed>receipt){
   reject('INVALID_RECEIPT_OR_SOURCE_CLOCK',p);continue;
  }
  if(now-observed>windowMs){reject('STALE_SOURCE_TIME',p);continue;}
  if(typeof row.raw_json!=='string'||row.raw_json.length>32768||typeof row.payload_sha256!=='string'||
   createHash('sha256').update(row.raw_json).digest('hex')!==row.payload_sha256){
   reject('ARCHIVE_CHECKSUM_MISMATCH',p);continue;
  }
  let raw;
  try{raw=JSON.parse(row.raw_json)}catch{reject('INVALID_ARCHIVE_PAYLOAD',p);continue;}
  if(!raw||![['sport','sport'],['league','league'],['home_team','home'],['away_team','away'],['start_time','startTime']]
   .every(([a,b])=>validId(row[a])&&row[a]===raw[b])){reject('FIXTURE_METADATA_MISMATCH',p);continue;}
  let q;
  try{const result=normalize([row],[{source_id:p.sourceId,upstream_id:p.upstreamId}],now);
   const candidate=result.quotes.length===1?result.quotes[0]:null;
   const check=validatedQuote(candidate,{now,maxAgeMs:windowMs});
   if(check.ok&&check.quote.observedAt===observed&&check.quote.archivePayloadSha256===row.payload_sha256)q=check.quote;
  }catch{/* no acceptable evidence */}
  if(!q){reject('INVALID_NORMALIZED_QUOTE',p);continue;}
  // Same source/book/contract/outcome/time with opposing prices is not usable.
  const key=JSON.stringify([p.sourceId,p.upstreamId,q.marketIdentity,q.sport,q.currency,q.side,q.venueType,q.outcomeSetType,[...q.outcomes].sort(),q.bookmaker.toLowerCase(),q.selection,observed]);
  const entry={p,q,receipt,observed};
  const prior=seen.get(key);
  if(prior&&prior.q.odds!==q.odds)conflicts.add(key);
  if(!prior)seen.set(key,entry);
  else if(receipt<prior.receipt)seen.set(key,entry);
 }
 for(const [key,{p,q,receipt,observed}] of seen){
  if(conflicts.has(key)){reject('CONFLICTING_SOURCE_QUOTE',p);continue;}
  p.acceptedRows++;
  p.lastAcceptedSourceMs=Math.max(p.lastAcceptedSourceMs??0,observed);
  p.lastAcceptedReceiptMs=Math.max(p.lastAcceptedReceiptMs??0,receipt);
  p.maxAcceptedReceiptLagMs=Math.max(p.maxAcceptedReceiptLagMs??0,receipt-observed);
  p.books.add(q.bookmaker.toLowerCase());p.sports.add(q.sport);p.events.add(q.eventId);
  const cell=cells.get(q.sport)||{sport:q.sport,providers:new Set(),upstreams:new Set(),books:new Set(),acceptedRows:0};
  cell.providers.add(p.sourceId);cell.upstreams.add(p.upstreamId);cell.books.add(q.bookmaker.toLowerCase());cell.acceptedRows++;cells.set(q.sport,cell);
 }
 const providers=[...sources.values()].map(p=>({
  sourceId:p.sourceId,upstreamId:p.upstreamId,enabled:p.enabled,
  status:!p.enabled?'REGISTERED_DISABLED':p.acceptedRows?'RECENT_ARCHIVE_EVIDENCE':p.receivedRows?'RECENT_RECEIPTS_WITHOUT_VALID_QUOTES':'NO_RECENT_RECEIPTS',
  receivedRows:p.receivedRows,acceptedDistinctQuotes:p.acceptedRows,rejectedEvidence:p.rejectedRows,
  lastAcceptedSourceAt:p.lastAcceptedSourceMs===null?null:new Date(p.lastAcceptedSourceMs).toISOString(),
  lastAcceptedReceiptAt:p.lastAcceptedReceiptMs===null?null:new Date(p.lastAcceptedReceiptMs).toISOString(),
  maxAcceptedReceiptLagMs:p.maxAcceptedReceiptLagMs,books:sorted(p.books),sports:sorted(p.sports),sourceScopedEvents:p.events.size,
  credentialConfigured:null,liveConnectivityCertified:false
 })).sort((a,b)=>a.sourceId.localeCompare(b.sourceId));
 const sportCoverage=[...cells.values()].map(c=>({sport:c.sport,sourceLabels:sorted(c.providers),upstreamLabels:sorted(c.upstreams),bookLabels:sorted(c.books),acceptedDistinctQuotes:c.acceptedRows,
  multipleUpstreamLabels:c.upstreams.size>=2,independentOwnershipCertified:false})).sort((a,b)=>a.sport.localeCompare(b.sport));
 const observed=providers.filter(p=>p.acceptedDistinctQuotes>0);
 return {...base,status:observed.length?'ARCHIVE_EVIDENCE_ONLY':'NO_ACCEPTED_RECENT_QUOTES',
  totals:{registered:providers.length,enabled:providers.filter(p=>p.enabled).length,withAcceptedEvidence:observed.length,
   distinctUpstreamLabels:new Set(observed.map(p=>p.upstreamId)).size,acceptedDistinctQuotes:observed.reduce((n,p)=>n+p.acceptedDistinctQuotes,0),
   draftKingsLabelObserved:observed.some(p=>p.books.includes('draftkings')),sportsObserved:sportCoverage.length},
  providers,sportCoverage,rejections};
}
