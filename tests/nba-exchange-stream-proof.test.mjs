import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {loadProvider} from './helpers/load-provider.mjs';
import {sampleLocalNbaStreams,selectNbaStreamMarket} from '../scripts/nba-exchange-stream-local.mjs';

const proof=loadProvider('../../../worker/nba-exchange-stream-proof',{
 '../src/lib/providers/kalshi-readonly-auth':{kalshiReadOnlyHeaders:()=>({})},
 '../src/lib/intelligence-core/polymarket-us-readiness.mjs':{retailReadAuthHeaders:async()=>({})}
});
const ticker='KXNBAGAME-26DEC03WASMIA-WAS';
const slug='aec-nba-was-mia-2026-12-03';
const snapshot={type:'orderbook_snapshot',sid:9,seq:2,sending_ts_ms:970,msg:{
 market_ticker:ticker,yes_dollars_fp:[['0.40','5.25']],no_dollars_fp:[['0.50','4.50']]
}};
const delta=(seq,price,change)=>({type:'orderbook_delta',sid:9,seq,msg:{
 market_ticker:ticker,side:'no',price_dollars:price,delta_fp:change
}});
const poly=(price,at)=>({marketData:{marketSlug:slug,transactTime:new Date(at).toISOString(),
 state:'MARKET_STATE_OPEN',offers:[{px:{value:price,currency:'USD'},qty:'2.50'}]
}});

test('Kalshi applies exact deltas, preserves elapsed levels through size changes, and stops on a gap',()=>{
 const tape=proof.createExchangeStreamEvidence('kalshi',ticker);
 tape.consume(snapshot,1000);
 tape.consume(delta(3,'0.55','2.75'),1100);
 tape.consume(delta(4,'0.55','1.00'),1200);
 tape.consume(delta(5,'0.55','-3.75'),1500);
 let report=tape.report(1600);
 assert.equal(report.books,4);
 assert.deepEqual(report.providerToReceiptMs,[30]);
 assert.deepEqual(report.completedAskLifetimesMs,[400]);
 assert.equal(report.openAskObservedForMs,100);
 tape.consume(delta(7,'0.60','3.00'),1700);
 tape.consume(delta(8,'0.62','3.00'),1750);
 report=tape.report(1900);
 assert.equal(report.books,4);
 assert.equal(report.trustLost,true);
 assert.equal(report.openAskObservedForMs,null);
});

test('Polymarket US separates source clock and quote lifetime and censors first and last levels',()=>{
 const tape=proof.createExchangeStreamEvidence('polymarketUS',slug);
 tape.consume(poly('0.45',970),1000);
 tape.consume(poly('0.42',1050),1100);
 tape.consume(poly('0.44',1490),1500);
 assert.deepEqual(tape.report(1700),{books:3,changes:2,trustLost:false,
  providerToReceiptMs:[30,50,10],completedAskLifetimesMs:[400],openAskObservedForMs:200});
 tape.consume(poly('0.46',1400),1800);
 assert.equal(tape.report(1900).trustLost,true);
});

test('quote capture retains price, depth and distinct exchange clocks through valid updates',()=>{
 const kalshi=proof.createExchangeStreamEvidence('kalshi',ticker,true);
 kalshi.consume(snapshot,1000);
 const change=delta(3,'0.55','2.75');
 kalshi.consume({...change,sending_ts_ms:1080,msg:{...change.msg,ts_ms:1050}},1100);
 kalshi.consume(delta(5,'0.60','1.00'),1200);
 assert.equal(kalshi.report(1200).trustLost,true);
 assert.deepEqual(kalshi.quoteCapture(),{marketId:ticker,side:'YES',observations:[
  {receivedAt:1000,sourceUpdatedAt:null,sourceSentAt:970,marketState:null,askPerPayoutDollar:.50,availableSize:4.50},
  {receivedAt:1100,sourceUpdatedAt:1050,sourceSentAt:1080,marketState:null,askPerPayoutDollar:.45,availableSize:2.75}
 ]});

 const polymarket=proof.createExchangeStreamEvidence('polymarketUS',slug,true);
 const book=poly('0.45',970).marketData;
 book.offers.push({px:{value:'0.42',currency:'USD'},qty:'3.25'});
 polymarket.consume({marketData:book},1000);
 polymarket.consume({marketData:{...book,state:'MARKET_STATE_SUSPENDED',transactTime:new Date(1080).toISOString()}},1100);
 assert.deepEqual(polymarket.quoteCapture(),{marketId:slug,side:'LONG',observations:[
  {receivedAt:1000,sourceUpdatedAt:970,sourceSentAt:null,marketState:'MARKET_STATE_OPEN',askPerPayoutDollar:.42,availableSize:3.25},
  {receivedAt:1100,sourceUpdatedAt:1080,sourceSentAt:null,marketState:'MARKET_STATE_SUSPENDED',askPerPayoutDollar:null,availableSize:0}
 ]});
});

