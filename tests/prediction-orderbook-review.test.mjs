import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');const book=read('worker/prediction-orderbook-review.ts');const ui=read('src/components/PredictionOrderbookReview.tsx');const worker=read('worker/index.ts');
test('public orderbook endpoint requires authentication and feature gate before network requests',()=>{assert.match(book,/request.headers.get\('authorization'\)/);assert.match(book,/PREDICTION_ORDERBOOK_ENABLED/);assert.ok(book.indexOf("request.headers.get('authorization')")<book.indexOf('const endpoints='));});
test('requests only explicitly validated IDs on known exchanges and limit network resources',()=>{assert.match(book,/A-Z0-9-/);assert.match(book,/yesToken===noToken/);assert.match(book,/api.elections.kalshi.com/);assert.match(book,/clob.polymarket.com/);assert.match(book,/AbortController/);assert.match(book,/400000/);});
test('Kalshi asks are derived from opposite bids not invented',()=>{assert.match(book,/buyFromOpposite\(noBid\)/);assert.match(book,/buyFromOpposite\(yesBid\)/);assert.match(book,/100-bid.priceCents/);});
test('separate Polymarket yes and no token asks are required',()=>{assert.match(book,/parsePolymarketOrderbook\(x,yesToken/);assert.match(book,/parsePolymarketOrderbook\(x,noToken/);assert.match(book,/POLY_TOKEN_MISMATCH/);});
test('does not certify arb based on snapshot, fees or unmatched settlement',()=>{assert.match(book,/sameResolutionCertified:false/);assert.match(book,/feeSchedulesVerified:false/);assert.match(book,/executableArbitrageCertified:false/);assert.match(book,/alertsEligible:false/);assert.match(book,/paidOddsApiCreditsSpent:0/);});
test('dashboard supports manual exact token pairing and transparent source time limitations',()=>{assert.match(ui,/Kalshi market ticker/);assert.match(ui,/Polymarket YES token ID/);assert.match(ui,/Polymarket NO token ID/);assert.match(ui,/not automatically matched/);assert.match(worker,/predictionOrderbookGateway\(request,env\)/);});

import ts from 'typescript';
const compiled=ts.transpileModule(book,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {parseKalshiOrderbook,parsePolymarketOrderbook,predictionOrderbookGateway}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const asOf='2026-12-01T12:00:00Z';
const fp=(yes,no)=>({orderbook_fp:{yes_dollars:yes,no_dollars:no}});
const poly=(asks,bids,asset_id='123')=>({asset_id,asks,bids});
test('Kalshi uses all bounded fixed-point levels, not the first sixty',()=>{
 const yes=Array.from({length:80},(_,i)=>[(.01+i*.001).toFixed(4),'2.5']);
 const r=parseKalshiOrderbook(fp(yes,[['0.7000','3.25']]),'TEST',asOf);
 assert.equal(r.yesBid.priceCents,8.9);
 assert.equal(r.noAsk.priceCents,91.1);
 assert.equal(r.yesAsk.priceCents,30);
 assert.equal(r.yesAsk.size,3.25);
 assert.equal(r.noAskLevels.length,80);
 assert.equal(r.venueScope,'KALSHI');
});
test('modern empty books never fall back to legacy depth',()=>{
 const r=parseKalshiOrderbook({...fp([],[]),orderbook:{yes:[[40,5]],no:[[50,5]]}},'TEST',asOf);
 assert.equal(r.yesAsk,null);assert.equal(r.noAsk,null);
 assert.throws(()=>parseKalshiOrderbook({orderbook_fp:{yes_dollars:[]},orderbook:{yes:[[40,5]],no:[[50,5]]}},'TEST',asOf),/INVALID_BOOK_LADDER/);
});
test('malformed, duplicate and locked levels cannot become quote evidence',()=>{
 for(const p of [true,'',null,'0x10','1e-2','0.00001',0,1]){
  assert.throws(()=>parseKalshiOrderbook(fp([[p,1]],[]),'TEST',asOf));
 }
 assert.throws(()=>parseKalshiOrderbook(fp([['0.40',true]],[]),'TEST',asOf),/INVALID_BOOK_LEVEL/);
 assert.throws(()=>parseKalshiOrderbook(fp([['0.40',1],['0.4000',2]],[]),'TEST',asOf),/DUPLICATE_BOOK_LEVEL/);
 assert.throws(()=>parseKalshiOrderbook(fp([['0.40',1]],[['0.60',2]]),'TEST',asOf),/LOCKED_OR_CROSSED_BOOK/);
});
test('Polymarket requires exact token identity, both sides and true best prices',()=>{
 const asks=Array.from({length:70},(_,i)=>({price:(.9-i*.005).toFixed(4),size:'4'}));
 const r=parsePolymarketOrderbook(poly(asks,[{price:'.50',size:'2'}].map(x=>({...x,price:'0.50'}))),'123',asOf);
 assert.equal(r.yesAsk.priceCents,55.5);assert.equal(r.yesAskLevels.length,70);
 assert.equal(r.venueScope,'POLYMARKET_GLOBAL_CLOB');
 assert.throws(()=>parsePolymarketOrderbook({asks:[],bids:[]},'123',asOf),/POLY_TOKEN_MISMATCH/);
 assert.throws(()=>parsePolymarketOrderbook(poly([],[],'wrong'),'123',asOf),/POLY_TOKEN_MISMATCH/);
 assert.throws(()=>parsePolymarketOrderbook(poly([{price:'0.4',size:'1'}],[{price:'0.5',size:'1'}]),'123',asOf),/LOCKED_OR_CROSSED_BOOK/);
});
test('book review gates access and identifies receipt times and unavailable fee certification',async()=>{
 const secret='test-only-long-enough-secret';
 const request=new Request('https://example.test/api/operations/prediction-orderbooks?kalshi=TEST&polyYes=12345678901234567890&polyNo=12345678901234567891',{headers:{authorization:'Bearer '+secret}});
 const original=globalThis.fetch;
 let calls=0;
 try{
  globalThis.fetch=async url=>{
   calls++;
   if(url.includes('kalshi.com'))return Response.json(fp([['0.40','5']],[['0.50','5']]));
   const token=new URL(url).searchParams.get('token_id');
   return Response.json(poly([{price:'0.45',size:'8'}],[{price:'0.40',size:'5'}],token));
  };
  assert.equal((await predictionOrderbookGateway(request,{CRON_SECRET:secret})).status,503);
  assert.equal(calls,0);
  const res=await predictionOrderbookGateway(request,{CRON_SECRET:secret,PREDICTION_ORDERBOOK_ENABLED:'true'});
  const body=await res.json();
  assert.equal(calls,3);assert.equal(body.feeSchedulesVerified,false);
  assert.equal(body.feeReview.polymarketUSCovered,false);
  assert.equal(body.feeReview.polymarket.venueScope,'POLYMARKET_GLOBAL_CLOB');
  assert.equal(body.sourceResponseTimestampVerified,false);
  assert.equal(body.executableArbitrageCertified,false);
  assert.equal(body.ordersPlaced,0);
  assert.ok(Date.parse(body.books.kalshi.asOf)>=Date.parse(body.requestedAt));
 }finally{globalThis.fetch=original}
});
