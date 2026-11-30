import {historyWeight,describeIndependentForm} from './independent-form-context.mjs';
/** Research-only independent individual-sport outcomes. No prices or market model inputs. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const METHODS=['KO_TKO','SUBMISSION','DECISION','DISQUALIFICATION'];
function scope(f){
 if(!f||![f.providerId,f.leagueId,f.eventId,f.participantAId,f.participantBId].every(id)||f.participantAId===f.participantBId)return null;
 if(f.sport==='tennis'&&f.scope==='COMPLETED_SINGLES_MATCH'&&[3,5].includes(f.bestOf)&&['HARD','CLAY','GRASS','CARPET'].includes(f.surface)&&['INDOOR','OUTDOOR'].includes(f.environment))return JSON.stringify([f.sport,f.leagueId,f.scope,f.bestOf,f.surface,f.environment]);
 if(f.sport==='table-tennis'&&f.scope==='COMPLETED_SINGLES_MATCH'&&[3,5,7].includes(f.bestOf))return JSON.stringify([f.sport,f.leagueId,f.scope,f.bestOf]);
 if(f.sport==='mma'&&f.scope==='COMPLETED_BOUT'&&[3,5].includes(f.scheduledRounds)&&id(f.weightClass)&&id(f.ruleset))return JSON.stringify([f.sport,f.leagueId,f.scope,f.scheduledRounds,f.weightClass,f.ruleset]);
 return null;
}
function outcome(row){
 if(row.sport==='mma'){
  if(row.outcome==='DRAW'&&row.method==='DRAW')return {winner:'DRAW',method:'DRAW'};
  if(!['A_WIN','B_WIN'].includes(row.outcome)||!METHODS.includes(row.method))return null;
  return {winner:row.outcome==='A_WIN'?'A':'B',method:row.method};
 }
 const target=(row.bestOf+1)/2,a=row.aSets,b=row.bSets;
 if(!Number.isInteger(a)||!Number.isInteger(b)||a<0||b<0||!((a===target&&b<target)||(b===target&&a<target)))return null;
 const winner=a>b?'A':'B';
 if(row.winnerId!==(winner==='A'?row.participantAId:row.participantBId))return null;
 return {winner,aSets:a,bSets:b};
}
function reverse(o){
 return {...o,winner:o.winner==='A'?'B':o.winner==='B'?'A':'DRAW',...(o.aSets!==undefined?{aSets:o.bSets,bSets:o.aSets}:{})};
}
function random(seed){
 let state=seed>>>0;
 return ()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
}
function interval(hits,n){
 const p=hits/n,z=1.959963984540054,d=1+z*z/n,c=(p+z*z/(2*n))/d,r=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
 return {hits,frequency:p,monteCarloStandardError:Math.sqrt(p*(1-p)/n),samplingInterval95:[hits===0?0:Math.max(0,c-r),hits===n?1:Math.min(1,c+r)]};
}
export function runIndependentIndividualResearch({fixture,history,asOf,seed=1,trials=10000,totalSetsLine}={}){
 const blocked=(reason,coverage)=>({status:'BLOCKED',reason,...(coverage?{coverage}:{}),modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,approvedForBetting:false});
 const targetScope=scope(fixture),cutoff=time(asOf),start=time(fixture?.startAt);
 if(!targetScope||!Number.isFinite(cutoff)||!Number.isFinite(start)||cutoff>=start)return blocked('INVALID_FIXTURE_OR_SCOPE');
 if(!Array.isArray(history)||history.length>10000||!Number.isInteger(seed)||seed<1||seed>4294967295||![1000,10000,100000].includes(trials))return blocked('INVALID_RESEARCH_CONFIGURATION');
 if(totalSetsLine!==undefined&&(fixture.sport==='mma'||!Number.isFinite(totalSetsLine)||totalSetsLine<0||totalSetsLine>fixture.bestOf||!Number.isInteger(totalSetsLine*2)))return blocked('UNSUPPORTED_TOTAL_SETS_LINE');
 const records=new Map(),conflicts=new Set();let rejected=0,duplicates=0;
 for(const row of history){
  const s=time(row?.startAt),c=time(row?.completedAt),o=time(row?.observedAt);
  const result=row&&scope(row)===targetScope?outcome(row):null;
  if(!result||row.providerId!==fixture.providerId||row.eventId===fixture.eventId||row.status!=='COMPLETED'||row.completed!==true||!hash(row.evidenceSha256)||![s,c,o].every(Number.isFinite)||!(s<c&&c<=o&&o<=cutoff)){rejected++;continue;}
  // Same event must have the same participant identities, scores and evidence.
  const signature=JSON.stringify([row.participantAId,row.participantBId,result,s,c,row.evidenceSha256]);
  const previous=records.get(row.eventId);
  if(previous){duplicates++;if(previous.signature!==signature)conflicts.add(row.eventId);continue;}
  records.set(row.eventId,{row,result,signature});
 }
 const games=[...records.values()].filter(r=>!conflicts.has(r.row.eventId)).sort((a,b)=>time(a.row.startAt)-time(b.row.startAt)||a.row.eventId.localeCompare(b.row.eventId));
 const A=fixture.participantAId,B=fixture.participantBId;
 const contains=(r,p)=>r.row.participantAId===p||r.row.participantBId===p;
 const aGames=games.filter(r=>contains(r,A)),bGames=games.filter(r=>contains(r,B));
 const coverage={leagueMatches:games.length,participantAMatches:aGames.length,participantBMatches:bGames.length,rejected,duplicates,conflictingEvents:conflicts.size};
 if(games.length<30||aGames.length<5||bGames.length<5)return blocked('INSUFFICIENT_MATCH_HISTORY',coverage);
 // Symmetric ten-match league prior, weighted by recency; each participant event once.
 const pool=[];
 const weight=g=>historyWeight(g.row.completedAt,cutoff,fixture.sport);
 const leagueWeight=games.reduce((s,g)=>s+weight(g),0);
 const formContext=describeIndependentForm(games.map(g=>({eventId:g.row.eventId,a:g.row.participantAId,b:g.row.participantBId,resultA:g.result.winner==='DRAW'?.5:g.result.winner==='A'?1:0,completedAt:g.row.completedAt,observedAt:g.row.observedAt})),{sport:fixture.sport,cutoff,targetStart:start,participantA:A,participantB:B});
 const strengthTilt=.15*Math.tanh(formContext.ratingDifference/400);
 for(const g of games){
  const priorWeight=5*weight(g)/leagueWeight;
  pool.push({outcome:g.result,weight:priorWeight},{outcome:reverse(g.result),weight:priorWeight});
  if(contains(g,A))pool.push({outcome:g.row.participantAId===A?g.result:reverse(g.result),weight:weight(g)});
  else if(contains(g,B))pool.push({outcome:g.row.participantBId===B?g.result:reverse(g.result),weight:weight(g)});
 }
 for(const item of pool)item.weight*=Math.exp(item.outcome.winner==='A'?strengthTilt:item.outcome.winner==='B'?-strengthTilt:0);
 let totalWeight=0;const cumulative=pool.map(x=>{totalWeight+=x.weight;return totalWeight;});
 const rng=random(seed),counts={participantAWin:0,participantBWin:0,draw:0};
 if(fixture.sport==='mma')for(const method of METHODS){counts['A_'+method]=0;counts['B_'+method]=0;}
 if(totalSetsLine!==undefined)Object.assign(counts,{overSets:0,underSets:0,setsPush:0});
 let aSets=0,bSets=0;
 for(let i=0;i<trials;i++){
  const target=rng()*totalWeight;let lo=0,hi=pool.length-1;
  while(lo<hi){const mid=(lo+hi)>>>1;if(cumulative[mid]>target)hi=mid;else lo=mid+1;}
  const x=pool[lo].outcome;
  counts[x.winner==='A'?'participantAWin':x.winner==='B'?'participantBWin':'draw']++;
  if(fixture.sport==='mma'){if(x.winner!=='DRAW')counts[x.winner+'_'+x.method]++;}
  else{
   aSets+=x.aSets;bSets+=x.bSets;
   if(totalSetsLine!==undefined){const n=x.aSets+x.bSets;counts[n>totalSetsLine?'overSets':n<totalSetsLine?'underSets':'setsPush']++;}
  }
 }
 return {status:'INDIVIDUAL_HISTORY_RESEARCH_ONLY',modelId:'recency-strength-individual-bootstrap-v2',sport:fixture.sport,eventId:fixture.eventId,scope:fixture.scope,asOf,seed,completedTrials:trials,coverage,formContext:{...formContext,strengthTilt},trainingEventIds:games.map(g=>g.row.eventId),frequencies:Object.fromEntries(Object.entries(counts).map(([k,v])=>[k,interval(v,trials)])),projectedSets:fixture.sport==='mma'?null:{participantA:aSets/trials,participantB:bSets/trials,total:(aSets+bSets)/trials},totalSetsLine:totalSetsLine??null,marketPricesUsed:false,modelProbability:null,calibrated:false,sourceAuthenticityCertified:false,venueSettlementVerified:false,approvedForBetting:false};
}
