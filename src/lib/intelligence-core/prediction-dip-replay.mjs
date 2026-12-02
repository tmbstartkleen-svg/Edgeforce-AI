import {observedIdentity,observedProbability,observedTradeTimestamp} from './prediction-observation-evidence.mjs';

/**
 * One chronological reference-price scenario for one explicit venue/market/outcome.
 * Trade prints are NOT executable quotes. Costs are assumptions, not venue fee estimates.
 * The caller must select policy parameters before the replay; no parameter fitting here.
 */
export function replayObservedDipScenario(trades,scope,policy,now=Date.now()){
 const validIdentity=x=>typeof x==='string'&&observedIdentity(x)===x;
 if(!Array.isArray(trades)||!scope||!policy||!Number.isFinite(now)||now<=0||now>8.64e15||
  !validIdentity(scope.venue)||!validIdentity(scope.marketId)||!['YES','NO'].includes(scope.outcome)||
  ![policy.triggerDrop,policy.targetGain,policy.stopDrop].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>0&&x<1)||
  ![policy.entryCost,policy.exitCost].every(x=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1)||
  !Number.isFinite(policy.maxGapMs)||policy.maxGapMs<=0)
  throw new TypeError('INVALID_DIP_REPLAY_INPUT');
 const byTime=new Map();
 let excluded=0;
 for(const row of trades){
  if(row?.venue!==scope.venue||row?.marketId!==scope.marketId||
   typeof row?.outcome!=='string'||row.outcome.trim().toUpperCase()!==scope.outcome){excluded++;continue;}
  const price=observedProbability(row.price);
  const timestamp=observedTradeTimestamp(row.timestamp,now);
  if(price===undefined||price<=0||price>=1||!timestamp){excluded++;continue;}
  const ms=Date.parse(timestamp),prices=byTime.get(ms)??new Set();
  prices.add(price);byTime.set(ms,prices);
 }
 const points=[...byTime.entries()].sort((a,b)=>a[0]-b[0]);
 const base={scope:{...scope},policy:{...policy},basis:'DIRECT_OUTCOME_TRADE_PRINTS',
  executable:false,fillVerified:false,feeVerified:false,excluded,
  observations:points.filter(([,p])=>p.size===1).length};
 let peak=null,signal=null,entry=null,previousMs=null;
 const result=(status,reason,exit=null)=>{
  const completed=status==='COMPLETED_REFERENCE_SCENARIO';
  const net=completed?exit.price-entry.price-policy.entryCost-policy.exitCost:null;
  const invested=entry?entry.price+policy.entryCost:null;
  return {...base,status,reason,signal,entry,exit,
   scenarioNetPerContract:net,scenarioRoi:completed?net/invested:null};
 };
 for(const [ms,prices] of points){
  const ambiguous=prices.size!==1;
  const gap=previousMs!==null&&ms-previousMs>policy.maxGapMs;
  if(ambiguous||gap){
   if(entry)return result('OPEN_UNRESOLVED',ambiguous?'AMBIGUOUS_TIMESTAMP':'DATA_GAP');
   if(signal)return result('ENTRY_NOT_OBSERVED',ambiguous?'AMBIGUOUS_TIMESTAMP':'DATA_GAP');
   peak=null;previousMs=null;
   if(ambiguous)continue;
  }
  const point={timestamp:new Date(ms).toISOString(),price:[...prices][0]};
  previousMs=ms;
  if(entry){
   const change=point.price-entry.price;
   if(change>=policy.targetGain-1e-12)return result('COMPLETED_REFERENCE_SCENARIO','TARGET_OBSERVED',point);
   if(change<=-policy.stopDrop+1e-12)return result('COMPLETED_REFERENCE_SCENARIO','STOP_OBSERVED',point);
   continue;
  }
  if(signal){
   // Only the next distinct observation can represent the hypothetical entry.
   if(point.price>signal.price)return result('ENTRY_NOT_OBSERVED','NEXT_PRINT_ABOVE_SIGNAL');
   entry=point;
   continue;
  }
  if(!peak||point.price>peak.price)peak=point;
  if(peak.price-point.price>=policy.triggerDrop-1e-12)
   signal={...point,peakTimestamp:peak.timestamp,peakPrice:peak.price};
 }
 return entry?result('OPEN_UNRESOLVED','END_OF_HISTORY'):
  signal?result('ENTRY_NOT_OBSERVED','END_OF_HISTORY'):result('NO_SIGNAL','END_OF_HISTORY');
}

/** Read-only warehouse adapter: never upgrades legacy rows to validated evidence.
 * One independent hypothetical contract per outcome, not a portfolio or fill model.
 */
