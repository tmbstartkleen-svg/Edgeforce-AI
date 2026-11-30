/** Main dashboard display semantics; no live certification or model promotion. */
export function displayDbCount(stats,key){
 if(stats?.ok!==true||stats?.configured!==true)return 'Unavailable';
 const n=stats.counts?.[key];return Number.isSafeInteger(n)&&n>=0?n.toLocaleString('en-US'):'Unavailable';
}
export function acceptedProviderLatency(panel){
 const values=(Array.isArray(panel)?panel:[]).filter(x=>x&&Number.isSafeInteger(x.acceptedMarkets)&&x.acceptedMarkets>0).map(x=>x.latencyMs).filter(x=>typeof x==='number'&&Number.isFinite(x)&&x>0);
 return values.length?Math.min(...values):null;
}
export const reviewedHistoricalEvidence=Object.freeze({asOf:'2026-11-30',fixtureReferences:428,attemptedPartitions:112,totalPartitions:2664,emptyUnverified:55,actionFixtures:12,actions:5473,minuteBuckets:533,playerReferenceActions:5053,priceReferences:286,matchedActionPricePairs:941,verifiedTrainingGames:0,verifiedHoldoutGames:0,verifiedPlayerStatDeltas:0,coverageCertified:false,calibrationEligible:false,executionEligible:false,fixtureRun:46389143276,actionRun:46389403446});
