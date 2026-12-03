import {kalshiReadOnlyHeaders} from '../src/lib/providers/kalshi-readonly-auth';
import {retailReadAuthHeaders} from '../src/lib/intelligence-core/polymarket-us-readiness.mjs';

type Env=Record<string,unknown>;
type Socket=WebSocket&{accept():void};
type StreamSpec={
 venue:'kalshi'|'polymarketUS';id:string;url:string;
 configured:boolean;sign:()=>Promise<Record<string,string>>;subscribe:unknown;
};
type BookOffer={price:number;quantity:number};
type QuoteObservation={
 receivedAt:number;sourceUpdatedAt:number|null;sourceSentAt:number|null;
 marketState:string|null;askPerPayoutDollar:number|null;availableSize:number;
};
const PROBE_MS=8000;
const MAX_FRAME_CHARS=256000;
const MAX_FRAMES=512;
const MAX_LEVELS=1000;
const POLY_PATH='/v1/ws/markets';
const text=(value:unknown)=>typeof value==='string'?value:'';
const object=(value:unknown)=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const decimal=(value:unknown)=>typeof value==='string'&&/^-?\d+(?:\.\d{1,4})?$/.test(value)?Math.round(Number(value)*10000):NaN;
const validPrice=(value:number)=>Number.isSafeInteger(value)&&value>0&&value<10000;
const isoTime=(value:unknown)=>typeof value==='string'&&/(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
const sourceTime=(value:unknown,receivedAt:number)=>
 typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=receivedAt?value:null;

function kalshiSide(levels:unknown){
 if(!Array.isArray(levels)||levels.length>MAX_LEVELS)return null;
 const side=new Map<number,number>();
 for(const entry of levels){
  if(!Array.isArray(entry)||entry.length!==2)return null;
  const price=decimal(entry[0]),quantity=decimal(entry[1]);
  if(!validPrice(price)||!Number.isSafeInteger(quantity)||quantity<=0||side.has(price))return null;
  side.set(price,quantity);
 }
 return side;
}

function polyOffer(levels:unknown){
 if(!Array.isArray(levels)||levels.length>MAX_LEVELS)return undefined;
 let best:BookOffer|null=null;
 for(const raw of levels){
  const row=object(raw),px=object(row.px);
  const price=decimal(px.value),quantity=decimal(row.qty);
  if(px.currency!=='USD'||!validPrice(price)||!Number.isSafeInteger(quantity)||quantity<=0)return undefined;
  if(best===null||price<best.price)best={price,quantity};
 }
 return best;
}

/** One venue's observed top ask, with source and receipt clocks kept separate. */
export function createExchangeStreamEvidence(venue:StreamSpec['venue'],id:string,includeQuotes=false){
 let sequence:number|null=null,subscription:number|null=null;
 let bids:{yes:Map<number,number>;no:Map<number,number>}|null=null;
 let trustLost=false,books=0,changes=0,lastPolyTime:number|null=null,previous:{price:number;at:number;startSeen:boolean}|null=null;
 const providerToReceipt:number[]=[],observedLifetimes:number[]=[];
 const observations:QuoteObservation[]=[];
 const invalidate=()=>{trustLost=true;previous=null;};
 const observe=(offer:BookOffer|null,receivedAt:number,updatedAt:number|null,sentAt:number|null,marketState:string|null)=>{
  if(includeQuotes)observations.push({
   receivedAt,sourceUpdatedAt:updatedAt,sourceSentAt:sentAt,marketState,
   askPerPayoutDollar:offer===null?null:offer.price/10000,availableSize:offer===null?0:offer.quantity/10000
  });
 };
 const record=(offer:BookOffer|null,timingStart:number|null,receivedAt:number)=>{
  const price=offer?.price??null;
  books++;
  if(timingStart!==null)providerToReceipt.push(receivedAt-timingStart);
  if(price===previous?.price)return;
  if(previous){
   changes++;
   if(previous.startSeen)observedLifetimes.push(receivedAt-previous.at);
  }
  const startSeen=books>1;
  previous=price===null?null:{price,at:receivedAt,startSeen};
 };
 return {
  consume(frame:unknown,receivedAt:number){
   if(trustLost)return;
   const outer=object(frame);
   if(venue==='polymarketUS'){
    const book=object(outer.market_data??outer.marketData);
    if((book.market_slug??book.marketSlug)!==id)return;
    const source=sourceTime(isoTime(book.transact_time??book.transactTime),receivedAt);
    if(source!==null){
     if(lastPolyTime!==null&&source<lastPolyTime){invalidate();return;}
     lastPolyTime=source;
    }
    const marketState=text(book.state).slice(0,64)||null;
    if(marketState!=='MARKET_STATE_OPEN'){
     observe(null,receivedAt,source,null,marketState);
     previous=null;
     return;
    }
    const offer=polyOffer(book.offers);
    if(offer===undefined){invalidate();return;}
    observe(offer,receivedAt,source,null,marketState);
    record(offer,source,receivedAt);
    return;
   }

   const message=object(outer.msg);
   if(message.market_ticker!==id)return;
   if(outer.type!=='orderbook_snapshot'&&outer.type!=='orderbook_delta')return;
   const seq=outer.seq,sid=outer.sid;
   if(typeof seq!=='number'||!Number.isSafeInteger(seq)||seq<0||
    typeof sid!=='number'||!Number.isSafeInteger(sid)||sid<0){invalidate();return;}
   if(outer.type==='orderbook_snapshot'){
    if(sequence!==null){invalidate();return;}
    const yes=kalshiSide(message.yes_dollars_fp),no=kalshiSide(message.no_dollars_fp);
    if(!yes||!no){invalidate();return;}
    bids={yes,no};subscription=sid;
   }else{
    if(!bids||sid!==subscription||sequence===null||seq!==sequence+1){invalidate();return;}
    const side=message.side,price=decimal(message.price_dollars),delta=decimal(message.delta_fp);
    if((side!=='yes'&&side!=='no')||!validPrice(price)||!Number.isSafeInteger(delta)||!delta){invalidate();return;}
    const levels=bids[side],quantity=(levels.get(price)??0)+delta;
    if(!Number.isSafeInteger(quantity)||quantity<0||(!levels.has(price)&&levels.size>=MAX_LEVELS)){invalidate();return;}
    if(quantity===0)levels.delete(price);
    else levels.set(price,quantity);
   }
   sequence=seq;
   const bestNo=Math.max(0,...bids.no.keys());
   const quantity=bids.no.get(bestNo);
   const offer=quantity===undefined?null:{price:10000-bestNo,quantity};
   const sentAt=sourceTime(outer.sending_ts_ms,receivedAt);
   const updatedAt=outer.type==='orderbook_delta'?sourceTime(message.ts_ms,receivedAt):null;
   observe(offer,receivedAt,updatedAt,sentAt,null);
   record(offer,sentAt,receivedAt);
  },
  quoteCapture(){return {marketId:id,side:venue==='kalshi'?'YES':'LONG',observations};},
  report(receivedAt:number){
   return {books,changes,trustLost,providerToReceiptMs:providerToReceipt,
    completedAskLifetimesMs:observedLifetimes,openAskObservedForMs:previous?Math.max(0,receivedAt-previous.at):null};
  }
 };
}

async function capture(spec:StreamSpec,fetchImpl:typeof fetch,includeQuotes:boolean){
 if(!spec.configured)return {status:'CREDENTIALS_UNAVAILABLE'};
 let headers:Record<string,string>;
 try{headers=await spec.sign();}
 catch{return {status:'SIGNING_FAILED'};}
 const started=Date.now();
 const controller=new AbortController(),handshakeTimer=setTimeout(()=>controller.abort(),4000);
 let response:Response&{webSocket?:Socket};
 try{
  response=await fetchImpl(spec.url,{method:'GET',redirect:'manual',signal:controller.signal,
   headers:{...headers,Upgrade:'websocket'}});
 }catch{return {status:'HANDSHAKE_UNREACHABLE'};}
 finally{clearTimeout(handshakeTimer);}
 if(response.status!==101||!response.webSocket){
  void response.body?.cancel().catch(()=>undefined);
  return {status:'HANDSHAKE_REJECTED',httpStatus:response.status};
 }
 const socket=response.webSocket;
 const evidence=createExchangeStreamEvidence(spec.venue,spec.id,includeQuotes);
 let frames=0,badFrames=0,firstBookAt:number|null=null;
 return new Promise(resolve=>{
  let finished=false;
  const finish=(reason:string)=>{
   if(finished)return;
   finished=true;
   clearTimeout(timer);
   const ended=Date.now(),report=evidence.report(ended);
   try{socket.close(1000,'Probe complete');}catch{}
   resolve({status:report.trustLost?'UNRELIABLE_BOOK':report.books?'BOOK_OBSERVED':reason,
    stopReason:reason,frames,badFrames,firstBookMs:firstBookAt===null?null:firstBookAt-started,...report,
    ...(includeQuotes?{quoteCapture:{...evidence.quoteCapture(),endedAt:ended}}:{})});
  };
  const timer=setTimeout(()=>finish('WINDOW_ENDED'),PROBE_MS);
  socket.addEventListener('message',event=>{
   if(finished)return;
   const seen=Date.now();
   if(++frames>MAX_FRAMES){finish('FRAME_LIMIT');return;}
   if(typeof event.data!=='string'||event.data.length>MAX_FRAME_CHARS){badFrames++;finish('UNUSABLE_FRAME');return;}
   let frame:unknown;
   try{frame=JSON.parse(event.data);}
   catch{badFrames++;finish('UNUSABLE_FRAME');return;}
   const outer=object(frame);
   if(outer.type==='error'||outer.error){finish('SUBSCRIPTION_REJECTED');return;}
   evidence.consume(frame,seen);
   const report=evidence.report(seen);
   if(report.books&&firstBookAt===null)firstBookAt=seen;
   if(report.trustLost)finish('BOOK_CONTINUITY_LOST');
  });
  socket.addEventListener('error',()=>finish('CONNECTION_ERROR'));
  socket.addEventListener('close',()=>finish('CONNECTION_CLOSED'));
  try{socket.accept();socket.send(JSON.stringify(spec.subscribe));}
  catch{finish('SUBSCRIPTION_UNREACHABLE');}
 });
}

let active=false;
export async function nbaStreamProofGateway(request:Request,env:Env,fetchImpl=fetch){
 const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
 const secret=text(env.CRON_SECRET);
 if(secret.length<32||request.headers.get('authorization')!=='Bearer '+secret)return json({ok:false,error:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return json({ok:false,error:'METHOD_NOT_ALLOWED'},405);
 if(env.PREDICTION_US_ORDERBOOK_ENABLED!=='true')return json({ok:false,error:'STREAM_PROBE_DISABLED'},503);
 const params=new URL(request.url).searchParams;
 const ticker=params.get('kalshi')??'',slug=params.get('polyUs')??'';
 const includeQuotes=params.get('includeQuotes')==='1';
 if(!/^KXNBAGAME-\d{2}[A-Z]{3}\d{2}[A-Z]{6}-[A-Z]{3}$/.test(ticker)||
  !/^aec-nba-[a-z]{3}-[a-z]{3}-20\d{2}-\d{2}-\d{2}$/.test(slug))return json({ok:false,error:'INVALID_NBA_MARKET'},400);
 if(active)return json({ok:false,error:'STREAM_PROBE_ACTIVE'},429);
 const kalshiUrl='https://external-api-ws.kalshi.com/trade-api/ws/v2';
 active=true;
 try{
  const [kalshi,polymarketUS]=await Promise.all([
   capture({venue:'kalshi',id:ticker,url:kalshiUrl,
    configured:Boolean(text(env.KALSHI_API_KEY_ID)&&text(env.KALSHI_PRIVATE_KEY)),
    sign:async()=>kalshiReadOnlyHeaders(new URL(kalshiUrl),text(env.KALSHI_API_KEY_ID),text(env.KALSHI_PRIVATE_KEY)),
    subscribe:{id:1,cmd:'subscribe',params:{channels:['orderbook_delta'],market_ticker:ticker}}},fetchImpl,includeQuotes),
   capture({venue:'polymarketUS',id:slug,url:'https://api.polymarket.us'+POLY_PATH,
    configured:Boolean(text(env.POLYMARKET_US_KEY_ID)&&text(env.POLYMARKET_US_SECRET_KEY)),
    sign:()=>retailReadAuthHeaders(env,POLY_PATH),subscribe:{subscribe:{
     requestId:'nba-read-only-proof',subscriptionType:'SUBSCRIPTION_TYPE_MARKET_DATA',marketSlugs:[slug]
    }}},fetchImpl,includeQuotes)
  ]);
  return json({ok:true,mode:'NBA_READ_ONLY_STREAM_PROBE',windowMs:PROBE_MS,kalshi,polymarketUS,
   settlementEquivalenceVerified:false,ordersPlaced:0,paidOddsApiCreditsSpent:0});
 }finally{active=false;}
}

export default {
 fetch(request:Request,env:Env){
  return nbaStreamProofGateway(request,env);
 }
};
