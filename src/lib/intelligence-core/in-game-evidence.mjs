import {createHash} from 'node:crypto';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {scoreSports,scoreboardSource} from './score-source-catalog.mjs';
import {canonicalMarketIdentity} from './market-identity-and-movement.mjs';

const validId=x=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const time=x=>observedTimestamp(x)?Date.parse(x):null;
const states=new Map([
 ['STATUS_IN_PROGRESS','IN_PROGRESS_REPORTED'],['STATUS_HALFTIME','BREAK_REPORTED'],
 ['STATUS_END_PERIOD','BREAK_REPORTED'],['STATUS_FINAL','FINAL_REPORTED'],
 ['STATUS_FULL_TIME','FINAL_REPORTED'],['STATUS_FINAL_OVERTIME','FINAL_REPORTED'],
 ['STATUS_SCHEDULED','SCHEDULED_REPORTED'],['STATUS_DELAYED','INTERRUPTED_REPORTED'],
 ['STATUS_POSTPONED','INTERRUPTED_REPORTED'],['STATUS_CANCELED','INTERRUPTED_REPORTED'],
 ['STATUS_SUSPENDED','INTERRUPTED_REPORTED']
]);
const catalog=new Map(scoreSports.map(x=>{const s=scoreboardSource(x.id);return [s.sourceId,s]}));
const teamScore=x=>typeof x==='string'&&/^\d{1,3}$/.test(x)?Number(x):null;

/** Source-scoped scoreboard observations only. The observed time is collector
 * time, not the time of a goal, scoring play, or independently verified live state.
 * Never treats a schedule or odds observation as a live game. */
export function reviewScoreboardState(rows,{now=Date.now(),maxRows=300,freshMs=180000}={}){
 if(!Array.isArray(rows)||!Number.isSafeInteger(now)||now<=0||now>8.64e15||
  !Number.isInteger(maxRows)||maxRows<1||maxRows>500||
  !Number.isInteger(freshMs)||freshMs<1000||freshMs>600000)throw Error('INVALID_SCOREBOARD_REVIEW');
 const base={mode:'ARCHIVED_SCOREBOARD_STATE',asOf:new Date(now).toISOString(),freshMs,
  classification:'SCORES_NOT_ODDS',sourceTimeBasis:'COLLECTOR_OBSERVATION_TIME',
  liveCoverageCertified:false,executable:false,rowsRead:rows.length};
 if(rows.length>maxRows)return {...base,status:'TRUNCATED_WINDOW',games:[],excluded:0,conflicts:0,rejectionReasons:{}};
 const groups=new Map(),rejectionReasons={};
 const reject=k=>{rejectionReasons[k]=(rejectionReasons[k]||0)+1};
 for(const row of rows){
  const source=catalog.get(row?.source_id);
  const observed=time(row?.observed_at);
  if(!source||row.upstream_id!==source.upstreamId||!validId(row.event_id)||
   row.source_enabled!==1||row.source_type!=='scoreboard'||row.observation_kind!=='score'||
   observed===null||observed>now||now-observed>86400000){reject('UNAPPROVED_OR_INVALID_SCORE_ROW');continue;}
  const key=JSON.stringify([source.sourceId,source.upstreamId,row.event_id]);
  const old=groups.get(key);
  if(!old||observed>old.observed)groups.set(key,{source,observed,rows:[row]});
  else if(observed===old.observed)old.rows.push(row);
 }
 const games=[];let conflicts=0;
 for(const [key,group] of groups){
  const normalized=[];
  for(const row of group.rows){
   if(typeof row.payload!=='string'||row.payload.length>32768||
    typeof row.payload_hash!=='string'||createHash('sha256').update(row.payload).digest('hex')!==row.payload_hash){
    reject('SCORE_PAYLOAD_HASH_MISMATCH');continue;
   }
   let p;
   try{p=JSON.parse(row.payload)}catch{reject('INVALID_SCORE_PAYLOAD');continue;}
   const sport=typeof p?.sport==='string'?p.sport.toLowerCase():'';
   if(!p||sport!==group.source.sport||!(p.sourceEventId||p.eventId)||
    (p.sourceEventId!==undefined&&p.sourceEventId!==row.event_id)||(p.eventId!==undefined&&p.eventId!==row.event_id)||
    !Array.isArray(p.teams)||p.teams.length!==2||
    !(p.observationTimeIsCollectionTime===true||
      (p.source==='ESPN_PUBLIC_SCOREBOARD'&&time(p.observedAt)===group.observed))){
    reject('SCORE_PAYLOAD_IDENTITY_MISMATCH');continue;
   }
   const teams=p.teams.map(t=>({name:t?.name??t?.team,score:teamScore(t?.score)}));
   if(teams.some(t=>!validId(t.name))||teams[0].name===teams[1].name){reject('INVALID_SCORE_TEAMS');continue;}
   const reportedState=states.get(p.status)||'UNKNOWN_REPORTED';
   if(['IN_PROGRESS_REPORTED','BREAK_REPORTED','FINAL_REPORTED'].includes(reportedState)&&teams.some(t=>t.score===null)){
    reject('REPORTED_GAME_STATE_WITHOUT_SCORES');continue;
   }
   const eventDate=time(p.eventDate);
   normalized.push({key,sourceId:row.source_id,upstreamId:row.upstream_id,eventId:row.event_id,
    sport:group.source.sport,league:group.source.label,eventDate:eventDate===null?null:new Date(eventDate).toISOString(),
    teams:reportedState==='SCHEDULED_REPORTED'?teams.map(t=>({...t,score:null})):teams,
    reportedState,rawStatus:typeof p.status==='string'?p.status.slice(0,100):null,
    observedAt:new Date(group.observed).toISOString(),ageMs:now-group.observed,
    freshness:now-group.observed<=freshMs?'RECENT_COLLECTION':'STALE_COLLECTION',
    currentGameStateCertified:false});
  }
  // No older price or score fallback if the latest evidence is corrupt or conflicted.
  if(normalized.length!==group.rows.length)continue;
  if(new Set(normalized.map(x=>JSON.stringify(x))).size!==1){conflicts++;reject('CONFLICTING_LATEST_SCORE_STATE');continue;}
  games.push(normalized[0]);
 }
 games.sort((a,b)=>b.observedAt.localeCompare(a.observedAt)||a.key.localeCompare(b.key));
 return {...base,status:games.length?'REFERENCE_SCORE_STATES':'NO_ACCEPTED_SCORE_STATES',
  games,excluded:Object.values(rejectionReasons).reduce((a,b)=>a+b,0),conflicts,rejectionReasons};
}

