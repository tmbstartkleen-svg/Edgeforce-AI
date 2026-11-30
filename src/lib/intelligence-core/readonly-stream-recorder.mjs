/** V288 read-only stream reference recorder. No quote is an execution or fill guarantee. */
import {createHash} from 'node:crypto';
const hash=s=>createHash('sha256').update(s).digest('hex');
const int=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const decimal=(x,scale=6,signed=false)=>{
 if(typeof x!=='string'||!new RegExp('^'+(signed?'-?':'')+'(?:0|[1-9]\\d{0,8})(?:\\.\\d{1,'+scale+'})?$').test(x))return null;
 const sign=x.startsWith('-')?-1:1,[a,b='']=x.replace('-','').split('.'),n=sign*(Number(a)*10**scale+Number(b.padEnd(scale,'0')));return Number.isSafeInteger(n)?n:null;
};
const px=x=>{const n=decimal(x);return n!==null&&n>=0&&n<=1000000?n:null;};
const qty=x=>decimal(x);
const flags={executionEligible:false,calibrationEligible:false,fillEvidence:false,marketIdentityCertified:false};
const token=x=>typeof x==='string'&&/^\d{1,78}$/.test(x);
const ticker=x=>typeof x==='string'&&/^[A-Z0-9-]{1,128}$/.test(x);
function levels(rows,format){
 if(!Array.isArray(rows)||rows.length>5000)throw Error('INVALID_LEVELS');const out=new Map();
 for(const l of rows){const p=px(format==='poly'?l?.price:l?.[0]),q=qty(format==='poly'?l?.size:l?.[1]);if(p===null||q===null||q<=0||out.has(p))throw Error('INVALID_OR_DUPLICATE_LEVEL');out.set(p,q);}
 return out;
}
function best(m,side){if(!m.size)return null;const p=side==='bid'?Math.max(...m.keys()):Math.min(...m.keys());return {priceMicros:p,quantityMicros:m.get(p)};}
function readFrame(raw){
 if(typeof raw!=='string'||Buffer.byteLength(raw)>1000000)throw Error('INVALID_FRAME_SIZE');
 const v=JSON.parse(raw),list=Array.isArray(v)?v:[v];if(!list.length||list.length>1000||list.some(x=>!x||typeof x!=='object'||Array.isArray(x)))throw Error('INVALID_FRAME');return list;
}
const time=x=>typeof x==='string'&&/^\d{13}$/.test(x)&&int(Number(x),0,1e14)?Number(x):int(x,1e12,1e14)?x:null;
export function createReadOnlyRecorder({venue,contractId,sessionId}={}){
 if(!['POLYMARKET_GLOBAL','KALSHI'].includes(venue)||!(venue==='POLYMARKET_GLOBAL'?token(contractId):ticker(contractId))||typeof sessionId!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(sessionId))throw Error('INVALID_SESSION');
 let book=null,seq=null,sid=null,lastReceipt=-1,lastSource=null,closed=false,invalidated=false,frameCount=0,accepted=0,invalid=0,gaps=0,heartbeatCount=0;
 const records=[];
 function invalidate(reason,receivedAtMs){book=null;invalidated=true;gaps++;if(records.length<2000)records.push({kind:'GAP',reason,receivedAtMs,...flags});}
 function emit(kind,sourceAtMs,receivedAtMs,frameHash,details={}){
  if(records.length>=2000)throw Error('RECORD_LIMIT');
  records.push({kind,venue,contractId,sessionId,sourceAtMs,receivedAtMs,observedDelayMs:sourceAtMs===null?null:receivedAtMs-sourceAtMs,frameHash,sequence:venue==='KALSHI'?seq:null,sequenceContinuity:venue==='KALSHI'&&!invalidated?'LOCAL_SUBSCRIPTION_SEQUENCE_ONLY':'UNVERIFIED',...details,...flags});accepted++;
 }
 function quote(){if(!book)return {bid:null,ask:null,crossed:null};const bid=best(book.bids,'bid');let ask=best(book.asks,venue==='KALSHI'?'bid':'ask');if(venue==='KALSHI'&&ask)ask={priceMicros:1000000-ask.priceMicros,quantityMicros:ask.quantityMicros};return {bid,ask,crossed:bid&&ask?bid.priceMicros>ask.priceMicros:null};}
 function checkSource(t,receipt){if(t!==null&&(t>receipt+5000||(lastSource!==null&&t<lastSource)))throw Error('SOURCE_CLOCK_INVALID_OR_REGRESSED');if(t!==null)lastSource=t;}
 function ingest(raw,receivedAtMs){
  if(closed||invalidated)return false;
  if(!int(receivedAtMs,1e12,1e14)||receivedAtMs<lastReceipt){invalidate('RECEIPT_CLOCK_REGRESSION',null);return false;}
  lastReceipt=receivedAtMs;frameCount++;
  if(frameCount>2000){invalidate('FRAME_LIMIT',receivedAtMs);return false;}
  if(venue==='POLYMARKET_GLOBAL'&&raw==='PONG'){heartbeatCount++;return true;}
  try{
   const frame=readFrame(raw),digest=hash(raw);
   for(const e of frame){
    if(venue==='POLYMARKET_GLOBAL'){
     if(e.event_type==='book'&&e.asset_id===contractId){
      const t=time(e.timestamp);checkSource(t,receivedAtMs);book={bids:levels(e.bids,'poly'),asks:levels(e.asks,'poly')};
      const q=quote();if(q.crossed)throw Error('CROSSED_SNAPSHOT');emit('BOOK_SNAPSHOT',t,receivedAtMs,digest,q);
     }else if(e.event_type==='price_change'&&Array.isArray(e.price_changes)&&e.price_changes.some(c=>c?.asset_id===contractId)){
      // Retain the frame reference, never infer a complete reconstructed book without a sequence guarantee.
      const t=time(e.timestamp);checkSource(t,receivedAtMs);book=null;emit('PRICE_CHANGE_REFERENCE',t,receivedAtMs,digest,{bookState:'REQUIRES_NEW_SNAPSHOT'});
     }else if(e.event_type==='last_trade_price'&&e.asset_id===contractId){
      const t=time(e.timestamp),p=px(e.price),q=qty(e.size);checkSource(t,receivedAtMs);if(p===null||q===null||q<=0)throw Error('INVALID_TRADE_REFERENCE');emit('PUBLIC_TRADE_REFERENCE',t,receivedAtMs,digest,{priceMicros:p,quantityMicros:q});
     }
    }else{
     if(!['orderbook_snapshot','orderbook_delta'].includes(e.type))continue;
     if(e.msg?.market_ticker!==contractId||!int(e.seq,0,Number.MAX_SAFE_INTEGER)||!int(e.sid,0,Number.MAX_SAFE_INTEGER))throw Error('UNEXPECTED_SUBSCRIPTION');
     if(seq!==null&&(e.sid!==sid||e.seq!==seq+1))throw Error('SUBSCRIPTION_SEQUENCE_GAP');
     sid=e.sid;seq=e.seq;const t=time(e.msg.ts_ms);checkSource(t,receivedAtMs);
     if(e.type==='orderbook_snapshot'){book={bids:levels(e.msg.yes_dollars_fp,'kalshi'),asks:levels(e.msg.no_dollars_fp,'kalshi')};}
     else{
      if(!book)throw Error('DELTA_WITHOUT_SNAPSHOT');
      const p=px(e.msg.price_dollars),d=decimal(e.msg.delta_fp,6,true),side=e.msg.side==='yes'?book.bids:e.msg.side==='no'?book.asks:null;
      if(p===null||d===null||!side)throw Error('INVALID_DELTA');
      const next=(side.get(p)??0)+d;if(!Number.isSafeInteger(next)||next<0)throw Error('NEGATIVE_OR_INVALID_DEPTH');if(next===0)side.delete(p);else side.set(p,next);
     }
     const q=quote();if(q.crossed)throw Error('CROSSED_BOOK');emit(e.type==='orderbook_snapshot'?'BOOK_SNAPSHOT':'BOOK_DELTA',t,receivedAtMs,digest,q);
    }
   }
   return true;
  }catch(e){invalid++;invalidate(String(e.message).slice(0,120),receivedAtMs);return false;}
 }
 function close(reason='SESSION_ENDED',receivedAtMs=lastReceipt){if(closed)return;closed=true;book=null;if(!invalidated)invalidate(reason,receivedAtMs);}
 function report(){return {schema:'V288_READONLY_STREAM_SESSION_V1',venue,contractId,sessionId,frameCount,accepted,invalid,gaps,heartbeatCount,closed,invalidated,sourceClockCertified:false,completeCoverageVerified:false,continuousStreamingCertified:false,records:JSON.parse(JSON.stringify(records)),...flags};}
 return {ingest,close,report};
}
