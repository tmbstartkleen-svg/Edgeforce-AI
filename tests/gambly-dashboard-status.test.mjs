import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {readGamblyDashboardStatus as read} from '../src/lib/intelligence-core/gambly-dashboard-status.mjs';
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const row=(age,total=0)=>{
 const p={schema:'GAMBLY_EXPORT_RECEIPT_V1',capturedAt:new Date(Date.now()-age).toISOString(),exportContentDigest:'a'.repeat(64),sourceStatus:total?'NONEMPTY_EXPORT_REVIEW_REQUIRED':'EMPTY_EXPORT_ONLY',total,exported:total,prospective:0,declaredEligible:0,declaredScored:0,declaredVerifiedScored:0};
 const previous_hash='0'.repeat(64);
 return {sequence:1,previous_hash,receipt_hash:digest([1,previous_hash,p]),captured_at:p.capturedAt,payload:JSON.stringify(p)};
};
const client=rows=>({query:async()=>({rows,rowCount:rows.length})});
test('disabled makes no database call, unavailable is not a zero count',async()=>{
 const r=await read({enabled:false,client:{query:async()=>{throw Error('unexpected')}}});assert.equal(r.status,'DISABLED');assert.equal(r.receiptCount,null);
 assert.equal((await read({enabled:true})).status,'DATABASE_UNAVAILABLE');
});
test('empty receipt store distinguished from actual empty export receipt',async()=>{
 const a=await read({enabled:true,client:client([])});assert.equal(a.status,'NO_STORED_RECEIPTS');assert.equal(a.receiptCount,0);assert.equal(a.reportedLedgerCount,null);
 const b=await read({enabled:true,client:client([row(1000)])});assert.equal(b.status,'EMPTY_EXPORT_RECEIPT');assert.equal(b.reportedLedgerCount,0);assert.equal(b.brier,null);
});
test('nonempty and stale receipts never certify metrics or return payload',async()=>{
 const a=await read({enabled:true,client:client([row(1000,3)])});assert.equal(a.status,'NONEMPTY_EXPORT_REVIEW_REQUIRED');assert.equal(a.reportedLedgerCount,3);assert.equal(a.calibrationEligible,false);
 const b=await read({enabled:true,client:client([row(7200000,3)])});assert.equal(b.status,'STALE_RECEIPT');assert.equal(b.roi,null);assert.ok(!JSON.stringify(b).includes('exportContentDigest'));
});
test('corrupted receipt and SQL error fail closed',async()=>{
 const a=row(1000);a.receipt_hash='b'.repeat(64);
 assert.equal((await read({enabled:true,client:client([a])})).status,'RECEIPT_STORE_UNAVAILABLE_OR_INVALID');
 assert.equal((await read({enabled:true,client:{query:async()=>{throw Error('private')}}})).status,'RECEIPT_STORE_UNAVAILABLE_OR_INVALID');
});
test('route authenticates before database; UI has no persistent token or write request',()=>{
 const route=readFileSync(new URL('../src/app/api/operations/gambly-evidence/route.ts',import.meta.url),'utf8');
 const ui=readFileSync(new URL('../src/components/GamblyEvidencePanel.tsx',import.meta.url),'utf8');
 assert.ok(route.indexOf("request.headers.get('authorization')")<route.indexOf('const sql=db()'));
 assert.match(route,/GAMBLY_RECEIPT_DASHBOARD_ENABLED/);assert.doesNotMatch(route,/export async function (POST|PUT|DELETE|PATCH)/);
 assert.doesNotMatch(ui,/localStorage|sessionStorage|document\.cookie/);assert.match(ui,/scope\.reset/);assert.match(ui,/request\.isCurrent/);
});
