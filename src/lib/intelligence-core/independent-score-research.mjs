/** Score-only research baseline. No odds, market probabilities or market movement inputs. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const SPORT=Object.freeze({nba:{scope:'FULL_GAME_INCLUDING_OVERTIME',maxScore:250},'soccer-epl':{scope:'REGULATION_INCLUDING_STOPPAGE',maxScore:25}});
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const mean=xs=>xs.reduce((a,b)=>a+b,0)/xs.length;
const score=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const key=r=>JSON.stringify([r.startAt,r.completedAt,r.homeId,r.awayId,r.homeScore,r.awayScore,r.scope,r.neutralSite,r.evidenceSha256]);
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
function random(seed){
 let state=seed>>>0;
 return ()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
}
function interval(hits,n){
 const p=hits/n,z=1.959963984540054,d=1+z*z/n,c=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
 return {frequency:p,monteCarloStandardError:Math.sqrt(p*(1-p)/n),samplingInterval95:[Math.max(0,c-r),Math.min(1,c+r)]};
}
export function runIndependentScoreResearch({fixture,history,asOf,seed=1,trials=10000,totalLine,homeSpread}={}){
 const blocked=(reason,detail={})=>({status:'BLOCKED',reason,...detail,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,approvedForBetting:false});
 const spec=Object.hasOwn(SPORT,fixture?.sport)?SPORT[fixture.sport]:null,cutoff=time(asOf),start=time(fixture?.startAt);
 if(!spec||!fixture||![fixture.providerId,fixture.leagueId,fixture.eventId,fixture.homeId,fixture.awayId].every(id)||fixture.homeId===fixture.awayId||fixture.neutralSite!==false||fixture.scope!==spec.scope||!Number.isFinite(cutoff)||!Number.isFinite(start)||cutoff>=start)return blocked('INVALID_FIXTURE_OR_CUTOFF');
 if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295||![1000,10000,100000].includes(trials)||!Array.isArray(history)||history.length>10000)return blocked('INVALID_RESEARCH_CONFIGURATION');
 if(totalLine!==undefined&&(!Number.isFinite(totalLine)||totalLine<0||totalLine>spec.maxScore*2))return blocked('INVALID_TOTAL_LINE');
 if(homeSpread!==undefined&&(!Number.isFinite(homeSpread)||Math.abs(homeSpread)>spec.maxScore))return blocked('INVALID_SPREAD_LINE');
 const valid=new Map(),conflict=new Set();let rejected=0,duplicates=0;
 for(const r of history){
  const s=time(r?.startAt),c=time(r?.completedAt),o=time(r?.observedAt);
  if(!r||r.providerId!==fixture.providerId||r.sport!==fixture.sport||r.leagueId!==fixture.leagueId||r.scope!==spec.scope||!id(r.eventId)||r.eventId===fixture.eventId||!id(r.homeId)||!id(r.awayId)||r.homeId===r.awayId||r.neutralSite!==false||r.completed!==true||!hash(r.evidenceSha256)||![s,c,o].every(Number.isFinite)||!(s<c&&c<=o&&o<=cutoff)||!score(r.homeScore,spec.maxScore)||!score(r.awayScore,spec.maxScore)||(fixture.sport==='nba'&&r.homeScore===r.awayScore)){rejected++;continue;}
  const previous=valid.get(r.eventId);
  if(previous){duplicates++;if(key(previous)!==key(r))conflict.add(r.eventId);continue;}
  valid.set(r.eventId,r);
 }
 const games=[...valid.values()].filter(r=>!conflict.has(r.eventId)).sort((a,b)=>time(a.startAt)-time(b.startAt)||a.eventId.localeCompare(b.eventId));
 const home=games.filter(r=>r.homeId===fixture.homeId),away=games.filter(r=>r.awayId===fixture.awayId);
 const coverage={leagueGames:games.length,homeTeamHomeGames:home.length,awayTeamAwayGames:away.length,rejected,duplicates,conflictingEvents:conflict.size};
 if(games.length<30||home.length<5||away.length<5)return blocked('INSUFFICIENT_SCORE_HISTORY',coverage);
 const leagueHome=mean(games.map(r=>r.homeScore)),leagueAway=mean(games.map(r=>r.awayScore));
 // Fixed shrinkage prior, not fitted or calibrated. Home/away roles are deliberately separate.
 const shrink=(rows,field,prior)=>(rows.reduce((s,r)=>s+r[field],0)+10*prior)/(rows.length+10);
 const homeMean=(shrink(home,'homeScore',leagueHome)+shrink(away,'homeScore',leagueHome))/2;
 const awayMean=(shrink(away,'awayScore',leagueAway)+shrink(home,'awayScore',leagueAway))/2;
 const rng=random(seed),counts={homeWin:0,draw:0,awayWin:0,over:0,under:0,totalPush:0,homeCover:0,awayCover:0,spreadPush:0};
 let sumHome=0,sumAway=0;
 for(let i=0;i<trials;i++){
  // Resample one paired historical residual, preserving common score variation.
  const r=games[Math.floor(rng()*games.length)];
  const h=clamp(Math.round(homeMean+r.homeScore-leagueHome),0,spec.maxScore);
  const a=clamp(Math.round(awayMean+r.awayScore-leagueAway),0,spec.maxScore);
  sumHome+=h;sumAway+=a;
  counts[h>a?'homeWin':h<a?'awayWin':'draw']++;
  if(totalLine!==undefined)counts[h+a>totalLine?'over':h+a<totalLine?'under':'totalPush']++;
  if(homeSpread!==undefined)counts[h-a+homeSpread>0?'homeCover':h-a+homeSpread<0?'awayCover':'spreadPush']++;
 }
 const frequencies=Object.fromEntries(Object.entries(counts).filter(([k])=>!(['over','under','totalPush'].includes(k)&&totalLine===undefined)&&!(['homeCover','awayCover','spreadPush'].includes(k)&&homeSpread===undefined)).map(([k,v])=>[k,{hits:v,...interval(v,trials)}]));
 return {status:'SCORE_HISTORY_RESEARCH_ONLY',modelId:'paired-score-bootstrap-v1',sport:fixture.sport,eventId:fixture.eventId,scope:spec.scope,asOf,seed,completedTrials:trials,coverage,trainingEventIds:games.map(r=>r.eventId),projectedHomeScore:sumHome/trials,projectedAwayScore:sumAway/trials,projectedTotal:(sumHome+sumAway)/trials,projectedHomeMargin:(sumHome-sumAway)/trials,totalLine:totalLine??null,homeSpread:homeSpread??null,frequencies,tieMeaning:fixture.sport==='nba'?'UNRESOLVED_SIMULATED_TIE_NOT_A_FINAL_MONEYLINE_RESULT':'REGULATION_DRAW',marketPricesUsed:false,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,approvedForBetting:false};
}
