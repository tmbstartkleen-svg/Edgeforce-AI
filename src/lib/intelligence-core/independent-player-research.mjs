/** Same-athlete, same-game empirical player statistic research. No prices or implied probabilities. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
import {finiteStat} from './recent-player-history.mjs';
import {playerStatValue} from './combined-player-stats.mjs';
import {historyWeight,historyHalfLifeDays} from './independent-form-context.mjs';
const basketball=['points','rebounds','assists','steals','blocks','turnovers','threesmade','pra','pointsrebounds','pointsassists','reboundsassists','stealsblocks'];
const football=['passingyards','passingtds','interceptions','rushingyards','rushingtds','receivingyards','receivingtds','receptions','targets','carries','passattempts','completions'];
const CATALOG=Object.freeze({
 nba:basketball,wnba:basketball,ncaab:basketball,nfl:football,ncaaf:football,
 mlb:['hits','runs','rbi','homeruns','totalbases','walks','pitchingstrikeouts','pitchingwalks','earnedruns'],
 nhl:['goals','assists','points','shotsongoal','saves']
});
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const isBasketball=s=>['nba','wnba','ncaab'].includes(s);
const norm=x=>typeof x==='string'?x.toLowerCase().replace(/[^a-z0-9]/g,''):'';
function statValue(stats,key,sport){
 if(!stats||typeof stats!=='object'||Array.isArray(stats))return undefined;
 if(isBasketball(sport))return playerStatValue(stats,key);
 // Never interpret nonbasketball abbreviations as a basketball combination.
 const values=Object.entries(stats).filter(([k])=>norm(k)===key).map(([,v])=>finiteStat(v));
 return values.length&&values.every(v=>v!==undefined)&&new Set(values).size===1?values[0]:undefined;
}
function eligibleValue(x,key,sport){
 const signed=['nfl','ncaaf'].includes(sport)&&['passingyards','rushingyards','receivingyards'].includes(key);
 return Number.isSafeInteger(x)&&Math.abs(x)<=10000&&(signed||x>=0);
}
function random(seed){
 let state=seed>>>0;
 return ()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
}
function interval(hits,n){
 const p=hits/n,z=1.959963984540054,d=1+z*z/n,c=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
 return {hits,frequency:p,monteCarloStandardError:Math.sqrt(p*(1-p)/n),samplingInterval95:[hits===0?0:Math.max(0,c-r),hits===n?1:Math.min(1,c+r)]};
}
function workloadScenario(scenario,sport){
 if(scenario===undefined)return {ok:true,config:null};
 if(!scenario||typeof scenario!=='object'||Array.isArray(scenario)||Object.keys(scenario).some(k=>!['minutes','usageRate','sameOpponentOnly'].includes(k)))return {ok:false};
 const {minutes,usageRate,sameOpponentOnly=false}=scenario;
 if(typeof sameOpponentOnly!=='boolean'||(minutes===undefined&&usageRate===undefined&&!sameOpponentOnly))return {ok:false};
 // Usage convention is a fraction, not a percentage. Only NBA has this workload schema.
 if((minutes!==undefined||usageRate!==undefined)&&sport!=='nba')return {ok:false};
 if(minutes!==undefined&&(!Number.isFinite(minutes)||minutes<=0||minutes>48))return {ok:false};
 if(usageRate!==undefined&&(!Number.isFinite(usageRate)||usageRate<0||usageRate>1))return {ok:false};
 return {ok:true,config:{minutes:minutes??null,usageRate:usageRate??null,sameOpponentOnly}};
}
function observedWorkload(row){
 const minutes=finiteStat(row.minutes),usageRate=finiteStat(row.usageRate);
 return {minutes:minutes!==undefined&&minutes>0&&minutes<=65?minutes:null,usageRate:usageRate!==undefined&&usageRate>=0&&usageRate<=1?usageRate:null};
}
export function runIndependentPlayerResearch({fixture,history,markets,asOf,seed=1,trials=10000,scenario}={}){
 const blocked=(reason,coverage)=>({status:'BLOCKED',reason,...(coverage?{coverage}:{}),modelProbability:null,calibrated:false,approvedForBetting:false});
 const catalog=fixture&&Object.hasOwn(CATALOG,fixture.sport)?CATALOG[fixture.sport]:null;
 const cutoff=time(asOf),start=time(fixture?.startAt);
 const scope=fixture?.sport==='mlb'?'FULL_GAME_INCLUDING_EXTRA_INNINGS':'FULL_GAME_INCLUDING_OVERTIME';
 if(!catalog||![fixture.providerId,fixture.leagueId,fixture.eventId,fixture.athleteId,fixture.teamId,fixture.opponentId].every(id)||fixture.teamId===fixture.opponentId||fixture.scope!==scope||!Number.isFinite(cutoff)||!Number.isFinite(start)||cutoff>=start)return blocked('INVALID_PLAYER_FIXTURE_OR_SCOPE');
 if(!Array.isArray(history)||history.length>5000||!Array.isArray(markets)||markets.length<1||markets.length>12||!Number.isInteger(seed)||seed<1||seed>4294967295||![1000,10000,100000].includes(trials))return blocked('INVALID_RESEARCH_CONFIGURATION');
 const scenarioCheck=workloadScenario(scenario,fixture.sport);
 if(!scenarioCheck.ok)return blocked('INVALID_WORKLOAD_SCENARIO');
 const config=scenarioCheck.config;
 const ids=new Set(),terms=new Set();
 for(const m of markets){
  const term=JSON.stringify([m?.statKey,m?.line,m?.direction]);
  if(!m||!id(m.id)||ids.has(m.id)||terms.has(term)||!catalog.includes(m.statKey)||!['OVER','UNDER'].includes(m.direction)||typeof m.line!=='number'||!Number.isFinite(m.line)||Math.abs(m.line)>10000||!Number.isInteger(m.line*2))return blocked('INVALID_OR_DUPLICATE_PROP_SPECIFICATION');
  ids.add(m.id);terms.add(term);
 }
 if(fixture.sport==='mlb'&&fixture.scheduledInnings!==9)return blocked('NINE_INNING_FIXTURE_REQUIRED');
 const statKeys=[...new Set(markets.map(m=>m.statKey))];
 const records=new Map(),conflicts=new Set();let rejected=0,duplicates=0;
 for(const row of history){
  const s=time(row?.startAt),c=time(row?.completedAt),o=time(row?.observedAt);
  if(!row||row.providerId!==fixture.providerId||row.sport!==fixture.sport||row.leagueId!==fixture.leagueId||row.scope!==scope||row.athleteId!==fixture.athleteId||row.teamId!==fixture.teamId||!id(row.opponentId)||row.opponentId===row.teamId||!id(row.eventId)||row.eventId===fixture.eventId||row.completed!==true||!hash(row.evidenceSha256)||![s,c,o].every(Number.isFinite)||!(s<c&&c<=o&&o<=cutoff)||(fixture.sport==='mlb'&&(row.scheduledInnings!==9||row.shortened!==false))){rejected++;continue;}
  // Keep dated completed records even when DNP or missing; do not quietly backfill the recent window.
  const values=statKeys.map(k=>statValue(row.stats,k,fixture.sport));
  const complete=row.participation==='PLAYED'&&values.every((v,i)=>eligibleValue(v,statKeys[i],fixture.sport));
  const workload=observedWorkload(row);
  const signature=JSON.stringify([row.startAt,row.completedAt,row.opponentId,row.participation,values,workload,row.evidenceSha256]);
  const previous=records.get(row.eventId);
  if(previous){duplicates++;if(previous.signature!==signature)conflicts.add(row.eventId);continue;}
  records.set(row.eventId,{row,values,complete,signature,workload});
 }
 const ordered=[...records.values()].filter(x=>!conflicts.has(x.row.eventId)).sort((a,b)=>time(b.row.completedAt)-time(a.row.completedAt)||a.row.eventId.localeCompare(b.row.eventId));
 const recent=ordered.slice(0,20),baselineSample=recent.filter(x=>x.complete);
 const coverage={eligibleCompletedGames:ordered.length,recentGames:recent.length,completePairedGames:baselineSample.length,missingOrUnplayedGames:recent.length-baselineSample.length,rejected,duplicates,conflictingEvents:conflicts.size};
 if(recent.length<10||baselineSample.length<10||recent.slice(0,5).length!==5||recent.slice(0,5).some(x=>!x.complete))return blocked('INSUFFICIENT_COMPLETE_RECENT_HISTORY',coverage);
 // Keep exact observed stat vectors; filter and reweight rather than extrapolate a new stat line.
 const sample=config?baselineSample.filter(x=>
  (!config.sameOpponentOnly||x.row.opponentId===fixture.opponentId)&&
  (config.minutes===null||(x.workload.minutes!==null&&Math.abs(x.workload.minutes-config.minutes)<=6))&&
  (config.usageRate===null||(x.workload.usageRate!==null&&Math.abs(x.workload.usageRate-config.usageRate)<=.08))
 ):baselineSample;
 const scenarioCoverage={matchedGames:sample.length,baselineGames:baselineSample.length,
  observedMinutesGames:baselineSample.filter(x=>x.workload.minutes!==null).length,
  observedUsageGames:baselineSample.filter(x=>x.workload.usageRate!==null).length,
  sameOpponentGames:baselineSample.filter(x=>x.row.opponentId===fixture.opponentId).length};
 if(config&&sample.length<10)return blocked('INSUFFICIENT_MATCHED_SCENARIO_HISTORY',{...coverage,...scenarioCoverage});
 const weights=sample.map(x=>{
  let w=historyWeight(x.row.completedAt,cutoff,fixture.sport);
  if(config?.minutes!==null&&config?.minutes!==undefined)w*=Math.exp(-.5*((x.workload.minutes-config.minutes)/6)**2);
  if(config?.usageRate!==null&&config?.usageRate!==undefined)w*=Math.exp(-.5*((x.workload.usageRate-config.usageRate)/.08)**2);
  return w;
 });
 let totalWeight=0,squared=0;
 const cumulative=weights.map(w=>{totalWeight+=w;squared+=w*w;return totalWeight;});
 const effectiveSampleSize=totalWeight*totalWeight/squared;
 if(!Number.isFinite(effectiveSampleSize)||effectiveSampleSize<8)return blocked('INSUFFICIENT_EFFECTIVE_SAMPLE',{...coverage,effectiveSampleSize});
 const rng=random(seed),counts=markets.map(()=>({win:0,loss:0,push:0})),pairs=Object.create(null);
 const sums=statKeys.map(()=>0),cross=statKeys.map(()=>statKeys.map(()=>0));
 for(let i=0;i<markets.length;i++)for(let j=i+1;j<markets.length;j++)pairs[JSON.stringify([markets[i].id,markets[j].id])]=0;
 const indices=markets.map(m=>statKeys.indexOf(m.statKey));
 for(let i=0;i<trials;i++){
  const target=rng()*totalWeight;let lo=0,hi=sample.length-1;
  while(lo<hi){const mid=(lo+hi)>>>1;if(cumulative[mid]>target)hi=mid;else lo=mid+1;}
  const v=sample[lo].values;
  for(let a=0;a<v.length;a++){sums[a]+=v[a];for(let b=0;b<v.length;b++)cross[a][b]+=v[a]*v[b];}
  const winners=markets.map((m,j)=>{
   const x=v[indices[j]],result=x===m.line?'push':(m.direction==='OVER'?x>m.line:x<m.line)?'win':'loss';
   counts[j][result]++;return result==='win';
  });
  for(let a=0;a<winners.length;a++)if(winners[a])for(let b=a+1;b<winners.length;b++)if(winners[b])pairs[JSON.stringify([markets[a].id,markets[b].id])]++;
 }
 const means=sums.map(x=>x/trials);
 const covariance=cross.map((r,i)=>r.map((x,j)=>x/trials-means[i]*means[j]));
 const windows=Object.fromEntries([3,5,10,20].map(n=>{
  const games=ordered.slice(0,n),valid=games.filter(x=>x.complete);
  return [n,{games:games.length,completePairedGames:valid.length,complete:games.length===n&&valid.length===n,means:Object.fromEntries(statKeys.map((k,i)=>[k,valid.length?valid.reduce((s,x)=>s+x.values[i],0)/valid.length:null]))}];
 }));
 return {status:config?'HYPOTHETICAL_PLAYER_SCENARIO_ONLY':'PLAYER_HISTORY_RESEARCH_ONLY',modelId:config?'conditional-player-bootstrap-v2':'same-game-player-bootstrap-v1',sport:fixture.sport,eventId:fixture.eventId,athleteId:fixture.athleteId,scope,asOf,seed,completedTrials:trials,coverage:{...coverage,effectiveSampleSize},scenario:config?{assumptions:config,coverage:scenarioCoverage,conditionalHistoricalSelection:true,workloadSourceVerified:false,currentMinutesVerified:false,currentUsageVerified:false,opponentStrengthAdjustmentApplied:false}:null,halfLifeDays:historyHalfLifeDays(fixture.sport),trainingEventIds:sample.map(x=>x.row.eventId),statKeys,projectedMeans:Object.fromEntries(statKeys.map((k,i)=>[k,means[i]])),covariance,windows,markets:markets.map((m,i)=>({id:m.id,statKey:m.statKey,line:m.line,direction:m.direction,win:interval(counts[i].win,trials),loss:interval(counts[i].loss,trials),push:interval(counts[i].push,trials)})),jointWinFrequencies:Object.fromEntries(Object.entries(pairs).map(([k,v])=>[k,interval(v,trials)])),conditionalOnHistoricalParticipation:true,currentRosterVerified:false,availabilityApplied:false,opponentAdjustmentApplied:false,marketPricesUsed:false,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,venueSettlementVerified:false,approvedForBetting:false};
}
