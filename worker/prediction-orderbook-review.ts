/** Public orderbook review for explicitly selected Kalshi and Polymarket contracts.
 * No automatic equivalence from title. Public bids/asks are not guaranteed fills.
 */
type Level={priceCents:number;size:number};
type Book={exchange:'Kalshi'|'Polymarket';id:string;yesAsk:Level|null;noAsk:Level|null;asOf:string;source:string;depthType:string;yesAskLevels:Level[];noAskLevels:Level[];yesBid:Level|null;noBid:Level|null;venueScope:'KALSHI'|'POLYMARKET_GLOBAL_CLOB'};
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const numeric=(v:unknown):number|undefined=>{
 if(typeof v!=='number'&&(typeof v!=='string'||!/^\d+(?:\.\d+)?$/.test(v.trim())))return undefined;
 const n=Number(v);
 return Number.isFinite(n)?n:undefined;
};
function level(value:unknown,size:unknown,scale:number):Level{
 const p=numeric(value),s=numeric(size);
 if(p===undefined||s===undefined||p<=0||p>=scale||s<=0||s>1e9||(scale===100&&!Number.isInteger(p)))throw Error('INVALID_BOOK_LEVEL');
 // Preserve the quoted precision, rather than rounding an invalid tick into a price.
 const units=p*10000/scale;
 if(Math.abs(units-Math.round(units))>1e-7)throw Error('UNSUPPORTED_BOOK_PRECISION');
 return {priceCents:Math.round(units)/100,size:s};
}
function levels(raw:unknown,scale:number,tuples:boolean):Level[]{
 if(!Array.isArray(raw)||raw.length>2000)throw Error('INVALID_BOOK_LADDER');
 const seen=new Set<number>();
 return raw.map(x=>{
  if(tuples&&(!Array.isArray(x)||x.length!==2))throw Error('INVALID_BOOK_TUPLE');
  if(!tuples&&(!x||typeof x!=='object'||Array.isArray(x)))throw Error('INVALID_BOOK_OBJECT');
  const v=record(x);
  const l=tuples?level(x[0],x[1],scale):level(v.price,v.size,scale);
  if(seen.has(l.priceCents))throw Error('DUPLICATE_BOOK_LEVEL');
  seen.add(l.priceCents);
  return l;
 });
}
export function parseKalshiOrderbook(raw:unknown,ticker:string,asOf:string):Book{
 const outer=record(raw);
 // Never fall back to legacy data merely because a modern side is empty or malformed.
 const modern=Object.prototype.hasOwnProperty.call(outer,'orderbook_fp');
 const selected=record(modern?outer.orderbook_fp:outer.orderbook);
 const yes=levels(modern?selected.yes_dollars:selected.yes,modern?1:100,true).sort((a,b)=>b.priceCents-a.priceCents);
 const no=levels(modern?selected.no_dollars:selected.no,modern?1:100,true).sort((a,b)=>b.priceCents-a.priceCents);
 const yesBid=yes[0]??null,noBid=no[0]??null;
 if(yesBid&&noBid&&yesBid.priceCents+noBid.priceCents>=100-1e-9)throw Error('LOCKED_OR_CROSSED_BOOK');
 const buyFromOpposite=(bid:Level|null):Level|null=>bid?{priceCents:Math.round((100-bid.priceCents)*100)/100,size:bid.size}:null;
 return {exchange:'Kalshi',id:ticker,yesAsk:buyFromOpposite(noBid),noAsk:buyFromOpposite(yesBid),asOf,
  source:'PUBLIC_BID_SIDE_DERIVED',depthType:'OPPOSITE_BID_LADDER_REFERENCE',
  yesAskLevels:no.map(b=>buyFromOpposite(b)!),noAskLevels:yes.map(b=>buyFromOpposite(b)!),
  yesBid,noBid,venueScope:'KALSHI'};
}
export function parsePolymarketOrderbook(raw:unknown,token:string,asOf:string):Book{
 const m=record(raw);
 if(typeof m.asset_id!=='string'||m.asset_id!==token)throw Error('POLY_TOKEN_MISMATCH');
 const asks=levels(m.asks,1,false).sort((a,b)=>a.priceCents-b.priceCents);
 const bids=levels(m.bids,1,false).sort((a,b)=>b.priceCents-a.priceCents);
 if(asks[0]&&bids[0]&&bids[0].priceCents>=asks[0].priceCents)throw Error('LOCKED_OR_CROSSED_BOOK');
 return {exchange:'Polymarket',id:token,yesAsk:asks[0]??null,noAsk:null,asOf,
  source:'PUBLIC_ASK_BOOK',depthType:'TOKEN_SPECIFIC_ASKS',yesAskLevels:asks,noAskLevels:[],
  yesBid:bids[0]??null,noBid:null,venueScope:'POLYMARKET_GLOBAL_CLOB'};
}
type Env={CRON_SECRET?:unknown;PREDICTION_ORDERBOOK_ENABLED?:unknown};
const hdr={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const reply=(v:unknown,status=200)=>Response.json(v,{status,headers:hdr});
async function limitedFetch(url:string){
 const ctl=new AbortController();const timer=setTimeout(()=>ctl.abort(),5000);
 try{const r=await fetch(url,{redirect:'error',headers:{Accept:'application/json'},signal:ctl.signal});
  if(!r.ok)throw Error('BOOK_HTTP_'+r.status);
  if(Number(r.headers.get('content-length')||0)>400000)throw Error('BOOK_TOO_LARGE');
  const body=await r.text();if(body.length>400000)throw Error('BOOK_TOO_LARGE');return JSON.parse(body);
 }finally{clearTimeout(timer)}
}
export async function predictionOrderbookGateway(request:Request,env:Env):Promise<Response>{
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...hdr,Allow:'GET'}});
 if(typeof env.CRON_SECRET!=='string'||env.CRON_SECRET.length<24)return reply({ok:false,error:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+env.CRON_SECRET)return reply({ok:false,error:'UNAUTHORIZED'},401);
 if(env.PREDICTION_ORDERBOOK_ENABLED!=='true')return reply({ok:false,error:'ORDERBOOK_REVIEW_DISABLED'},503);
 const url=new URL(request.url),ticker=url.searchParams.get('kalshi')||'';
 const yesToken=url.searchParams.get('polyYes')||'',noToken=url.searchParams.get('polyNo')||'';
 if(!/^[A-Z0-9-]{3,90}$/.test(ticker)||!/^[0-9]{20,90}$/.test(yesToken)||
  !/^[0-9]{20,90}$/.test(noToken)||yesToken===noToken)return reply({ok:false,error:'INVALID_MARKET_IDENTIFIERS'},400);
 const requestedAt=new Date().toISOString();
 const endpoints=[
  'https://api.elections.kalshi.com/trade-api/v2/markets/'+encodeURIComponent(ticker)+'/orderbook',
  'https://clob.polymarket.com/book?token_id='+encodeURIComponent(yesToken),
  'https://clob.polymarket.com/book?token_id='+encodeURIComponent(noToken)
 ];
 const results=await Promise.allSettled(endpoints.map(async endpoint=>({payload:await limitedFetch(endpoint),receivedAt:new Date().toISOString()})));
 const now=new Date().toISOString();
 const warnings:string[]=[];
 const safe=(i:number,fn:(x:unknown,receivedAt:string)=>Book):Book|null=>{
  if(results[i].status!=='fulfilled'){warnings.push('EXCHANGE_BOOK_'+i+'_UNAVAILABLE');return null;}
  try{return fn(results[i].value.payload,results[i].value.receivedAt)}catch{warnings.push('EXCHANGE_BOOK_'+i+'_INVALID');return null;}
 };
 const kalshi=safe(0,(x,receivedAt)=>parseKalshiOrderbook(x,ticker,receivedAt));
 const polyYes=safe(1,(x,receivedAt)=>parsePolymarketOrderbook(x,yesToken,receivedAt));
 const polyNo=safe(2,(x,receivedAt)=>parsePolymarketOrderbook(x,noToken,receivedAt));
 const pairs={
  kalshiYesPolyNo:{kalshiYesAsk:kalshi?.yesAsk??null,polyNoAsk:polyNo?.yesAsk??null},
  polyYesKalshiNo:{polyYesAsk:polyYes?.yesAsk??null,kalshiNoAsk:kalshi?.noAsk??null}
 };
 return reply({ok:true,mode:'PUBLIC_ORDERBOOK_READ_ONLY',asOf:now,requestedAt,requested:{ticker,yesToken,noToken},
  books:{kalshi,polymarketYes:polyYes,polymarketNo:polyNo},pairs,warnings,
  sourceResponseTimestampVerified:false,requestRoundtripSimultaneous:false,
  sameResolutionCertified:false,feeSchedulesVerified:false,payoutEquivalenceCertified:false,
  feeReview:{status:'MARKET_AND_ACCOUNT_FEE_EVIDENCE_MISSING',kalshi:{scheduleUrl:'https://kalshi.com/fee-schedule',requiresMarketSpecificTerms:true},polymarket:{venueScope:'POLYMARKET_GLOBAL_CLOB',scheduleUrl:'https://help.polymarket.com/en/articles/13364478-trading-fees',requiresMarketSpecificTerms:true},polymarketUSCovered:false},
  executableArbitrageCertified:false,marketOrderFillGuaranteed:false,
  alertsEligible:false,ordersPlaced:0,paidOddsApiCreditsSpent:0,
  notes:['Kalshi buy asks are derived from opposite-side bids; book quantities and fractional contract rules need confirmation.',
   'Polymarket YES and NO token books are separate; price and size alone cannot prove comparable settlement or actual fill.',
   'Book timestamps are local receipt times, not certified exchange observation times. Responses are not atomic.',
   'The Polymarket CLOB endpoint is the global venue, not Polymarket US. Its fees cannot certify US exchange fees.']});
}
