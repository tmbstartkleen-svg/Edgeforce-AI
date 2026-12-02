import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {scoreboardSource} from './score-source-catalog.mjs';
import {reviewScoreboardState} from './in-game-evidence.mjs';

const id=x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const ms=x=>observedTimestamp(x)?Date.parse(x):null;
const scopeKey=(source,upstream,event)=>JSON.stringify([source,upstream,event]);
const exactTeams=(a,b)=>a.length===2&&b.length===2&&new Set(a).size===2&&new Set(b).size===2&&a.every(x=>b.includes(x));
const activeState=g=>g&&['IN_PROGRESS_REPORTED','BREAK_REPORTED'].includes(g.reportedState);
function parseManifest(raw,now){
 if(typeof raw!=='string'||!raw.length||raw.length>65536)throw Error('INVALID_MAPPING_MANIFEST');
 const manifest=JSON.parse(raw);
 if(manifest?.version!==1||!Array.isArray(manifest.mappings)||manifest.mappings.length>100)throw Error('INVALID_MAPPING_MANIFEST');
 const keys=new Set(),ids=new Set(),reverseKeys=new Set();
 const mappings=[];
 for(const m of manifest.mappings){
  const s=m?.score,o=m?.odds;
  const reviewed=ms(m?.reviewedAt),recorded=ms(m?.recordedAt),expires=ms(m?.expiresAt);
  const scoreStart=ms(s?.startAt),oddsStart=ms(o?.startAt);
  if(!m||!s||!o||m.approved!==true||![m.id,m.reviewer,m.evidenceRef,s.sourceId,s.upstreamId,s.eventId,s.sport,
   o.sourceId,o.upstreamId,o.eventId,o.sport,o.league,o.home,o.away].every(id)||
   !Array.isArray(s.teams)||s.teams.length!==2||!s.teams.every(id)||s.teams[0]===s.teams[1]||
   o.home===o.away||reviewed===null||recorded===null||expires===null||reviewed>recorded||recorded>now||expires<=recorded||
   expires-recorded>30*86400000||scoreStart===null||oddsStart===null||scoreStart!==oddsStart)
   throw Error('INVALID_MAPPING_ENTRY');
  const source=scoreboardSource(s.sport);
  if(source.sourceId!==s.sourceId||source.upstreamId!==s.upstreamId)throw Error('INVALID_SCORE_NAMESPACE');
  const key=scopeKey(o.sourceId,o.upstreamId,o.eventId);
  const scoreKey=scopeKey(s.sourceId,s.upstreamId,s.eventId);
  const reverse=JSON.stringify([o.sourceId,o.upstreamId,scoreKey]);
  // Ambiguous revisions require explicit operator reconciliation, not a tie-break.
  if(ids.has(m.id)||keys.has(key)||reverseKeys.has(reverse))throw Error('AMBIGUOUS_MAPPING_MANIFEST');
  ids.add(m.id);keys.add(key);reverseKeys.add(reverse);
  mappings.push({id:m.id,score:s,odds:o,reviewed,recorded,expires,scoreStart,oddsStart,key,scoreKey});
 }
 return mappings;
}

/** Retrospective source-clock alignment, not a timestamp-certified trading signal.
 * An operator-reviewed manifest is a server configuration assertion, not proof
 * of external identity, reviewer authentication, or historic receipt time.
 * Score team array is explicitly mapped to the odds home/away order.
 */
