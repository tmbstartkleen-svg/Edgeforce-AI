/** Research-only evaluation of previously recorded price-touch forecasts.
 * No price targets, execution estimates, or trade recommendations are generated.
 */
export function benchmarkMarketReplay({rows,asOf,minimumGames=50}={}){
 const cutoff=Date.parse(asOf??'');
 if(!Array.isArray(rows)||rows.length>20000||!Number.isFinite(cutoff)||
    !Number.isInteger(minimumGames)||minimumGames<30)throw Error('INVALID_REPLAY_BENCHMARK');
 const nonempty=x=>typeof x==='string'&&x.trim().length>0;
 const probability=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
 const grouped=new Map(),seen=new Set(),keys=new Set(),versionPairs=new Set();
 let rejected=0,duplicate=0;
 for(const r of rows){
  const forecast=Date.parse(r?.forecastCreatedAt??'');
  const baseline=Date.parse(r?.baselineObservedAt??'');
  const start=Date.parse(r?.gameStartedAt??'');
  const end=Date.parse(r?.gameEndedAt??'');
  const settled=Date.parse(r?.labelObservedAt??'');
  if(![r?.forecastId,r?.gameId,r?.marketId,r?.modelVersion,r?.baselineVersion,r?.sourceId,r?.replayEvidenceId].every(nonempty)||
     ![forecast,baseline,start,end,settled].every(Number.isFinite)||
     baseline>forecast||forecast>=start||start>=end||end>settled||settled>cutoff||
     r.historyComplete!==true||typeof r.observedTouch!=='boolean'||
     !probability(r.predictedTouchProbability)||!probability(r.baselineTouchProbability)){
    rejected++;continue;
  }
  const key=JSON.stringify([r.gameId,r.marketId,r.modelVersion,r.baselineVersion,r.forecastCreatedAt]);
  if(seen.has(r.forecastId)||keys.has(key)){duplicate++;continue;}
  seen.add(r.forecastId);keys.add(key);
  versionPairs.add(JSON.stringify([r.modelVersion,r.baselineVersion]));
  const y=Number(r.observedTouch);
  const g=grouped.get(r.gameId)??[];
  g.push({model:(r.predictedTouchProbability-y)**2,baseline:(r.baselineTouchProbability-y)**2});
  grouped.set(r.gameId,g);
 }
 const n=grouped.size;
 const mean=(xs)=>xs.reduce((a,b)=>a+b,0)/xs.length;
 const valid=n>=minimumGames&&duplicate===0&&rejected===0&&versionPairs.size===1;
 const perGame=[...grouped.values()].map(g=>({model:mean(g.map(x=>x.model)),baseline:mean(g.map(x=>x.baseline))}));
 const modelBrier=valid?mean(perGame.map(g=>g.model)):null;
 const baselineBrier=valid?mean(perGame.map(g=>g.baseline)):null;
 return {status:valid?'PAIRED_RESEARCH_EVALUATED':'INSUFFICIENT_OR_INVALID_EVIDENCE',
  distinctGames:n,acceptedForecasts:seen.size,rejected,duplicate,minimumGames,
  versionPairs:versionPairs.size,
  modelBrier,baselineBrier,brierDifference:valid?modelBrier-baselineBrier:null,
  brierSkill:valid&&baselineBrier>0?1-modelBrier/baselineBrier:null,
  weighting:'EQUAL_GAME_WEIGHT',label:'HISTORICAL_PRICE_TOUCH_NOT_FILL',
  independentSourceAuthenticated:false,outOfSampleCertified:false,
  fillProbability:null,profitabilityEstablished:false,executableSelection:false};
}
