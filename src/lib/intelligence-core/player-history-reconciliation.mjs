import {createHash} from 'node:crypto';
import {reviewPlayerTimeline} from './player-timeline-evidence.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';

const fields=['sourceId','upstreamId','sport','identityNamespace','vendorPlayerId','league','sourceEventId'];
const same=(a,b,keys=fields)=>keys.every(k=>a?.[k]===b?.[k]);
const id=x=>typeof x==='string'&&x.length>0&&x.length<=160&&x.trim()===x&&!/[\u0000-\u001f\u007f]/.test(x);
const ms=x=>observedTimestamp(x)?Date.parse(x):null;
const int=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const phaseKey=p=>JSON.stringify([p.type,p.ordinal]);
const phaseMatches=(p,expected)=>p&&p.type===expected.type&&p.ordinal===expected.ordinal&&
 p.clockBasis===expected.clockBasis&&p.durationMs===expected.durationMs;
const types=new Set(['QUARTER','HALF','PERIOD','INNING','SET','ROUND','MATCH','DRIVE','OTHER']);

/** Pure offline import preparation. Import time is supplied by a trusted caller,
 * never by an archive's claimed historic receipt time. No persistence or provider
 * access here. Exact normalized envelope text is retained; raw vendor adapters
 * and rights validation are separate prerequisites. */
export function prepareHistoricalPlayerImport({scope,approvedSources,identityReviews,payloads,importedAtMs}={}){
 if(!scope||![scope.profileId,...fields.map(k=>scope[k])].every(id)||
  !int(importedAtMs,1,8640000000000000)||!Array.isArray(payloads)||!Array.isArray(approvedSources)||!Array.isArray(identityReviews))
  throw Error('INVALID_PLAYER_IMPORT');
 const base={mode:'OFFLINE_HISTORICAL_PLAYER_IMPORT',scope:{profileId:scope.profileId,...Object.fromEntries(fields.map(k=>[k,scope[k]]))},
  importedAt:new Date(importedAtMs).toISOString(),inputCount:payloads.length,
  originalLiveReceiptCertified:false,sourceAuthenticityCertified:false,rowsWritten:0,externalRequests:0};
 const blocked=reason=>({...base,status:'BLOCKED',reason,rows:[],review:null});
 if(payloads.length===0)return blocked('EMPTY_BATCH');
 if(payloads.length>5000)return blocked('BATCH_ROW_LIMIT');
 let bytes=0;
 const rows=[],seen=new Set();
 for(const payloadJson of payloads){
  if(typeof payloadJson!=='string')return blocked('INVALID_ENVELOPE_TEXT');
  const size=Buffer.byteLength(payloadJson,'utf8');bytes+=size;
  if(size<1||size>65536||bytes>8*1024*1024)return blocked('BATCH_BYTE_LIMIT');
  let p;try{p=JSON.parse(payloadJson)}catch{return blocked('INVALID_ENVELOPE_JSON')}
  if(!p||!same(p,scope)||!id(p.sourceObservationId)||!int(p.sourceRevision,0,2147483647)||
   ms(p.sourcePublishedAt)===null||ms(p.sourcePublishedAt)>importedAtMs)
   return blocked('UNVERIFIED_ENVELOPE_IDENTITY_OR_PUBLICATION');
  // Do not let embedded receipt fields masquerade as trusted arrival evidence.
  if(Object.hasOwn(p,'receivedAt')||Object.hasOwn(p,'ingestedAt')||Object.hasOwn(p,'importedAt'))
   return blocked('ENVELOPE_CONTAINS_RECEIPT_ASSERTION');
  const payloadSha256=createHash('sha256').update(payloadJson).digest('hex');
  if(seen.has(payloadSha256))continue;seen.add(payloadSha256);
  rows.push({...Object.fromEntries(fields.map(k=>[k,scope[k]])),sourceObservationId:p.sourceObservationId,
   sourceRevision:p.sourceRevision,sourcePublishedAt:p.sourcePublishedAt,receivedAt:base.importedAt,payloadJson,payloadSha256});
 }
 const review=reviewPlayerTimeline({scope,approvedSources,identityReviews,rows,asOfMs:importedAtMs});
 if(!review.identityReview||review.withheldChains||Object.keys(review.rejections).length||
  !['REFERENCE_OBSERVATIONS_ONLY','NO_ACCEPTED_OBSERVATIONS'].includes(review.status))
  return blocked('TIMELINE_REVIEW_'+review.status+(review.withheldChains?'_WITHHELD':''));
 return {...base,status:'PREPARED_OFFLINE_BATCH',reason:null,rows,review};
}

function scaled(value,precision){
 if(typeof value!=='number'||!Number.isFinite(value))return null;
 const n=value*10**precision,rounded=Math.round(n);
 // Reject unrepresentable units instead of silently rounding provider stats.
 return Number.isSafeInteger(rounded)&&Math.abs(n-rounded)<=1e-7?rounded:null;
}