export function reviewFixtureLinkedMovement({manifest,scoreRows,movement,now=Date.now(),maxLagMs=180000}={}){
 if(!Number.isSafeInteger(now)||now<=0||now>8.64e15||!Number.isInteger(maxLagMs)||maxLagMs<1000||maxLagMs>180000)
  throw Error('INVALID_FIXTURE_LINK_REVIEW');
 const base={mode:'REVIEWED_FIXTURE_COLLECTION_ALIGNMENT',asOf:new Date(now).toISOString(),maxLagMs,
  externallyVerified:false,lookaheadCertified:false,causalityCertified:false,liveOffersCertified:false,executable:false};
 const empty=(status,configuredMappings=0)=>({...base,status,configuredMappings,examinedSeries:0,joinedMarkets:0,withheld:{},rows:[]});
 if(manifest===undefined||manifest===null||manifest==='')return empty('MAPPING_NOT_CONFIGURED');
 let mappings;
 try{mappings=parseManifest(manifest,now)}catch{return empty('MAPPING_MANIFEST_INVALID');}
 if(!mappings.length)return empty('MAPPING_NOT_CONFIGURED');
 if(!Array.isArray(scoreRows)||scoreRows.length>300||!movement||
  movement.mode!=='ARCHIVED_MARKET_MOVEMENT'||movement.status==='TRUNCATED_WINDOW'||
  !Array.isArray(movement.series)||movement.series.length>500||movement.asOf!==base.asOf)
  return empty('ARCHIVES_UNAVAILABLE_OR_TRUNCATED',mappings.length);
 const index=new Map(mappings.map(m=>[m.key,m]));
 const timelines=new Map();
 for(const row of scoreRows){
  const key=scopeKey(row?.source_id,row?.upstream_id,row?.event_id),at=ms(row?.observed_at);
  if(at===null||at>now)continue;
  const byTime=timelines.get(key)||new Map();
  const group=byTime.get(at)||[];group.push(row);byTime.set(at,group);timelines.set(key,byTime);
 }
 const validated=new Map();
 const timelineFor=key=>{
  if(validated.has(key))return validated.get(key);
  const ordered=[...(timelines.get(key)||new Map())].sort((a,b)=>a[0]-b[0]).map(([at,rows])=>{
   const result=reviewScoreboardState(rows,{now,maxRows:300});
   return {at,game:result.games.length===1&&result.excluded===0?result.games[0]:null};
  });
  validated.set(key,ordered);return ordered;
 };
 const rows=[],withheld={};
 const reject=reason=>{withheld[reason]=(withheld[reason]||0)+1};
 for(const series of movement.series){
  const m=index.get(scopeKey(series?.providerId,series?.upstreamId,series?.eventId));
  if(!m){reject('NO_REVIEWED_FIXTURE_MAPPING');continue;}
  const start=ms(series.firstObservedAt),end=ms(series.lastObservedAt);
  if(start===null||end===null||end<=start||end>now||start<m.recorded||now>=m.expires){
   reject('MAPPING_OUTSIDE_REVIEW_WINDOW');continue;
  }
  const f=series.fixtureEvidence;
  if(!f||series.sport!==m.odds.sport||f.league!==m.odds.league||f.home!==m.odds.home||
   f.away!==m.odds.away||ms(f.startAt)!==m.oddsStart){reject('ODDS_FIXTURE_EVIDENCE_MISMATCH');continue;}
  const tape=timelineFor(m.scoreKey);
  const first=tape.filter(x=>x.at<=start).at(-1),last=tape.filter(x=>x.at<=end).at(-1);
  if(!first||!last||first.at===last.at||start-first.at>maxLagMs||end-last.at>maxLagMs){
   reject('INSUFFICIENT_DISTINCT_SCORE_OBSERVATIONS');continue;
  }
  const between=tape.filter(x=>x.at>=first.at&&x.at<=last.at);
  const validGame=g=>activeState(g)&&g.sport===m.score.sport&&ms(g.eventDate)===m.scoreStart&&
   exactTeams(g.teams.map(t=>t.name),m.score.teams)&&g.teams.every(t=>Number.isSafeInteger(t.score)&&t.score>=0);
  if(between.some(x=>!validGame(x.game))){reject('CONFLICT_OR_NON_ACTIVE_SCORE_STATE');continue;}
  if(between.some((x,i)=>i>0&&x.at-between[i-1].at>maxLagMs)){reject('SCORE_COLLECTION_GAP');continue;}
  const scores=g=>m.score.teams.map(name=>g.teams.find(t=>t.name===name).score);
  const scorePairs=between.map(x=>scores(x.game));
  if(scorePairs.some((p,i)=>i>0&&p.some((n,j)=>n<scorePairs[i-1][j]))){reject('SCORE_CORRECTION_OR_RESET');continue;}
  const before=scorePairs[0],after=scorePairs.at(-1);
  rows.push({marketSeriesKey:series.key,mappingId:m.id,scoreSourceId:m.score.sourceId,
   scoreEventId:m.score.eventId,oddsSourceId:m.odds.sourceId,oddsEventId:m.odds.eventId,
   sport:m.odds.sport,bookmaker:series.bookmaker,marketKey:series.marketKey,selection:series.selection,
   teams:[m.odds.home,m.odds.away].map((name,i)=>({name,before:before[i],after:after[i],change:after[i]-before[i]})),
   firstScoreCollectedAt:first.game.observedAt,lastScoreCollectedAt:last.game.observedAt,
   firstQuoteObservedAt:series.firstObservedAt,lastQuoteObservedAt:series.lastObservedAt,
   firstOdds:series.firstOdds,lastOdds:series.latestOdds,movementPp:series.movementPp,
   observationCount:between.length,receiptTimingCertified:false});
 }
 return {...base,status:rows.length?'REVIEWED_REFERENCE_ALIGNMENT':'NO_QUALIFYING_ALIGNMENT',
  configuredMappings:mappings.length,examinedSeries:movement.series.length,joinedMarkets:rows.length,withheld,rows};
}