test('owner route sends only the two market-data subscriptions and closes both sockets',async()=>{
 const secret='fixture-operator-secret-0123456789';
 const env={CRON_SECRET:secret,PREDICTION_US_ORDERBOOK_ENABLED:'true',KALSHI_API_KEY_ID:'fixture',
  KALSHI_PRIVATE_KEY:'fixture',POLYMARKET_US_KEY_ID:'fixture',POLYMARKET_US_SECRET_KEY:'fixture'};
 const url='https://fixture.example/api/operations/nba-stream-proof?'+new URLSearchParams({kalshi:ticker,polyUs:slug});
 const auth=url=>new Request(url,{headers:{Authorization:'Bearer '+secret}});
 const sent=[],closed=[];
 const fetchImpl=async (url,init)=>{
  assert.equal(init.method,'GET');
  assert.equal(init.redirect,'manual');
  assert.equal(init.headers.Upgrade,'websocket');
  const kalshi=url==='https://external-api-ws.kalshi.com/trade-api/ws/v2';
  assert.ok(kalshi||url==='https://api.polymarket.us/v1/ws/markets');
  const socket=new EventTarget();
  socket.accept=()=>{};
  socket.close=()=>closed.push(url);
  socket.send=body=>{
   sent.push(JSON.parse(body));
   socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(kalshi?snapshot:poly('0.45',Date.now()-10))}));
   socket.dispatchEvent(new Event('close'));
  };
  return {status:101,webSocket:socket};
 };
 assert.equal((await proof.nbaStreamProofGateway(new Request(url),env,fetchImpl)).status,401);
 assert.equal((await proof.nbaStreamProofGateway(auth(url.replace('aec-nba','global-nba')),env,fetchImpl)).status,400);
 assert.equal(sent.length,0);
 const r=await proof.nbaStreamProofGateway(auth(url+'&includeQuotes=1'),env,fetchImpl);
 assert.equal(r.headers.get('Cache-Control'),'private, no-store');
 const result=await r.json();
 assert.ok(sent.find(row=>row.params?.channels[0]==='orderbook_delta'));
 assert.deepEqual(sent.find(row=>row.subscribe)?.subscribe,{
  requestId:'nba-read-only-proof',subscriptionType:'SUBSCRIPTION_TYPE_MARKET_DATA',marketSlugs:[slug]
 });
 assert.equal(sent.length,2);
 assert.equal(closed.length,2);
 assert.equal(result.kalshi.status,'BOOK_OBSERVED');
 assert.equal(result.polymarketUS.status,'BOOK_OBSERVED');
 assert.equal(result.kalshi.quoteCapture.observations[0].availableSize,4.5);
 assert.equal(result.polymarketUS.quoteCapture.observations[0].askPerPayoutDollar,.45);
 assert.equal(result.ordersPlaced,0);
});

test('local selection prefers an in-play game and uses the same outcome on both venues',()=>{
 const game={phase:'SCHEDULED',eventId:'espn:nba:401910086',
  kalshi:{status:'MATCHED',tickerByTeam:{MIA:'KXNBAGAME-26DEC03WASMIA-MIA',WAS:ticker}},
  polymarketUS:{status:'MATCHED',marketSlug:slug,long:{team:'MIA'}}};
 assert.deepEqual(selectNbaStreamMarket({games:[game,{...game,phase:'LIVE'}]}),{
  ticker:'KXNBAGAME-26DEC03WASMIA-MIA',slug,phase:'LIVE',eventId:'espn:nba:401910086',selection:'MIA'
 });
 assert.equal(selectNbaStreamMarket({games:[{...game,phase:'FINAL'}]}),null);
 assert.equal(selectNbaStreamMarket({games:[{...game,polymarketUS:{status:'NO_CONFIRMED_MATCH'}}]}),null);
});

test('missing or incomplete exchange credentials skip the slate request and stay out of the result',async()=>{
 const result=await sampleLocalNbaStreams({includeQuotes:true,env:{KALSHI_API_KEY_ID:'private-test-key'},readSlate:()=>{
  assert.fail('Venue credentials must be checked before public discovery');
 }});
 assert.equal(result.status,'CREDENTIALS_UNAVAILABLE');
 assert.deepEqual(result.credentials,{kalshi:'INCOMPLETE',polymarketUS:'UNAVAILABLE'});
 assert.doesNotMatch(JSON.stringify(result),/private-test-key/);
});

test('the isolated Worker starts locally and exercises the operator route without credentials',{timeout:30000},async()=>{
 const script=fileURLToPath(new URL('../scripts/nba-exchange-stream-local.mjs',import.meta.url));
 const {stdout}=await promisify(execFile)(process.execPath,[script,'--check-runtime'],{timeout:25000});
 const result=JSON.parse(stdout);
 assert.equal(result.status,'LOCAL_RUNTIME_VERIFIED');
 assert.equal(result.kalshi.status,'CREDENTIALS_UNAVAILABLE');
 assert.equal(result.polymarketUS.status,'CREDENTIALS_UNAVAILABLE');
 assert.equal(result.ordersPlaced,0);
 assert.equal(result.paidOddsApiCreditsSpent,0);
});
