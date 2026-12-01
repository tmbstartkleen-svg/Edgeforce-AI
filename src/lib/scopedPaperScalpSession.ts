import {applyPaperEvent,type PaperBook,type PaperOrder} from './paperScalpOrderEngine';
import {validatePaperLedgerSnapshot,type ScalpLedgerSnapshot} from './paperScalpLedger';
import type {PaperScalpCycle} from './paperAutomatedScalpCycle';
import type {NormalizedMarketBook} from './readOnlyScalpMarketBook';
import {rankSingleMarketScalps} from './crossVenuePaperScalpRanking';

export type PaperScope={venue:'kalshi'|'polymarket_us';marketId:string;outcomeId:string};
export type PaperObservationPolicy={tickSize:number;maxSpread:number;minimumNetPerContract:number;maxContracts:number;maxObservationAgeMs:number;participationBps:number};
export type ScopedPaperSession=ScalpLedgerSnapshot&{
 sessionVersion:1;scope:PaperScope;policy:PaperObservationPolicy;lastObservationMs:number;
};
export type PaperTradeObservation=PaperScope&{
 sourceTradeId:string;observedAt:string;price:number;quantity:number;
 aggressorSide:'buy'|'sell';evidence:'DIRECT_TRADE_PRINT';
};
export type PaperObservation={type:'quote';quote:NormalizedMarketBook}|{type:'trade';trade:PaperTradeObservation};
export type ScopedPaperResult={
 status:'blocked'|'observed'|'paper_order_created'|'paper_fill_assumed';
 reason:string;state:ScopedPaperSession;orderId:string|null;fillId:string|null;
 mode:'PAPER_REFERENCE_ONLY';fillVerified:false;realOrdersPlaced:0;
};
const MAX_EVENTS=10000;
const validId=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.trim()===x;
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const positiveInt=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
const inPrice=(x:unknown):x is number=>finite(x)&&x>0&&x<1;
const active=(o:PaperOrder)=>o.status==='open'||o.status==='partially_filled';
const sameScope=(a:PaperScope,b:PaperScope)=>a.venue===b.venue&&a.marketId===b.marketId&&a.outcomeId===b.outcomeId;
export function scopedPaperKey(scope:PaperScope):string{
 if(!scope||!['kalshi','polymarket_us'].includes(scope.venue)||!validId(scope.marketId)||!validId(scope.outcomeId))
  throw Error('invalid_paper_scope');
 const key=JSON.stringify([scope.venue,scope.marketId,scope.outcomeId]);
 if(key.length>180)throw Error('paper_scope_too_long');
 return key;
}
function validPolicy(p:PaperObservationPolicy){
 return !!p&&inPrice(p.tickSize)&&p.tickSize>=.0001&&finite(p.maxSpread)&&p.maxSpread>0&&p.maxSpread<1&&
  finite(p.minimumNetPerContract)&&p.minimumNetPerContract>=0&&p.minimumNetPerContract<1&&
  positiveInt(p.maxContracts)&&p.maxContracts<=10000&&positiveInt(p.maxObservationAgeMs)&&p.maxObservationAgeMs<=300000&&
  positiveInt(p.participationBps)&&p.participationBps<=1000;
}
function validCycle(c:PaperScalpCycle){
 return !!c&&typeof c.enabled==='boolean'&&typeof c.killSwitch==='boolean'&&positiveInt(c.maxPosition)&&c.maxPosition<=10000&&
  inPrice(c.maxBuyPrice)&&positiveInt(c.nextOrderSequence)&&
  [c.targetNetPerContract,c.buyFeePerContract,c.sellFeePerContract].every(x=>finite(x)&&x>=0&&x<1);
}
function validTime(iso:unknown):number|null{
 if(typeof iso!=='string')return null;
 const ms=Date.parse(iso);
 // Canonical UTC timestamps avoid local-time and calendar rollover ambiguity.
 return Number.isSafeInteger(ms)&&ms>0&&new Date(ms).toISOString()===iso?ms:null;
}
const priceTick=(p:number,t:number,up:boolean)=>Number(((up?Math.ceil(p/t-1e-9):Math.floor(p/t+1e-9))*t).toFixed(10));
function currentBasis(book:PaperBook):number|null{
 let inventory=0,highest=0;
 const orders=new Map(book.orders.map(o=>[o.id,o]));
 for(const fill of book.fills){
  if(orders.get(fill.orderId)?.side==='buy'){inventory+=fill.quantity;highest=Math.max(highest,fill.price);}
  else inventory-=fill.quantity;
  if(inventory===0)highest=0;
 }
 return inventory===book.owned&&inventory>0?highest:null;
}
export function validateScopedPaperSession(value:unknown):value is ScopedPaperSession{
 if(!validatePaperLedgerSnapshot(value))return false;
 const s=value as ScopedPaperSession;
 try{if(s.sessionVersion!==1||scopedPaperKey(s.scope)!==s.marketId)return false;}catch{return false;}
 if(!validPolicy(s.policy)||!validCycle(s.cycle)||s.revision!==s.processedEventIds.length||s.revision>MAX_EVENTS||
  s.processedEventIds.some(x=>!validId(x)||x.length>160)||
  !Number.isSafeInteger(s.lastObservationMs)||s.lastObservationMs<0||(s.revision===0)!==(s.lastObservationMs===0)||
  s.book.owned>s.cycle.maxPosition||s.book.orders.filter(active).length>1||s.cycle.nextOrderSequence!==s.book.orders.length+1)return false;
 const quantities=new Map<string,number>(),orders=new Map(s.book.orders.map(o=>[o.id,o]));
 let inventory=0;
 for(const f of s.book.fills){
  const o=orders.get(f.orderId)!;
  if((o.side==='buy'&&f.price>o.limitPrice)||(o.side==='sell'&&f.price<o.limitPrice))return false;
  inventory+=o.side==='buy'?f.quantity:-f.quantity;
  if(inventory<0||inventory>s.cycle.maxPosition)return false;
  quantities.set(o.id,(quantities.get(o.id)??0)+f.quantity);
 }
 for(const o of s.book.orders){
  if((quantities.get(o.id)??0)!==o.filled||o.quantity>s.cycle.maxPosition||
   (o.status==='open'&&o.filled!==0)||(o.status==='filled'&&o.filled!==o.quantity)||
   (o.status==='partially_filled'&&(o.filled<=0||o.filled>=o.quantity))||
   (o.status==='cancelled'&&o.filled===o.quantity))return false;
  if(active(o)&&(o.side==='sell'?o.quantity-o.filled>s.book.owned:s.book.owned+o.quantity-o.filled>s.cycle.maxPosition))return false;
 }
 return true;
}
export function createScopedPaperSession(scope:PaperScope,cycle:Omit<PaperScalpCycle,'marketId'|'nextOrderSequence'>,policy:PaperObservationPolicy):ScopedPaperSession{
 const marketId=scopedPaperKey(scope);
 const state:ScopedPaperSession={schemaVersion:1,sessionVersion:1,scope:{...scope},policy:{...policy},lastObservationMs:0,
  marketId,revision:0,book:{orders:[],fills:[],owned:0,cashFlow:0},cycle:{...cycle,marketId,nextOrderSequence:1},processedEventIds:[]};
 if(!validateScopedPaperSession(state))throw Error('invalid_paper_session');
 return state;
}
/** One deterministic paper observation. Never submits an exchange order.
 * A strictly later, through-limit print with compatible aggressor direction can
 * produce an ASSUMED fill at the resting limit, capped at configured participation.
 * Neither a quote touch nor the print itself establishes actual queue position.
 */
