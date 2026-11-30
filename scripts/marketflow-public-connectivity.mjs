// Two fixed public GET requests. No credentials, account access, orders or cloud writes.
import { writeFile } from 'node:fs/promises';
const endpoints=[
 ['KALSHI','https://external-api.kalshi.com/trade-api/v2/markets?status=open&limit=1','ticker'],
 ['POLYMARKET_US','https://gateway.polymarket.us/v1/markets?active=true&closed=false&limit=1','slug']
];
async function probe([venue,url,idField]){
 const started=Date.now();let httpStatus=null;
 const result=(status,extra={})=>({venue,url,httpStatus,status,elapsedMs:Date.now()-started,...extra});
 try {
  const response=await fetch(url,{method:'GET',headers:{Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(8000)});
  httpStatus=response.status;
  if(!response.ok){await response.body?.cancel();return result(httpStatus===429?'RATE_LIMITED':'HTTP_REJECTED');}
  const reader=response.body?.getReader();if(!reader)return result('EMPTY_BODY');
  const chunks=[];let size=0;
  try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>524288){await reader.cancel();return result('BODY_LIMIT');}chunks.push(value);}}finally{reader.releaseLock();}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return result('INVALID_JSON');}
  if(!Array.isArray(data?.markets))return result('SCHEMA_UNVERIFIED');
  if(!data.markets.length)return result('EMPTY_CATALOG',{marketCount:0});
  if(!data.markets.every(x=>typeof x?.[idField]==='string'&&x[idField].trim()))return result('IDENTITY_UNVERIFIED');
  return result('PUBLIC_CATALOG_VERIFIED',{marketCount:data.markets.length});
 }catch(e){const code=e?.cause?.code;return result(['ENOTFOUND','EAI_AGAIN'].includes(code)?'DNS_FAILURE':e?.name==='TimeoutError'||e?.name==='AbortError'?'TIMEOUT':'NETWORK_OR_READ_FAILURE');}
}
const results=[];
for(const endpoint of endpoints)results.push(await probe(endpoint));
const report={schema:'EDGEFORCE_PUBLIC_CONNECTIVITY_V1',observedAt:new Date().toISOString(),results,authenticatedRequests:0,cloudflareRequests:0,ordersEnabled:false,calibrationEligible:false};
await writeFile('marketflow-public-connectivity.json',JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
if(!results.every(x=>x.status==='PUBLIC_CATALOG_VERIFIED'))process.exitCode=1;
