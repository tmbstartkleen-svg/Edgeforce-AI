import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';import vm from 'node:vm';import ts from 'typescript';
import * as access from '../src/lib/operator-access.mjs';
const secret='fixture-operator-secret-32-characters',req=(token,method='GET')=>new Request('https://example.test',{method,headers:token?{authorization:token}:{}});
test('missing configuration, invalid bearer and strict bigint alert IDs',()=>{
 assert.equal(access.operatorAccess(req(),undefined).status,503);assert.equal(access.operatorAccess(req('Bearer '+secret),'short').status,503);
 for(const v of [undefined,'Bearer wrong','Basic '+secret,'Bearer '+secret+'x'])assert.equal(access.operatorAccess(req(v),secret).status,401);
 assert.equal(access.operatorAccess(req('Bearer '+secret),secret),null);
 for(const x of ['0','-1','1.5','1e3','01','9223372036854775808',1])assert.equal(access.parseAlertId(x),null);
 assert.equal(access.parseAlertId('9223372036854775807'),'9223372036854775807');
});
function route(path,db,getConsoleSnapshot){
 const exports={},code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(code,{exports,require:n=>{if(n==='@/lib/operator-access.mjs')return access;if(n==='@/lib/db')return {db};if(n==='@/lib/consoleData')return {getConsoleSnapshot};throw Error(n);},process:{env:{CRON_SECRET:secret}},Response,Request});
 return exports;
}
test('four private routes reject unauthorized calls before touching data',async()=>{
 const never=()=>{throw Error('must not be called');};
 for(const p of ['src/app/api/alerts/route.ts','src/app/api/console/route.ts','src/app/api/bankroll/curve/route.ts']){
  const r=await route(p,never,never).GET(req());assert.equal(r.status,401);assert.match(r.headers.get('cache-control'),/no-store/);
 }
 const a=await route('src/app/api/alerts/[id]/ack/route.ts',never,never).POST(req(undefined,'POST'),{params:Promise.resolve({id:'1'})});assert.equal(a.status,401);
});
test('ack authenticates, preserves bigint ID and reports missing and failed writes',async()=>{
 let args;const p='src/app/api/alerts/[id]/ack/route.ts',request=req('Bearer '+secret,'POST');
 const call=(db,id)=>route(p,db).POST(request,{params:Promise.resolve({id})});
 assert.equal((await call(()=>{throw Error('unexpected');},'1e3')).status,400);
 assert.equal((await call(()=>null,'1')).status,503);
 assert.equal((await call(()=>async(...x)=>{args=x;return [{id:'9223372036854775807'}];},'9223372036854775807')).status,200);assert.equal(args[1],'9223372036854775807');
 assert.equal((await call(()=>async()=>[],'1')).status,404);
 assert.equal((await call(()=>async()=>{throw Error('private details');},'1')).status,503);
});
test('console uses memory-only unlock and resets pending requests on lock',()=>{
 const s=readFileSync('src/components/LiveConsole.tsx','utf8');assert.match(s,/type="password"/);assert.match(s,/r\.reset\(\);w\.reset\(\)/);assert.match(s,/authorization:'Bearer '/);assert.doesNotMatch(s,/localStorage|sessionStorage|document\.cookie/);
});
