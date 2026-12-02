import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {verifyLockedWorkspacePreview,protectedWorkspaceRoutes} from '../scripts/workspace-preview-check.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';

const worker=readFileSync(new URL('../worker/index.ts',import.meta.url),'utf8');
const wrangler=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
const decision=readFileSync(new URL('../src/app/api/cron/decision/route.ts',import.meta.url),'utf8');
const predictions=readFileSync(new URL('../src/app/api/cron/predictions/route.ts',import.meta.url),'utf8');
const deploy=readFileSync(new URL('../.github/workflows/deploy-cloudflare.yml',import.meta.url),'utf8');
const liveComebackRoute=readFileSync(new URL('../src/app/api/live-comeback/route.ts',import.meta.url),'utf8');
const liveComeback=readFileSync(new URL('../src/lib/liveComeback.ts',import.meta.url),'utf8');
const scanner=readFileSync(new URL('../src/lib/scanner.ts',import.meta.url),'utf8');

test('Cloudflare cron runs source handlers directly instead of routing scheduled work through Vinext',()=>{
 assert.match(worker,/import \{GET as runInjuryCron\}/);
 assert.match(worker,/callScheduledRoute/);
 const scheduledBody=worker.slice(worker.indexOf('async scheduled('));
 assert.doesNotMatch(scheduledBody,/handler\.fetch\(/);
});

test('hourly automation is sharded across separate scheduled invocations',()=>{
 assert.deepEqual(wrangler.triggers.crons,[
  '*/15 * * * *',
  '3,13,23,33,43,53,54 * * * *',
  '15,45 6 * * *'
 ]);
 for(const minute of [3,13,23,33,43,53,54])assert.match(worker,new RegExp(`minute===${minute}`));
 assert.match(worker,/controller\.cron==='3,13,23,33,43,53,54 \* \* \* \*'/);
 assert.doesNotMatch(worker,/controller\.cron==='3,13,23,33,43,53 \* \* \* \*'/);
});

test('decision cron degrades cleanly when no fresh sportsbook markets exist',()=>{
 assert.match(decision,/degraded:true/);
 assert.match(decision,/recordAutomationRun\('decision','success'/);
 assert.match(decision,/status:200/);
 assert.doesNotMatch(decision,/No live or fresh stored sportsbook markets[\s\S]*status:503/);
});


test('prediction warehouse supports cron automation and authenticated deployment priming',()=>{
 assert.match(predictions,/process\.env\.CRON_SECRET,process\.env\.INGEST_SECRET/);
 assert.match(predictions,/secrets\.some\(secret=>auth===`Bearer \$\{secret\}`\)/);
 const start=deploy.indexOf('Prime prediction intelligence warehouse');
 const end=deploy.indexOf('Prime settlement automation health',start);
 const prime=deploy.slice(start,end);
 assert.match(prime,/Authorization: Bearer \$INGEST_SECRET/);
 assert.doesNotMatch(prime,/Authorization: Bearer \$CRON_SECRET/);
});


test('live comeback uses a bounded Worker-safe path instead of full context fan-out',()=>{
 assert.doesNotMatch(liveComebackRoute,/enrichMarketsWithContext/);
 assert.match(liveComebackRoute,/prepareWorkerSafeLiveComebackMarkets/);
 assert.match(liveComebackRoute,/simulationRunCap:1000/);
 assert.match(liveComebackRoute,/minDaysOut:-\.25/);
 assert.match(liveComeback,/LIVE_COMEBACK_MAX_MARKETS=24/);
 assert.match(liveComeback,/externalContextRequests:0/);
 assert.match(scanner,/simulationRunCap\?:SimulationTier/);
 assert.match(scanner,/options\.minDaysOut\?\?0/);
});


test('prediction warehouse prime waits for Worker secret and route convergence',()=>{
 const start=deploy.indexOf('Prime prediction intelligence warehouse');
 const end=deploy.indexOf('Prime settlement automation health',start);
 const prime=deploy.slice(start,end);
 assert.match(prime,/for ATTEMPT in \{1\.\.10\}/);
 assert.match(prime,/HTTP_CODE.*401/);
 assert.match(prime,/HTTP_CODE.*503/);
 assert.match(prime,/Cache-Control: no-store/);
 assert.match(prime,/prediction-prime route\/secret convergence/);
});


test('preview deployment uses isolated Wrangler configuration without cron triggers',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/preview-cloudflare.yml',import.meta.url),'utf8');
 const prepare=readFileSync(new URL('../scripts/prepare-cloudflare-temporary-preview.mjs',import.meta.url),'utf8');
 assert.match(workflow,/wrangler preview --config dist\/server\/wrangler\.preview\.json --ignore-base-config/);
 assert.match(workflow,/node scripts\/prepare-cloudflare-temporary-preview\.mjs/);
 assert.match(prepare,/delete preview\.triggers/);
 assert.match(prepare,/preview\.previews=\{vars:/);
 assert.match(prepare,/preview\.vars=\{\.\.\.config\.vars\}/);
});

test('V158 hosted preview distinguishes Cloudflare hostname 404 from application health',()=>{
 const preview=readFileSync(new URL('../scripts/cloudflare-preview-smoke.mjs',import.meta.url),'utf8');
 assert.match(preview,/platform404Count>=3/);
 assert.match(preview,/Cloudflare preview hostname is not serving the deployed Worker/);
 assert.match(preview,/content-type/);
});


test('topology watchdog gets its own Worker invocation instead of sharing SLO CPU budget',()=>{
 const hourly=worker.slice(worker.indexOf('async function runHourlyShard'),worker.indexOf('async function runDailyShard'));
 assert.match(hourly,/if\(minute===53\)return callScheduledRoute\('\/api\/cron\/slo-governor'/);
 assert.match(hourly,/if\(minute===54\)return callScheduledRoute\('\/api\/cron\/topology-watchdog'/);
 assert.doesNotMatch(hourly,/if\(minute===53\)\{/);
});

test('Cloudflare primary auto-dispatch is exact-main and fail-closed',()=>{
 assert.match(deploy,/workflow_run:\n    workflows: \["Verify Edgeforce"\]\n    types: \[completed\]\n    branches: \[main\]/);
 assert.match(deploy,/github\.event\.workflow_run\.conclusion == 'success'/);
 assert.match(deploy,/github\.event\.workflow_run\.head_branch == 'main'/);
 assert.match(deploy,/DEPLOY_COMMIT: \$\{\{ github\.event\.workflow_run\.head_sha \|\| github\.sha \}\}/);
 assert.match(deploy,/Require both exact-main certification workflows/);
});

test('Cloudflare deployment primes real core automations and topology only after closure',()=>{
 const coreStart=deploy.indexOf('Prime core automation health');
 const doctorStart=deploy.indexOf('Strict Cloudflare platform launch doctor');
 assert.ok(coreStart>=0&&coreStart<doctorStart);
 const core=deploy.slice(coreStart,doctorStart);
 assert.match(core,/for ROUTE in heartbeat scan decision slo-governor/);
 assert.match(core,/api\/cron\/\$ROUTE/);
 assert.doesNotMatch(core,/for ROUTE in injuries/);
 assert.doesNotMatch(core,/topology-watchdog/);
 assert.ok(wrangler.triggers.crons.includes('*/15 * * * *'));
 assert.match(worker,/controller\.cron==='\*\/15 \* \* \* \*'/);
 const closure=deploy.indexOf('Attempt final production closure');
 const topology=deploy.indexOf('Prime topology watchdog after closure');
 assert.ok(closure>=0&&topology>closure);
 const topologyBody=deploy.slice(topology,deploy.indexOf('Upload final closure receipt',topology));
 assert.match(topologyBody,/api\/cron\/topology-watchdog/);
 assert.match(topologyBody,/\.ready==true/);
 assert.match(topologyBody,/\.primaryCurrent==true/);
 assert.match(topologyBody,/\.currentCommit==\$commit/);
});

test('derived preview configs omit production data bindings and stamp the candidate SHA',()=>{
 const dir=mkdtempSync(join(tmpdir(),'edgeforce-preview-'));
 try{
  mkdirSync(join(dir,'dist/server'),{recursive:true});
  const original={name:'edgeforce-ai',main:'index.js',account_id:'test-account',vars:{DEFAULT_BANKROLL:'1000',CRON_SECRET:'not-for-preview'},d1_databases:[{binding:'INTELLIGENCE_DB',database_id:'production-db'}],durable_objects:{bindings:[{name:'ROOM',class_name:'Room'}]},migrations:[{tag:'v1',new_sqlite_classes:['Room']}],triggers:{crons:['* * * * *']},routes:['production.test/*'],previews:{vars:{CRON_SECRET:'old-secret'}}};
  const source=join(dir,'dist/server/wrangler.json');writeFileSync(source,JSON.stringify(original));
  const sha='b'.repeat(40);
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../scripts/prepare-cloudflare-temporary-preview.mjs',import.meta.url))],{cwd:dir,env:{...process.env,GITHUB_SHA:sha,CI:'true'},encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const temp=JSON.parse(readFileSync(join(dir,'dist/server/wrangler.temporary.json'),'utf8'));
  const named=JSON.parse(readFileSync(join(dir,'dist/server/wrangler.preview.json'),'utf8'));
  assert.equal(temp.vars.DEPLOYMENT_COMMIT,sha);
  assert.equal(named.previews.vars.DEPLOYMENT_COMMIT,sha);
  for(const c of [temp,named]){
   assert.equal(c.d1_databases,undefined);assert.equal(c.triggers,undefined);assert.equal(c.routes,undefined);assert.equal(c.vars.CRON_SECRET,undefined);
  }
  assert.equal(temp.durable_objects,undefined);assert.equal(temp.migrations,undefined);assert.equal(temp.previews,undefined);
  assert.equal(named.previews.d1_databases,undefined);assert.equal(named.previews.vars.CRON_SECRET,undefined);
  assert.deepEqual(JSON.parse(readFileSync(source,'utf8')),original);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
const previewShell='<html><input type="password">Operator authentication Arbitrage Finder Odds Screen In-Game Monitor Portfolio EV Paper Scalping Sportsbook Coverage Release Readiness Connect to view your operational data</html>';
function previewFetch(override){
 const paths=[];
 return {paths,fetchImpl:async(url,init)=>{
  assert.equal(url.origin,'https://preview.example.test');assert.equal(init.method,'GET');
  assert.equal(init.redirect,'error');assert.equal(init.headers,undefined);
  paths.push(url.pathname);
  const custom=override?.(url.pathname);if(custom)return custom;
  if(url.pathname==='/operations/dashboard')return new Response(previewShell,{headers:{'content-type':'text/html'}});
  const entry=protectedWorkspaceRoutes.find(([p])=>p===url.pathname);
  assert.ok(entry);
  return Response.json({ok:false,error:entry[1]||'UNAUTHORIZED'},{status:entry[1]?503:401,headers:{'cache-control':'private, no-store'}});
 }};
}
test('hosted workspace smoke checks actual locked navigation and every protected GET route without credentials',async()=>{
 const stub=previewFetch();
 const r=await verifyLockedWorkspacePreview('https://preview.example.test',{fetchImpl:stub.fetchImpl});
 assert.equal(stub.paths.length,13);assert.equal(r.checks.length,12);assert.equal(r.shellHttpStatus,200);
 assert.equal(r.authenticatedDataVerified,false);assert.equal(r.visualRenderingVerified,false);assert.equal(r.productionPromotionAuthorized,false);
});
test('hosted workspace smoke fails on missing shell, exposed data, generic 503 or cacheable auth refusal',async()=>{
 const first=protectedWorkspaceRoutes[0][0];
 for(const override of [
  p=>p==='/operations/dashboard'?new Response('<html>Unrelated page</html>',{headers:{'content-type':'text/html'}}):null,
  p=>p===first?Response.json({ok:true},{headers:{'cache-control':'no-store'}}):null,
  p=>p===first?Response.json({ok:false,error:'DATABASE_FAILURE'},{status:503,headers:{'cache-control':'no-store'}}):null,
  p=>p===first?Response.json({ok:false,error:'UNAUTHORIZED'},{status:401}):null
 ])await assert.rejects(verifyLockedWorkspacePreview('https://preview.example.test',{fetchImpl:previewFetch(override).fetchImpl}));
});
