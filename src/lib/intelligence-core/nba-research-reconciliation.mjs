/** Score-only candidate evaluation; no venue settlement, calibrated claim or ledger write. */
import {createHash} from 'node:crypto';
import {readArchivedFixtureEvidence,projectScoreboardFixture} from './archived-fixture-evidence.mjs';
import {runArchivedBasketballResearch} from './archived-basketball-simulation.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const registrations=[{source_id:'espn-scoreboard-nba',upstream_id:'site.api.espn.com',enabled:1}];
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const sha=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const axis=f=>f&&[f.sport,f.leagueId,f.eventId,f.homeId,f.awayId,f.neutral,time(f.startAt)];
const failure=reason=>({status:'BLOCKED',reason,scored:0,brier:null,logLoss:null,actualProfit:null,calibrationEligible:false,executionEligible:false});
function read(row,now){
 const r=readArchivedFixtureEvidence(row,registrations,{now,maxAgeMs:366*86400000});
 if(!r.ok||r.fixture.neutral!==false)return null;
 const p=JSON.parse(row.payload).basketballScoreEvidence;
 if(p?.schema!=='ESPN_BASKETBALL_SCORE_V1'||p.fixture?.catalogSport!=='nba'||!same(axis(r.fixture),axis(projectScoreboardFixture(p.fixture.event,'nba'))))return null;
 return {f:r.fixture,p,observed:time(row.observed_at)};
}
function one(c,archive,resultRows,published,now){
 const eventId=c?.eventId??null,blocked=reason=>({eventId,status:'REJECTED',reason});
 if(!c||c.schema!=='NBA_SCORE_RESEARCH_CANDIDATE_V1')return blocked('INVALID_CANDIDATE');
 const {candidateSha256,...body}=c;
 if(sha(body)!==candidateSha256||c.marketMappingCertified!==false||c.prospectiveTimestampCertified!==false||c.calibrated!==false||c.executionEligible!==false)return blocked('CANDIDATE_INTEGRITY_OR_SCOPE');
 const start=time(c.startAt),issued=time(c.issuedAt),cutoff=time(c.trainingCutoff);
 if(![start,issued,cutoff,published,now].every(Number.isFinite)||!(cutoff<=issued&&issued<=published&&published<start&&published<=now))return blocked('PRESTART_PUBLICATION_NOT_ESTABLISHED');
 const targets=archive.current.rows.filter(x=>x.event_id===eventId);
 if(targets.length!==1||targets[0].payload_hash!==c.targetEvidenceSha256)return blocked('TARGET_EVIDENCE_MISMATCH');
 const target=read(targets[0],cutoff);
 if(!target||time(target.f.startAt)!==start||target.p.status?.name!=='STATUS_SCHEDULED'||target.p.status.completed!==false||target.p.scores!==null)return blocked('TARGET_INVALID');
 const r=runArchivedBasketballResearch({sport:'nba',targetRow:targets[0],historyRows:archive.historyRows,registrations,asOf:c.trainingCutoff,trials:c.trials,seed:c.seed});
 if(r.status!=='ARCHIVED_BASKETBALL_RESEARCH_ONLY')return blocked('REPRODUCTION_BLOCKED');
 const m=r.research,ids=new Set(m.trainingEventIds);
 const training=archive.historyRows.filter(x=>ids.has(x.event_id)).map(x=>({eventId:x.event_id,evidenceSha256:x.payload_hash,observedAt:x.observed_at})).sort((a,b)=>a.eventId.localeCompare(b.eventId));
 const probabilities={HOME:m.frequencies.homeWin.frequency,AWAY:m.frequencies.awayWin.frequency};
 if(training.length!==ids.size||!same(training,c.trainingEvidence)||!same(probabilities,c.scoreOutcomeFrequencies)||!same(m.coverage,c.coverage)||c.modelId!==m.modelId||c.projectedHomeScore!==m.projectedHomeScore||c.projectedAwayScore!==m.projectedAwayScore)return blocked('REPRODUCTION_MISMATCH');
 const matches=resultRows.filter(x=>x?.event_id===eventId);
 const pending=reason=>({eventId,status:'PENDING',reason,candidateSha256});
 if(!matches.length)return pending(now<start?'GAME_NOT_STARTED':'FINAL_NOT_OBSERVED');
 if(matches.length!==1)return blocked('AMBIGUOUS_RESULT');
 const row=matches[0],result=read(row,now);
 if(!result||!same(axis(result.f),axis(target.f)))return blocked('RESULT_FIXTURE_MISMATCH');
 if(result.p.status?.name!=='STATUS_FINAL'||result.p.status.completed!==true)return pending('FINAL_NOT_OBSERVED');
 if(result.observed<=start||result.observed<published||!Array.isArray(result.p.scores)||result.p.scores.length!==2)return blocked('INVALID_FINAL_CHRONOLOGY_OR_SCORE');
 const h=result.p.scores.filter(x=>x?.homeAway==='home'&&x.teamId===target.f.homeId),a=result.p.scores.filter(x=>x?.homeAway==='away'&&x.teamId===target.f.awayId);
 if(h.length!==1||a.length!==1||![h[0],a[0]].every(x=>typeof x.score==='string'&&/^\d{1,3}$/.test(x.score)))return blocked('INVALID_FINAL_SCORE');
 const home=Number(h[0].score),away=Number(a[0].score);
 if(home===away||home>250||away>250)return blocked('INVALID_NBA_FINAL');
 const actual=home>away?'HOME':'AWAY',p=probabilities[actual];
 return {eventId,status:'SCORED_RESEARCH_ONLY',candidateSha256,resultEvidenceSha256:row.payload_hash,resultObservedAt:row.observed_at,actual,brier:(1-p)**2,logLoss:-Math.log(Math.max(1e-15,p)),homeScoreAbsoluteError:Math.abs(home-c.projectedHomeScore),awayScoreAbsoluteError:Math.abs(away-c.projectedAwayScore),totalAbsoluteError:Math.abs(home+away-c.projectedHomeScore-c.projectedAwayScore)};
}
export function reconcileNbaResearch({archive,resultRows,publishedAt,now=Date.now()}={}){
 if(archive?.schema!=='NBA_BOUNDED_HISTORY_CAPTURE_V1'||!Array.isArray(archive.current?.rows)||archive.current.rows.length>100||!Array.isArray(archive.historyRows)||archive.historyRows.length>10000||!Array.isArray(archive.scoreResearchCandidates)||archive.scoreResearchCandidates.length>15||!Array.isArray(resultRows)||resultRows.length>100||!Number.isFinite(time(publishedAt))||!Number.isFinite(now)||time(publishedAt)>now)return failure('INVALID_RECONCILIATION_INPUT');
 const ids=archive.scoreResearchCandidates.map(x=>x?.eventId);
 if(new Set(ids).size!==ids.length)return failure('DUPLICATE_CANDIDATES');
 const results=archive.scoreResearchCandidates.map(c=>one(c,archive,resultRows,time(publishedAt),now));
 const scored=results.filter(x=>x.status==='SCORED_RESEARCH_ONLY'),mean=k=>scored.length?scored.reduce((s,x)=>s+x[k],0)/scored.length:null;
 return {status:'SCORE_CANDIDATE_RECONCILIATION_ONLY',candidates:results.length,scored:scored.length,pending:results.filter(x=>x.status==='PENDING').length,rejected:results.filter(x=>x.status==='REJECTED').length,brier:mean('brier'),logLoss:mean('logLoss'),homeScoreMae:mean('homeScoreAbsoluteError'),awayScoreMae:mean('awayScoreAbsoluteError'),totalMae:mean('totalAbsoluteError'),results,publicationMetadataCertified:false,sourceAuthenticityCertified:false,venueSettlementCertified:false,actualProfit:null,roi:null,calibrationEligible:false,executionEligible:false};
}
