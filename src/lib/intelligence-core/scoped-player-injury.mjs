/** Scoped reference reports. No name-only injury joins, no inferred event IDs.
 * Same-source identity is a conservative boundary pending reviewed cross-provider mappings.
 */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const text=x=>typeof x==='string'&&x.trim()?x.trim():undefined;
const key=x=>text(x)?.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').trim();
const states=new Map([['out',0],['inactive',0],['injured reserve',0],['suspended',0],['doubtful',.25],['questionable',.55],['game time decision',.55],['probable',.85],['active',1],['available',1],['healthy',1]]);
export function normalizeScopedInjuryReports(payload,providerId,now=Date.now()){
 if(!text(providerId)||!Number.isFinite(now))return [];
 const rows=Array.isArray(payload)?payload:['data','results','events','rows','items'].map(k=>payload?.[k]).find(Array.isArray)||[];
 const result=[];
 for(const r of rows.slice(0,500)){
  if(!r||typeof r!=='object'||Array.isArray(r))continue;
  const nested=r.player??r.athlete??{};
  const athleteId=text(r.playerId??r.athleteId??nested.id),eventId=text(r.eventId),teamId=text(r.teamId),sport=text(r.sport??r.league);
  const name=text(r.playerName??r.player_name??r.athleteName??r.athlete_name??nested.name);
  const team=text(r.teamName??r.team_name??r.team??nested.team);
  const status=key(r.status??r.injuryStatus??r.injury_status);
  const observedAt=observedTimestamp(r.reportedAt??r.updatedAt??r.observedAt),t=Date.parse(observedAt??'');
  if(!athleteId||!eventId||!teamId||!sport||!name||!team||!status||!states.has(status)||!Number.isFinite(t)||t>now||now-t>86400000)continue;
  result.push({providerId,athleteId,eventId,teamId,sport,name,team,status,observedAt,availability:states.get(status)});
 }
 return result;
}
export function resolveUniquePlayer(rows,{name,sport,team}={}){
 if(!Array.isArray(rows)||!key(name)||!key(sport)||!key(team))return undefined;
 const matches=rows.filter(a=>key(a?.normalizedName??a?.name)===key(name)&&key(a?.sport)===key(sport)&&key(a?.team)===key(team)&&text(a?.id));
 return matches.length===1?matches[0]:undefined;
}
export function injuryForMarket(reports,athlete,market,now=Date.now()){
 if(!athlete||!text(athlete.sourceId)||!text(athlete.sourceProviderId)||!text(athlete.sourceTeamId)||!text(market?.sourceProviderId)||!text(market?.sourceEventId)||!key(market?.sport)||!key(market?.playerContext?.team)||!Number.isFinite(now))return undefined;
 if(athlete.sourceProviderId!==market.sourceProviderId)return undefined;
 const matches=reports.filter(r=>r.providerId===market.sourceProviderId&&r.eventId===market.sourceEventId&&r.athleteId===athlete.sourceId&&r.teamId===athlete.sourceTeamId&&key(r.sport)===key(market.sport)&&key(r.sport)===key(athlete.sport)&&key(r.team)===key(athlete.team)&&key(r.team)===key(market.playerContext.team)&&key(r.name)===key(athlete.normalizedName??athlete.name)&&Date.parse(r.observedAt)<=now&&now-Date.parse(r.observedAt)<=86400000);
 matches.sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt));
 const latest=matches[0];if(!latest)return undefined;
 if(matches.some(r=>Date.parse(r.observedAt)===Date.parse(latest.observedAt)&&r.status!==latest.status))return undefined;
 return latest;
}
