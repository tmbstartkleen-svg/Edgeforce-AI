import {historyWeight,weightedMean,describeIndependentForm} from './independent-form-context.mjs';
/** Score-only research baseline. No odds, market probabilities or market movement inputs. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const FULL='FULL_GAME_INCLUDING_OVERTIME';
const SOCCER=Object.freeze({scope:'REGULATION_INCLUDING_STOPPAGE',maxScore:25,totalScale:1.8,marginScale:1.8,ties:true});
const NHL_FINAL='FINAL_SCORE_INCLUDING_OVERTIME_AND_SHOOTOUT_AWARD';
const NHL_REG='REGULATION_60_MINUTES';
const SPORT=Object.freeze({
 nba:{scope:FULL,maxScore:250,totalScale:20,marginScale:15,ties:false},
 ncaab:{scope:FULL,maxScore:200,totalScale:16,marginScale:14,ties:false},
 wnba:{scope:FULL,maxScore:200,totalScale:16,marginScale:13,ties:false},
 nfl:{scope:FULL,maxScore:100,totalScale:14,marginScale:13,ties:true,seasonTypeRequired:true},
 ncaaf:{scope:FULL,maxScore:150,totalScale:18,marginScale:17,ties:false},
 mlb:{scope:'FULL_GAME_INCLUDING_EXTRA_INNINGS',maxScore:50,totalScale:4,marginScale:4,ties:false,nineInningsRequired:true,seasonTypeRequired:true},
 nhl:{scope:NHL_FINAL,maxScore:25,totalScale:2.5,marginScale:2.3,ties:false,seasonTypeRequired:true},
 'soccer-epl':{...SOCCER},
 'soccer-laliga':{...SOCCER,leagueId:'esp.1'},
 'soccer-bundesliga':{...SOCCER,leagueId:'ger.1'},
 'soccer-serie-a':{...SOCCER,leagueId:'ita.1'},
 'soccer-ligue-1':{...SOCCER,leagueId:'fra.1'},
 'soccer-mls':{...SOCCER,leagueId:'usa.1'}
});
function sportSpec(fixture){
 if(!fixture||!Object.hasOwn(SPORT,fixture.sport))return null;
 const spec=SPORT[fixture.sport];
 if(fixture.sport==='nhl'&&fixture.scope===NHL_REG)return {...spec,scope:NHL_REG,ties:true};
 return spec;
}
const allowsTie=(spec,fixture)=>spec.ties&&(fixture.sport!=='nfl'||fixture.seasonType==='REGULAR');
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const score=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
const key=r=>JSON.stringify([r.startAt,r.completedAt,r.homeId,r.awayId,r.homeScore,r.awayScore,r.scope,r.neutralSite,r.seasonType??null,r.scheduledInnings??null,r.shortened??null,r.evidenceSha256]);
function random(seed){
 let state=seed>>>0;
 return ()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
}
function interval(hits,n){
 const p=hits/n,z=1.959963984540054,d=1+z*z/n,c=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
 return {frequency:p,monteCarloStandardError:Math.sqrt(p*(1-p)/n),samplingInterval95:[hits===0?0:Math.max(0,c-r),hits===n?1:Math.min(1,c+r)]};
}
export function runIndependentScoreResearch({fixture,history,asOf,seed=1,trials=10000,totalLine,homeSpread}={}){
 const blocked=(reason,detail={})=>({status:'BLOCKED',reason,...detail,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,approvedForBetting:false});
 const spec=sportSpec(fixture),cutoff=time(asOf),start=time(fixture?.startAt);
 if(!spec||!fixture||![fixture.providerId,fixture.leagueId,fixture.eventId,fixture.homeId,fixture.awayId].every(id)||fixture.homeId===fixture.awayId||fixture.neutralSite!==false||fixture.scope!==spec.scope||!Number.isFinite(cutoff)||!Number.isFinite(start)||cutoff>=start)return blocked('INVALID_FIXTURE_OR_CUTOFF');
 if(spec.leagueId&&fixture.leagueId!==spec.leagueId)return blocked('LEAGUE_ID_MISMATCH');
 if(spec.seasonTypeRequired&&!['REGULAR','POSTSEASON'].includes(fixture.seasonType))return blocked(fixture.sport==='nfl'?'NFL_SEASON_TYPE_REQUIRED':'SEASON_TYPE_REQUIRED');
 if(spec.nineInningsRequired&&fixture.scheduledInnings!==9)return blocked('NINE_INNING_FIXTURE_REQUIRED');
 if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295||![1000,10000,100000].includes(trials)||!Array.isArray(history)||history.length>10000)return blocked('INVALID_RESEARCH_CONFIGURATION');
 if(totalLine!==undefined&&(!Number.isFinite(totalLine)||totalLine<0||totalLine>spec.maxScore*2))return blocked('INVALID_TOTAL_LINE');
 if(homeSpread!==undefined&&(!Number.isFinite(homeSpread)||Math.abs(homeSpread)>spec.maxScore))return blocked('INVALID_SPREAD_LINE');
 // Quarter-goal/Asian split lines require a separate partial win/loss payout engine.
 if([totalLine,homeSpread].some(line=>line!==undefined&&!Number.isInteger(line*2)))return blocked('UNSUPPORTED_SPLIT_LINE');
 const valid=new Map(),conflict=new Set();let rejected=0,duplicates=0;
 for(const r of history){
  const s=time(r?.startAt),c=time(r?.completedAt),o=time(r?.observedAt);
  if(!r||r.providerId!==fixture.providerId||r.sport!==fixture.sport||r.leagueId!==fixture.leagueId||r.scope!==spec.scope||!id(r.eventId)||r.eventId===fixture.eventId||!id(r.homeId)||!id(r.awayId)||r.homeId===r.awayId||r.neutralSite!==false||r.completed!==true||!hash(r.evidenceSha256)||![s,c,o].every(Number.isFinite)||!(s<c&&c<=o&&o<=cutoff)||!score(r.homeScore,spec.maxScore)||!score(r.awayScore,spec.maxScore)||(spec.seasonTypeRequired&&r.seasonType!==fixture.seasonType)||(spec.nineInningsRequired&&(r.scheduledInnings!==9||r.shortened!==false))||(!allowsTie(spec,fixture)&&r.homeScore===r.awayScore)){rejected++;continue;}
  const previous=valid.get(r.eventId);
  if(previous){duplicates++;if(key(previous)!==key(r))conflict.add(r.eventId);continue;}
  valid.set(r.eventId,r);
 }
 const games=[...valid.values()].filter(r=>!conflict.has(r.eventId)).sort((a,b)=>time(a.startAt)-time(b.startAt)||a.eventId.localeCompare(b.eventId));
 const home=games.filter(r=>r.homeId===fixture.homeId),away=games.filter(r=>r.awayId===fixture.awayId);
 const coverage={leagueGames:games.length,homeTeamHomeGames:home.length,awayTeamAwayGames:away.length,rejected,duplicates,conflictingEvents:conflict.size};
 if(games.length<30||home.length<5||away.length<5)return blocked('INSUFFICIENT_SCORE_HISTORY',coverage);
 const weight=r=>historyWeight(r.completedAt,cutoff,fixture.sport);
 const leagueHome=weightedMean(games,r=>r.homeScore,weight),leagueAway=weightedMean(games,r=>r.awayScore,weight);
 // Fixed ten effective-observation prior; recent records count more than old records.
 const shrink=(rows,field,prior)=>(rows.reduce((s,r)=>s+r[field]*weight(r),0)+10*prior)/(rows.reduce((s,r)=>s+weight(r),0)+10);
 const formContext=describeIndependentForm(games.map(r=>({eventId:r.eventId,a:r.homeId,b:r.awayId,resultA:r.homeScore===r.awayScore?.5:r.homeScore>r.awayScore?1:0,completedAt:r.completedAt,observedAt:r.observedAt})),{sport:fixture.sport,cutoff,targetStart:start,participantA:fixture.homeId,participantB:fixture.awayId});
 const homeMean=(shrink(home,'homeScore',leagueHome)+shrink(away,'homeScore',leagueHome))/2;
 const awayMean=(shrink(away,'awayScore',leagueAway)+shrink(home,'awayScore',leagueAway))/2;
 // Sport-specific fixed kernel scales are research assumptions, not fitted parameters.
 const strengthMargin=spec.marginScale*.15*Math.tanh(formContext.ratingDifference/400);
 const targetTotal=homeMean+awayMean,targetMargin=homeMean-awayMean+strengthMargin;
 const logWeights=games.map(r=>Math.log(weight(r))-.5*(((r.homeScore+r.awayScore-targetTotal)/spec.totalScale)**2+((r.homeScore-r.awayScore-targetMargin)/spec.marginScale)**2));
 const maxLog=Math.max(...logWeights);
 const weights=logWeights.map(x=>Math.exp(x-maxLog));
 let sumWeight=0,sumSquared=0;
 const cumulative=weights.map(w=>{sumWeight+=w;sumSquared+=w*w;return sumWeight;});
 const effectiveScorePairs=sumWeight*sumWeight/sumSquared;
 if(!Number.isFinite(effectiveScorePairs)||effectiveScorePairs<10)return blocked('INSUFFICIENT_EFFECTIVE_SCORE_PAIRS',{...coverage,effectiveScorePairs});
 function samplePair(u){
  const target=u*sumWeight;let lo=0,hi=cumulative.length-1;
  while(lo<hi){const mid=(lo+hi)>>>1;if(cumulative[mid]>target)hi=mid;else lo=mid+1;}
  return games[lo];
 }
 const rng=random(seed),counts={homeWin:0,draw:0,awayWin:0,over:0,under:0,totalPush:0,homeCover:0,awayCover:0,spreadPush:0};
 let sumHome=0,sumAway=0;
 for(let i=0;i<trials;i++){
  // Sample intact observed score pairs. Never round a synthetic margin into an impossible final tie.
  const r=samplePair(rng());
  const h=r.homeScore,a=r.awayScore;
  sumHome+=h;sumAway+=a;
  counts[h>a?'homeWin':h<a?'awayWin':'draw']++;
  if(totalLine!==undefined)counts[h+a>totalLine?'over':h+a<totalLine?'under':'totalPush']++;
  if(homeSpread!==undefined)counts[h-a+homeSpread>0?'homeCover':h-a+homeSpread<0?'awayCover':'spreadPush']++;
 }
 const frequencies=Object.fromEntries(Object.entries(counts).filter(([k])=>!(['over','under','totalPush'].includes(k)&&totalLine===undefined)&&!(['homeCover','awayCover','spreadPush'].includes(k)&&homeSpread===undefined)).map(([k,v])=>[k,{hits:v,...interval(v,trials)}]));
 return {status:'SCORE_HISTORY_RESEARCH_ONLY',modelId:'recency-strength-score-pairs-v4',sport:fixture.sport,eventId:fixture.eventId,scope:spec.scope,seasonType:spec.seasonTypeRequired?fixture.seasonType:null,scheduledInnings:spec.nineInningsRequired?fixture.scheduledInnings:null,venueSettlementVerified:false,asOf,seed,completedTrials:trials,coverage:{...coverage,effectiveScorePairs},targetScoreMeans:{home:homeMean,away:awayMean},formContext:{...formContext,strengthMarginAdjustment:strengthMargin},kernelScales:{total:spec.totalScale,margin:spec.marginScale},trainingEventIds:games.map(r=>r.eventId),projectedHomeScore:sumHome/trials,projectedAwayScore:sumAway/trials,projectedTotal:(sumHome+sumAway)/trials,projectedHomeMargin:(sumHome-sumAway)/trials,totalLine:totalLine??null,homeSpread:homeSpread??null,frequencies,tieMeaning:!allowsTie(spec,fixture)?'FINAL_TIE_NOT_PERMITTED':fixture.sport==='nfl'?'REGULAR_SEASON_TIE_SETTLEMENT_RULE_REQUIRED':fixture.sport==='nhl'?'REGULATION_HOCKEY_DRAW':'REGULATION_DRAW',marketPricesUsed:false,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,approvedForBetting:false};
}
