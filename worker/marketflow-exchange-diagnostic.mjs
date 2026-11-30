// Fixed, private, read-only exchange diagnostic. Never return or log account data or credentials.
const K='https://external-api.kalshi.com', P='https://api.polymarket.us', G='https://gateway.polymarket.us';
const KP='/trade-api/v2/portfolio/balance', PP='/v1/account/balances';
const encoder=new TextEncoder();
const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
const concat=(...a)=>Uint8Array.from(a.flatMap(x=>Array.from(x)));
function der(tag,b){const n=b.length;const length=n<128?[n]:n<256?[129,n]:[130,n>>8,n&255];return concat([tag],length,b)}
function pkcs8Rsa(raw){return der(48,concat([2,1,0,48,13,6,9,42,134,72,134,247,13,1,1,1,5,0],der(4,raw)))}
async function kalshiHeaders(env){
 const id=env.KALSHI_API_KEY_ID,pem=env.KALSHI_PRIVATE_KEY;
 if(!id||!pem)throw Error('NOT_CONFIGURED');
 const normalized=pem.replace(/\\n/g,'\n').trim();
 const rsaPkcs1=normalized.startsWith('-----BEGIN RSA PRIVATE KEY-----');
 if(!rsaPkcs1&&!normalized.startsWith('-----BEGIN PRIVATE KEY-----'))throw Error('KEY_FORMAT');
 let raw=bytes(normalized.replace(/-----BEGIN (?:RSA )?PRIVATE KEY-----|-----END (?:RSA )?PRIVATE KEY-----|\s/g,''));
 if(rsaPkcs1)raw=pkcs8Rsa(raw);
 let key,algorithm;
 try{key=await crypto.subtle.importKey('pkcs8',raw,{name:'RSA-PSS',hash:'SHA-256'},false,['sign']);algorithm={name:'RSA-PSS',saltLength:32}}
 catch{key=await crypto.subtle.importKey('pkcs8',raw,'Ed25519',false,['sign']);algorithm='Ed25519'}
 const t=String(Date.now()),sig=await crypto.subtle.sign(algorithm,key,encoder.encode(t+'GET'+KP));
 return {'KALSHI-ACCESS-KEY':id,'KALSHI-ACCESS-TIMESTAMP':t,'KALSHI-ACCESS-SIGNATURE':b64(sig)};
}
async function polyHeaders(env){
 const id=env.POLYMARKET_US_KEY_ID,secret=env.POLYMARKET_US_SECRET_KEY;
 if(!id||!secret)throw Error('NOT_CONFIGURED');
 const raw=bytes(secret.trim());if(![32,64].includes(raw.length))throw Error('KEY_FORMAT');
 const pkcs8=concat([48,46,2,1,0,48,5,6,3,43,101,112,4,34,4,32],raw.subarray(0,32));
 const key=await crypto.subtle.importKey('pkcs8',pkcs8,'Ed25519',false,['sign']);
 const t=String(Date.now()),sig=await crypto.subtle.sign('Ed25519',key,encoder.encode(t+'GET'+PP));
 return {'X-PM-Access-Key':id,'X-PM-Timestamp':t,'X-PM-Signature':b64(sig)};
}
async function readJson(r){
 const reader=r.body?.getReader();if(!reader)throw Error('INVALID_RESPONSE');
 let size=0;const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>262144){await reader.cancel();throw Error('RESPONSE_TOO_LARGE')}chunks.push(value)}}finally{reader.releaseLock()}
 const body=new Uint8Array(size);let offset=0;for(const c of chunks){body.set(c,offset);offset+=c.length}
 return JSON.parse(new TextDecoder().decode(body));
}
async function probe(venue,kind,url,headers,valid,fetchImpl){
 const started=Date.now();let status=null;
 try{const r=await fetchImpl(url,{method:'GET',headers:{Accept:'application/json',...headers},redirect:'error',signal:AbortSignal.timeout(7000)});status=r.status;
 if(!r.ok){await r.body?.cancel();return {venue,kind,status,result:status===429?'RATE_LIMITED':status===401||status===403?'AUTH_REJECTED':'HTTP_REJECTED',elapsedMs:Date.now()-started}}
 const data=await readJson(r);const ok=valid(data);return {venue,kind,status,result:ok?'VERIFIED_RESPONSE':'SCHEMA_UNVERIFIED',elapsedMs:Date.now()-started,...(kind==='PUBLIC_MARKETS'&&ok?{marketCount:data.markets.length}:{})};
 }catch{return {venue,kind,status,result:status===null?'NETWORK_OR_TIMEOUT':'INVALID_RESPONSE',elapsedMs:Date.now()-started}}
}
const catalog=x=>Array.isArray(x?.markets);
export async function runExchangeDiagnostic(env,fetchImpl=fetch){
 const results=[];
 for(const [venue,host,path,sign,valid,publicUrl] of [
 ['KALSHI',K,KP,kalshiHeaders,x=>Number.isFinite(x?.balance)&&Number.isFinite(x?.portfolio_value),K+'/trade-api/v2/markets?status=open&limit=1'],
 ['POLYMARKET_US',P,PP,polyHeaders,x=>Array.isArray(x?.balances),G+'/v1/markets?active=true&closed=false&limit=1']
 ]){
 let auth;
 try{auth=await probe(venue,'AUTHENTICATED_READ',host+path,await sign(env),valid,fetchImpl)}
 catch(e){auth={venue,kind:'AUTHENTICATED_READ',status:null,result:e.message==='NOT_CONFIGURED'?'NOT_CONFIGURED':'SIGNING_FAILED'}}
 results.push(auth);
 if(auth.result!=='RATE_LIMITED')results.push(await probe(venue,'PUBLIC_MARKETS',publicUrl,{},catalog,fetchImpl));
 }
 return {mode:'READ_ONLY_EXCHANGE_DIAGNOSTIC',observedAt:new Date().toISOString(),results,ordersEnabled:false,externalWrites:0,accountDataReturned:false};
}
let nextAllowed=0;
export async function exchangeDiagnosticRoute(request,env,fetchImpl=fetch){
 const url=new URL(request.url);const respond=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 if(request.method!=='GET'||url.pathname!=='/v1/exchange-diagnostic'||url.search)return respond({error:'NOT_FOUND'},404);
 if(typeof env.EXCHANGE_DIAGNOSTIC_TOKEN!=='string'||env.EXCHANGE_DIAGNOSTIC_TOKEN.length<32||request.headers.get('Authorization')!=='Bearer '+env.EXCHANGE_DIAGNOSTIC_TOKEN)return respond({error:'UNAUTHORIZED'},401);
 if(Date.now()<nextAllowed)return respond({error:'COOLDOWN'},429);nextAllowed=Date.now()+60000;
 return respond(await runExchangeDiagnostic(env,fetchImpl));
}
