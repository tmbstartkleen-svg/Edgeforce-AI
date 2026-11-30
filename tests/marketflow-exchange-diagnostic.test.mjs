import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify, constants, webcrypto } from 'node:crypto';
import { runExchangeDiagnostic, exchangeDiagnosticRoute } from '../worker/marketflow-exchange-diagnostic.mjs';

if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', {value:webcrypto});
const rsa=generateKeyPairSync('rsa',{modulusLength:2048});
const ed=generateKeyPairSync('ed25519');
const seed=ed.privateKey.export({format:'jwk'}).d;
const env={KALSHI_API_KEY_ID:'synthetic-kalshi',KALSHI_PRIVATE_KEY:rsa.privateKey.export({format:'pem',type:'pkcs1'}),POLYMARKET_US_KEY_ID:'synthetic-poly',POLYMARKET_US_SECRET_KEY:Buffer.from(seed,'base64url').toString('base64')};
const json=(x,status=200)=>Response.json(x,{status});
const urls=[
 'https://external-api.kalshi.com/trade-api/v2/portfolio/balance',
 'https://external-api.kalshi.com/trade-api/v2/markets?status=open&limit=1',
 'https://api.polymarket.us/v1/account/balances',
 'https://gateway.polymarket.us/v1/markets?active=true&closed=false&limit=1'
];
function mock(overrides={}) {
 const calls=[];
 const fetcher=async(url,init)=>{
   const idx=urls.indexOf(url);assert.notEqual(idx,-1);assert.equal(init.method,'GET');assert.equal(init.redirect,'error');assert.ok(init.signal);calls.push(url);
   const h=new Headers(init.headers);
   if(idx===0){
     assert.equal(h.get('KALSHI-ACCESS-KEY'),'synthetic-kalshi');
     assert.ok(verify('sha256',Buffer.from(h.get('KALSHI-ACCESS-TIMESTAMP')+'GET'+new URL(url).pathname),{key:rsa.publicKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32},Buffer.from(h.get('KALSHI-ACCESS-SIGNATURE'),'base64')));
   } else if(idx===2){
     assert.equal(h.get('X-PM-Access-Key'),'synthetic-poly');
     assert.ok(verify(null,Buffer.from(h.get('X-PM-Timestamp')+'GET'+new URL(url).pathname),ed.publicKey,Buffer.from(h.get('X-PM-Signature'),'base64')));
   } else {
     assert.equal(h.has('KALSHI-ACCESS-KEY'),false);assert.equal(h.has('X-PM-Access-Key'),false);
   }
   if(overrides[idx]) return overrides[idx]();
   return json(idx===0?{balance:987654321,portfolio_value:123456789}:idx===2?{balances:[{privateMarker:'never-return-this'}]}:{markets:[{ticker:'synthetic'}]});
 };
 return {fetcher,calls};
}
test('both signatures independently verify; only fixed GET URLs; no account data',async()=>{
 const {fetcher,calls}=mock();const r=await runExchangeDiagnostic(env,fetcher);
 assert.deepEqual(calls,urls);assert.equal(r.ordersEnabled,false);assert.equal(r.externalWrites,0);assert.equal(r.accountDataReturned,false);
 assert.deepEqual(r.results.map(x=>x.result),Array(4).fill('VERIFIED_RESPONSE'));
 for(const secret of ['987654321','123456789','never-return-this','synthetic-kalshi','synthetic-poly',env.POLYMARKET_US_SECRET_KEY]) assert.ok(!JSON.stringify(r).includes(secret));
});
test('missing credentials do not produce authenticated network requests',async()=>{
 const {fetcher,calls}=mock();const r=await runExchangeDiagnostic({},fetcher);
 assert.deepEqual(calls,[urls[1],urls[3]]);assert.equal(r.results[0].result,'NOT_CONFIGURED');assert.equal(r.results[2].result,'NOT_CONFIGURED');
});
test('rate limit suppresses next request for same venue',async()=>{
 const {fetcher,calls}=mock({0:()=>json({},429)});const r=await runExchangeDiagnostic(env,fetcher);
 assert.deepEqual(calls,[urls[0],urls[2],urls[3]]);assert.equal(r.results[0].result,'RATE_LIMITED');
});
test('auth rejection is distinguished from public success',async()=>{
 const {fetcher}=mock({0:()=>json({},401),2:()=>json({},403)});const r=await runExchangeDiagnostic(env,fetcher);
 assert.deepEqual(r.results.map(x=>x.result),['AUTH_REJECTED','VERIFIED_RESPONSE','AUTH_REJECTED','VERIFIED_RESPONSE']);
});
test('unexpected successful response never establishes verified auth',async()=>{
 const {fetcher}=mock({0:()=>json({error:'unexpected'}),2:()=>json({balances:null})});const r=await runExchangeDiagnostic(env,fetcher);
 assert.equal(r.results[0].result,'SCHEMA_UNVERIFIED');assert.equal(r.results[2].result,'SCHEMA_UNVERIFIED');
});
test('oversized response rejected; exceptions do not leak details',async()=>{
 const {fetcher}=mock({0:()=>new Response('x'.repeat(262145)),2:()=>{throw Error('private exception detail')}});const r=await runExchangeDiagnostic(env,fetcher);
 assert.equal(r.results[0].result,'INVALID_RESPONSE');assert.equal(r.results[2].result,'NETWORK_OR_TIMEOUT');assert.ok(!JSON.stringify(r).includes('private exception detail'));
});
test('HTTP route rejects missing authorization and non-GET before any network call',async()=>{
 const {fetcher,calls}=mock();const configured={...env,EXCHANGE_DIAGNOSTIC_TOKEN:'synthetic-only-token-'.repeat(3)};
 const url='https://internal.invalid/v1/exchange-diagnostic';
 assert.equal((await exchangeDiagnosticRoute(new Request(url),configured,fetcher)).status,401);
 assert.equal((await exchangeDiagnosticRoute(new Request(url,{method:'POST'}),configured,fetcher)).status,404);
 assert.equal(calls.length,0);
});
test('valid route has no-store response and repeat request is throttled',async()=>{
 const {fetcher,calls}=mock();const configured={...env,EXCHANGE_DIAGNOSTIC_TOKEN:'synthetic-only-token-'.repeat(3)};
 const url='https://internal.invalid/v1/exchange-diagnostic';
 const req=()=>new Request(url,{headers:{Authorization:'Bearer '+configured.EXCHANGE_DIAGNOSTIC_TOKEN}});
 const r=await exchangeDiagnosticRoute(req(),configured,fetcher);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal((await r.json()).results.length,4);
 assert.equal((await exchangeDiagnosticRoute(req(),configured,fetcher)).status,429);assert.equal(calls.length,4);
});
