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
