import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';

const read=(path)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const workflow=read('.github/workflows/deploy-cloudflare.yml');
const topology=read('src/lib/releasePlatformConvergence.ts');
const route=read('src/app/api/release/platform-convergence/route.ts');
const closure=read('src/lib/finalProductionClosure.ts');
const diagnostics=read('src/lib/finalClosureDiagnostics.ts');
const panel=read('src/components/FinalProductionClosurePanel.tsx');

test('V178 deploy writes exact authenticated warehouse receipt and threads it into topology evidence',()=>{
 assert.match(workflow,/warehouse-research-evidence\.json/);
 assert.match(workflow,/deploymentCommit:\$deploymentCommit/);
 assert.match(workflow,/workflowRunId:\$workflowRunId/);
 assert.match(workflow,/unauthorizedRejected:true/);
 assert.match(workflow,/authenticated:true/);
 assert.match(workflow,/shellServed:true/);
 assert.match(workflow,/warehouseResearch:\$warehouseResearch/);
});

test('V178 platform convergence fails closed on stale or unsafe warehouse evidence',()=>{
 assert.match(topology,/authenticated historical warehouse evidence is missing/);
 assert.match(topology,/historical warehouse evidence belongs to a different deployment commit/);
 assert.match(topology,/historical warehouse evidence belongs to a different workflow run/);
 assert.match(topology,/historical warehouse evidence does not contain nonzero verified records/);
 assert.match(topology,/historical warehouse research-only authorization contract is violated/);
 assert.match(topology,/preview rows were included in certified counts/);
});

test('V178 platform convergence API accepts typed warehouse receipt',()=>{
 assert.match(route,/warehouseResearch:body\.warehouseResearch/);
 assert.match(route,/playerGameRows:Number\(body\.warehouseResearch\.playerGameRows\|\|0\)/);
 assert.match(route,/forecastAuthorized:body\.warehouseResearch\.forecastAuthorized===true/);
});

test('V178 final closure requires exact-deployment warehouse research certification',()=>{
 assert.match(closure,/const warehouseResearchCertified=primaryStandby\?Boolean/);
 assert.match(closure,/warehouseResearch\?\.authenticated===true/);
 assert.match(closure,/String\(warehouseResearch\?\.deploymentCommit\|\|''\)===commitSha/);
 assert.match(closure,/String\(warehouseResearch\?\.workflowRunId\|\|''\)===String\(input\.workflowRunId\|\|topologyEvidence\?\.workflowRunId\|\|''\)/);
 assert.match(closure,/authenticated historical warehouse evidence is missing, stale, unauthorized, or not research-only/);
});

test('V178 diagnostics and operator panel expose warehouse certificate and research-only state',()=>{
 assert.match(diagnostics,/WAREHOUSE_RESEARCH_NOT_CERTIFIED/);
 assert.match(diagnostics,/WAREHOUSE_RESEARCH_EVIDENCE_INVALID/);
 assert.match(diagnostics,/warehouse:\{/);
 assert.match(panel,/V178 PRODUCTION CLOSURE/);
 assert.match(panel,/WAREHOUSE/);
 assert.match(panel,/HISTORY ROWS/);
 assert.match(panel,/RESEARCH ONLY/);
 assert.match(panel,/authenticated historical research/);
});
