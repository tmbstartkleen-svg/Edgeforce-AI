/** Bounded historical acquisition; timestamps are receipt times, never backdated. */
import {createHash} from 'node:crypto';
import {completedEasternDates,probeBasketballSource} from './basketball-source-probe.mjs';
import {readArchivedFixtureEvidence} from './archived-fixture-evidence.mjs';
import {runArchivedBasketballResearch} from './archived-basketball-simulation.mjs';
const registrations=[{source_id:'espn-scoreboard-nba',upstream_id:'site.api.espn.com',enabled:1}];
export async function captureBasketballHistory({days=28,clock=Date.now,fetchImpl=fetch}={}){
 const started=clock(),dates=completedEasternDates(started,days),captures=[],rowsById=new Map(),conflicts=new Set();
 let stopped=null,attempts=0,duplicateRows=0;
 for(const date of dates){
  const result=await probeBasketballSource({requestedDate:date,clock,fetchImpl});
  attempts+=result.externalRequestAttempts??0;
  const {rows,...summary}=result;captures.push(summary);
  for(const row of rows){
   const evidence=readArchivedFixtureEvidence(row,registrations,{now:clock()});
   if(!evidence.ok||JSON.parse(row.payload).basketballScoreEvidence?.status?.completed!==true)continue;
   const previous=rowsById.get(row.event_id);
   if(previous){
    duplicateRows++;
    if(previous.payload_hash!==row.payload_hash)conflicts.add(row.event_id);
   }else rowsById.set(row.event_id,row);
  }
  if(['HTTP_429','HTTP_403','HTTP_401','CAPTURE_FAILED','DATE_OUTSIDE_BOUNDED_WINDOW'].includes(result.reason)){stopped=result.reason;break;}
 }
 const historyRows=[...rowsById].filter(([id])=>!conflicts.has(id)).map(([,row])=>row);
 let current=null,simulations=[],scoreResearchCandidates=[];
 // One further request for a fresh current-date target, only if the historical source did not throttle.
 if(!stopped){
  current=await probeBasketballSource({clock,fetchImpl});attempts+=current.externalRequestAttempts??0;
  const asOf=new Date(clock()).toISOString();
  for(const row of current.rows.slice(0,15)){
   if(JSON.parse(row.payload).basketballScoreEvidence?.status?.completed!==false)continue;
   const r=runArchivedBasketballResearch({sport:'nba',targetRow:row,historyRows,registrations,asOf,seed:23,trials:10000});
   const research=r.research;
   const coverage=research?.coverage??(research?.status==='BLOCKED'&&Number.isInteger(research.leagueGames)?Object.fromEntries(['leagueGames','homeTeamHomeGames','awayTeamAwayGames','rejected','duplicates','conflictingEvents','effectiveScorePairs'].filter(k=>Object.hasOwn(research,k)).map(k=>[k,research[k]])):null);
   simulations.push({eventId:row.event_id,status:r.status,reason:r.reason??null,coverage,completedTrials:research?.completedTrials??0,calibrated:false,executionEligible:false});
   if(r.status!=='ARCHIVED_BASKETBALL_RESEARCH_ONLY')continue;
   const issued=clock(),startAt=JSON.parse(row.payload).fixtureIdentityEvidence.event.date;
   if(!Number.isFinite(issued)||issued<Date.parse(asOf)||issued>=Date.parse(startAt))continue;
   const ids=new Set(research.trainingEventIds),training=historyRows.filter(x=>ids.has(x.event_id)).map(x=>({eventId:x.event_id,evidenceSha256:x.payload_hash,observedAt:x.observed_at})).sort((a,b)=>a.eventId.localeCompare(b.eventId));
   if(training.length!==ids.size||training.some(x=>Date.parse(x.observedAt)>Date.parse(asOf)))continue;
   const h=research.frequencies.homeWin.frequency,a=research.frequencies.awayWin.frequency;
   if(!Number.isFinite(h)||!Number.isFinite(a)||h<0||a<0||Math.abs(h+a-1)>1e-9)continue;
   const candidate={schema:'NBA_SCORE_RESEARCH_CANDIDATE_V1',eventId:row.event_id,startAt,issuedAt:new Date(issued).toISOString(),trainingCutoff:asOf,targetEvidenceSha256:row.payload_hash,trainingEvidence:training,modelId:research.modelId,seed:research.seed,trials:research.completedTrials,scoreOutcomeFrequencies:{HOME:h,AWAY:a},projectedHomeScore:research.projectedHomeScore,projectedAwayScore:research.projectedAwayScore,coverage,completionTimeBasis:r.completionTimeBasis,clockAuthority:'CI_RUNNER_CLOCK_UNCERTIFIED',marketMappingCertified:false,prospectiveTimestampCertified:false,calibrated:false,executionEligible:false};
   scoreResearchCandidates.push({...candidate,candidateSha256:createHash('sha256').update(JSON.stringify(candidate),'utf8').digest('hex')});
  }
 }
 return {schema:'NBA_BOUNDED_HISTORY_CAPTURE_V1',status:historyRows.length?'HISTORICAL_RESEARCH_EVIDENCE_ONLY':'BLOCKED',requestedDates:dates,attemptedDates:captures.length,externalRequestAttempts:attempts,automaticRetries:0,paidOddsApiRequests:0,databaseWrites:0,stoppedReason:stopped,captures,historyRows,distinctFinalEvents:historyRows.length,duplicateRows,conflictingEvents:conflicts.size,current,simulations,scoreResearchCandidates,successfulResearchRuns:simulations.filter(r=>r.status==='ARCHIVED_BASKETBALL_RESEARCH_ONLY').length,receiptTimeBasis:'ACTUAL_COLLECTION_TIME_NOT_HISTORICAL_AS_OF',historicalBacktestEligible:false,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,calibrationEligible:false,executionEligible:false};
}
