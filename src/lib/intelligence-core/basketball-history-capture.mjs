/** Bounded historical acquisition; timestamps are receipt times, never backdated. */
import {completedEasternDates,probeBasketballSource} from './basketball-source-probe.mjs';
import {readArchivedFixtureEvidence} from './archived-fixture-evidence.mjs';
import {runArchivedBasketballResearch} from './archived-basketball-simulation.mjs';
const registrations=[{source_id:'espn-scoreboard-nba',upstream_id:'site.api.espn.com',enabled:1}];
export async function captureBasketballHistory({days=14,clock=Date.now,fetchImpl=fetch}={}){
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
 let current=null,simulations=[];
 // One further request for a fresh current-date target, only if the historical source did not throttle.
 if(!stopped){
  current=await probeBasketballSource({clock,fetchImpl});attempts+=current.externalRequestAttempts??0;
  const asOf=new Date(clock()).toISOString();
  for(const row of current.rows.slice(0,15)){
   if(JSON.parse(row.payload).basketballScoreEvidence?.status?.completed!==false)continue;
   const r=runArchivedBasketballResearch({sport:'nba',targetRow:row,historyRows,registrations,asOf,seed:23,trials:10000});
   // Retain research coverage and status, not betting picks or market forecasts.
   simulations.push({eventId:row.event_id,status:r.status,reason:r.reason??null,coverage:r.research?.coverage??null,completedTrials:r.research?.completedTrials??0,calibrated:false,executionEligible:false});
  }
 }
 return {schema:'NBA_BOUNDED_HISTORY_CAPTURE_V1',status:historyRows.length?'HISTORICAL_RESEARCH_EVIDENCE_ONLY':'BLOCKED',requestedDates:dates,attemptedDates:captures.length,externalRequestAttempts:attempts,automaticRetries:0,paidOddsApiRequests:0,databaseWrites:0,stoppedReason:stopped,captures,historyRows,distinctFinalEvents:historyRows.length,duplicateRows,conflictingEvents:conflicts.size,current,simulations,successfulResearchRuns:simulations.filter(r=>r.status==='ARCHIVED_BASKETBALL_RESEARCH_ONLY').length,receiptTimeBasis:'ACTUAL_COLLECTION_TIME_NOT_HISTORICAL_AS_OF',historicalBacktestEligible:false,sourceAuthenticityCertified:false,sourceUsageRightsCertified:false,calibrationEligible:false,executionEligible:false};
}
