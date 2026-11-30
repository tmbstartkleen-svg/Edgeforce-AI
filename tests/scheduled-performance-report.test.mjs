import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {previousEasternDate,runScheduledPerformanceReport as run} from '../src/lib/intelligence-core/scheduled-performance-report.mjs';
const zero='0'.repeat(64),h='a'.repeat(64);
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ef-scheduled-')),storeDir=path.join(root,'store'),reportDir=path.join(root,'reports');
 fs.mkdirSync(storeDir,{mode:0o700});fs.mkdirSync(reportDir,{mode:0o700});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {enabled:true,storeDir,reportDir,expectedLedgerHead:zero,expectedReceiptHead:zero};
}
test('Eastern completed calendar date handles DST and UTC boundaries',()=>{
 for(const [now,want] of [['2026-03-08T04:59:00Z','2026-03-06'],['2026-03-08T05:00:00Z','2026-03-07'],['2026-03-09T04:00:00Z','2026-03-08'],['2026-11-02T05:00:00Z','2026-11-01']])assert.equal(previousEasternDate(Date.parse(now)),want);
});
test('disabled by default and rejects missing or wrong chain heads',t=>{
 assert.equal(run().status,'DISABLED');const x=fixture(t);assert.equal(run({...x,expectedLedgerHead:h}).status,'BLOCKED');assert.deepEqual(fs.readdirSync(x.reportDir),[]);
});
test('completed-day empty report is private and identical rerun does not overwrite',t=>{
 const x=fixture(t),r=run(x);assert.equal(r.status,'PUBLISHED_LOCAL_RESEARCH_ONLY',r.reason);assert.equal(r.notice.delivery,'NOT_SENT');
 const file=path.join(x.reportDir,r.date+'.json'),body=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(body.scored,0);assert.equal(body.returns.netRoi,null);assert.equal(fs.statSync(file).mode&0o777,0o600);
 const second=run(x);assert.equal(second.status,'ALREADY_PUBLISHED');assert.equal(second.reportDigest,r.reportDigest);
});
test('conflicting output, symlink, nested or nonprivate directory cannot be overwritten',t=>{
 const x=fixture(t),date=previousEasternDate(),file=path.join(x.reportDir,date+'.json');
 fs.writeFileSync(file,'different',{mode:0o600});assert.equal(run(x).reason,'EXISTING_REPORT_DIFFERS');assert.equal(fs.readFileSync(file,'utf8'),'different');
 fs.unlinkSync(file);const other=path.join(path.dirname(x.reportDir),'other');fs.writeFileSync(other,'untouched');fs.symlinkSync(other,file);
 assert.equal(run(x).status,'BLOCKED');assert.equal(fs.readFileSync(other,'utf8'),'untouched');
 assert.equal(run({...x,reportDir:x.storeDir}).status,'BLOCKED');fs.chmodSync(x.reportDir,0o755);assert.equal(run(x).status,'BLOCKED');
});
