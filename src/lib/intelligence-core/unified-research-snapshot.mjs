/** Dated reviewed CI snapshot, NOT a live or calibrated research feed. */
const windows=(seconds,complete,up,down,unchanged,thresholds)=>({seconds,complete,up,down,unchanged,thresholds});
export const researchSnapshot=Object.freeze({
 project:'EdgeForce',asOf:'2026-11-30',classification:'DATED_REFERENCE_ONLY',
 periodStart:'2026-01-01',through:'2026-11-29',plannedPartitions:2664,firstBatchFixtures:59,actionGames:4,actions:1820,minuteBuckets:176,playerReferences:1691,scoringActions:408,
 marketGames:1,priceSamples:286,matchedActionPricePairs:941,staleActionPricePairs:33,
 syntheticTrials:10000,syntheticReplay:{entries:3,exits:2,wins:1,losses:1,unfilledExits:1,capitalReconciles:true},
 historicalVerifiedFills:0,historicalNetRoi:null,calibratedBrier:null,calibratedLogLoss:null,verifiedTrainingGames:0,verifiedHoldoutGames:0,requiredTrainingGames:200,requiredHoldoutGames:100,
 calibrationEligible:false,executionEligible:false,liveStreamVerified:false,
 series:[
 {outcome:'Heat',points:143,windows:[windows(60,34,13,16,5,[11,9,7,5,4,2]),windows(120,12,5,6,1,[5,4,3,2,2,2]),windows(300,0,0,0,0,[0,0,0,0,0,0])]},
 {outcome:'Pistons',points:143,windows:[windows(60,56,23,23,10,[20,16,13,11,10,9]),windows(120,27,11,13,3,[11,9,8,6,4,4]),windows(300,3,2,1,0,[2,2,2,2,2,2])]}
 ],
 sources:[
 {label:'V279 fixture discovery',runId:46383561662,artifactId:15360395025,head:'c79d959cc6bc28cb86eac820a71f62e6cc8e25a3'},
 {label:'V280 action references',runId:46384549012,artifactId:15359074886,head:'fbf6041d0ff4382d9bdd5f59532010223feebd3c'},
 {label:'V281 market history',runId:46384993246,artifactId:15360501698,head:'9c74aa0034c08a9f3fc845bddf11c86485c20710'},
 {label:'V282 price path audit',runId:46385468940,artifactId:15359854623,head:'43877c3c713b3b443af28aab8d9eacb97d5c6608'},
 {label:'V283 accounting',runId:46385792760,artifactId:15361125552,head:'0400fc698b66469ca824f875f841d6402a8e15d9'},
 {label:'V284 replay ledger',runId:46385994904,artifactId:15360428221,head:'2217762a03c2b5afa85be7f6c8eb783c68c10507'}
 ]});
export function summarizeReferenceWindows({outcome='ALL',seconds=60}={}){
 if(!['ALL','Heat','Pistons'].includes(outcome)||![60,120,300].includes(seconds))throw Error('INVALID_FILTER');
 const series=researchSnapshot.series.filter(s=>outcome==='ALL'||s.outcome===outcome);
 const result={seconds,outcome,independentGames:1,contracts:series.length,pricePoints:0,complete:0,missingOrRightCensored:0,up:0,down:0,unchanged:0,thresholds:[0,0,0,0,0,0],rates:[null,null,null,null,null,null],classification:'OBSERVED_GROSS_PRICE_CHANGE_NOT_TRADE_RETURN'};
 for(const s of series){const w=s.windows.find(x=>x.seconds===seconds);result.pricePoints+=s.points;result.complete+=w.complete;result.missingOrRightCensored+=s.points-w.complete;result.up+=w.up;result.down+=w.down;result.unchanged+=w.unchanged;w.thresholds.forEach((n,i)=>result.thresholds[i]+=n);}
 if(result.complete)result.rates=result.thresholds.map(n=>n/result.complete);
 return result;
}
