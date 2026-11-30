/** Canonical ESPN fixture projection and stored-observation integrity checks.
 * Source registration and payload hashes do not prove upstream authenticity.
 * No external requests, settlement certification or signal promotion.
 */
import {createHash} from 'node:crypto';
import {scoreboardSource} from './score-source-catalog.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const identity=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const digest=x=>createHash('sha256').update(x,'utf8').digest('hex');
const leagueBySport=Object.freeze({nfl:'nfl',ncaaf:'college-football',nba:'nba',ncaab:'mens-college-basketball',wnba:'wnba',mlb:'mlb',nhl:'nhl','soccer-epl':'eng.1'});
const familyBySport=Object.freeze({nfl:'american-football',ncaaf:'american-football',nba:'basketball',ncaab:'basketball',wnba:'basketball',mlb:'baseball',nhl:'ice-hockey','soccer-epl':'soccer'});
export function projectScoreboardFixture(event,sport){
 return projectFixture(event,sport,false);
}
function projectFixture(event,sport,allowMissingEplVenue){
 if(!Object.hasOwn(leagueBySport,sport)||!event||!identity(event.id)||!observedTimestamp(event.date))return null;
 const competitions=event.competitions;
 if(!Array.isArray(competitions)||competitions.length!==1)return null;
 const c=competitions[0],teams=c?.competitors;
 if(!Array.isArray(teams)||teams.length!==2)return null;
 const missingEplVenue=allowMissingEplVenue&&sport==='soccer-epl'&&!Object.hasOwn(c,'neutralSite');
 if(typeof c.neutralSite!=='boolean'&&!missingEplVenue)return null;
 const home=teams.filter(t=>t?.homeAway==='home'),away=teams.filter(t=>t?.homeAway==='away');
 if(home.length!==1||away.length!==1||!identity(home[0]?.team?.id)||!identity(away[0]?.team?.id)||home[0].team.id===away[0].team.id)return null;
 return {sport:familyBySport[sport],leagueId:leagueBySport[sport],eventId:event.id,homeId:home[0].team.id,awayId:away[0].team.id,neutral:c.neutralSite,startAt:event.date};
}
export function readArchivedFixtureEvidence(row,registrations,{now=Date.now(),maxAgeMs=86400000}={}){
 const fail=reason=>({ok:false,reason,fixture:null,payloadIntegrityVerified:false,sourceAuthenticityCertified:false,settlementEquivalenceCertified:false});
 if(!row||!Array.isArray(registrations)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)return fail('INVALID_ARCHIVE_INPUT');
 if(row.observation_kind!=='score'||!identity(row.event_id)||!observedTimestamp(row.observed_at)||typeof row.payload!=='string'||Buffer.byteLength(row.payload,'utf8')>32768)return fail('INVALID_OBSERVATION');
 const age=now-Date.parse(row.observed_at);
 if(age<0||age>maxAgeMs)return fail('STALE_OR_FUTURE_OBSERVATION');
 if(!registrations.some(s=>s?.enabled===1&&s.source_id===row.source_id&&s.upstream_id===row.upstream_id))return fail('UNAPPROVED_SOURCE');
 if(digest(row.payload)!==row.payload_hash)return fail('PAYLOAD_HASH_MISMATCH');
 let payload;try{payload=JSON.parse(row.payload)}catch{return fail('INVALID_PAYLOAD_JSON')}
 const projection=payload?.fixtureIdentityEvidence;
 if(!projection||projection.schema!=='ESPN_FIXTURE_PROJECTION_V1')return fail('FIXTURE_PROJECTION_MISSING');
 let source;try{source=scoreboardSource(projection.catalogSport)}catch{return fail('UNAPPROVED_SPORT')}
 if(source.sourceId!==row.source_id||source.upstreamId!==row.upstream_id)return fail('SOURCE_SPORT_MISMATCH');
 const fixture=projectScoreboardFixture(projection.event,projection.catalogSport);
 if(!fixture||fixture.eventId!==row.event_id)return fail('FIXTURE_IDENTITY_MISMATCH');
 return {ok:true,reason:'ARCHIVED_FIXTURE_PAYLOAD_HASH_VERIFIED',fixture,fixtureEvidenceSha256:row.payload_hash,sourceId:row.source_id,upstreamId:row.upstream_id,collectionTime:row.observed_at,payloadIntegrityVerified:true,sourceAuthenticityCertified:false,settlementEquivalenceCertified:false};
}
/** Store only exact source fields needed to reproduce the projection. */
export function buildFixtureIdentityEvidence(event,catalogSport,{allowMissingEplVenue=false}={}){
 if(!projectFixture(event,catalogSport,allowMissingEplVenue))return null;
 const c=event.competitions[0];
 return {schema:'ESPN_FIXTURE_PROJECTION_V1',catalogSport,event:{id:event.id,date:event.date,competitions:[{...(Object.hasOwn(c,'neutralSite')?{neutralSite:c.neutralSite}:{}),competitors:c.competitors.map(t=>({homeAway:t.homeAway,team:{id:t.team.id}}))}]}};
}

/** Preserve explicit source status and oriented scores for the basketball-only bridge. */
export function buildBasketballScoreEvidence(event,sport){
 if(!['nba','wnba','ncaab'].includes(sport))return null;
 const fixture=buildFixtureIdentityEvidence(event,sport),status=event?.status?.type;
 if(!fixture||!status||typeof status.completed!=='boolean'||!['STATUS_FINAL','STATUS_SCHEDULED'].includes(status.name)||status.completed!==(status.name==='STATUS_FINAL'))return null;
 const competitors=event.competitions[0].competitors;
 if(status.completed&&!competitors.every(t=>typeof t.score==='string'&&/^\d{1,3}$/.test(t.score)))return null;
 return {schema:'ESPN_BASKETBALL_SCORE_V1',fixture,status:{name:status.name,completed:status.completed},scores:status.completed?competitors.map(t=>({homeAway:t.homeAway,teamId:t.team.id,score:t.score})):null};
}
