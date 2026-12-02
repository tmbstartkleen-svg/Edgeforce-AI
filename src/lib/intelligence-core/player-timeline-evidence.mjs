import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';

const id=x=>typeof x==='string'&&x.length>0&&x.length<=160&&x.trim()===x&&!/[\u0000-\u001f\u007f]/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):null;
const integer=(x,max=2147483647)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const scopeFields=['sourceId','upstreamId','sport','identityNamespace','vendorPlayerId'];
const eventFields=[...scopeFields,'league','sourceEventId'];
const same=(a,b,fields)=>fields.every(k=>a?.[k]===b?.[k]);
const kinds=new Set(['ACTION','PERIOD_TOTAL','GAME_TOTAL','PARTICIPATION_ENTER','PARTICIPATION_EXIT','PARTICIPATION_SNAPSHOT','STAT_SNAPSHOT','RETRACTION']);
const semantics=new Set(['DELTA','CUMULATIVE','PERIOD_TOTAL','GAME_TOTAL','RATE','GAUGE','UNCLASSIFIED']);
const phases=new Set(['QUARTER','HALF','PERIOD','INNING','SET','ROUND','MATCH','DRIVE','GAME','OTHER']);
const validScope=(s,fields)=>!!s&&fields.every(k=>id(s[k]));

function parsePayload(row){
 if(typeof row.payloadJson!=='string'||Buffer.byteLength(row.payloadJson,'utf8')>65536||
  !/^[a-f0-9]{64}$/.test(row.payloadSha256||'')||
  createHash('sha256').update(row.payloadJson).digest('hex')!==row.payloadSha256)return null;
 let p;
 try{p=JSON.parse(row.payloadJson)}catch{return null}
 if(!p||p.version!==1||!same(p,row,eventFields)||p.sourceObservationId!==row.sourceObservationId||
  p.sourceRevision!==row.sourceRevision||time(p.sourcePublishedAt)!==time(row.sourcePublishedAt)||
  !id(p.sourceEvidenceRef)||!kinds.has(p.kind)||!integer(p.sequence)||!Array.isArray(p.stats)||p.stats.length>256)return null;
 if(p.kind==='RETRACTION'){
  if(p.stats.length!==0||p.phase!==null)return null;
 }else{
  const phase=p.phase;
  if(!phase||!phases.has(phase.type)||!integer(phase.ordinal,10000)||phase.ordinal<1||
   !['PERIOD_ELAPSED_MS','SEQUENCE_ONLY'].includes(phase.clockBasis))return null;
  if(phase.clockBasis==='PERIOD_ELAPSED_MS'){
   if(!integer(phase.elapsedMs,86400000)||!integer(phase.durationMs,86400000)||
    phase.durationMs===0||phase.elapsedMs>phase.durationMs)return null;
  }else if(phase.elapsedMs!==null||phase.durationMs!==null)return null;
 }
 const seen=new Set(),stats=[];
 for(const metric of p.stats){
  if(!metric||!id(metric.key)||!id(metric.unit)||!semantics.has(metric.semantics)||
   !(metric.value===null||(typeof metric.value==='number'&&Number.isFinite(metric.value)&&Math.abs(metric.value)<=1e12))||
   seen.has(metric.key))return null;
  seen.add(metric.key);
  // Missing is null, not zero; ratios and cumulative totals are not additive deltas.
  stats.push({key:metric.key,unit:metric.unit,semantics:metric.semantics,value:metric.value});
 }
 if(['ACTION','PERIOD_TOTAL','GAME_TOTAL','STAT_SNAPSHOT'].includes(p.kind)&&stats.length===0)return null;
 return {kind:p.kind,sequence:p.sequence,phase:p.phase,stats,sourceEvidenceRef:p.sourceEvidenceRef};
}

/** One reviewed player identity and one source fixture at a fixed receipt cutoff.
 * Caller supplies the approved source registry and an independently reviewed mapping.
 * This does not authenticate the source, verify the completeness of a game, merge
 * providers or estimate unavailable metrics. Provider publication time is not the
 * time a play occurred. Receipt times must be trusted at the ingestion boundary.
 */