/** Compare actual stored quote movements within each exact market, provider and book.
 * Reuse validated archive quotes; no cross-provider event-ID inference. */
export function reviewArchivedPriceMovement(quotes,{now=Date.now(),maxRows=500}={}){
 if(!Array.isArray(quotes)||!Number.isSafeInteger(now)||now<=0||!Number.isInteger(maxRows)||maxRows<1||maxRows>500)
  throw Error('INVALID_MOVEMENT_REVIEW');
 const base={mode:'ARCHIVED_MARKET_MOVEMENT',asOf:new Date(now).toISOString(),rowsRead:quotes.length,
  fixtureMappingStatus:'NO_APPROVED_CROSS_PROVIDER_MAPPING',liveOffersCertified:false,executable:false};
 if(quotes.length>maxRows)return {...base,status:'TRUNCATED_WINDOW',series:[],conflicts:0};
 const groups=new Map();
 const implied=a=>a>0?100/(a+100):-a/(-a+100);
 for(const q of quotes){
  if(!q||q.venueType!=='SPORTSBOOK'||q.side!=='BACK'||
   ![q.eventId,q.marketKey,q.settlementKey,q.selection,q.bookmaker,q.providerId,q.upstreamId,q.currency].every(validId)||
   !Array.isArray(q.outcomes)||![2,3].includes(q.outcomes.length)||!q.outcomes.every(validId)||new Set(q.outcomes).size!==q.outcomes.length||!q.outcomes.includes(q.selection)||
   !Number.isSafeInteger(q.observedAt)||q.observedAt>now||now-q.observedAt>1200000||
   !Number.isSafeInteger(q.odds)||Math.abs(q.odds)<100||Math.abs(q.odds)>1000000)continue;
  const identity=canonicalMarketIdentity(q);
  if(!identity.ok)continue;
  const key=JSON.stringify([identity.identity,q.sport??null,q.currency,[...q.outcomes].sort(),q.selection,q.bookmaker.toLowerCase(),q.providerId,q.upstreamId]);
  const group=groups.get(key)||[];group.push(q);groups.set(key,group);
 }
 const series=[];let conflicts=0;
 for(const [key,group] of groups){
  const times=new Map();
  for(const q of group){
   const prices=times.get(q.observedAt)||new Set();prices.add(q.odds);times.set(q.observedAt,prices);
  }
  if([...times.values()].some(p=>p.size!==1)){conflicts++;continue;}
  const ordered=[...times.entries()].sort((a,b)=>a[0]-b[0]);
  if(ordered.length<2)continue;
  const q=group[0],first=ordered[0],last=ordered[ordered.length-1],opening=[...first[1]][0],latest=[...last[1]][0];
  const fixtures=group.map(row=>{
   const p=row.fixtureEvidence,start=time(p?.startAt);
   if(!p||![p.league,p.home,p.away].every(validId)||p.home===p.away||start===null||
    !Number.isSafeInteger(row.eventStartTime)||row.eventStartTime!==start)return null;
   return {league:p.league,home:p.home,away:p.away,startAt:new Date(start).toISOString()};
  });
  const fixtureEvidence=fixtures.every(Boolean)&&new Set(fixtures.map(x=>JSON.stringify(x))).size===1?fixtures[0]:null;
  series.push({key,eventId:q.eventId,marketKey:q.marketKey,settlementKey:q.settlementKey,sport:q.sport??null,
   currency:q.currency,selection:q.selection,bookmaker:q.bookmaker,providerId:q.providerId,upstreamId:q.upstreamId,fixtureEvidence,
   lineKey:q.lineKey??null,periodKey:q.periodKey??null,playerId:q.playerId??null,statKey:q.statKey??null,
   observations:ordered.length,firstObservedAt:new Date(first[0]).toISOString(),lastObservedAt:new Date(last[0]).toISOString(),
   firstOdds:opening,latestOdds:latest,movementPp:100*(implied(latest)-implied(opening)),gameStateJoined:false});
 }
 series.sort((a,b)=>Math.abs(b.movementPp)-Math.abs(a.movementPp)||a.key.localeCompare(b.key));
 return {...base,status:series.length?'REFERENCE_MOVEMENT_ONLY':'NO_ACCEPTED_MOVEMENT',series,conflicts};
}
