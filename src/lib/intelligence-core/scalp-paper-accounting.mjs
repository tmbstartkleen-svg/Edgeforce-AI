/** EdgeForce (Gambly + MarketFlow) V283: synthetic-only accounting tests.
 * No observed price is treated as a fill. No venue connection or order submission.
 * Currency: integer millionths of one USD, quantity: whole contracts.
 */
const USD=1000000;
const TARGETS=Object.freeze([100,200,300,400,500,600]);
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const money=x=>integer(x,0,USD);
const fee=x=>integer(x,0,USD*100000);
const synthetic=x=>x?.fixtureKind==='SYNTHETIC_FIXED_TEST_V1';
const blocked=reason=>({ok:false,reason,netProfitMicros:null,netRoi:null,executionEligible:false,calibrationEligible:false,fillEvidence:false});
const flags={classification:'SYNTHETIC_ACCOUNTING_ONLY',executionEligible:false,calibrationEligible:false,fillEvidence:false};
export function accountSyntheticRoundTrip(x){
 if(!synthetic(x))return blocked('SYNTHETIC_FIXTURE_REQUIRED');
 const {quantity,entryAskMicros,exitBidMicros,entryFeeMicros,exitFeeMicros,entrySlippageMicros,exitSlippageMicros,entryDepth,exitDepth,entryAt,exitAt}=x;
 if(!integer(quantity,1,100000)||!money(entryAskMicros)||!money(exitBidMicros)||!money(entrySlippageMicros)||!money(exitSlippageMicros)||!fee(entryFeeMicros)||!fee(exitFeeMicros)||!integer(entryDepth,0,100000)||!integer(exitDepth,0,100000)||!integer(entryAt,0,1e12)||!integer(exitAt,0,1e12)||exitAt<=entryAt)return blocked('INVALID_OR_NONCHRONOLOGICAL_INPUT');
 if(entryDepth<quantity||exitDepth<quantity)return blocked('INSUFFICIENT_SYNTHETIC_DEPTH');
 if(entryAskMicros+entrySlippageMicros>USD||exitBidMicros<exitSlippageMicros)return blocked('INVALID_EFFECTIVE_PRICE');
 const cost=quantity*(entryAskMicros+entrySlippageMicros)+entryFeeMicros;
 if(cost<=0)return blocked('ZERO_COST_DENOMINATOR');
 const proceeds=quantity*(exitBidMicros-exitSlippageMicros)-exitFeeMicros;
 const net=proceeds-cost;
 return {ok:true,...flags,quantity,capitalCommittedMicros:cost,netProceedsMicros:proceeds,netProfitMicros:net,netRoi:net/cost,holdingSeconds:exitAt-entryAt,priceMovementMicros:exitBidMicros-entryAskMicros,targets:TARGETS.map(bps=>({targetBps:bps,reached:BigInt(net)*10000n>=BigInt(cost)*BigInt(bps)})),aboveSixPercent:BigInt(net)*10000n>BigInt(cost)*600n};
}
/** Complete synthetic payoff matrix. No claim of simultaneous market execution. */
export function accountSyntheticCoveredBasket(x){
 if(!synthetic(x))return blocked('SYNTHETIC_FIXTURE_REQUIRED');
 const {outcomes,legs,quantity,simultaneousFixture,settlementEquivalentFixture}=x;
 if(!Array.isArray(outcomes)||![2,3].includes(outcomes.length)||new Set(outcomes).size!==outcomes.length||outcomes.some(o=>typeof o!=='string'||!o)||!Array.isArray(legs)||legs.length!==outcomes.length||!integer(quantity,1,100000)||simultaneousFixture!==true||settlementEquivalentFixture!==true)return blocked('UNVERIFIED_SYNTHETIC_BASKET_STRUCTURE');
 const seen=new Set();let cost=0;
 for(const l of legs){
  if(!l||!outcomes.includes(l.outcome)||seen.has(l.outcome)||!money(l.askMicros)||!money(l.slippageMicros)||l.askMicros+l.slippageMicros>USD||!fee(l.feeMicros)||!integer(l.depth,0,100000)||l.depth<quantity||!Array.isArray(l.payoffMicros)||l.payoffMicros.length!==outcomes.length)return blocked('MISSING_OR_UNFILLABLE_SYNTHETIC_LEG');
  if(!l.payoffMicros.every((v,i)=>v===(outcomes[i]===l.outcome?USD:0)))return blocked('INVALID_SYNTHETIC_PAYOFF_MATRIX');
  seen.add(l.outcome);cost+=quantity*(l.askMicros+l.slippageMicros)+l.feeMicros;
 }
 if(cost<=0)return blocked('ZERO_COST_DENOMINATOR');
 const net=quantity*USD-cost;
 return {ok:true,...flags,quantity,capitalCommittedMicros:cost,syntheticSettlementPayoutMicros:quantity*USD,netProfitMicros:net,netRoi:net/cost,positiveAfterCosts:net>0,targets:TARGETS.map(bps=>({targetBps:bps,reached:BigInt(net)*10000n>=BigInt(cost)*BigInt(bps)})),aboveSixPercent:BigInt(net)*10000n>BigInt(cost)*600n,liveArbitrageVerified:false};
}
/** A retrospective price audit is not execution or fill evidence. */
export function assessScalpEvidence(report){
 if(report?.audit?.schema!=='V282_PRICE_PATH_AUDIT_V1'||report.audit.executionEligible!==false||report.audit.fillEvidence!==false||report.audit.calibrationEligible!==false||report.audit.independentGames!==1)return blocked('UNRECOGNIZED_REFERENCE_AUDIT');
 return {...blocked('MISSING_INDEPENDENT_GAMES_AND_FILL_EVIDENCE'),referenceGames:1,correlatedOutcomeSeries:report.audit.correlatedOutcomes,observedPriceChangesAvailable:true,observedTradeReturnsAvailable:false,certifiedLiveArbitrageCount:0,certifiedDirectionalScalpCount:0};
}