export function replayStoredTradeWindow(rows,scope,policy,window){
 const {startMs,endMs,maxRows}=window??{};
 if(!Array.isArray(rows)||!['Kalshi','Polymarket'].includes(scope?.venue)||
  !observedIdentity(scope?.marketId)||!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||
  startMs<=0||endMs<=startMs||endMs>8.64e15||endMs-startMs>7*86400000||
  !Number.isInteger(maxRows)||maxRows<1||maxRows>5000)
  throw new TypeError('INVALID_WAREHOUSE_REPLAY_WINDOW');
 const base={scope:{venue:scope.venue,marketId:scope.marketId},startMs,endMs,
  executable:false,fillVerified:false,feeVerified:false,rowsRead:rows.length};
 if(rows.length>maxRows)return {...base,status:'TRUNCATED_WINDOW',excluded:0,eligible:0,scenarios:[],
  completed:0,unresolved:0,completedOnlyNet:null,completedOnlyRoi:null};
 const eligible=[];
 const seen=new Map();
 const conflicts=new Set();
 for(const row of rows){
  const raw=row?.raw;
  if(!raw||raw.referenceEvidenceVersion!=='V209_DIRECT_TRADE'||raw.venue!==scope.venue||
   raw.marketId!==scope.marketId||row.venue!==scope.venue||row.marketId!==scope.marketId||
   !observedIdentity(raw.id)||raw.id!==row.tradeId||!['YES','NO'].includes(raw.outcome))continue;
  const time=observedTradeTimestamp(raw.timestamp,endMs);
  const price=observedProbability(raw.price);
  if(!time||price===undefined||price<=0||price>=1||price!==row.price||
   Date.parse(time)!==row.timestampMs||row.timestampMs<startMs||row.timestampMs>=endMs)continue;
  const normalized={venue:raw.venue,marketId:raw.marketId,outcome:raw.outcome,price,timestamp:time};
  const signature=JSON.stringify(normalized);
  const prior=seen.get(raw.id);
  if(prior&&prior.signature!==signature)conflicts.add(raw.id);
  else if(!prior)seen.set(raw.id,{signature,normalized});
 }
 for(const [id,entry] of seen)if(!conflicts.has(id))eligible.push(entry.normalized);
 const scenarios=['YES','NO'].map(outcome=>replayObservedDipScenario(eligible,{...scope,outcome},policy,endMs));
 const complete=scenarios.filter(x=>x.status==='COMPLETED_REFERENCE_SCENARIO');
 const unresolved=scenarios.filter(x=>x.status==='OPEN_UNRESOLVED').length;
 const net=complete.reduce((sum,x)=>sum+x.scenarioNetPerContract,0);
 const cost=complete.reduce((sum,x)=>sum+x.entry.price+policy.entryCost,0);
 return {...base,status:eligible.length?'REFERENCE_ONLY':'NO_VALIDATED_ROWS',
  excluded:rows.length-eligible.length,eligible:eligible.length,scenarios,completed:complete.length,unresolved,
  completedOnlyNet:complete.length?net:null,completedOnlyRoi:cost>0?net/cost:null};
}

/**
 * Bounded multi-market research batch. Every requested market gets a result,
 * including missing and truncated data. No market discovery, order execution,
 * policy fitting, historical writes, or provider requests take place here.
 */
