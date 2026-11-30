/** Retrospective price movement audit and seeded, synthetic-only simulator. No execution/fills or ROI estimates. */
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const validPrice=x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
const horizons=[60,120,300];
const targets=[1,2,3,4,5,6];
const fail=reason=>({ok:false,reason,executionEligible:false,calibrationEligible:false,fillEvidence:false,simulatedTrials:0});
function validatedPoints(series,eventId){
 if(!series||!Array.isArray(series.points)||series.points.length>5000||typeof series.contractId!=='string'||!series.contractId)return null;
 const points=[...series.points].sort((a,b)=>a.observedAtUnix-b.observedAtUnix),seen=new Set();
 for(const p of points){
  if(p.eventId!==eventId||p.contractId!==series.contractId||p.venue!=='POLYMARKET_GLOBAL'||p.outcomeId!==series.outcome||p.observationKind!=='PROVIDER_PRICE_SAMPLE'||!hash(p.receiptSha256)||!Number.isSafeInteger(p.observedAtUnix)||p.observedAtUnix<1767225600||p.observedAtUnix>=1798761600||p.availableNotBeforeUnix!==p.observedAtUnix||p.executable!==false||p.fillEvidence!==false||!validPrice(p.price)||seen.has(p.observedAtUnix))return null;
  seen.add(p.observedAtUnix);
 }
 return points;
}
export function auditHistoricalMarketPath(archive){
 if(archive?.schema!=='V281_PUBLIC_MARKET_HISTORY_PROBE_V1'||archive.reason!=='HISTORICAL_PRICE_REFERENCE_CAPTURED'||archive.venue!=='POLYMARKET_GLOBAL'||archive.executionEligible!==false||archive.calibrationEligible!==false||archive.marketIdentityCertified!==false||typeof archive.eventId!=='string'||!Array.isArray(archive.observations)||archive.observations.length!==2)return fail('INVALID_REFERENCE_ARCHIVE');
 const distinct=new Set(),series=[];
 for(const s of archive.observations){
  if(distinct.has(s.contractId))return fail('DUPLICATE_CONTRACT');distinct.add(s.contractId);
  const p=validatedPoints(s,archive.eventId);if(!p)return fail('INVALID_PRICE_POINT');
  const byTime=new Map(p.map(x=>[x.observedAtUnix,x.price]));
  const steps=[];let missingMinuteTransitions=0;
  for(let i=1;i<p.length;i++){const dt=p[i].observedAtUnix-p[i-1].observedAtUnix;if(dt===60)steps.push(p[i].price-p[i-1].price);else missingMinuteTransitions++;}
  const windows=horizons.map(seconds=>{
   let complete=0,missing=0,zeroEntry=0,up=0,down=0,unchanged=0;
   const counts=targets.map(target=>({targetPercent:target,observedEndpointAtOrAbove:0}));
   for(const point of p){
    if(!point.price){zeroEntry++;continue;}
    // No interpolation and no returns crossing a missing sample.
    let full=true;for(let d=60;d<=seconds;d+=60)if(!byTime.has(point.observedAtUnix+d)){full=false;break;}
    if(!full){missing++;continue;}
    const change=byTime.get(point.observedAtUnix+seconds)-point.price;
    complete++;if(change>1e-12)up++;else if(change< -1e-12)down++;else unchanged++;
    for(const c of counts)if(change/point.price+1e-12>=c.targetPercent/100)c.observedEndpointAtOrAbove++;
   }
   return {seconds,completeWindows:complete,missingOrRightCensored:missing,zeroEntryExcluded:zeroEntry,up,down,unchanged,thresholdCounts:counts,classification:'OBSERVED_GROSS_PRICE_CHANGE_NOT_TRADE_RETURN'};
  });
  series.push({outcome:s.outcome,contractId:s.contractId,points:p.length,firstObservedAtUnix:p[0]?.observedAtUnix??null,lastObservedAtUnix:p.at(-1)?.observedAtUnix??null,exactMinuteTransitions:steps.length,nonMinuteTransitions:missingMinuteTransitions,windows});
 }
 return {ok:true,schema:'V282_PRICE_PATH_AUDIT_V1',reason:'SINGLE_GAME_DESCRIPTIVE_REFERENCE',eventId:archive.eventId,independentGames:1,correlatedOutcomes:series.length,series,simulatedTrials:0,trainingEligible:false,executionEligible:false,calibrationEligible:false,fillEvidence:false,netRoi:null};
}
/** The real-data gate remains closed until independently verified, disjoint fixture cohorts exist. */
export function historicalSimulationGate({verifiedTrainingGameIds,verifiedHoldoutGameIds,sourceAvailabilityVerified,marketIdentityCertified}={}){
 const good=a=>Array.isArray(a)&&a.every(x=>typeof x==='string'&&x.length>0)&&new Set(a).size===a.length;
 if(!good(verifiedTrainingGameIds)||!good(verifiedHoldoutGameIds))return fail('INVALID_INDEPENDENT_GAME_COHORTS');
 const t=new Set(verifiedTrainingGameIds);if(verifiedHoldoutGameIds.some(x=>t.has(x)))return fail('TRAIN_HOLDOUT_OVERLAP');
 if(t.size<200||verifiedHoldoutGameIds.length<100)return {...fail('INSUFFICIENT_INDEPENDENT_GAMES'),trainingGames:t.size,holdoutGames:verifiedHoldoutGameIds.length};
 if(sourceAvailabilityVerified!==true||marketIdentityCertified!==true)return fail('SOURCE_OR_MARKET_IDENTITY_UNVERIFIED');
 // The gate itself cannot certify training chronology or authorize fitting.
 return {...fail('CHRONOLOGY_AND_SOURCE_CERTIFICATION_REQUIRED'),trainingGames:t.size,holdoutGames:verifiedHoldoutGameIds.length};
}
/** Synthetic engine exercises reproducibility and threshold mechanics only. No real inputs accepted. */
export function simulateSyntheticFixture({fixtureKind,seed=23,trials=10000,steps=5}={}){
 if(fixtureKind!=='SYNTHETIC_FIXED_TEST_V1'||!Number.isSafeInteger(seed)||seed<1||seed>0xffffffff||!Number.isSafeInteger(trials)||trials<1||trials>10000||!Number.isSafeInteger(steps)||steps<1||steps>60)return fail('INVALID_SYNTHETIC_FIXTURE');
 let state=seed>>>0;const rnd=()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;};
 const counts=targets.map(target=>({targetPercent:target,touched:0,endedAtOrAbove:0}));let down=0;
 for(let i=0;i<trials;i++){
  let p=.5,peak=p;for(let j=0;j<steps;j++){p=Math.max(0,Math.min(1,p+[-.02,-.01,0,.01,.02][Math.floor(rnd()*5)]));peak=Math.max(peak,p);}
  if(p<.5-1e-12)down++;
  for(const c of counts){if((peak-.5)/.5+1e-12>=c.targetPercent/100)c.touched++;if((p-.5)/.5+1e-12>=c.targetPercent/100)c.endedAtOrAbove++;}
 }
 return {ok:true,reason:'SYNTHETIC_TEST_ONLY',simulatedTrials:trials,seed,steps,counts,down,calibrationEligible:false,executionEligible:false,fillEvidence:false,netRoi:null};
}
