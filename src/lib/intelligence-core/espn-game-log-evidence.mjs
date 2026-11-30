import {finiteStat} from './recent-player-history.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';
/**
 * ESPN public game-log observations are a source input, not a betting forecast.
 * A fetch timestamp is recorded as a fetch timestamp, never game completion time.
 * Completion and source URL must be explicitly present in the upstream event.
 */
export function normalizeEspnGameLogEvidence({ athleteId, payload, observedAt } = {}) {
 if (typeof athleteId !== 'string' || !athleteId.trim() ||
     !observedTimestamp(observedAt) ||
     !payload || typeof payload !== 'object') throw new TypeError('INVALID_ESPN_EVIDENCE_INPUT');
 const names=Array.isArray(payload.names)?payload.names:[];
 const meta=payload.events && typeof payload.events==='object' && !Array.isArray(payload.events) ?payload.events:{};
 const rows=[];
 const excluded=[];
 const collections=Array.isArray(payload.seasonTypes)
  ? payload.seasonTypes.flatMap(s=>Array.isArray(s?.categories)?s.categories:[])
      .flatMap(c=>Array.isArray(c?.events)?c.events:[])
  : Array.isArray(payload.events)?payload.events:[];
 const seen=new Map();
 const conflicts=new Set();
 for(const row of collections) {
  const eventId=String(row?.eventId??row?.id??'').trim();
  const detail=meta[eventId]??{};
  const date=detail.gameDate??detail.date??row?.date;
  const completionFlags=[detail?.status?.type?.completed,row?.status?.type?.completed];
  const completed=completionFlags.includes(true)&&!completionFlags.includes(false);
  const links=[...(Array.isArray(detail.links)?detail.links:[]),...(Array.isArray(row?.links)?row.links:[])];
  const sourceUrl=links.map(l=>l?.href).find(h=>{try{const u=new URL(h);return u.protocol==='https:'&&['espn.com','www.espn.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&u.pathname.split('/').includes(eventId);}catch{return false;}})??null;
  const stats=Object.create(null);
  const statKeys=new Set();
  let ambiguousStats=false;
  const values=Array.isArray(row?.stats)?row.stats:[];
  names.forEach((name,i)=>{
   const v=values[i];
   const n=finiteStat(v);
   if(typeof name!=='string'||!name.trim())return;
   const key=name.toLowerCase().replace(/[^a-z0-9]/g,'');
   if(!key||statKeys.has(key)){ambiguousStats=true;return;}
   statKeys.add(key);
   if(n!==undefined)stats[name]=n;
  });
  let reason=null;
  if(!/^\d{1,16}$/.test(eventId)) reason='MISSING_OR_DUPLICATE_EVENT';
  else if(!observedTimestamp(date)||Date.parse(date)>Date.parse(observedAt)) reason='MISSING_GAME_DATE';
  else if(!completed) reason='COMPLETION_UNVERIFIED';
  else if(!sourceUrl) reason='SOURCE_URL_UNVERIFIED';
  else if(ambiguousStats||!Object.keys(stats).length) reason='STATS_UNAVAILABLE';
  if(reason){excluded.push({eventId:eventId||null,reason});if(eventId)conflicts.add(eventId);continue;}
  const record={playerId:athleteId,eventId,upstreamId:'espn-public-gamelog',date:new Date(date).toISOString(),completed:true,stats:{...stats},observedAt,sourceUrl};
  if(seen.has(eventId)){if(JSON.stringify(seen.get(eventId))!==JSON.stringify(record)){conflicts.add(eventId);excluded.push({eventId,reason:'CONFLICTING_EVENT_RECORDS'});}continue;}
  seen.set(eventId,record);rows.push(record);
 }
 return {rows:rows.filter(r=>!conflicts.has(r.eventId)),excluded,modelProbability:null,approvedForBetting:false};
}
