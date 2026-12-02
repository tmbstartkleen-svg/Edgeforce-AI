import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const data=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
const read=p=>readFileSync(new URL('../src/lib/'+p+'.ts',import.meta.url),'utf8');
const mod=(name,dependencies={})=>{
 let js=compile(read(name));
 for(const [dep,url] of Object.entries(dependencies))js=js.replace(new RegExp("from ['\"]\\./"+dep+"['\"]","g"),"from '"+url+"'");
 return data(js);
};
const paper=mod('paperScalpOrderEngine');
const cycle=mod('paperAutomatedScalpCycle',{paperScalpOrderEngine:paper});
const rank=mod('crossVenuePaperScalpRanking');
const ledger=mod('paperScalpLedger',{paperScalpOrderEngine:paper});
const dispatcher=mod('paperScalpQuoteDispatcher',{paperAutomatedScalpCycle:cycle,crossVenuePaperScalpRanking:rank});
const bridge=mod('paperScalpLedgerDispatcher',{paperScalpLedger:ledger,paperScalpQuoteDispatcher:dispatcher});
const {dispatchPaperScalpWithLedger}=await import(bridge);
const state=()=>({schemaVersion:1,marketId:'m1',revision:0,book:{orders:[],fills:[],owned:0,cashFlow:0},
 cycle:{marketId:'m1',enabled:true,killSwitch:false,maxPosition:5,maxBuyPrice:.42,targetNetPerContract:.02,buyFeePerContract:.005,sellFeePerContract:.005,nextOrderSequence:1},processedEventIds:[]});
const quote=()=>({venue:'kalshi',marketId:'m1',outcomeId:'yes',status:'verified_read_only',bestBid:.4,bestAsk:.45,bidDepth:5,askDepth:5,ageMs:100});
const settings=()=>({maxSpread:.1,minimumNetPerContract:.01,buyFeePerContract:.005,sellFeePerContract:.005,maxContracts:5,tickSize:.01});
test('valid recovery snapshot dispatches revisioned paper order',()=>{
 const r=dispatchPaperScalpWithLedger(state(),0,[quote()],settings(),Date.now());
 assert.equal(r.status,'paper_order_created');assert.equal(r.state.revision,1);
 assert.equal(r.state.book.orders.length,1);
 assert.equal(dispatchPaperScalpWithLedger(r.state,1,[quote()],settings(),Date.now()).status,'waiting');
});
test('stale revision and tampered inventory prevent dispatch',()=>{
 assert.equal(dispatchPaperScalpWithLedger(state(),1,[quote()],settings(),Date.now()).reason,'revision_conflict');
 const corrupt=state();corrupt.book.owned=2;
 assert.equal(dispatchPaperScalpWithLedger(corrupt,0,[quote()],settings(),Date.now()).reason,'invalid_recovery_snapshot');
});

