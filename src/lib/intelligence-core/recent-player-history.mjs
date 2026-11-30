/** Historical reference inputs, not calibrated projections. No missing-value coercion. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
export function finiteStat(x){
 if(typeof x!=='number'&&(typeof x!=='string'||!/^[-+]?\d+(?:\.\d+)?$/.test(x.trim())))return undefined;
 const n=Number(x);return Number.isFinite(n)?n:undefined;
}
export function rawHistoryEvidence(raw,eventId){
 const upstreamEvent=raw?.eventId??raw?.event_id??raw?.gameId??raw?.game_id??raw?.matchId??raw?.match_id;
 const sourceUrl=raw?.sourceUrl;
 return {completed:raw?.completed===true&&id(upstreamEvent)&&upstreamEvent===eventId&&typeof sourceUrl==='string'&&/^https:\/\/[^/\s]+(?:\/|$)/.test(sourceUrl),observedAt:observedTimestamp(raw?.observedAt)};
}
const signature=r=>JSON.stringify([r.statDate,r.team??null,r.opponent??null,r.homeAway??null,r.minutes??null,r.usageRate??null,Object.entries(r.stats??{}).sort(([a],[b])=>a.localeCompare(b))]);
export function selectHistoricalGames(rows,asOf=Date.now()){
 if(!Array.isArray(rows)||!Number.isFinite(asOf))return [];
 const valid=rows.filter(r=>r&&id(r.eventId)&&id(r.source)&&r.completed===true&&Number.isFinite(time(r.statDate))&&Number.isFinite(time(r.observedAt))&&time(r.statDate)<=time(r.observedAt)&&time(r.observedAt)<=asOf&&r.stats&&typeof r.stats==='object'&&!Array.isArray(r.stats));
 // No cross-provider fixture map exists yet; do not pool unrelated namespaces.
 if(new Set(valid.map(r=>r.source)).size!==1)return [];
 const events=new Map(),conflicts=new Set();
 for(const r of valid){
  if(events.has(r.eventId)&&signature(events.get(r.eventId))!==signature(r))conflicts.add(r.eventId);
  else if(!events.has(r.eventId))events.set(r.eventId,r);
 }
 return [...events.values()].filter(r=>!conflicts.has(r.eventId)).sort((a,b)=>time(b.statDate)-time(a.statDate)||a.eventId.localeCompare(b.eventId));
}
export function summarizeRecentWindows(rows,stat,asOf=Date.now()){
 const games=selectHistoricalGames(rows,asOf);
 return Object.fromEntries([3,5,10,20].map(size=>{
  const selected=games.slice(0,size),values=selected.map(r=>finiteStat(r.stats[stat])).filter(x=>x!==undefined);
  return [size,{games:selected.length,observed:values.length,complete:selected.length===size&&values.length===size,mean:values.length?values.reduce((s,x)=>s+x,0)/values.length:null}];
 }));
}