export function advanceScopedPaperSession(state:ScopedPaperSession,observation:PaperObservation,nowMs:number):ScopedPaperResult{
 const reply=(status:ScopedPaperResult['status'],reason:string,next=state,orderId:string|null=null,fillId:string|null=null):ScopedPaperResult=>({
  status,reason,state:next,orderId,fillId,mode:'PAPER_REFERENCE_ONLY',fillVerified:false,realOrdersPlaced:0
 });
 const block=(reason:string)=>reply('blocked',reason);
 if(!validateScopedPaperSession(state)||!Number.isSafeInteger(nowMs)||nowMs<=0||!observation)return block('invalid_session_or_clock');
 if(!state.cycle.enabled||state.cycle.killSwitch)return block('paper_session_halted');
 if(state.revision>=MAX_EVENTS)return block('paper_session_event_limit');
 if(observation.type!=='quote'&&observation.type!=='trade')return block('invalid_observation_type');
 const input=observation.type==='quote'?observation.quote:observation.trade;
 if(!input||!sameScope(input,state.scope))return block('market_scope_mismatch');
 const ms=validTime(input.observedAt);
 if(ms===null||ms<=state.lastObservationMs||ms>nowMs||nowMs-ms>state.policy.maxObservationAgeMs)return block('stale_or_unordered_observation');
 const eventId=observation.type==='quote'?'quote:'+ms:'trade:'+observation.trade.sourceTradeId;
 if(eventId.length>160||state.processedEventIds.includes(eventId))return block('duplicate_or_invalid_observation');
 const commit=(book:PaperBook,cycle:PaperScalpCycle,status:ScopedPaperResult['status'],reason:string,orderId:string|null=null,fillId:string|null=null)=>{
  const next:ScopedPaperSession={...state,book,cycle,revision:state.revision+1,lastObservationMs:ms,processedEventIds:[...state.processedEventIds,eventId]};
  return validateScopedPaperSession(next)?reply(status,reason,next,orderId,fillId):block('invalid_post_observation_state');
 };
 const working=state.book.orders.find(active);
 const p=state.policy,c=state.cycle;
 if(observation.type==='quote'){
  const q=observation.quote;
  if(q.status!=='verified_read_only'||typeof q.sourceUrl!=='string'||!q.sourceUrl.startsWith('https://')||
   !inPrice(q.bestBid)||!inPrice(q.bestAsk)||q.bestBid>=q.bestAsk||!positiveInt(q.bidDepth)||!positiveInt(q.askDepth))
   return block('unverified_quote');
  if(working)return commit(state.book,c,'observed','awaiting_later_trade_print',working.id);
  let side:PaperOrder['side'],price:number,quantity:number;
  if(state.book.owned>0){
   const basis=currentBasis(state.book);
   if(basis===null)return block('inventory_basis_unavailable');
   side='sell';quantity=state.book.owned;
   price=priceTick(basis+c.buyFeePerContract+c.sellFeePerContract+c.targetNetPerContract,p.tickSize,true);
  }else{
   const candidate=rankSingleMarketScalps([{...q,ageMs:nowMs-ms}],{
    tickSize:p.tickSize,maxSpread:p.maxSpread,minimumNetPerContract:p.minimumNetPerContract,maxContracts:p.maxContracts,
    buyFeePerContract:c.buyFeePerContract,sellFeePerContract:c.sellFeePerContract
   })[0];
   if(candidate.status!=='indicative_spread')return commit(state.book,c,'observed','no_qualified_reference_spread');
   side='buy';quantity=Math.min(c.maxPosition,p.maxContracts,candidate.availableContracts);
   price=priceTick(Math.min(c.maxBuyPrice,candidate.entryLimit),p.tickSize,false);
   if(priceTick(price+c.buyFeePerContract+c.sellFeePerContract+c.targetNetPerContract,p.tickSize,true)>=1)
    return commit(state.book,c,'observed','unreachable_exit_target');
  }
  if(!inPrice(price)||!positiveInt(quantity))return commit(state.book,c,'observed','invalid_limit_or_size');
  const order:PaperOrder={id:state.marketId+'-paper-'+side+'-'+c.nextOrderSequence,side,limitPrice:price,quantity,filled:0,status:'open'};
  const placed=applyPaperEvent(state.book,{type:'place',order});
  if(!placed.accepted)return block(placed.reason??'paper_order_rejected');
  return commit(placed.book,{...c,nextOrderSequence:c.nextOrderSequence+1},'paper_order_created','paper_limit_'+side,order.id);
 }
 const trade=observation.trade;
 if(!validId(trade.sourceTradeId)||trade.evidence!=='DIRECT_TRADE_PRINT'||!inPrice(trade.price)||!positiveInt(trade.quantity)||
  !['buy','sell'].includes(trade.aggressorSide))return block('invalid_trade_evidence');
 if(!working)return commit(state.book,c,'observed','no_resting_paper_order');
 const through=working.side==='buy'?trade.aggressorSide==='sell'&&trade.price<working.limitPrice-1e-10:
  trade.aggressorSide==='buy'&&trade.price>working.limitPrice+1e-10;
 const quantity=Math.min(working.quantity-working.filled,Math.floor(trade.quantity*(p.participationBps/10000)));
 if(!through||quantity<=0)return commit(state.book,c,'observed','no_conservative_fill',working.id);
 const fillId='paper:'+trade.sourceTradeId;
 const filled=applyPaperEvent(state.book,{type:'fill',fill:{id:fillId,orderId:working.id,quantity,price:working.limitPrice}});
 if(!filled.accepted)return block(filled.reason??'paper_fill_rejected');
 let book=filled.book;
 // Release unfilled entry capacity before allowing a protective exit.
 if(working.side==='buy'&&quantity<working.quantity-working.filled){
  const cancelled=applyPaperEvent(book,{type:'cancel',orderId:working.id});
  if(!cancelled.accepted)return block('paper_entry_cancel_failed');
  book=cancelled.book;
 }
 return commit(book,c,'paper_fill_assumed','strict_through_print_assumption',working.id,fillId);
}
