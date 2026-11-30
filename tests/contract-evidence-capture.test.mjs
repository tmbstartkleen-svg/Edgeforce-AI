import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {captureContractEvidence as capture} from '../src/lib/intelligence-core/contract-evidence-capture.mjs';
const now=Date.parse('2026-11-29T20:00:00Z');
const k={market:{ticker:'K-123',event_ticker:'K-EVENT',market_type:'binary',rules_primary:'Test only'}};
const p={event:{slug:'event-test',markets:[{slug:'market-test',description:'Test only'}]}};
const args={kalshiTicker:'K-123',polyEventSlug:'event-test',polyMarketSlug:'market-test',clock:()=>now};
const response=x=>new Response(JSON.stringify(x),{headers:{'content-type':'application/json'}});
test('captures exact public identities using only two credential-free bounded GETs',async()=>{
 const calls=[];const r=await capture({...args,fetchImpl:async(url,options)=>{calls.push([url,options]);return response(url.includes('kalshi')?k:p)}});
 assert.equal(r.complete,true);assert.equal(calls.length,2);
 for(const [url,o] of calls){assert.equal(o.method,'GET');assert.equal(o.redirect,'error');assert.deepEqual(o.headers,{Accept:'application/json'});assert.ok(o.signal);assert.ok(url.startsWith('https://'));}
 for(const x of r.results){assert.equal(x.archive.payloadSha256,createHash('sha256').update(x.archive.rawJson).digest('hex'));assert.equal(x.archive.observedAt,new Date(now).toISOString());}
 assert.equal(r.results[1].identity.ruleFieldSchemaVerified,false);assert.equal(r.settlementEquivalenceCertified,false);assert.equal(r.executionEligible,false);
});
test('invalid identifiers fail before network access',async()=>{
 let calls=0;await assert.rejects(capture({...args,polyEventSlug:'../../private',fetchImpl:async()=>{calls++}}),/EXACT_VENUE_IDENTIFIERS_REQUIRED/);assert.equal(calls,0);
});
test('wrong market identity and ambiguous duplicate US markets fail closed',async()=>{
 const r=await capture({...args,fetchImpl:async url=>response(url.includes('kalshi')?{market:{...k.market,ticker:'WRONG'}}:{event:{...p.event,markets:[...p.event.markets,...p.event.markets]}})});
 assert.equal(r.complete,false);for(const x of r.results)assert.equal(x.reason,'REQUESTED_IDENTITY_NOT_CONFIRMED');
});
test('rate limiting preserves successful side and does not retry',async()=>{
 let calls=0;const r=await capture({...args,fetchImpl:async url=>{calls++;return url.includes('kalshi')?new Response('',{status:429}):response(p)}});
 assert.equal(calls,2);assert.equal(r.complete,false);assert.equal(r.results[0].reason,'HTTP_429');assert.equal(r.results[1].ok,true);
});
test('oversize and malformed bodies cannot enter archive',async()=>{
 const r=await capture({...args,fetchImpl:async url=>url.includes('kalshi')?new Response('x'.repeat(1000001)):new Response('invalid json')});
 assert.equal(r.complete,false);assert.equal(r.results[0].reason,'RESPONSE_TOO_LARGE');assert.equal(r.results[1].reason,'INVALID_JSON');
});
