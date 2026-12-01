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
