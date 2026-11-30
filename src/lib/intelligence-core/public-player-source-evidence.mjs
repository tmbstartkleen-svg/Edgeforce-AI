/** Strict source search scope and observed historical projection; not current roster certification. */
import {normalizeEspnGameLogEvidence} from './espn-game-log-evidence.mjs';
const norm=x=>typeof x==='string'?x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').trim():'';
const id=x=>typeof x==='string'&&/^\d{1,12}$/.test(x);
export function selectEspnAthleteCandidate(candidates,{name,league,team}={}){
 if(!Array.isArray(candidates)||![name,league,team].every(x=>norm(x)))return null;
 const matches=candidates.filter(c=>c&&id(c.id)&&norm(c.name)===norm(name)&&norm(c.league)===norm(league)&&norm(c.team)===norm(team));
 const ids=new Set(matches.map(c=>c.id));
 return ids.size===1?matches[0]:null;
}
export function projectEspnPlayerHistory({payload,athlete,sport,team,observedAt}={}){
 if(!athlete||!id(athlete.id)||!norm(athlete.name)||!norm(sport)||!norm(team))return [];
 const evidence=normalizeEspnGameLogEvidence({athleteId:athlete.id,payload,observedAt});
 const meta=payload.events&&!Array.isArray(payload.events)&&typeof payload.events==='object'?payload.events:{};
 return evidence.rows.flatMap(r=>{
  const d=meta[r.eventId]??{};
  const historicalTeam=d.team?.displayName??d.team?.name??d.teamName;
  if(norm(historicalTeam)!==norm(team))return [];
  return [{playerName:athlete.name,playerId:athlete.id,sport,eventId:r.eventId,gameDate:r.date,
   team:historicalTeam,opponent:d.opponent?.displayName??d.opponent?.name??d.opponentName,
   homeAway:d.atVs??d.homeAway,stats:r.stats,minutes:r.stats.minutes??r.stats.MIN??r.stats.min,
   source:'espn-public-gamelog',upstreamId:r.upstreamId,completed:true,observedAt:r.observedAt,sourceUrl:r.sourceUrl,
   observationTimeKind:'LOCAL_RECEIPT_TIME',currentRosterVerified:false}];
 });
}