const scopedModule=mod('scopedPaperScalpSession',{paperScalpOrderEngine:paper,paperScalpLedger:ledger,crossVenuePaperScalpRanking:rank});
const {createScopedPaperSession,advanceScopedPaperSession,validateScopedPaperSession}=await import(scopedModule);
const scope={venue:'kalshi',marketId:'m1',outcomeId:'yes'};
const scopedCycle={enabled:true,killSwitch:false,maxPosition:5,maxBuyPrice:.42,targetNetPerContract:.02,buyFeePerContract:.005,sellFeePerContract:.005};
const observationPolicy={tickSize:.01,maxSpread:.1,minimumNetPerContract:.01,maxContracts:5,maxObservationAgeMs:30000,participationBps:1000};
const scopedState=()=>createScopedPaperSession(scope,scopedCycle,observationPolicy);
const clock=Date.parse('2026-12-01T12:00:00.000Z');
const bookAt=(offset,overrides={})=>({type:'quote',quote:{...scope,observedAt:new Date(clock+offset).toISOString(),sourceUrl:'https://example.test/book',status:'verified_read_only',bestBid:.40,bestAsk:.45,bidDepth:5,askDepth:5,ageMs:0,reasons:[],...overrides}});
const printAt=(offset,price,quantity,aggressorSide,overrides={})=>({type:'trade',trade:{...scope,observedAt:new Date(clock+offset).toISOString(),sourceTradeId:'print-'+offset,price,quantity,aggressorSide,evidence:'DIRECT_TRADE_PRINT',...overrides}});
const tick=(s,o,offset)=>advanceScopedPaperSession(s,o,clock+offset);
test('scoped paper lifecycle uses conservative simulated fills, releases partial entries, and creates exits on later quotes',()=>{
 const entry=tick(scopedState(),bookAt(0),0);
 assert.equal(entry.status,'paper_order_created');
 assert.equal(entry.state.book.orders[0].quantity,5);
 assert.equal(entry.state.book.orders[0].limitPrice,.40);
 assert.equal(entry.state.book.owned,0);
 const touched=tick(entry.state,bookAt(1000,{bestBid:.38,bestAsk:.40}),1000);
 assert.equal(touched.status,'observed');assert.equal(touched.state.book.owned,0);
 const atLimit=tick(touched.state,printAt(2000,.40,50,'sell'),2000);
 assert.equal(atLimit.status,'observed');
 const assumed=tick(atLimit.state,printAt(3000,.39,20,'sell'),3000);
 assert.equal(assumed.status,'paper_fill_assumed');
 assert.equal(assumed.fillVerified,false);assert.equal(assumed.realOrdersPlaced,0);
 assert.equal(assumed.state.book.owned,2);
 assert.equal(assumed.state.book.orders[0].status,'cancelled');
 assert.equal(assumed.state.book.fills[0].price,.40);
 const exit=tick(assumed.state,bookAt(4000,{bestBid:.39,bestAsk:.40}),4000);
 assert.equal(exit.status,'paper_order_created');
 assert.equal(exit.state.book.orders[1].side,'sell');assert.equal(exit.state.book.orders[1].quantity,2);
 assert.equal(exit.state.book.orders[1].limitPrice,.43);
 const sold=tick(exit.state,printAt(5000,.44,10,'buy'),5000);
 assert.equal(sold.status,'paper_fill_assumed');assert.equal(sold.state.book.owned,1);
 assert.equal(sold.state.book.orders[1].status,'partially_filled');
 const flat=tick(sold.state,printAt(6000,.44,10,'buy'),6000);
 assert.equal(flat.state.book.owned,0);assert.equal(flat.state.book.orders[1].status,'filled');
 assert.ok(Math.abs(flat.state.book.cashFlow-.06)<1e-9);
 assert.ok(validateScopedPaperSession(JSON.parse(JSON.stringify(flat.state))));
});
test('scope, time, provenance and duplicate-event gates prevent inappropriate paper fills',()=>{
 const opened=tick(scopedState(),bookAt(0),0).state;
 const cases=[
  [printAt(1000,.39,100,'sell',{venue:'polymarket_us'}),1000,'market_scope_mismatch'],
  [printAt(1000,.39,100,'sell',{outcomeId:'no'}),1000,'market_scope_mismatch'],
  [printAt(0,.39,100,'sell'),1000,'stale_or_unordered_observation'],
  [printAt(1000,.39,100,'sell'),0,'stale_or_unordered_observation'],
  [printAt(1000,.39,100,'sell'),32000,'stale_or_unordered_observation'],
  [printAt(1000,.39,100,'sell',{evidence:'INFERRED'}),1000,'invalid_trade_evidence']
 ];
 for(const [event,offset,reason] of cases){
  const r=tick(opened,event,offset);
  assert.equal(r.status,'blocked');assert.equal(r.reason,reason);assert.equal(r.state.revision,opened.revision);
 }
 const wrongSide=tick(opened,printAt(1000,.39,100,'buy'),1000);
 assert.equal(wrongSide.state.book.owned,0);
 const small=tick(wrongSide.state,printAt(2000,.39,9,'sell'),2000);
 assert.equal(small.state.book.owned,0);
 const duplicate=tick(small.state,printAt(3000,.39,100,'sell',{sourceTradeId:'print-2000'}),3000);
 assert.equal(duplicate.reason,'duplicate_or_invalid_observation');
 const corrupt=JSON.parse(JSON.stringify(opened));corrupt.book.orders[0].filled=1;
 assert.equal(validateScopedPaperSession(corrupt),false);
 const halted={...opened,cycle:{...opened.cycle,killSwitch:true}};
 assert.equal(tick(halted,printAt(1000,.39,100,'sell'),1000).reason,'paper_session_halted');
});
test('scoped paper entries are size-limited and preserve fixed policy across later cycles',()=>{
 const limited=tick(scopedState(),bookAt(0,{bidDepth:2,askDepth:3}),0);
 assert.equal(limited.state.book.orders[0].quantity,2);
 assert.equal(limited.state.cycle.maxPosition,5);
 assert.equal(limited.state.cycle.maxBuyPrice,.42);
 assert.throws(()=>createScopedPaperSession(scope,scopedCycle,{...observationPolicy,participationBps:1001}),/invalid_paper_session/);
});