export function reviewPlayerTimeline({scope,approvedSources,identityReviews,rows,asOfMs,maxRows=5000}={}){
 if(!validScope(scope,eventFields)||!id(scope.profileId)||!Number.isSafeInteger(asOfMs)||asOfMs<=0||asOfMs>8.64e15||
  !integer(maxRows,5000)||maxRows<1||!Array.isArray(approvedSources)||!Array.isArray(identityReviews)||!Array.isArray(rows))
  throw Error('INVALID_PLAYER_TIMELINE_REQUEST');
 const base={mode:'PLAYER_TIMELINE_REFERENCE',scope:{profileId:scope.profileId,...Object.fromEntries(eventFields.map(k=>[k,scope[k]]))},
  asOf:new Date(asOfMs).toISOString(),rowsRead:rows.length,sourceAuthenticityCertified:false,receiptClockCertified:false,
  completeGameCertified:false,modelCalibrationCertified:false,executable:false};
 const empty=status=>({...base,status,observations:[],withheldChains:0,retractedChains:0,rejections:{}});
 if(rows.length>maxRows||identityReviews.length>1000||approvedSources.length>200)return empty('TRUNCATED_INPUT');
 const approved=approvedSources.filter(s=>s?.sourceId===scope.sourceId);
 if(approved.length!==1||approved[0].enabled!==true||approved[0].upstreamId!==scope.upstreamId||
  !['PLAYER_STATS','PLAY_BY_PLAY'].includes(approved[0].sourceType))return empty('SOURCE_NOT_APPROVED');
 const reviewed=[];
 for(const r of identityReviews){
  if(!same(r,scope,scopeFields))continue;
  const recorded=time(r.recordedAt);
  if(recorded===null)return empty('INVALID_IDENTITY_REVIEW');
  if(recorded>asOfMs)continue;
  const rt=time(r.reviewedAt);
  if(!id(r.profileId)||!id(r.reviewerRef)||!id(r.evidenceRef)||!integer(r.revision)||
   !['REVIEWED','REVOKED'].includes(r.status)||rt===null||rt>recorded)return empty('INVALID_IDENTITY_REVIEW');
  reviewed.push({...r,recorded});
 }
 if(!reviewed.length)return empty('IDENTITY_NOT_REVIEWED');
 const byRevision=new Map();
 for(const r of reviewed){
  const signature=JSON.stringify([r.profileId,r.status,r.reviewerRef,r.evidenceRef,time(r.reviewedAt),r.recorded]);
  if(byRevision.has(r.revision)&&byRevision.get(r.revision).signature!==signature)return empty('CONFLICTING_IDENTITY_REVIEW');
  byRevision.set(r.revision,{signature,record:r});
 }
 const versions=[...byRevision.values()].map(x=>x.record).sort((a,b)=>a.revision-b.revision);
 if(versions.some((v,i)=>i>0&&v.recorded<=versions[i-1].recorded))return empty('INVALID_IDENTITY_REVIEW');
 const mapping=versions.at(-1);
 if(mapping.status!=='REVIEWED'||mapping.profileId!==scope.profileId)return empty('IDENTITY_NOT_REVIEWED');

 const chains=new Map(),rejections={};
 const reject=reason=>{rejections[reason]=(rejections[reason]||0)+1};
 for(const row of rows){
  if(!same(row,scope,eventFields)){reject('OUTSIDE_EXACT_SOURCE_FIXTURE');continue}
  const received=time(row.receivedAt);
  if(received!==null&&received>asOfMs)continue;
  if(!id(row.sourceObservationId)){
   // Unkeyed records cannot be safely reconciled to a chain.
   return empty('UNKEYED_RECEIPT_WITHIN_SCOPE');
  }
  const chain=chains.get(row.sourceObservationId)||{revisions:new Map(),invalid:false};
  chains.set(row.sourceObservationId,chain);
  const published=time(row.sourcePublishedAt);
  const p=received!==null&&published!==null&&published<=received&&integer(row.sourceRevision)?parsePayload(row):null;
  if(!p){chain.invalid=true;reject('INVALID_TIMELINE_RECEIPT');continue}
  const old=chain.revisions.get(row.sourceRevision);
  if(old&&(old.hash!==row.payloadSha256||old.published!==published)){
   chain.invalid=true;reject('CONFLICTING_OBSERVATION_REVISION');continue
  }
  if(!old||received<old.received)chain.revisions.set(row.sourceRevision,{p,hash:row.payloadSha256,published,received,revision:row.sourceRevision});
 }
 const observations=[];let withheldChains=0,retractedChains=0;
 for(const [sourceObservationId,c] of chains){
  const history=[...c.revisions.values()].sort((a,b)=>a.revision-b.revision);
  if(c.invalid||!history.length||history.some((v,i)=>i>0&&v.published<history[i-1].published)){
   withheldChains++;continue
  }
  const last=history.at(-1);
  if(last.p.kind==='RETRACTION'){retractedChains++;continue}
  observations.push({sourceObservationId,sourceRevision:last.revision,
   sourcePublishedAt:new Date(last.published).toISOString(),receivedAt:new Date(last.received).toISOString(),
   payloadSha256:last.hash,...last.p});
 }
 observations.sort((a,b)=>a.sequence-b.sequence||a.sourceObservationId.localeCompare(b.sourceObservationId));
 return {...base,status:observations.length?'REFERENCE_OBSERVATIONS_ONLY':'NO_ACCEPTED_OBSERVATIONS',
  identityReview:{revision:mapping.revision,evidenceRef:mapping.evidenceRef,recordedAt:new Date(mapping.recorded).toISOString()},
  observations,withheldChains,retractedChains,rejections};
}
