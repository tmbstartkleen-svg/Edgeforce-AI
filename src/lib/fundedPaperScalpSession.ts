import {applyPaperEvent} from './paperScalpOrderEngine';
import {createScopedPaperSession,advanceScopedPaperSession,validateScopedPaperSession,scopedPaperKey,type PaperScope,type PaperObservation,type PaperObservationPolicy,type ScopedPaperSession,type ScopedPaperResult} from './scopedPaperScalpSession';
import type {PaperScalpCycle} from './paperAutomatedScalpCycle';
import {persistPaperScalpSnapshot,type PaperScalpLedgerStorage} from './paperScalpDurableStorage';

export type PaperCapitalLimits={startingCash:number;maxWorstCaseLoss:number;maxBuyTurnover:number};
export type FundedPaperSession=ScopedPaperSession&{fundingVersion:1;capital:PaperCapitalLimits;lastProcessedMs:number};
export type PaperCapitalReport={
 cash:number;assumedFees:number;grossBuyCost:number;reservedBuyCost:number;
 inventoryCost:number;realizedNet:number;worstCaseLoss:number;availableCash:number;
 portfolioCertified:false;feesVerified:false;fillsVerified:false;
};
export type FundedPaperResult={
 status:'blocked'|'observed'|'paper_order_created'|'paper_fill_assumed'|'paper_halted';
 reason:string;revision:number|null;orderId:string|null;fillId:string|null;
 capital:PaperCapitalReport|null;mode:'PAPER_REFERENCE_ONLY';realOrdersPlaced:0;
};
const EPS=1e-7;
const validMoney=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e9;
function validLimits(c:PaperCapitalLimits){
 return !!c&&validMoney(c.startingCash)&&c.startingCash>0&&
  validMoney(c.maxWorstCaseLoss)&&c.maxWorstCaseLoss<=c.startingCash&&
  validMoney(c.maxBuyTurnover)&&c.maxBuyTurnover>0;
}
const active=(status:string)=>status==='open'||status==='partially_filled';
/** FIFO accounting for hypothetical fills only. Costs include configured assumed fees. */
function account(s:FundedPaperSession):PaperCapitalReport|null{
 const orders=new Map(s.book.orders.map(o=>[o.id,o]));
 const lots:Array<{quantity:number;unitCost:number}>=[];
 let index=0,assumedFees=0,grossBuyCost=0,realizedNet=0,cash=s.capital.startingCash;
 for(const f of s.book.fills){
  const o=orders.get(f.orderId);
  if(!o)return null;
  if(o.side==='buy'){
   const unitCost=f.price+s.cycle.buyFeePerContract;
   const cost=f.quantity*unitCost;
   lots.push({quantity:f.quantity,unitCost});cash-=cost;grossBuyCost+=cost;
   assumedFees+=f.quantity*s.cycle.buyFeePerContract;
  }else{
   const proceeds=f.quantity*(f.price-s.cycle.sellFeePerContract);
   cash+=proceeds;assumedFees+=f.quantity*s.cycle.sellFeePerContract;
   let remaining=f.quantity,cost=0;
   while(remaining>0){
    const lot=lots[index];if(!lot)return null;
    const used=Math.min(remaining,lot.quantity);
    cost+=used*lot.unitCost;lot.quantity-=used;remaining-=used;
    if(lot.quantity===0)index++;
   }
   realizedNet+=proceeds-cost;
  }
  if(cash< -EPS||!Number.isFinite(cash))return null;
 }
 const inventoryCost=lots.slice(index).reduce((n,l)=>n+l.quantity*l.unitCost,0);
 const reservedBuyCost=s.book.orders.filter(o=>o.side==='buy'&&active(o.status))
  .reduce((n,o)=>n+(o.quantity-o.filled)*(o.limitPrice+s.cycle.buyFeePerContract),0);
 const availableCash=cash-reservedBuyCost;
 const worstCaseLoss=Math.max(0,s.capital.startingCash-availableCash);
 if(lots.slice(index).reduce((n,l)=>n+l.quantity,0)!==s.book.owned||
  Math.abs(cash+inventoryCost-s.capital.startingCash-realizedNet)>EPS||
  ![inventoryCost,reservedBuyCost,availableCash,worstCaseLoss,realizedNet,grossBuyCost,assumedFees].every(Number.isFinite))return null;
 return {cash,assumedFees,grossBuyCost,reservedBuyCost,inventoryCost,realizedNet,worstCaseLoss,availableCash,
  portfolioCertified:false,feesVerified:false,fillsVerified:false};
}
function withinLimits(s:FundedPaperSession,r:PaperCapitalReport){
 return r.availableCash>=-EPS&&r.worstCaseLoss<=s.capital.maxWorstCaseLoss+EPS&&
  r.grossBuyCost+r.reservedBuyCost<=s.capital.maxBuyTurnover+EPS;
}
export function validateFundedPaperSession(value:unknown):value is FundedPaperSession{
 if(!validateScopedPaperSession(value))return false;
 const s=value as FundedPaperSession;
 if(s.fundingVersion!==1||!validLimits(s.capital)||!Number.isSafeInteger(s.lastProcessedMs)||
  s.lastProcessedMs<s.lastObservationMs||(s.revision===0)!==(s.lastProcessedMs===0))return false;
 const report=account(s);return report!==null&&withinLimits(s,report);
}
export function createFundedPaperSession(scope:PaperScope,cycle:Omit<PaperScalpCycle,'marketId'|'nextOrderSequence'>,
 policy:PaperObservationPolicy,capital:PaperCapitalLimits):FundedPaperSession{
 const s:FundedPaperSession={...createScopedPaperSession(scope,cycle,policy),fundingVersion:1,capital:{...capital},lastProcessedMs:0};
 if(!validateFundedPaperSession(s))throw Error('invalid_funded_paper_session');
 return s;
}
export function reportFundedPaperCapital(s:FundedPaperSession):PaperCapitalReport|null{
 return validateFundedPaperSession(s)?account(s):null;
}
const blocked=(reason:string):FundedPaperResult=>({status:'blocked',reason,revision:null,orderId:null,fillId:null,capital:null,
 mode:'PAPER_REFERENCE_ONLY',realOrdersPlaced:0});
