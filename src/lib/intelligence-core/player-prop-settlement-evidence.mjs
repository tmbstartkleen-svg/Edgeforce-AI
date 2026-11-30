/** Offline exact-identity settlement review. Consistency is not source authentication. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {canonicalCombination,playerStatValue} from './combined-player-stats.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const stat=x=>canonicalCombination(x)??(id(x)&&/^[a-z0-9]+$/.test(x)?x:undefined);
const probability=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const odds=x=>typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)>=100;
const identityFields=['providerId','eventId','athleteId','sport','teamId','marketId','venue','period','rulesFingerprint'];
export function reviewPlayerPropSettlement(forecast,settlement,{now=Date.now()}={}){
 const fail=reason=>({ok:false,reason,result:null,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false});
 if(!forecast||!settlement||!Number.isFinite(now)||!identityFields.every(k=>id(forecast[k])&&forecast[k]===settlement[k])||!hash(forecast.rulesFingerprint))return fail('IDENTITY_OR_RULES_MISMATCH');
 const k=stat(forecast.statKey);
 if(!k||k!==stat(settlement.statKey)||!['OVER','UNDER'].includes(forecast.direction)||forecast.direction!==settlement.direction||typeof forecast.line!=='number'||!Number.isFinite(forecast.line)||forecast.line!==settlement.line)return fail('STAT_LINE_OR_SIDE_MISMATCH');
 if(forecast.period!=='FULL_GAME'||forecast.rulesScope!=='FULL_GAME_INCLUDING_OVERTIME'||settlement.rulesScope!==forecast.rulesScope)return fail('UNSUPPORTED_SETTLEMENT_SCOPE');
 const issued=time(forecast.issuedAt),start=time(forecast.startAt),completed=time(settlement.completedAt),observed=time(settlement.observedAt);
 if(![issued,start,completed,observed].every(Number.isFinite)||issued>=start||start>=completed||completed>observed||observed>now)return fail('INVALID_CHRONOLOGY');
 if(!probability(forecast.probability)||!odds(forecast.americanOdds))return fail('INVALID_FORECAST_VALUES');
 if(settlement.completed!==true||settlement.participation!=='PLAYED'||settlement.venueFinal!==true||!hash(settlement.boxScoreEvidenceSha256)||!hash(settlement.venueEvidenceSha256)||!id(settlement.reviewId))return fail('INCOMPLETE_RESULT_EVIDENCE');
 const value=playerStatValue(settlement.stats,k);
 if(value===undefined)return fail('MISSING_STAT_COMPONENT');
 const computed=value===forecast.line?'push':(forecast.direction==='OVER'?value>forecast.line:value<forecast.line)?'win':'loss';
 if(computed!==settlement.result)return fail('VENUE_RESULT_DISAGREES_WITH_STAT');
 const pnl=computed==='push'?0:computed==='loss'?-1:forecast.americanOdds>0?forecast.americanOdds/100:100/-forecast.americanOdds;
 return {ok:true,reason:'CONSISTENT_REVIEW_ONLY',result:computed,actualValue:value,illustrativeUnitPnl:pnl,brier:computed==='push'?null:(forecast.probability-(computed==='win'?1:0))**2,sourceAuthenticityCertified:false,calibrationEligible:false,executionEligible:false};
}
