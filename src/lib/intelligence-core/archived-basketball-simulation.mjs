/** Offline archive-to-independent score research. No provider calls or forecast admission. */
import {readArchivedFixtureEvidence,projectScoreboardFixture} from './archived-fixture-evidence.mjs';
import {scoreboardSource} from './score-source-catalog.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {runIndependentScoreResearch} from './independent-score-research.mjs';
const t=x=>observedTimestamp(x)?Date.parse(x):NaN;
const scope='FULL_GAME_INCLUDING_OVERTIME';
const fail=(reason,detail={})=>({status:'BLOCKED',reason,...detail,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,executionEligible:false});
const axis=x=>JSON.stringify([x.sport,x.leagueId,x.eventId,x.homeId,x.awayId,x.neutral,new Date(t(x.startAt)).toISOString()]);
function project(row,registrations,sport,cutoff){
 const observed=t(row?.observed_at);
 if(!Number.isFinite(observed)||observed>cutoff)return null;
 const a=readArchivedFixtureEvidence(row,registrations,{now:cutoff,maxAgeMs:366*86400000});
 if(!a.ok||!a.fixture||a.fixture.neutral!==false)return null;
 const p=JSON.parse(row.payload).basketballScoreEvidence;
 const source=scoreboardSource(sport);
 if(!p||p.schema!=='ESPN_BASKETBALL_SCORE_V1'||p.fixture?.schema!=='ESPN_FIXTURE_PROJECTION_V1'||p.fixture.catalogSport!==sport||a.sourceId!==source.sourceId||a.upstreamId!==source.upstreamId)return null;
 const b=projectScoreboardFixture(p.fixture.event,sport);
 if(!b||axis(b)!==axis(a.fixture))return null;
 const status=p.status;
 const fixture={providerId:a.sourceId,sport,leagueId:b.leagueId,eventId:b.eventId,homeId:b.homeId,awayId:b.awayId,neutralSite:false,scope,startAt:new Date(t(b.startAt)).toISOString()};
 if(status?.name==='STATUS_SCHEDULED'&&status.completed===false&&p.scores===null&&observed<t(b.startAt))return {kind:'SCHEDULED',fixture,observed,evidenceSha256:a.fixtureEvidenceSha256};
 if(status?.name!=='STATUS_FINAL'||status.completed!==true||observed<=t(b.startAt)||!Array.isArray(p.scores)||p.scores.length!==2)return null;
 const home=p.scores.filter(x=>x?.homeAway==='home'&&x.teamId===b.homeId),away=p.scores.filter(x=>x?.homeAway==='away'&&x.teamId===b.awayId);
 if(home.length!==1||away.length!==1||![home[0],away[0]].every(x=>typeof x.score==='string'&&/^\d{1,3}$/.test(x.score)))return null;
 const homeScore=Number(home[0].score),awayScore=Number(away[0].score);
 if(homeScore===awayScore)return null;
 // Actual completion timestamp is not provided. The earliest final observation is a
 // conservative upper bound, not a source-reported finish time.
 return {kind:'FINAL',fixture,observed,homeScore,awayScore,evidenceSha256:a.fixtureEvidenceSha256};
}
export function runArchivedBasketballResearch({sport,targetRow,historyRows,registrations,asOf,trials=10000,seed=1}={}){
 const cutoff=t(asOf);
 if(!['nba','wnba','ncaab'].includes(sport)||!Number.isFinite(cutoff)||!Array.isArray(historyRows)||historyRows.length>10000||!Array.isArray(registrations))return fail('INVALID_ARCHIVE_RESEARCH_CONFIGURATION');
 const target=project(targetRow,registrations,sport,cutoff);
 if(!target||target.kind!=='SCHEDULED'||cutoff>=t(target.fixture.startAt)||cutoff-target.observed>3600000)return fail('FRESH_EXPLICIT_SCHEDULE_REQUIRED');
 const groups=new Map(),conflicts=new Set();let rejected=0;
 for(const row of historyRows){
  const r=project(row,registrations,sport,cutoff);
  if(!r||r.kind!=='FINAL'||r.fixture.eventId===target.fixture.eventId){rejected++;continue;}
  const id=r.fixture.eventId,signature=JSON.stringify([r.fixture,r.homeScore,r.awayScore]),previous=groups.get(id);
  if(previous&&previous.signature!==signature){conflicts.add(id);continue;}
  if(!previous||r.observed<previous.r.observed||(r.observed===previous.r.observed&&r.evidenceSha256<previous.r.evidenceSha256))groups.set(id,{signature,r});
 }
 const history=[...groups].filter(([id])=>!conflicts.has(id)).map(([,v])=>({...v.r.fixture,completed:true,completedAt:new Date(v.r.observed).toISOString(),observedAt:new Date(v.r.observed).toISOString(),homeScore:v.r.homeScore,awayScore:v.r.awayScore,evidenceSha256:v.r.evidenceSha256}));
 const research=runIndependentScoreResearch({fixture:target.fixture,history,asOf,trials,seed});
 return {status:research.status==='BLOCKED'?'BLOCKED':'ARCHIVED_BASKETBALL_RESEARCH_ONLY',reason:research.reason??null,sport,targetEvidenceSha256:target.evidenceSha256,acceptedFinalEvents:history.length,rejectedRows:rejected,conflictingEvents:conflicts.size,completionTimeBasis:'EARLIEST_OBSERVED_FINAL_UPPER_BOUND',archiveCoverageComplete:false,research,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,executionEligible:false};
}
