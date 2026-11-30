import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {evidenceNotification as notice} from '../src/lib/intelligence-core/evidence-notification-policy.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('only known evidence states produce fixed generic operational notices',()=>{
 for(const s of ['DISABLED','DATABASE_UNAVAILABLE','NO_STORED_RECEIPTS','STALE_RECEIPT','EMPTY_EXPORT_RECEIPT','NONEMPTY_EXPORT_REVIEW_REQUIRED','RECEIPT_STORE_UNAVAILABLE_OR_INVALID','INVALID_CLOCK','INVALID_CAPTURE_TIME']){
  const r=notice(s);assert.equal(r.category,'OPERATIONAL_EVIDENCE_ONLY');assert.equal(r.backgroundDelivery,false);assert.equal(r.executionEligible,false);assert.equal(r.tag,'edgeforce-evidence-status');
 }
});
test('unrecognized statuses and arbitrary contents produce no notification',()=>{
 for(const x of [null,undefined,{},'BUY','toString','__proto__','secret:abc'])assert.equal(notice(x),null);
});
test('local-only worker cannot receive push, intercept fetch or open URLs',()=>{
 const s=read('public/operations/evidence-notifications-sw.js');
 assert.doesNotMatch(s,/addEventListener\(['"](?:push|fetch|sync|periodicsync)['"]/);assert.doesNotMatch(s,/openWindow\(|fetch\(|pushManager/);
});
test('permission and notification are user initiated; no subscriptions or browser token storage',()=>{
 const s=read('src/components/EvidenceNotificationControls.tsx');
 assert.match(s,/onClick=\{\(\)=>void notify\(true\)\}/);assert.match(s,/Notification\.requestPermission\(\)/);assert.match(s,/r\.showNotification/);assert.match(s,/existing\.scope!==expectedScope/);
 assert.doesNotMatch(s,/pushManager|localStorage|sessionStorage|document\.cookie|setInterval/);
});
