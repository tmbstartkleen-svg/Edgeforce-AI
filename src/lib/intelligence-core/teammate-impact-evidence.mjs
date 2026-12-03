/**
 * Descriptive teammate comparison. Absence of a player row is never evidence
 * of absence from a game. Caller must supply explicit participation evidence.
 */
export function compareTeammateHistory({athleteId,teammateId,teamId,stat,rows,asOf}={}){
 const nonempty=v=>typeof v==='string'&&v.trim().length>0;
 const now=Date.parse(asOf??'');
 if(![athleteId,teammateId,teamId,stat].every(nonempty)||athleteId===teammateId||
    !Array.isArray(rows)||rows.length>500||!Number.isFinite(now))throw Error('INVALID_TEAMMATE_HISTORY');
 const events=new Map(),conflicts=new Set(),rejected={};
 const reject=reason=>{rejected[reason]=(rejected[reason]??0)+1;};
 const numeric=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0;
 for(const row of rows){
  if(!row||row.athleteId!==athleteId||row.teammateId!==teammateId||row.teamId!==teamId){
   reject('IDENTITY_MISMATCH');continue;
  }
  const date=Date.parse(row.gameDate??''),observed=Date.parse(row.observedAt??'');
  if(!nonempty(row.eventId)||!Number.isFinite(date)||!Number.isFinite(observed)||date>observed||observed>now){
   reject('INVALID_TEMPORAL_EVIDENCE');continue;
  }
  if(row.completed!==true||row.athleteParticipation!=='PLAYED'||row.teammateRosterConfirmed!==true||
     !['PLAYED','DID_NOT_PLAY'].includes(row.teammateParticipation)||
     !nonempty(row.providerId)||!nonempty(row.upstreamId)||!nonempty(row.participationEvidenceId)){
   reject('PARTICIPATION_NOT_ESTABLISHED');conflicts.add(row.eventId);continue;
  }
  const value=row.stats?.[stat];
  if(!numeric(value)){reject('MISSING_STAT');conflicts.add(row.eventId);continue;}
  const minutes=numeric(row.minutes)&&row.minutes<=300?row.minutes:null;
  const item={date,participation:row.teammateParticipation,value,minutes};
  const previous=events.get(row.eventId);
  if(previous){
   if(JSON.stringify(previous)!==JSON.stringify(item))conflicts.add(row.eventId);
  }else events.set(row.eventId,item);
 }
 const eligible=[...events.entries()].filter(([id])=>!conflicts.has(id)).map(([,r])=>r);
 const summarize=group=>{
  const n=group.length,mins=group.filter(r=>r.minutes!==null);
  return {games:n,mean:n?group.reduce((s,r)=>s+r.value,0)/n:null,
   minutesObserved:mins.length,averageMinutes:n&&mins.length===n?mins.reduce((s,r)=>s+r.minutes,0)/n:null};
 };
 const withTeammate=summarize(eligible.filter(r=>r.participation==='PLAYED'));
 const withoutTeammate=summarize(eligible.filter(r=>r.participation==='DID_NOT_PLAY'));
 const sufficient=withTeammate.games>=10&&withoutTeammate.games>=10;
 return {athleteId,teammateId,teamId,stat,asOf,withTeammate,withoutTeammate,rejected,
  conflictingOrIncompleteEvents:conflicts.size,
  observedMeanDifference:sufficient?withoutTeammate.mean-withTeammate.mean:null,
  status:sufficient?'DESCRIPTIVE_COMPARISON_ONLY':'INSUFFICIENT_COMPARABLE_HISTORY',
  minimumGamesPerGroup:10,causalEffectEstablished:false,
  scheduleCompletenessCertified:false,sourceIdentityAuthenticated:false,
  modelProbability:null,executableSelection:false};
}