export async function runWarehouseReplayBatch(scopes,policy,window,load,now=Date.now()){
 if(!Array.isArray(scopes)||scopes.length<1||scopes.length>12||
  typeof load!=='function'||!Number.isSafeInteger(now)||now<=0||
  !window||!Number.isSafeInteger(window.endMs)||window.endMs>now||
  !Number.isInteger(window.maxRows)||scopes.length*(window.maxRows+1)>12000)
  throw new TypeError('INVALID_REPLAY_BATCH');
 const fixedWindow=Object.freeze({startMs:window.startMs,endMs:window.endMs,maxRows:window.maxRows});
 const fixedPolicy=Object.freeze({triggerDrop:policy?.triggerDrop,targetGain:policy?.targetGain,
  stopDrop:policy?.stopDrop,entryCost:policy?.entryCost,exitCost:policy?.exitCost,maxGapMs:policy?.maxGapMs});
 const planned=[];
 const seen=new Set();
 for(const scope of scopes){
  if(!scope||observedIdentity(scope.marketId)!==scope.marketId||typeof scope.marketId!=='string'||scope.marketId.length>200)
   throw new TypeError('INVALID_REPLAY_SCOPE');
  const fixed=Object.freeze({venue:scope.venue,marketId:scope.marketId});
  // Validate every scope, policy and date before making even one read.
  replayStoredTradeWindow([],fixed,fixedPolicy,fixedWindow);
  const key=JSON.stringify([fixed.venue,fixed.marketId]);
  if(seen.has(key))throw new TypeError('DUPLICATE_REPLAY_SCOPE');
  seen.add(key);planned.push(fixed);
 }
 const results=[];
 for(const scope of planned){
  let response;
  try{response=await load(scope,fixedPolicy,fixedWindow);}
  catch{results.push({scope,status:'WAREHOUSE_UNAVAILABLE',report:null});continue;}
  const r=response?.report;
  if(response?.status!=='WAREHOUSE_READ'||!r){
   results.push({scope,status:'WAREHOUSE_UNAVAILABLE',report:null});continue;
  }
  if(r.scope?.venue!==scope.venue||r.scope?.marketId!==scope.marketId||
   r.startMs!==fixedWindow.startMs||r.endMs!==fixedWindow.endMs||
   r.executable!==false||r.fillVerified!==false||r.feeVerified!==false||
   !['TRUNCATED_WINDOW','REFERENCE_ONLY','NO_VALIDATED_ROWS'].includes(r.status)||
   !Number.isInteger(r.rowsRead)||r.rowsRead<0||r.rowsRead>fixedWindow.maxRows+1||
   !Number.isInteger(r.eligible)||r.eligible<0||r.eligible>r.rowsRead||
   !Array.isArray(r.scenarios)||r.scenarios.length!==(r.status==='TRUNCATED_WINDOW'?0:2)||
   r.scenarios.some(s=>s.scope?.venue!==scope.venue||s.scope?.marketId!==scope.marketId||
    s.executable!==false||s.fillVerified!==false||s.feeVerified!==false||
    Object.keys(fixedPolicy).some(k=>s.policy?.[k]!==fixedPolicy[k])||
    !['YES','NO'].includes(s.scope?.outcome)||
    !['COMPLETED_REFERENCE_SCENARIO','OPEN_UNRESOLVED','ENTRY_NOT_OBSERVED','NO_SIGNAL'].includes(s.status)||
    (['COMPLETED_REFERENCE_SCENARIO','OPEN_UNRESOLVED'].includes(s.status)&&
      !(typeof s.entry?.price==='number'&&s.entry.price>0&&s.entry.price<1))||
    (s.status==='COMPLETED_REFERENCE_SCENARIO'&&
      !(typeof s.exit?.price==='number'&&s.exit.price>0&&s.exit.price<1&&
        Number.isFinite(s.scenarioNetPerContract)&&Number.isFinite(s.scenarioRoi))))||
   (r.scenarios.length===2&&new Set(r.scenarios.map(s=>s.scope.outcome)).size!==2)){
   results.push({scope,status:'INVALID_WAREHOUSE_REPORT',report:null});continue;
  }
  results.push({scope,status:r.status,report:r});
 }
 function aggregate(items){
  let completed=0,wins=0,losses=0,breakEven=0,unresolved=0,noEntry=0,noSignal=0,insufficientOutcomes=0;
  let completedCost=0,completedNet=0,unresolvedEntryCost=0;
  for(const item of items){
   if(item.status!=='REFERENCE_ONLY')continue;
   for(const s of item.report.scenarios){
    if(s.observations<3)insufficientOutcomes++;
    if(s.status==='COMPLETED_REFERENCE_SCENARIO'){
     const cost=s.entry.price+fixedPolicy.entryCost;
     const net=s.exit.price-s.entry.price-fixedPolicy.entryCost-fixedPolicy.exitCost;
     completed++;completedCost+=cost;completedNet+=net;
     if(net>1e-10)wins++;else if(net< -1e-10)losses++;else breakEven++;
    }else if(s.status==='OPEN_UNRESOLVED'){
     unresolved++;unresolvedEntryCost+=s.entry.price+fixedPolicy.entryCost;
    }else if(s.status==='ENTRY_NOT_OBSERVED')noEntry++;
    else if(s.status==='NO_SIGNAL')noSignal++;
   }
  }
  return {requestedMarkets:items.length,
   marketsWithValidatedRows:items.filter(x=>x.status==='REFERENCE_ONLY').length,
   marketsWithoutValidatedRows:items.filter(x=>x.status==='NO_VALIDATED_ROWS').length,
   truncatedMarkets:items.filter(x=>x.status==='TRUNCATED_WINDOW').length,
   unavailableMarkets:items.filter(x=>x.status==='WAREHOUSE_UNAVAILABLE').length,
   invalidReports:items.filter(x=>x.status==='INVALID_WAREHOUSE_REPORT').length,
   rowsRead:items.reduce((sum,x)=>sum+(x.report?.rowsRead??0),0),
   validatedRows:items.reduce((sum,x)=>sum+(x.report?.eligible??0),0),
   completed,wins,losses,breakEven,unresolved,noEntry,noSignal,insufficientOutcomes,
   completedOnlyCost:completed?completedCost:null,completedOnlyNet:completed?completedNet:null,
   completedOnlyRoi:completedCost>0?completedNet/completedCost:null,
   unresolvedEntryCost:unresolved?unresolvedEntryCost:null};
 }
 const totals=aggregate(results);
 return {status:totals.marketsWithValidatedRows?'REFERENCE_RESEARCH_ONLY':'NO_VALIDATED_MARKETS',
  scope:'EXPLICIT_MARKET_SAMPLE',window:fixedWindow,policy:fixedPolicy,
  exhaustiveCoverage:false,executable:false,fillVerified:false,feeVerified:false,
  outOfSampleCertified:false,portfolioReturnCertified:false,
  totals,byVenue:['Kalshi','Polymarket'].map(venue=>({venue,...aggregate(results.filter(r=>r.scope.venue===venue))})),
  results};
}
