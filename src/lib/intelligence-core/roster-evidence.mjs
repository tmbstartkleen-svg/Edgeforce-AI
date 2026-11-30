/** Explicit roster observations; historical appearances cannot establish current membership. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const norm=x=>id(x)?x.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').trim():'';
const STATUSES=new Set(['ACTIVE','INACTIVE','OUT','SUSPENDED','INJURED_RESERVE','RELEASED','TRADED']);
export function resolveRosterReference(records,{providerId,athleteId,sport,now=Date.now(),maxAgeMs=86400000}={}){
 const fail=reason=>({ok:false,reason,roster:null,sourceAuthenticityCertified:false,currentRosterIndependentlyVerified:false});
 if(!Array.isArray(records)||records.length>500||![providerId,athleteId,sport].every(id)||!Number.isFinite(now)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)return fail('INVALID_ROSTER_SCOPE');
 const applicable=records.filter(r=>r&&r.providerId===providerId&&r.athleteId===athleteId&&norm(r.sport)===norm(sport)&&r.evidenceKind==='EXPLICIT_ROSTER_REPORT');
 const valid=applicable.filter(r=>id(r.teamId)&&id(r.team)&&STATUSES.has(r.status)&&observedTimestamp(r.observedAt)&&Date.parse(r.observedAt)<=now&&now-Date.parse(r.observedAt)<=maxAgeMs);
 valid.sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt));
 const newest=valid[0];if(!newest)return fail('NO_FRESH_EXPLICIT_ROSTER');
 if(valid.some(r=>Date.parse(r.observedAt)===Date.parse(newest.observedAt)&&(r.teamId!==newest.teamId||r.status!==newest.status)))return fail('CONFLICTING_LATEST_ROSTER');
 return {ok:true,reason:'SOURCE_SCOPED_ROSTER_REFERENCE',roster:newest,sourceAuthenticityCertified:false,currentRosterIndependentlyVerified:false};
}
export function profileMatchesTeam(profile,sport,team){
 return Boolean(profile&&norm(sport)&&norm(team)&&norm(profile.sport)===norm(sport)&&norm(profile.teamKey)===norm(team));
}
