import {normalizeScopedInjuryReports} from './scoped-player-injury.mjs';
import type {RawIntelligenceObservation} from './warehouse';
import {appendIntelligenceObservations} from './warehouse';

/** No ingestion timestamps or generated fixture IDs. */
export function injuryObservations(payload:unknown,providerId:string,now=Date.now()):RawIntelligenceObservation[]{
 return normalizeScopedInjuryReports(payload,providerId,now).map(report=>{
  const timestamp=Date.parse(report.observedAt);
  return {provider:providerId,upstreamId:providerId,eventId:report.eventId,observedAt:timestamp,kind:'injury' as const,
   value:{...report,reportedAt:report.observedAt}};
 }).filter(row=>!(row.observedAt>now));
}
export async function mirrorInjuryReports(
 payload:unknown,providerId:string|undefined,degraded:boolean
){
 if(process.env.INTELLIGENCE_WAREHOUSE_INJURY_MIRROR!=='true')return {status:'DISABLED'};
 if(!providerId||degraded)return {status:'UNVERIFIED'};
 const observations=injuryObservations(payload,providerId);
 if(!observations.length)return {status:'NO_SOURCE_DATED_REPORTS'};
 const report=await appendIntelligenceObservations(observations);
 return {status:'RECORDED',...report};
}
