import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const calls=[];
const out=ts.transpileModule(fs.readFileSync('worker/production-history-research.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},reportDiagnostics:true});
assert.equal(out.diagnostics.length,0);
const mod={exports:{}};
new Function('require','module','exports',out.outputText)(id=>new Proxy({},{
 get(_obj,key){return (request,env)=>{calls.push({id,key,request,env});const response=Response.json({ok:true});return key==='playerIntelligenceAsset'?response:Promise.resolve(response)}}
}),mod,mod.exports);
const {productionHistoryResearch}=mod.exports;
const secret='fixture-only-secret-'.repeat(3);
const network={prepare(){}},application={prepare(){throw Error('WRONG_BINDING')}};
const env={CRON_SECRET:secret,SPORTS_NETWORK_DB:network,INTELLIGENCE_DB:application};
const req=(path,auth=true,method='GET')=>new Request('https://example.invalid'+path,{method,headers:auth?{authorization:'Bearer '+secret}:{}});
test('only listed research paths use isolated network binding',async()=>{
 for(const path of ['player-directory','player-history-research','mlb-history','cricket-history','calibration','prospective-calibration','soccer-intelligence','source-health']){
  assert.equal((await productionHistoryResearch(req('/api/operations/d1-pilot/'+path),env)).status,200);
  assert.equal(calls.at(-1).env.INTELLIGENCE_DB,network);
 }
 assert.equal(productionHistoryResearch(req('/api/operations/d1-pilot/ingest'),env),null);
 assert.equal(productionHistoryResearch(req('/api/health'),env),null);
});
test('authentication, method and binding failures never invoke data handlers',async()=>{
 const n=calls.length,p='/api/operations/d1-pilot/player-directory';
 assert.equal((await productionHistoryResearch(req(p,false),env)).status,401);
 assert.equal((await productionHistoryResearch(req(p,true,'POST'),env)).status,405);
 assert.equal((await productionHistoryResearch(req(p),{...env,SPORTS_NETWORK_DB:undefined})).status,503);
 assert.equal((await productionHistoryResearch(req(p),{...env,CRON_SECRET:undefined})).status,503);
 assert.equal(calls.length,n);
});
test('shell assets are GET only and receive no database credentials',async()=>{
 assert.equal((await productionHistoryResearch(req('/player-intelligence',false),env)).status,200);
 assert.equal(calls.at(-1).env,undefined);
 assert.equal((await productionHistoryResearch(req('/player-intelligence',false,'POST'),env)).status,405);
 assert.match(fs.readFileSync('worker/index.ts','utf8'),/productionHistoryResearch\(request,env\)/);
});