/** Reconcile one source/player/game against explicitly reviewed coverage and
 * recorded period/game totals. The manifest is a caller review assertion,
 * not proof of complete play-by-play or independent official box-score accuracy.
 * Re-evaluate the raw receipts at a fixed cutoff; never accept fabricated summaries.
 */
export function reconcileHistoricalPlayerGame({scope,approvedSources,identityReviews,rows,asOfMs,coverage}={}){
 const timeline=reviewPlayerTimeline({scope,approvedSources,identityReviews,rows,asOfMs});
 const base={mode:'PLAYER_GAME_REFERENCE_RECONCILIATION',scope:timeline.scope,asOf:timeline.asOf,timelineStatus:timeline.status,
  completeGameCertified:false,independentBoxScoreCertified:false,sourceAuthenticityCertified:false,
  originalLiveReceiptCertified:false,modelCalibrationCertified:false,executable:false};
 const blocked=(reason)=>({...base,status:'BLOCKED',reason,coverageRef:null,metrics:[],nonAdditiveOrUnreviewed:[],matchedMetrics:0});
 if(timeline.status!=='REFERENCE_OBSERVATIONS_ONLY'||timeline.withheldChains||Object.keys(timeline.rejections).length)
  return blocked('TIMELINE_INCOMPLETE_OR_CONFLICTED');
 const reviewed=ms(coverage?.reviewedAt),recorded=ms(coverage?.recordedAt),completed=ms(coverage?.completedAt);
 if(!coverage||coverage.version!==1||!same(coverage,scope,[...fields,'profileId'])||coverage.reviewed!==true||
  !id(coverage.evidenceRef)||!id(coverage.reviewerRef)||reviewed===null||recorded===null||completed===null||
  completed>reviewed||reviewed>recorded||recorded>asOfMs||
  !Array.isArray(coverage.phases)||coverage.phases.length<1||coverage.phases.length>100||
  !Array.isArray(coverage.metrics)||coverage.metrics.length<1||coverage.metrics.length>256)
  return blocked('REVIEWED_COMPLETED_GAME_COVERAGE_REQUIRED');
 const phases=new Map(),expectedActions=new Map();
 let totalExpected=0;
 for(const p of coverage.phases){
  if(!p||!types.has(p.type)||!int(p.ordinal,1,10000)||phases.has(phaseKey(p))||
   !['PERIOD_ELAPSED_MS','SEQUENCE_ONLY'].includes(p.clockBasis)||
   (p.clockBasis==='PERIOD_ELAPSED_MS'?!int(p.durationMs,1,86400000):p.durationMs!==null)||
   !Array.isArray(p.actionIds)||p.actionIds.length>5000||!p.actionIds.every(id))
   return blocked('INVALID_PHASE_COVERAGE');
  const k=phaseKey(p);phases.set(k,p);
  totalExpected+=p.actionIds.length;if(totalExpected>5000)return blocked('INVALID_PHASE_COVERAGE');
  for(const actionId of p.actionIds){
   if(expectedActions.has(actionId))return blocked('DUPLICATE_COVERAGE_ACTION_ID');
   expectedActions.set(actionId,k);
  }
 }
 const definitions=new Map();
 for(const d of coverage.metrics){
  if(!d||!id(d.key)||!id(d.unit)||definitions.has(d.key)||!int(d.precision,0,6)||
   typeof d.absenceMeansZero!=='boolean'||!id(d.definitionEvidenceRef))return blocked('INVALID_METRIC_DEFINITION');
  definitions.set(d.key,d);
 }
 const actualActions=new Map(),phaseTotals=new Map(),gameTotals=new Map(),seenSequences=new Set(),other=new Map();
 const keepOther=(m)=>other.set(JSON.stringify([m.key,m.unit,m.semantics]),{key:m.key,unit:m.unit,semantics:m.semantics});
 for(const o of timeline.observations){
  // A retrospective coverage review may not approve a later unseen revision.
  if(ms(o.receivedAt)>recorded)return blocked('COVERAGE_REVIEW_PREDATES_RECEIPT');
  if(o.kind==='GAME_TOTAL'){
   if(o.phase?.type!=='GAME'||o.phase.ordinal!==1||o.phase.clockBasis!=='SEQUENCE_ONLY'||
    ms(o.sourcePublishedAt)<completed)return blocked('INVALID_FINAL_GAME_TOTAL');
   for(const m of o.stats){
    if(m.semantics!=='GAME_TOTAL'){keepOther(m);continue}
    if(gameTotals.has(m.key))return blocked('DUPLICATE_GAME_TOTAL');
    gameTotals.set(m.key,m);if(!definitions.has(m.key))keepOther(m);
   }
   continue;
  }
  const k=phaseKey(o.phase),p=phases.get(k);
  if(!p||!phaseMatches(o.phase,p))return blocked('UNREVIEWED_OR_INCONSISTENT_PHASE');
  if(o.kind==='ACTION'){
   if(expectedActions.get(o.sourceObservationId)!==k)return blocked('UNEXPECTED_OR_MISPLACED_ACTION');
   const sequence=JSON.stringify([k,o.sequence]);
   if(seenSequences.has(sequence))return blocked('AMBIGUOUS_ACTION_SEQUENCE');
   seenSequences.add(sequence);actualActions.set(o.sourceObservationId,o);
   for(const m of o.stats)if(m.semantics!=='DELTA'||!definitions.has(m.key))keepOther(m);
  }else if(o.kind==='PERIOD_TOTAL'){
   if(ms(o.sourcePublishedAt)<completed||(p.clockBasis==='PERIOD_ELAPSED_MS'&&o.phase.elapsedMs!==p.durationMs))
    return blocked('INVALID_FINAL_PERIOD_TOTAL');
   const totals=phaseTotals.get(k)||new Map();
   for(const m of o.stats){
    if(m.semantics!=='PERIOD_TOTAL'){keepOther(m);continue}
    if(totals.has(m.key))return blocked('DUPLICATE_PERIOD_TOTAL');
    totals.set(m.key,m);if(!definitions.has(m.key))keepOther(m);
   }
   phaseTotals.set(k,totals);
  }else for(const m of o.stats)keepOther(m);
 }
 if(actualActions.size!==expectedActions.size)return blocked('REVIEWED_ACTION_COVERAGE_MISMATCH');
 const metrics=[];
 for(const d of definitions.values()){
  const byPhase=[];let sum=0,valid=true;
  for(const [k,p] of phases){
   let observedCount=0,subtotal=0,reason=null;
   for(const actionId of p.actionIds){
    const m=actualActions.get(actionId).stats.find(x=>x.key===d.key);
    if(!m)continue;observedCount++;
    const n=scaled(m.value,d.precision);
    if(m.unit!==d.unit||m.semantics!=='DELTA'||n===null||!Number.isSafeInteger(subtotal+n)){reason='INVALID_ACTION_METRIC';break}
    subtotal+=n;
   }
   if(!reason&&observedCount!==p.actionIds.length&&!d.absenceMeansZero)reason='MISSING_ACTION_METRIC';
   const reported=phaseTotals.get(k)?.get(d.key),reportedValue=scaled(reported?.value,d.precision);
   if(!reason&&(reported?.unit!==d.unit||reportedValue===null))reason='MISSING_OR_INVALID_PERIOD_TOTAL';
   if(!reason&&reportedValue!==subtotal)reason='PERIOD_TOTAL_MISMATCH';
   if(!Number.isSafeInteger(sum+subtotal))reason='UNSAFE_ACCUMULATION';
   if(reason)valid=false;else sum+=subtotal;
   byPhase.push({type:p.type,ordinal:p.ordinal,durationMs:p.durationMs,actionCount:p.actionIds.length,metricActionCount:observedCount,
    reconstructed:reason==='INVALID_ACTION_METRIC'||reason==='MISSING_ACTION_METRIC'||reason==='UNSAFE_ACCUMULATION'?null:subtotal/10**d.precision,
    reported:reported?.unit===d.unit&&reportedValue!==null?reportedValue/10**d.precision:null,status:reason||'MATCHED_REFERENCE'});
  }
  const final=gameTotals.get(d.key),finalValue=scaled(final?.value,d.precision);
  const reason=!valid?'PERIOD_RECONCILIATION_FAILED':final?.unit!==d.unit||finalValue===null?'MISSING_OR_INVALID_GAME_TOTAL':
   finalValue!==sum?'GAME_TOTAL_MISMATCH':null;
  metrics.push({key:d.key,unit:d.unit,definitionEvidenceRef:d.definitionEvidenceRef,precision:d.precision,absenceMeansZero:d.absenceMeansZero,
   status:reason||'MATCHED_REFERENCE',reconstructed:valid?sum/10**d.precision:null,
   reported:final?.unit===d.unit&&finalValue!==null?finalValue/10**d.precision:null,byPhase});
 }
 const matchedMetrics=metrics.filter(m=>m.status==='MATCHED_REFERENCE').length;
 return {...base,status:matchedMetrics===metrics.length?'REFERENCE_TOTALS_MATCHED':matchedMetrics?'PARTIAL_REFERENCE_MATCH':'NO_RECONCILED_METRICS',
  reason:null,coverageRef:coverage.evidenceRef,metrics,nonAdditiveOrUnreviewed:[...other.values()].sort((a,b)=>a.key.localeCompare(b.key)||a.unit.localeCompare(b.unit)||a.semantics.localeCompare(b.semantics)),
  matchedMetrics,reviewedActionCount:actualActions.size};
}