type Transition={next:FundedPaperSession;status:FundedPaperResult['status'];reason:string;orderId:string|null;fillId:string|null};
async function commit(storage:PaperScalpLedgerStorage,previous:FundedPaperSession,transition:Transition):Promise<FundedPaperResult>{
 const {next,status,reason,orderId,fillId}=transition;
 const capital=reportFundedPaperCapital(next);
 if(!capital)return blocked('capital_or_snapshot_validation_failed');
 const saved=await persistPaperScalpSnapshot(storage,previous,next);
 if(saved.status!=='saved')return blocked(saved.reason);
 return {status,reason,revision:next.revision,orderId,fillId,capital,mode:'PAPER_REFERENCE_ONLY',realOrdersPlaced:0};
}
/** Caller must supply a dedicated isolated paper store and trusted receipt clock.
 * A blocked or conflicting write never acknowledges a simulated order/fill.
 * A fresh observation after the prior receipt watermark is required.
 */
export async function runFundedPaperObservation(storage:PaperScalpLedgerStorage,scope:PaperScope,
 observation:PaperObservation,nowMs:number):Promise<FundedPaperResult>{
 try{
  const key=scopedPaperKey(scope),state=await storage.read(key);
  if(!validateFundedPaperSession(state)||state.marketId!==key)return blocked('funded_session_required');
  if(!Number.isSafeInteger(nowMs)||nowMs<=state.lastProcessedMs)return blocked('unordered_receipt_clock');
  if(!observation||(observation.type!=='quote'&&observation.type!=='trade'))return blocked('invalid_observation');
  const input=observation.type==='quote'?observation.quote:observation.trade;
  const observed=Date.parse(input?.observedAt);
  if(!Number.isFinite(observed)||observed<=state.lastProcessedMs)return blocked('observation_precedes_prior_receipt');
  const decision:ScopedPaperResult=advanceScopedPaperSession(state,observation,nowMs);
  if(decision.status==='blocked')return blocked(decision.reason);
  let next:FundedPaperSession={...decision.state,capital:{...state.capital},fundingVersion:1,lastProcessedMs:nowMs};
  let status:FundedPaperResult['status']=decision.status,reason=decision.reason,orderId=decision.orderId,fillId=decision.fillId;
  const report=account(next);
  if(!report||!withinLimits(next,report)){
   const added=next.book.orders.find(o=>o.id===orderId);
   if(status!=='paper_order_created'||added?.side!=='buy')return blocked('capital_limit_exceeded');
   // Persist the observation watermark but discard the unapproved entry.
   next={...state,revision:next.revision,lastObservationMs:next.lastObservationMs,
    lastProcessedMs:nowMs,processedEventIds:next.processedEventIds};
   status='observed';reason='capital_limit_prevents_entry';orderId=null;fillId=null;
  }
  return await commit(storage,state,{next,status,reason,orderId,fillId});
 }catch{return blocked('paper_storage_or_observation_unavailable');}
}
/** Irreversible halt for this session: cancel resting paper orders, retain inventory.
 * The control time advances the observation watermark; it is not a trade print.
 * No simulated liquidation or profit is invented when the session halts.
 */
export async function haltFundedPaperSession(storage:PaperScalpLedgerStorage,scope:PaperScope,
 controlId:string,nowMs:number):Promise<FundedPaperResult>{
 try{
  const key=scopedPaperKey(scope),state=await storage.read(key);
  if(!validateFundedPaperSession(state)||state.marketId!==key)return blocked('funded_session_required');
  if(typeof controlId!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(controlId)||
   !Number.isSafeInteger(nowMs)||nowMs<=state.lastProcessedMs||state.revision>=10000)return blocked('invalid_halt_control');
  const eventId='halt:'+controlId;
  if(state.processedEventIds.includes(eventId))return blocked('duplicate_halt_control');
  let book=state.book;
  for(const order of book.orders.filter(o=>active(o.status))){
   const cancelled=applyPaperEvent(book,{type:'cancel',orderId:order.id});
   if(!cancelled.accepted)return blocked('halt_cancel_failed');
   book=cancelled.book;
  }
  const next:FundedPaperSession={...state,book,cycle:{...state.cycle,enabled:false,killSwitch:true},
   revision:state.revision+1,lastObservationMs:nowMs,lastProcessedMs:nowMs,processedEventIds:[...state.processedEventIds,eventId]};
  return await commit(storage,state,{next,status:'paper_halted',reason:'resting_paper_orders_cancelled',orderId:null,fillId:null});
 }catch{return blocked('paper_storage_or_halt_unavailable');}
}
