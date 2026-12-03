/** Pure quality gate for injuries, lineups, player stats and prop observations.
 * No market or model approval without source-dated, provider-scoped records.
 */
const KINDS=new Set(['injury','lineup','player-stat','prop']);
export function auditPlayerIntelligence(records=[],{now=Date.now(),maxAgeMs=86400000}={}){
 if(!Array.isArray(records)||records.length>500||!Number.isFinite(now))throw Error('INVALID_PLAYER_INTELLIGENCE_BATCH');
 const counts={injury:0,lineup:0,'player-stat':0,prop:0};
 const unique=new Set();let missingSource=0,missingIdentity=0,invalidTimestamp=0,stale=0,duplicates=0;
 for(const r of records){
  if(!r||!KINDS.has(r.kind))continue;
  if(typeof r.providerId!=='string'||!r.providerId.trim()||typeof r.upstreamId!=='string'||!r.upstreamId.trim()){missingSource++;continue;}
  if(typeof r.athleteId!=='string'||!r.athleteId.trim()||typeof r.eventId!=='string'||!r.eventId.trim()){missingIdentity++;continue;}
  const observed=Date.parse(r.observedAt??'');
  if(!Number.isFinite(observed)||observed>now+30000){invalidTimestamp++;continue;}
  if(now-observed>maxAgeMs){stale++;continue;}
  const key=JSON.stringify([r.providerId,r.upstreamId,r.eventId,r.athleteId,r.kind,r.observedAt,r.marketId??'']);
  if(unique.has(key)){duplicates++;continue;}
  unique.add(key);counts[r.kind]++;
 }
 return {counts,accepted:unique.size,rejected:missingSource+missingIdentity+invalidTimestamp+stale+duplicates,
  missingSource,missingIdentity,invalidTimestamp,stale,duplicates,
  sourceIdentityAuthenticated:false,injuryStatusIndependentlyVerified:false,
  playerStatModelApproved:false,propOddsVerified:false,betRecommendationAuthorized:false};
}


/** Research-only exact-identity context review; provider registration and
 * original-source authentication are deliberately outside this pure function.
 */
export function reviewExactPlayerContext({eventId,athleteId,teamId,records,asOf,maxAgeMs=6*3600000}={}){
 const nonempty=v=>typeof v==='string'&&v.trim().length>0;
 const now=Date.parse(asOf??'');
 if(![eventId,athleteId,teamId].every(nonempty)||!Array.isArray(records)||records.length>500||
    !Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0||maxAgeMs>86400000)
   throw Error('INVALID_EXACT_CONTEXT_INPUT');
 const kinds=['injury','lineup','restriction'];
 const allowed={
  injury:new Set(['AVAILABLE','OUT','QUESTIONABLE','DOUBTFUL','PROBABLE']),
  lineup:new Set(['STARTER','BENCH','INACTIVE']),
  restriction:new Set(['NONE_REPORTED','RESTRICTED'])
 };
 const rejected=[],byKind=Object.fromEntries(kinds.map(k=>[k,[]]));
 for(const r of records){
  if(!r||!kinds.includes(r.kind))continue;
  let reason=null;
  const observed=Date.parse(r.observedAt??'');
  const effective=Date.parse(r.sourceUpdatedAt??'');
  if(r.eventId!==eventId||r.athleteId!==athleteId||r.teamId!==teamId)reason='IDENTITY_MISMATCH';
  else if(!nonempty(r.providerId)||!nonempty(r.upstreamId))reason='MISSING_PROVENANCE';
  else if(!Number.isFinite(observed)||!Number.isFinite(effective)||effective>observed||observed>now)reason='INVALID_TIMESTAMP';
  else if(now-effective>maxAgeMs)reason='STALE_SOURCE';
  else if(!allowed[r.kind].has(r.status))reason='UNKNOWN_STATUS';
  else if(r.kind==='restriction'&&r.status==='RESTRICTED'&&
    (typeof r.minutesLimit!=='number'||!Number.isFinite(r.minutesLimit)||r.minutesLimit<=0||r.minutesLimit>300))reason='INVALID_MINUTES_LIMIT';
  if(reason){rejected.push({kind:r.kind,reason});continue;}
  byKind[r.kind].push(r);
 }
 const fields={};
 for(const kind of kinds){
  const rows=byKind[kind],bySource=new Map();
  for(const r of rows){
   const key=JSON.stringify([r.providerId,r.upstreamId]);
   const previous=bySource.get(key);
   const sig=JSON.stringify([r.status,kind==='restriction'&&r.status==='RESTRICTED'?r.minutesLimit:null]);
   const stamp=Date.parse(r.sourceUpdatedAt);
   if(!previous||stamp>previous.stamp)bySource.set(key,{r,stamp,sig,conflict:false});
   else if(stamp===previous.stamp&&sig!==previous.sig)previous.conflict=true;
  }
  const latest=[...bySource.values()];
  const conflict=latest.some(x=>x.conflict)||new Set(latest.map(x=>x.sig)).size>1;
  const value=latest.length&&!conflict?latest[0].r:null;
  fields[kind]={status:conflict?'CONFLICTING_REPORTS':value?'OBSERVED_REPORT':'MISSING_CURRENT_REPORT',
   reportedStatus:value?.status??null,minutesLimit:kind==='restriction'&&value?.status==='RESTRICTED'?value.minutesLimit:null,
   sourceCount:latest.length};
 }
 const contradiction=(fields.injury.reportedStatus==='OUT'&&fields.lineup.reportedStatus==='STARTER')||
  (fields.injury.reportedStatus==='AVAILABLE'&&fields.lineup.reportedStatus==='INACTIVE');
 const allObserved=kinds.every(k=>fields[k].status==='OBSERVED_REPORT');
 return {eventId,athleteId,teamId,asOf,fields,rejected,
  status:contradiction?'CONFLICTING_CONTEXT':allObserved?'CONTEXT_OBSERVED_RESEARCH_ONLY':'CONTEXT_INCOMPLETE',
  sourceIdentityAuthenticated:false,healthIndependentlyVerified:false,
  modelProbability:null,executableSelection:false};
}
