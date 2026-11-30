/** Descriptive workload and direction-aware player-stat evidence. Not calibrated probabilities. */
import {finiteStat,selectHistoricalGames} from './recent-player-history.mjs';
export function playerPropDirection(m){
 if(!m?.playerContext?.name)return 0;
 const parse=s=>{const x=typeof s==='string'?s.toLowerCase():'';const over=/\bover\b/.test(x),under=/\bunder\b/.test(x);return over===under?0:over?1:-1};
 const selection=parse(m.selection);
 if(selection)return selection;
 // An ambiguous selection must not inherit a direction from a market label.
 if(/\b(?:over|under)\b/i.test(m.selection??''))return 0;
 return parse(m.market);
}
export function signedPlayerStatAdjustment(direction,raw){
 return (direction===1||direction===-1)&&Number.isFinite(raw)?direction*raw:0;
}
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
export function describePlayerWorkload(games,stat,asOf=Date.now()){
 const ordered=selectHistoricalGames(games,asOf).slice(0,20);
 const windows=Object.fromEntries([3,5,10,20].map(n=>{
  const sample=ordered.slice(0,n),pairs=sample.map(g=>({value:finiteStat(g.stats[stat]),minutes:finiteStat(g.minutes),usage:finiteStat(g.usageRate)}));
  const minutes=pairs.filter(p=>p.minutes!==undefined&&p.minutes>0).map(p=>p.minutes);
  const usage=pairs.filter(p=>p.usage!==undefined&&p.usage>=0&&p.usage<=1).map(p=>p.usage);
  const valid=pairs.filter(p=>p.value!==undefined&&p.value>=0&&p.minutes!==undefined&&p.minutes>0);
  const exposure=valid.reduce((s,p)=>s+p.minutes,0);
  return [n,{games:sample.length,minutesObserved:minutes.length,meanMinutes:mean(minutes),usageObserved:usage.length,meanUsage:mean(usage),pairedGames:valid.length,totalPairedMinutes:exposure,statPerMinute:exposure?valid.reduce((s,p)=>s+p.value,0)/exposure:null,complete:sample.length===n&&valid.length===n}];
 }));
 return {windows,modelProbability:null,calibrated:false};
}
/** NBA scenario only; pace is possessions per 48 minutes. Usage is reported separately
 * because scaling both usage and observed per-minute production can double count role effects.
 */
export function nbaWorkloadScenario({sport,history,projectedMinutes,baselinePace,targetPace}={}){
 const reject=reason=>({status:reason,projectedStat:null,modelProbability:null,calibrated:false});
 if(sport!=='NBA')return reject('SPORT_NOT_SUPPORTED');
 const sample=history?.windows?.[10];
 if(!sample?.complete||sample.pairedGames!==10||!Number.isFinite(sample.statPerMinute)||sample.statPerMinute<0||!Number.isFinite(sample.totalPairedMinutes)||sample.totalPairedMinutes<=0)return reject('INSUFFICIENT_PAIRED_HISTORY');
 if(!Number.isFinite(projectedMinutes)||projectedMinutes<0||projectedMinutes>48||![baselinePace,targetPace].every(x=>Number.isFinite(x)&&x>=70&&x<=130))return reject('INVALID_SCENARIO_ASSUMPTIONS');
 return {status:'HYPOTHETICAL_RESEARCH_ONLY',projectedStat:sample.statPerMinute*projectedMinutes*targetPace/baselinePace,projectedMinutes,baselinePace,targetPace,pairedGames:sample.pairedGames,modelProbability:null,calibrated:false};
}