const durableModule=mod('paperScalpDurableStorage',{paperScalpLedger:ledger});
const fundedModule=mod('fundedPaperScalpSession',{paperScalpOrderEngine:paper,scopedPaperScalpSession:scopedModule,paperScalpDurableStorage:durableModule});
const {createFundedPaperSession,validateFundedPaperSession,reportFundedPaperCapital,runFundedPaperObservation,haltFundedPaperSession}=await import(fundedModule);
const capitalLimits={startingCash:10,maxWorstCaseLoss:3,maxBuyTurnover:5};
const fundedState=(capital=capitalLimits)=>createFundedPaperSession(scope,scopedCycle,observationPolicy,capital);
function fundedStorage(initial){
 let saved=structuredClone(initial);
 return {async read(key){return saved.marketId===key?structuredClone(saved):null;},
  async compareAndSwap(key,revision,next){
   if(saved.marketId!==key||saved.revision!==revision)return false;
   saved=structuredClone(next);return true;
  },snapshot:()=>structuredClone(saved)};
}
const fundedTick=(store,o,offset)=>runFundedPaperObservation(store,scope,o,clock+offset);
test('funded session durably reserves cash, reconciles assumed fees and releases partial entry reservations',async()=>{
 const store=fundedStorage(fundedState());
 const entry=await fundedTick(store,bookAt(0),0);
 assert.equal(entry.status,'paper_order_created');
 assert.ok(Math.abs(entry.capital.reservedBuyCost-2.025)<1e-9);
 assert.ok(Math.abs(entry.capital.availableCash-7.975)<1e-9);
 const fill=await fundedTick(store,printAt(1000,.39,20,'sell'),1000);
 assert.equal(fill.status,'paper_fill_assumed');
 assert.equal(fill.capital.reservedBuyCost,0);
 assert.ok(Math.abs(fill.capital.inventoryCost-.81)<1e-9);
 assert.ok(Math.abs(fill.capital.cash-9.19)<1e-9);
 const exit=await fundedTick(store,bookAt(2000),2000);
 assert.equal(exit.status,'paper_order_created');
 const partial=await fundedTick(store,printAt(3000,.44,10,'buy'),3000);
 assert.equal(partial.status,'paper_fill_assumed');
 assert.ok(Math.abs(partial.capital.realizedNet-.02)<1e-9);
 assert.ok(Math.abs(partial.capital.inventoryCost-.405)<1e-9);
 const flat=await fundedTick(store,printAt(4000,.44,10,'buy'),4000);
 assert.equal(flat.status,'paper_fill_assumed');
 assert.ok(Math.abs(flat.capital.realizedNet-.04)<1e-9);
 assert.ok(Math.abs(flat.capital.assumedFees-.02)<1e-9);
 assert.ok(Math.abs(flat.capital.cash-10.04)<1e-9);
 assert.equal(flat.capital.inventoryCost,0);assert.equal(flat.capital.fillsVerified,false);
 assert.ok(validateFundedPaperSession(store.snapshot()));
});
test('capital and turnover limits withhold entries without fabricating orders',async()=>{
 for(const capital of [{startingCash:1,maxWorstCaseLoss:1,maxBuyTurnover:5},{...capitalLimits,maxWorstCaseLoss:1},{...capitalLimits,maxBuyTurnover:1}]){
  const store=fundedStorage(fundedState(capital));
  const r=await fundedTick(store,bookAt(0),0);
  assert.equal(r.status,'observed');assert.equal(r.reason,'capital_limit_prevents_entry');
  assert.equal(r.orderId,null);assert.equal(store.snapshot().book.orders.length,0);
  assert.equal(store.snapshot().revision,1);
 }
});
test('funded storage conflicts and failures never acknowledge an order or assumed fill',async()=>{
 const store=fundedStorage(fundedState());
 const concurrent=await Promise.all([fundedTick(store,bookAt(0),0),fundedTick(store,bookAt(0),0)]);
 assert.equal(concurrent.filter(x=>x.status==='paper_order_created').length,1);
 assert.equal(concurrent.filter(x=>x.orderId!==null).length,1);
 const failed=await fundedTick({read:store.read,async compareAndSwap(){throw Error('offline');}},printAt(1000,.39,20,'sell'),1000);
 assert.equal(failed.status,'blocked');assert.equal(failed.fillId,null);
 assert.equal(store.snapshot().book.owned,0);
 const stale=await fundedTick(store,printAt(0,.39,20,'sell'),1000);
 assert.equal(stale.reason,'observation_precedes_prior_receipt');
 const legacy=await fundedTick(fundedStorage(scopedState()),bookAt(0),0);
 assert.equal(legacy.reason,'funded_session_required');
});
test('durable halt cancels resting orders without erasing inventory or inventing liquidation',async()=>{
 const store=fundedStorage(fundedState());
 await fundedTick(store,bookAt(0),0);
 await fundedTick(store,printAt(1000,.39,20,'sell'),1000);
 await fundedTick(store,bookAt(2000),2000);
 const halted=await haltFundedPaperSession(store,scope,'operator-stop',clock+3000);
 assert.equal(halted.status,'paper_halted');assert.equal(halted.realOrdersPlaced,0);
 assert.equal(store.snapshot().book.owned,2);assert.equal(store.snapshot().book.orders[1].status,'cancelled');
 assert.equal(halted.capital.realizedNet,0);assert.equal(store.snapshot().cycle.killSwitch,true);
 assert.equal((await fundedTick(store,printAt(4000,.44,20,'buy'),4000)).reason,'paper_session_halted');
 const corrupt=store.snapshot();corrupt.capital.startingCash=.1;
 assert.equal(reportFundedPaperCapital(corrupt),null);
 const initial=fundedStorage(fundedState());
 assert.equal((await haltFundedPaperSession(initial,scope,'initial-stop',clock)).status,'paper_halted');
});

