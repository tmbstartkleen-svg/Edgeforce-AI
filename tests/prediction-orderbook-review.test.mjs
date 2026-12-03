import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');const book=read('worker/prediction-orderbook-review.ts');const ui=read('src/components/PredictionOrderbookReview.tsx');const worker=read('worker/index.ts');
import {loadProvider} from './helpers/load-provider.mjs';
test('public orderbook endpoint requires authentication and feature gate before network requests',()=>{assert.match(book,/request.headers.get\('authorization'\)/);assert.match(book,/PREDICTION_ORDERBOOK_ENABLED/);assert.ok(book.indexOf("request.headers.get('authorization')")<book.indexOf('const endpoints='));});
test('requests only explicitly validated IDs on known exchanges and limit network resources',()=>{assert.match(book,/A-Z0-9-/);assert.match(book,/yesToken===noToken/);assert.match(book,/api.elections.kalshi.com/);assert.match(book,/clob.polymarket.com/);assert.match(book,/AbortController/);assert.match(book,/400000/);});
test('Kalshi asks are derived from opposite bids not invented',()=>{assert.match(book,/buyFromOpposite\(noBid\)/);assert.match(book,/buyFromOpposite\(yesBid\)/);assert.match(book,/100-bid.priceCents/);});
test('separate Polymarket yes and no token asks are required',()=>{assert.match(book,/parsePolymarketOrderbook\(x,yesToken/);assert.match(book,/parsePolymarketOrderbook\(x,noToken/);assert.match(book,/POLY_TOKEN_MISMATCH/);});
test('does not certify arb based on snapshot, fees or unmatched settlement',()=>{assert.match(book,/sameResolutionCertified:false/);assert.match(book,/feeSchedulesVerified:false/);assert.match(book,/executableArbitrageCertified:false/);assert.match(book,/alertsEligible:false/);assert.match(book,/paidOddsApiCreditsSpent:0/);});
test('dashboard submits a US market slug and displays source book time',()=>{
 assert.match(ui,/Kalshi market ticker/);
 assert.match(ui,/Polymarket US market slug/);
 assert.match(ui,/bookTime/);
 assert.match(worker,/predictionOrderbookGateway\(request,env\)/);
});

test('US comparison reads exactly two venue books and rejects mixed identifiers and wrong-body slugs',async t=>{
 const {predictionOrderbookGateway}=loadProvider('../../../worker/prediction-orderbook-review');
 const secret='fixture-operator-secret-0123456789';
 const env={CRON_SECRET:secret,PREDICTION_US_ORDERBOOK_ENABLED:'true'};
 const slug='aec-nba-was-mia-2026-12-03';
 const url='https://fixture.example/api/operations/prediction-orderbooks?kalshi=KXNBAGAME-TEST&polyUs='+slug;
 const authorized=(target=url)=>new Request(target,{headers:{authorization:'Bearer '+secret}});
 const calls=[];
 let responseSlug=slug,open=true;
 const level=(price,qty,currency='USD')=>({px:{value:price,currency},qty});
 t.mock.method(globalThis,'fetch',async input=>{
  calls.push(String(input));
  if(String(input).startsWith('https://api.elections.kalshi.com/'))
   return Response.json({orderbook_fp:{yes_dollars:[['0.64','40']],no_dollars:[['0.34','75']]}});
  return Response.json({marketData:{marketSlug:responseSlug,state:open?'MARKET_STATE_OPEN':'MARKET_STATE_CLOSED',
   transactTime:new Date(Date.now()-1000).toISOString(),
   bids:[level('0.61','10'),level('0.62','10.1250'),level('0.90','5','CAD')],
   offers:[level('0.65','8'),level('0.64','2.5500'),level('0.30','x')]}});
 });
 assert.equal((await predictionOrderbookGateway(new Request(url),env)).status,401);
 assert.equal((await predictionOrderbookGateway(authorized(),{CRON_SECRET:secret})).status,503);
 assert.equal((await predictionOrderbookGateway(authorized(url+'&polyYes=123'),env)).status,400);
 assert.equal(calls.length,0);
 const result=await (await predictionOrderbookGateway(authorized(),env)).json();
 assert.equal(calls.length,2);
 assert.equal(calls[1],`https://gateway.polymarket.us/v1/markets/${slug}/book`);
 assert.deepEqual(result.books.kalshi.yesAsk,{priceCents:66,size:75});
 assert.deepEqual(result.books.polymarketUS.bestBid,{priceCents:62,size:10.125});
 assert.deepEqual(result.books.polymarketUS.bestOffer,{priceCents:64,size:2.55});
 assert.ok(result.books.polymarketUS.bookTime);
 assert.equal(result.sameResolutionCertified,false);
 assert.equal(result.paidOddsApiCreditsSpent,0);
 open=false;
 const closed=await (await predictionOrderbookGateway(authorized(),env)).json();
 assert.equal(closed.books.polymarketUS.bestOffer,null);
 responseSlug='another-market';
 const mismatch=await (await predictionOrderbookGateway(authorized(),env)).json();
 assert.equal(mismatch.books.polymarketUS,null);
 assert.ok(mismatch.books.kalshi);
});
