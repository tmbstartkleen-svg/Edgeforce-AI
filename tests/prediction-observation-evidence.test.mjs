import {buildMarketBehaviorEvidence} from '../src/lib/intelligence-core/market-behavior-evidence.mjs';
import {evaluateReplayCalibration} from '../src/lib/intelligence-core/prediction-replay-calibration.mjs';
import {replayObservedDipScenario,replayStoredTradeWindow,runWarehouseReplayBatch} from '../src/lib/intelligence-core/prediction-dip-replay.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {observedProbability,observedIdentity,observedTimestamp,referenceBook,explicitBinaryPrices,dedupeReferenceContracts,observedTradeTimestamp,observedTradeSize,observedKalshiPrice,binaryTradeEvidence,observedYesTradePrice,summarizeObservedDipPath} from '../src/lib/intelligence-core/prediction-observation-evidence.mjs';
test('rejects missing, coerced and out-of-range price observations',()=>{
 for(const x of [null,undefined,'',false,true,NaN,Infinity,-.1,1.1,50,'50','not a price'])assert.equal(observedProbability(x),undefined);
 assert.equal(observedProbability('0.45'),.45);assert.equal(observedProbability(0),0);assert.equal(observedProbability(1),1);
});
test('requires real source identity and timezone-bearing timestamps',()=>{
 for(const x of [null,undefined,' ',12])assert.equal(observedIdentity(x),undefined);
 assert.equal(observedIdentity('abc-123'),'abc-123');
 assert.equal(observedTimestamp('2026-11-29T12:00:00'),undefined);
 assert.equal(observedTimestamp('2026-11-29T12:00:00Z'),'2026-11-29T12:00:00Z');
});
test('binary outcome labels determine price ordering, with no invented complement',()=>{
 assert.deepEqual(explicitBinaryPrices('["No","Yes"]','["0.43","0.54"]'),{yes:.54,no:.43});
 for(const [outcomes,prices] of [[['Home','Away'],[.4,.6]],[['Yes','No','Draw'],[.4,.4,.2]],[['Yes','No'],[.4]],[['Yes','No'],[.4,null]],[['Yes','Yes'],[.4,.6]]])assert.equal(explicitBinaryPrices(outcomes,prices),null);
});
test('crossed or missing books cannot become synthetic executable quotes',()=>{
 assert.deepEqual(referenceBook(.7,.3),{bid:undefined,ask:undefined});
 assert.deepEqual(referenceBook(undefined,.5),{bid:undefined,ask:.5});
 assert.deepEqual(referenceBook(.4,.5),{bid:.4,ask:.5});
});
test('provider adapters consume strict evidence; title matching stays heuristic',()=>{
 const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
 const config=read('src/lib/predictionMarkets.ts'),poly=read('src/lib/providers/polymarket.ts'),kalshi=read('src/lib/providers/kalshi.ts'),flow=read('src/lib/predictionFlow.ts');
 assert.match(config,/if\(!id\|\|!title\|\|yes===undefined\|\|no===undefined\)return \[\]/);
 assert.match(config,/sourceObservedAt:observedTimestamp\(/);
 assert.match(poly,/explicitBinaryPrices\(row.outcomes,row.outcomePrices\)/);
 assert.doesNotMatch(poly,/polymarket-\$\{index\}/);
 assert.match(kalshi,/noProbabilityKind:'IMPLIED_COMPLEMENT'/);
 assert.doesNotMatch(kalshi,/kalshi-\$\{index\}/);
 assert.match(flow,/matchQuality:'HEURISTIC'/);
 assert.doesNotMatch(flow,/matchQuality:bestSim/);
});

test('observation timestamps reject impossible calendar dates and rollover hours',()=>{
 for(const value of ['2026-02-29T00:00:00Z','2024-02-30T00:00:00Z','2026-04-31T12:00:00-05:00','1900-02-29T00:00:00Z','2026-11-29T24:00:00Z','2026-11-29T12:60:00Z','2026-11-29T12:00:60Z'])
  assert.equal(observedTimestamp(value),undefined,value);
 for(const value of ['2024-02-29T00:00:00Z','2000-02-29T12:00:00Z','2026-11-29T12:00-05:00','2026-11-29T12:00:00.123Z'])
  assert.equal(observedTimestamp(value),value,value);
});

const duplicateClock=Date.parse('2026-11-29T12:05:00Z');
const contract={source:'Kalshi',venueType:'PREDICTION_EXCHANGE',id:'market-1',title:'Example outcome',sourceEventId:'event-1',yesProbability:.4,noProbability:.6,modelProbability:.4,volume:100};
test('reference dedupe separates provider and exchange identity namespaces',()=>{
 const r=dedupeReferenceContracts([contract,{...contract,venueType:'PREDICTION_PROVIDER',yesProbability:.6,noProbability:.4}],duplicateClock);
 assert.equal(r.contracts.length,2);assert.equal(r.withheldGroups,0);
});
test('unresolved duplicate price or fixture conflicts are withheld even with high volume',()=>{
 for(const other of [{...contract,yesProbability:.7,noProbability:.3,volume:10000},{...contract,sourceEventId:'event-2'},{...contract,title:'Another outcome'}]){
  const r=dedupeReferenceContracts([contract,other],duplicateClock);
  assert.equal(r.withheldGroups,1);assert.deepEqual(r.contracts,[]);
 }
 const equal=dedupeReferenceContracts([contract,{...contract,volume:200}],duplicateClock);
 assert.equal(equal.contracts[0].volume,200);
});
test('newest dated observation wins; same-time conflicts and future timestamps fail closed',()=>{
 const old={...contract,sourceObservedAt:'2026-11-29T12:00:00Z',volume:99999};
 const next={...contract,sourceObservedAt:'2026-11-29T12:04:00Z',yesProbability:.5,noProbability:.5,volume:10};
 assert.deepEqual(dedupeReferenceContracts([old,next],duplicateClock).contracts,[next]);
 assert.equal(dedupeReferenceContracts([next,{...next,yesProbability:.8}],duplicateClock).withheldGroups,1);
 assert.equal(dedupeReferenceContracts([old,{...next,sourceObservedAt:undefined}],duplicateClock).withheldGroups,1);
 assert.equal(dedupeReferenceContracts([{...next,sourceObservedAt:'2026-11-29T12:06:00Z'}],duplicateClock).withheldGroups,1);
});

test('trade observations require valid upstream time and do not invent a recent timestamp',()=>{
 const now=Date.parse('2026-11-29T12:05:00Z');
 for(const value of [null,undefined,'',false,'not-a-date','2026-11-29T12:04:00','2026-02-29T00:00:00Z','2026-11-29T12:06:00Z',Infinity,0,-1,1e30]){
  assert.equal(observedTradeTimestamp(value,now),undefined);
 }
 const expected='2026-11-29T12:04:00.000Z',ms=Date.parse(expected);
 for(const value of [expected,ms,ms/1000,String(ms/1000)]){
  assert.equal(observedTradeTimestamp(value,now),expected);
 }
});
test('trade size and price evidence never coerces missing values or ambiguous units',()=>{
 for(const value of [null,undefined,'',false,true,0,-1,Infinity,'Infinity','not-a-size'])assert.equal(observedTradeSize(value),undefined);
 assert.equal(observedTradeSize('2.5'),2.5);
 assert.equal(observedKalshiPrice(undefined,1),.01);
 assert.equal(observedKalshiPrice('1.00',undefined),1);
 assert.equal(observedKalshiPrice('0.01',50),.01);
 assert.equal(observedKalshiPrice('invalid',50),undefined);
 assert.equal(observedKalshiPrice(undefined,1.5),undefined);
 assert.equal(observedKalshiPrice(undefined,101),undefined);
 assert.equal(observedKalshiPrice(undefined,true),undefined);
});
test('prediction tape uses upstream evidence rather than fallback prices or collection timestamps',()=>{
 const flow=readFileSync(new URL('../src/lib/predictionFlow.ts',import.meta.url),'utf8');
 assert.match(flow,/observedKalshiPrice\(row\.yes_price_dollars/);
 assert.match(flow,/observedProbability\(row\.price\)/);
 assert.match(flow,/observedTradeSize\(row\.size\)/);
 assert.match(flow,/observedTradeTimestamp\(row\.timestamp/);
 assert.doesNotMatch(flow,/parseUnixOrIso|parseDollarProbability|asNum\(row\.price/);
 assert.equal((flow.match(/ts>now/g)||[]).length,2);
});

test('binary outcome prices remain independent of the buy or sell side',()=>{
 for(const [outcome,side,expectedYes,expectedDirection,expectedFlow] of [
  ['YES','BUY',.25,'YES',2.5],
  ['YES','SELL',.25,'NO',-2.5],
  ['NO','BUY',.75,'NO',-2.5],
  ['NO','SELL',.75,'YES',2.5]
 ]){
  const r=binaryTradeEvidence(outcome,side,.25,10);
  assert.equal(r.yesPrice,expectedYes);
  assert.equal(r.direction,expectedDirection);
  assert.equal(r.signedYesFlow,expectedFlow);
  assert.equal(observedYesTradePrice(outcome,.25),expectedYes);
 }
 assert.equal(observedYesTradePrice('YES',0),0);
 assert.equal(observedYesTradePrice('NO',0),1);
 assert.equal(observedYesTradePrice('Team A',.25),undefined);
 assert.equal(binaryTradeEvidence('Team A','BUY',.25,10),undefined);
 assert.equal(binaryTradeEvidence('YES','UNKNOWN',.25,10),undefined);
 assert.equal(binaryTradeEvidence('YES','BUY',null,10),undefined);
});
test('momentum uses explicit outcome rather than directional flow',()=>{
 const flow=readFileSync(new URL('../src/lib/predictionFlow.ts',import.meta.url),'utf8');
 assert.match(flow,/binaryTradeEvidence\(outcome,side,price,size\)/);
 assert.match(flow,/observedYesTradePrice\(first\.outcome,first\.price\)/);
 assert.match(flow,/observedYesTradePrice\(last\.outcome,last\.price\)/);
 assert.match(flow,/if\(ordered\.length<2\)continue/);
 assert.doesNotMatch(flow,/yesEquivalentPrice/);
});

const dipClock=Date.parse('2026-11-29T12:00:00Z');
const print=(minutes,price,outcome='YES')=>({timestamp:new Date(dipClock+minutes*60000).toISOString(),price,outcome});
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-10,`${actual} != ${expected}`);
test('observed path reconstructs chronological dip and rebound without inventing fills',()=>{
 const r=summarizeObservedDipPath([print(-4,.65),print(-8,.80),print(-6,.30),print(-2,.70)],dipClock);
 assert.equal(r.status,'OBSERVED_REFERENCE_PATH');
 assert.equal(r.samples,4);assert.equal(r.executable,false);
 near(r.yesDip.drawdown,.50);near(r.yesDip.troughPrice,.30);
 near(r.yesDip.postTroughHigh,.70);near(r.yesDip.recoveredFraction,.80);
 near(r.impliedNoDip.drawdown,.40);
});
test('long gaps and ambiguous same-time prints break continuity',()=>{
 const r=summarizeObservedDipPath([print(-90,.90),print(-5,.20),print(-4,.30),print(-4,.60),print(-3,.10)],dipClock);
 assert.equal(r.gapBreaks,1);assert.equal(r.ambiguousTimes,1);
 assert.equal(r.status,'INSUFFICIENT_CONTIGUOUS_OBSERVATIONS');
 assert.equal(r.yesDip,null);assert.equal(r.impliedNoDip,null);
});
test('unmapped outcomes and future prices cannot become dip observations',()=>{
 const r=summarizeObservedDipPath([print(-5,.70),print(-4,.20,'Team A'),print(1,.10),print(-3,.25,'NO'),print(-3,.75)],dipClock);
 assert.equal(r.excluded,2);assert.equal(r.samples,2);assert.equal(r.ambiguousTimes,0);
 assert.equal(r.yesDip,null);near(r.impliedNoDip.drawdown,.05);
 assert.throws(()=>summarizeObservedDipPath([],dipClock,0),/INVALID_DIP_PATH_INPUT/);
});

const replayScope={venue:'Kalshi',marketId:'match-1',outcome:'YES'};
const replayPolicy={triggerDrop:.20,targetGain:.10,stopDrop:.10,entryCost:.01,exitCost:.02,maxGapMs:300000};
const replayPrint=(minute,price,overrides={})=>({...replayScope,timestamp:new Date(dipClock+minute*60000).toISOString(),price,...overrides});
test('chronological replay uses separate signal, entry and exit observations with assumed costs',()=>{
 const r=replayObservedDipScenario([replayPrint(-3,.50),replayPrint(-6,.70),replayPrint(-4,.39),replayPrint(-5,.45),replayPrint(-2,.80)],replayScope,replayPolicy,dipClock);
 assert.equal(r.status,'COMPLETED_REFERENCE_SCENARIO');
 assert.equal(r.reason,'TARGET_OBSERVED');
 near(r.signal.price,.45);near(r.entry.price,.39);near(r.exit.price,.50);
 assert.ok(r.signal.timestamp<r.entry.timestamp&&r.entry.timestamp<r.exit.timestamp);
 near(r.scenarioNetPerContract,.08);near(r.scenarioRoi,.08/.40);
 assert.equal(r.executable,false);assert.equal(r.fillVerified,false);assert.equal(r.feeVerified,false);
});
test('replay does not fabricate an entry after a bounce or an exit across a tape gap',()=>{
 const a=replayObservedDipScenario([replayPrint(-6,.70),replayPrint(-5,.45),replayPrint(-4,.50),replayPrint(-3,.90)],replayScope,replayPolicy,dipClock);
 assert.equal(a.status,'ENTRY_NOT_OBSERVED');assert.equal(a.entry,null);assert.equal(a.scenarioRoi,null);
 const b=replayObservedDipScenario([replayPrint(-12,.70),replayPrint(-11,.45),replayPrint(-10,.40),replayPrint(-1,.80)],replayScope,replayPolicy,dipClock);
 assert.equal(b.status,'OPEN_UNRESOLVED');assert.equal(b.reason,'DATA_GAP');assert.equal(b.exit,null);assert.equal(b.scenarioRoi,null);
});
test('adverse observations include losses and fees; incomplete positions have no realized scenario ROI',()=>{
 const tape=[replayPrint(-6,.70),replayPrint(-5,.45),replayPrint(-4,.40),replayPrint(-3,.27)];
 const r=replayObservedDipScenario(tape,replayScope,replayPolicy,dipClock);
 assert.equal(r.reason,'STOP_OBSERVED');near(r.scenarioNetPerContract,-.16);near(r.scenarioRoi,-.16/.41);
 const open=replayObservedDipScenario(tape.slice(0,3),replayScope,replayPolicy,dipClock);
 assert.equal(open.status,'OPEN_UNRESOLVED');assert.equal(open.scenarioNetPerContract,null);
});
test('scope isolation and timestamp ambiguity prevent fabricated price paths',()=>{
 const tape=[replayPrint(-6,.70),replayPrint(-5,.45),replayPrint(-4,.40),replayPrint(-3,.90,{outcome:'NO'}),replayPrint(-3,.90,{marketId:'match-2'}),replayPrint(-3,.90,{venue:'Polymarket'}),replayPrint(1,.90)];
 const r=replayObservedDipScenario(tape,replayScope,replayPolicy,dipClock);
 assert.equal(r.status,'OPEN_UNRESOLVED');assert.equal(r.excluded,4);
 const conflict=replayObservedDipScenario([...tape,replayPrint(-2,.35),replayPrint(-2,.60)],replayScope,replayPolicy,dipClock);
 assert.equal(conflict.reason,'AMBIGUOUS_TIMESTAMP');assert.equal(conflict.exit,null);
 assert.throws(()=>replayObservedDipScenario([],replayScope,{...replayPolicy,entryCost:-.01},dipClock),/INVALID_DIP_REPLAY_INPUT/);
});

const warehouseScope={venue:'Kalshi',marketId:'match-1'};
const warehouseWindow={startMs:dipClock-60*60000,endMs:dipClock,maxRows:100};
const stored=(minute,price,id,overrides={})=>{
 const raw={...replayPrint(minute,price),id,referenceEvidenceVersion:'V209_DIRECT_TRADE',...overrides};
 return {venue:raw.venue,marketId:raw.marketId,tradeId:id,price,timestampMs:Date.parse(raw.timestamp),raw};
};
test('warehouse replay reports completed-only scenario returns and excludes legacy and mismatched evidence',()=>{
 const rows=[stored(-6,.70,'a'),stored(-5,.45,'b'),stored(-4,.39,'c'),stored(-3,.50,'d'),
  stored(-2,.80,'legacy',{referenceEvidenceVersion:undefined}),stored(-1,.80,'tampered',{price:.20})];
 const r=replayStoredTradeWindow(rows,warehouseScope,replayPolicy,warehouseWindow);
 assert.equal(r.status,'REFERENCE_ONLY');assert.equal(r.eligible,4);assert.equal(r.excluded,2);
 assert.equal(r.completed,1);assert.equal(r.unresolved,0);assert.equal(r.executable,false);
 near(r.completedOnlyNet,.08);near(r.completedOnlyRoi,.20);
});
test('warehouse replay refuses truncated evidence and conflicting trade IDs',()=>{
 const rows=[stored(-6,.70,'a'),stored(-5,.45,'b'),stored(-4,.39,'c'),stored(-3,.50,'d')];
 const truncated=replayStoredTradeWindow(rows,warehouseScope,replayPolicy,{...warehouseWindow,maxRows:3});
 assert.equal(truncated.status,'TRUNCATED_WINDOW');assert.equal(truncated.completedOnlyRoi,null);
 const conflicting=replayStoredTradeWindow([...rows,stored(-4,.31,'c')],warehouseScope,replayPolicy,warehouseWindow);
 assert.equal(conflicting.excluded,2);assert.equal(conflicting.completed,0);
 const empty=replayStoredTradeWindow([stored(-1,.50,'legacy',{referenceEvidenceVersion:undefined})],warehouseScope,replayPolicy,warehouseWindow);
 assert.equal(empty.status,'NO_VALIDATED_ROWS');assert.equal(empty.completedOnlyRoi,null);
});
test('warehouse integration is bounded, read-only, and does not upgrade legacy observations',()=>{
 const source=readFileSync(new URL('../src/lib/predictionPersistence.ts',import.meta.url),'utf8');
 const loader=source.slice(source.indexOf('export async function loadPredictionWarehouseReplay'));
 assert.match(loader,/from prediction_trade_tape/);
 assert.match(loader,/limit \$\{window\.maxRows\+1\}/);
 assert.match(loader,/replayStoredTradeWindow\(rows,scope,policy,window\)/);
 assert.doesNotMatch(loader,/\b(insert into|delete from|update prediction_)\b/i);
});

test('multi-market replay keeps losses, open scenarios, and missing markets visible',async()=>{
 const scopes=[warehouseScope,{venue:'Kalshi',marketId:'loss'},{venue:'Polymarket',marketId:'open'},{venue:'Polymarket',marketId:'missing'},{venue:'Kalshi',marketId:'truncated'},{venue:'Kalshi',marketId:'empty'}];
 const data=(scope,prices)=>prices.map((price,i)=>stored(-6+i,price,scope.marketId+'-'+i,{...scope}));
 const load=async(scope,policy,window)=>{
  if(scope.marketId==='missing')return {status:'WAREHOUSE_UNAVAILABLE',report:null};
  if(scope.marketId==='truncated')return {status:'WAREHOUSE_READ',report:replayStoredTradeWindow(Array.from({length:window.maxRows+1},()=>({})),scope,policy,window)};
  const prices=scope.marketId==='match-1'?[.70,.45,.39,.50]:scope.marketId==='loss'?[.70,.45,.40,.27]:scope.marketId==='open'?[.70,.45,.40]:[];
  return {status:'WAREHOUSE_READ',report:replayStoredTradeWindow(data(scope,prices),scope,policy,window)};
 };
 const r=await runWarehouseReplayBatch(scopes,replayPolicy,warehouseWindow,load,dipClock);
 assert.equal(r.results.length,6);assert.equal(r.totals.requestedMarkets,6);
 assert.equal(r.totals.marketsWithValidatedRows,3);assert.equal(r.totals.marketsWithoutValidatedRows,1);
 assert.equal(r.totals.truncatedMarkets,1);assert.equal(r.totals.unavailableMarkets,1);
 assert.equal(r.totals.completed,2);assert.equal(r.totals.wins,1);assert.equal(r.totals.losses,1);
 assert.equal(r.totals.unresolved,1);near(r.totals.unresolvedEntryCost,.41);
 near(r.totals.completedOnlyCost,.81);near(r.totals.completedOnlyNet,-.08);near(r.totals.completedOnlyRoi,-.08/.81);
 assert.equal(r.byVenue.find(v=>v.venue==='Polymarket').completedOnlyRoi,null);
 assert.equal(r.exhaustiveCoverage,false);assert.equal(r.outOfSampleCertified,false);assert.equal(r.portfolioReturnCertified,false);
});
test('batch validates all scopes and read budgets before touching warehouse',async()=>{
 let calls=0;const load=async()=>{calls++;return {status:'WAREHOUSE_UNAVAILABLE',report:null};};
 await assert.rejects(runWarehouseReplayBatch([warehouseScope,warehouseScope],replayPolicy,warehouseWindow,load,dipClock),/DUPLICATE_REPLAY_SCOPE/);
 await assert.rejects(runWarehouseReplayBatch([warehouseScope,{venue:'unknown',marketId:'x'}],replayPolicy,warehouseWindow,load,dipClock),/INVALID_WAREHOUSE_REPLAY_WINDOW/);
 await assert.rejects(runWarehouseReplayBatch([warehouseScope],replayPolicy,{...warehouseWindow,endMs:dipClock+1},load,dipClock),/INVALID_REPLAY_BATCH/);
 await assert.rejects(runWarehouseReplayBatch([warehouseScope],{...replayPolicy,entryCost:undefined},warehouseWindow,load,dipClock),/INVALID_DIP_REPLAY_INPUT/);
 await assert.rejects(runWarehouseReplayBatch(Array.from({length:4},(_,i)=>({...warehouseScope,marketId:String(i)})),replayPolicy,{...warehouseWindow,maxRows:5000},load,dipClock),/INVALID_REPLAY_BATCH/);
 assert.equal(calls,0);
});
test('batch uses immutable assumptions and withholds mismatched reports',async()=>{
 const scope={...warehouseScope};
 const policy={...replayPolicy};
 const r=await runWarehouseReplayBatch([scope],policy,warehouseWindow,async(s,p,w)=>{
  assert.ok(Object.isFrozen(s)&&Object.isFrozen(p)&&Object.isFrozen(w));
  policy.entryCost=0;scope.marketId='different';
  const report=replayStoredTradeWindow([],s,p,w);
  return {status:'WAREHOUSE_READ',report:{...report,scope:{...s,marketId:'wrong'}}};
 },dipClock);
 assert.equal(r.totals.invalidReports,1);assert.equal(r.totals.completedOnlyRoi,null);
 assert.equal(r.policy.entryCost,.01);assert.equal(r.status,'NO_VALIDATED_MARKETS');
});

const calibrationTrain={scopes:[{venue:'Kalshi',marketId:'train-1'},{venue:'Kalshi',marketId:'train-2'}],
 window:{startMs:dipClock-120*60000,endMs:dipClock-60*60000,maxRows:100}};
const calibrationTest={scopes:[{venue:'Kalshi',marketId:'test-1'},{venue:'Polymarket',marketId:'test-2'}],
 window:{startMs:dipClock-60*60000,endMs:dipClock,maxRows:100}};
const calibrationPlan={training:calibrationTrain,evaluation:calibrationTest,
 candidates:[{id:'baseline',policy:replayPolicy},{id:'larger-dip',policy:{...replayPolicy,triggerDrop:.35}}],
 minCompleted:2,minCoverage:1};
test('calibration selects on frozen training data and reports negative holdout without reselection',async()=>{
 const calls=[];
 const result=await evaluateReplayCalibration(calibrationPlan,async(scope,window)=>{
  calls.push(scope.marketId);
  const training=window.endMs===calibrationTrain.window.endMs;
  const prices=training?[.70,.45,.39,.50]:[.70,.45,.40,.27];
  return {status:'WAREHOUSE_READ',rows:prices.map((price,i)=>stored((training?-100:-10)+i,price,scope.marketId+'-'+i,scope))};
 },dipClock);
 assert.deepEqual(calls,['train-1','train-2','test-1','test-2']);
 assert.equal(result.selected.id,'baseline');
 assert.equal(result.training[0].report.totals.completed,2);
 assert.equal(result.training[1].report.totals.completed,0);
 assert.equal(result.status,'NONPOSITIVE_REFERENCE_HOLDOUT');
 assert.equal(result.evaluation.report.totals.losses,2);
 near(result.evaluation.report.totals.completedOnlyRoi,-.16/.41);
 assert.equal(result.livePolicyChanged,false);assert.equal(result.outOfSampleCertified,false);
});
test('calibration blocks market reuse, overlapping periods and inconsistent costs before reading',async()=>{
 let calls=0;const load=async()=>{calls++;return {status:'WAREHOUSE_UNAVAILABLE',rows:null};};
 await assert.rejects(evaluateReplayCalibration({...calibrationPlan,evaluation:{...calibrationTest,scopes:calibrationTrain.scopes}},load,dipClock),/OVERLAPPING_CALIBRATION_MARKETS/);
 await assert.rejects(evaluateReplayCalibration({...calibrationPlan,evaluation:{...calibrationTest,window:{...calibrationTest.window,startMs:calibrationTrain.window.endMs-1}}},load,dipClock),/OVERLAPPING_CALIBRATION_WINDOWS/);
 await assert.rejects(evaluateReplayCalibration({...calibrationPlan,candidates:[calibrationPlan.candidates[0],{id:'cost-change',policy:{...replayPolicy,entryCost:0}}]},load,dipClock),/INCONSISTENT_CALIBRATION_ASSUMPTIONS/);
 assert.equal(calls,0);
});
test('missing training data cannot trigger evaluation or repeated reads',async()=>{
 const calls=[];
 const r=await evaluateReplayCalibration(calibrationPlan,async scope=>{
  calls.push(scope.marketId);return {status:'WAREHOUSE_UNAVAILABLE',rows:null};
 },dipClock);
 assert.deepEqual(calls,['train-1','train-2']);
 assert.equal(r.status,'NO_QUALIFYING_TRAINING_POLICY');
 assert.equal(r.selected,null);assert.equal(r.evaluation,null);
 assert.equal(r.training.length,2);
 assert.ok(r.training.every(x=>x.reasons.includes('INCOMPLETE_OR_INVALID_WAREHOUSE')));
});
test('holdout with incomplete evidence stays inconclusive',async()=>{
 const r=await evaluateReplayCalibration(calibrationPlan,async(scope,window)=>{
  if(window.endMs===calibrationTest.window.endMs)return {status:'WAREHOUSE_UNAVAILABLE',rows:null};
  return {status:'WAREHOUSE_READ',rows:[.70,.45,.39,.50].map((price,i)=>stored(-100+i,price,scope.marketId+'-'+i,scope))};
 },dipClock);
 assert.equal(r.selected.id,'baseline');assert.equal(r.status,'HOLDOUT_INCONCLUSIVE');
 assert.equal(r.evaluation.eligible,false);assert.equal(r.evaluation.report.totals.completedOnlyRoi,null);
});

const behaviorScope={venue:'kalshi',marketId:'GAME-1-HOME',outcomeId:'YES'};
const behaviorClock=Date.parse('2026-12-01T12:00:00Z');
const behaviorAt=seconds=>new Date(behaviorClock+seconds*1000).toISOString();
const behaviorTime=(source,seconds,received=seconds)=>({source,observedAt:behaviorAt(seconds),receivedAt:behaviorAt(received)});
const behaviorInput=()=>({
 scope:behaviorScope,asOfMs:behaviorClock,lookbackMs:300000,
 approvedSources:{mapping:['reviewed-map'],trades:['exchange-tape'],books:['exchange-book'],events:['approved-game-feed'],publicCohort:['public-cohort']},
 mapping:{...behaviorScope,fixtureId:'fixture-1',sport:'soccer',reviewed:true,settlementReviewed:true,...behaviorTime('reviewed-map',-600)},
 trades:[
  {...behaviorScope,tradeId:'print-1',directPrint:true,price:.25,quantity:100,side:'BUY',...behaviorTime('exchange-tape',-60)},
  {...behaviorScope,tradeId:'print-2',directPrint:true,price:.30,quantity:40,side:'SELL',...behaviorTime('exchange-tape',-20)}
 ],
 books:[
  {...behaviorScope,directBook:true,bid:.24,ask:.26,bidDepth:100,askDepth:200,...behaviorTime('exchange-book',-90)},
  {...behaviorScope,directBook:true,bid:.29,ask:.32,bidDepth:300,askDepth:100,...behaviorTime('exchange-book',-10)}
 ],
 events:[{fixtureId:'fixture-1',sport:'soccer',eventId:'goal-1',kind:'GOAL',directGameEvent:true,...behaviorTime('approved-game-feed',-70)}],
 publicCohort:[{...behaviorScope,tradeId:'print-1',publicActivity:true,exactTradeLink:true,cohortMethod:'PREDECLARED_PUBLIC_PERFORMANCE_COHORT',cohortQualifiedAt:behaviorAt(-600),qualificationReceivedAt:behaviorAt(-599),...behaviorTime('public-cohort',-50)}]
});
test('as-of behavior research aligns reviewed game identity, book movements and mutually exclusive flow subsets',()=>{
 const r=buildMarketBehaviorEvidence(behaviorInput());
 assert.equal(r.status,'ALIGNED_REFERENCE_FEATURES');assert.equal(r.fixture.fixtureId,'fixture-1');
 assert.equal(r.marketFlow.trades,2);assert.equal(r.publicCohortFlow.trades,1);assert.equal(r.unattributedFlow.trades,1);
 assert.equal(r.marketFlow.contracts,140);assert.equal(r.marketFlow.netContracts,60);
 near(r.marketFlow.notional,37);near(r.publicCohortFlow.notional,25);
 near(r.bookMovement.bidChange,.05);near(r.bookMovement.askChange,.06);near(r.bookMovement.depthImbalance,.5);
 assert.equal(r.gameEvents[0].kind,'GOAL');
 assert.equal(r.identityInferenceUsed,false);assert.equal(r.executable,false);assert.equal(r.profitabilityCertified,false);
 assert.equal(r.causalityCertified,false);assert.doesNotMatch(JSON.stringify(r),/print-1|print-2/);
});
test('late, mismatched, unapproved and retrospectively qualified evidence is withheld',()=>{
 const x=behaviorInput();
 x.trades.push({...x.trades[0],tradeId:'late',receivedAt:behaviorAt(1)},{...x.trades[0],tradeId:'wrong',outcomeId:'NO'},{...x.trades[0],tradeId:'unapproved',source:'unknown'});
 x.publicCohort[0].qualificationReceivedAt=behaviorAt(-59);
 x.books[1].receivedAt=behaviorAt(1);
 x.events.push({...x.events[0],fixtureId:'other-fixture',eventId:'other'});
 const r=buildMarketBehaviorEvidence(x);
 assert.equal(r.status,'PARTIAL_REFERENCE_FEATURES');assert.equal(r.coverage.tradePrints,2);
 assert.equal(r.coverage.publicLinkedPrints,0);assert.equal(r.coverage.unattributedPrints,2);
 assert.equal(r.coverage.excludedTradeRows,3);assert.equal(r.bookMovement,null);assert.equal(r.gameEvents.length,1);
 assert.equal(buildMarketBehaviorEvidence({...x,mapping:{...x.mapping,reviewed:false}}).status,'MAPPING_REQUIRED');
 assert.equal(buildMarketBehaviorEvidence({...x,mapping:{...x.mapping,receivedAt:behaviorAt(1)}}).status,'MAPPING_REQUIRED');
});
test('duplicate public records cannot inflate volume, and conflicting prints or books are withheld',()=>{
 const x=behaviorInput();x.trades.push({...x.trades[0]});x.publicCohort.push({...x.publicCohort[0]});
 assert.equal(buildMarketBehaviorEvidence(x).publicCohortFlow.trades,1);
 x.trades.push({...x.trades[0],price:.26});
 x.books.push({...x.books[1],ask:.33});
 const r=buildMarketBehaviorEvidence(x);
 assert.equal(r.coverage.conflictingTradeIds,1);assert.equal(r.marketFlow.trades,1);
 assert.equal(r.publicCohortFlow.trades,0);assert.equal(r.coverage.conflictingBookTimes,1);
 assert.equal(r.bookMovement,null);
});