const sqlModule=mod('paperScalpSqlStorage',{paperScalpLedger:ledger});
let gatewayJs=compile(readFileSync(new URL('../worker/paper-scalp-review.ts',import.meta.url),'utf8'));
for(const [name,url] of Object.entries({scopedPaperScalpSession:scopedModule,fundedPaperScalpSession:fundedModule,paperScalpSqlStorage:sqlModule}))
 gatewayJs=gatewayJs.replace(new RegExp("from ['\"]\\.\\./src/lib/"+name+"['\"]","g"),"from '"+url+"'");
const {paperScalpReviewGateway}=await import(data(gatewayJs));
const operator='test-only-operator-secret-long';
const paperReviewUrl='https://example.test/api/operations/paper-scalp-review?venue=kalshi&marketId=m1&outcomeId=yes';
const reviewRequest=(method='GET',headers={authorization:'Bearer '+operator},url=paperReviewUrl)=>new Request(url,{method,headers});
function reviewDb(initial){
 let saved=structuredClone(initial),reads=0,writes=0;
 return {prepare(statement){let args=[];return {bind(...v){args=v;return this;},
  async first(){reads++;if(!statement.startsWith('SELECT'))throw Error('unexpected read');
   return saved.marketId===args[0]?{revision:saved.revision,snapshot_json:JSON.stringify(saved)}:null;},
  async run(){writes++;if(!statement.startsWith('UPDATE'))throw Error('unexpected write');
   if(saved.marketId!==args[2]||saved.revision!==args[3])return {meta:{changes:0}};
   saved=JSON.parse(args[1]);return {meta:{changes:1}};
  }};},counts:()=>({reads,writes}),snapshot:()=>structuredClone(saved)};
}
test('paper review rejects unauthorized requests, disabled features and nonisolated storage before DB access',async()=>{
 const db=reviewDb(fundedState());
 const env={CRON_SECRET:operator,PAPER_SCALP_DB:db,PAPER_SCALP_REVIEW_ENABLED:'true'};
 assert.equal((await paperScalpReviewGateway(reviewRequest('GET',{}),env)).status,401);
 assert.equal((await paperScalpReviewGateway(reviewRequest(),{...env,PAPER_SCALP_REVIEW_ENABLED:'false'})).status,503);
 assert.equal((await paperScalpReviewGateway(reviewRequest(),{CRON_SECRET:operator,PAPER_SCALP_REVIEW_ENABLED:'true',INTELLIGENCE_DB:db})).status,503);
 assert.equal((await paperScalpReviewGateway(reviewRequest('POST'),env)).status,503);
 assert.equal((await paperScalpReviewGateway(reviewRequest('POST'),{...env,PAPER_SCALP_HALT_ENABLED:'true'})).status,400);
 for(const alias of ['INTELLIGENCE_DB','SPORTS_NETWORK_DB']){
  const response=await paperScalpReviewGateway(reviewRequest(),{...env,[alias]:db});
  assert.equal(response.status,503);assert.equal((await response.json()).error,'PAPER_BINDING_ALIAS_BLOCKED');
 }
 assert.deepEqual(db.counts(),{reads:0,writes:0});
});
test('paper review reads persisted session capital and exact scope, never produces orders or returns raw event history',async()=>{
 const store=fundedStorage(fundedState());
 await fundedTick(store,bookAt(0),0);
 await fundedTick(store,printAt(1000,.39,20,'sell'),1000);
 const db=reviewDb(store.snapshot());
 const env={CRON_SECRET:operator,PAPER_SCALP_DB:db,PAPER_SCALP_REVIEW_ENABLED:'true'};
 const response=await paperScalpReviewGateway(reviewRequest(),env);
 assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
 const body=await response.json();
 assert.equal(body.mode,'PERSISTED_PAPER_REFERENCE_REVIEW');assert.equal(body.inventory,2);
 assert.equal(body.fillCount,1);assert.ok(Math.abs(body.capital.inventoryCost-.81)<1e-9);
 assert.equal(body.fillsVerified,false);assert.equal(body.realOrdersPlaced,0);
 assert.equal(body.liveFeedCertified,false);assert.equal(body.profitabilityCertified,false);
 assert.equal(body.processedEventIds,undefined);assert.equal(body.haltEnabled,false);
 assert.equal(db.counts().writes,0);
 const wrong=await paperScalpReviewGateway(reviewRequest('GET',undefined,paperReviewUrl.replace('outcomeId=yes','outcomeId=no')),env);
 assert.equal(wrong.status,404);
});
test('explicit paper halt is revision-committed and retains inventory',async()=>{
 const store=fundedStorage(fundedState());
 await fundedTick(store,bookAt(0),0);
 await fundedTick(store,printAt(1000,.39,20,'sell'),1000);
 await fundedTick(store,bookAt(2000),2000);
 // The gateway uses actual server time; the stored test session must precede it.
 const initial=store.snapshot();
 initial.lastObservationMs=Date.now()-1000;initial.lastProcessedMs=initial.lastObservationMs;
 const db=reviewDb(initial);
 const env={CRON_SECRET:operator,PAPER_SCALP_DB:db,PAPER_SCALP_REVIEW_ENABLED:'true',PAPER_SCALP_HALT_ENABLED:'true'};
 const request=reviewRequest('POST',{authorization:'Bearer '+operator,'x-paper-control':'HALT_PAPER_ONLY'});
 const response=await paperScalpReviewGateway(request,env);
 assert.equal(response.status,200);
 const body=await response.json();assert.equal(body.haltCommitted,true);assert.equal(body.realOrdersPlaced,0);
 assert.equal(db.counts().writes,1);assert.equal(db.snapshot().book.owned,2);
 assert.equal(db.snapshot().cycle.killSwitch,true);assert.equal(db.snapshot().book.orders[1].status,'cancelled');
 const refreshed=await (await paperScalpReviewGateway(reviewRequest(),env)).json();
 assert.equal(refreshed.sessionStatus,'HALTED_OR_DISABLED');
 assert.equal(refreshed.inventory,2);
});
test('remote workspace routes to persisted paper review with explicit halt confirmation',()=>{
 const dashboard=readFileSync(new URL('../src/components/RemoteOperationsDashboard.tsx',import.meta.url),'utf8');
 const panel=readFileSync(new URL('../src/components/PaperScalpReview.tsx',import.meta.url),'utf8');
 const worker=readFileSync(new URL('../worker/index.ts',import.meta.url),'utf8');
 assert.match(dashboard,/view==='paper-scalp'&&<PaperScalpReview/);
 assert.match(worker,/return paperScalpReviewGateway\(request,env\)/);
 assert.match(panel,/HALT_PAPER_ONLY/);
 assert.match(panel,/request\.isCurrent\(\)/);
 assert.match(panel,/Hypothetical realized net/);
});
