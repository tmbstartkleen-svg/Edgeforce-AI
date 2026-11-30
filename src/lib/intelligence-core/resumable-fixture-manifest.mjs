/** EdgeForce 2026 reference-only manifest. File checkpoints, no production database. */
import {createHash} from 'node:crypto';
import {planHistoricalBatch,discoverHistoricalPartition,easternDay} from './historical-fixture-backfill.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const copy=x=>JSON.parse(JSON.stringify(x));
const count=(x,max)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
const key=p=>p.date+':'+p.sport;
function partition(through,index){return planHistoricalBatch({through,cursor:index,limit:1}).partitions[0];}
export function createManifest(through){
 const p=planHistoricalBatch({through});
 return {schema:'EDGEFORCE_2026_REFERENCE_MANIFEST_V1',from:p.from,through,totalPartitions:p.totalPartitions,attempts:[],completeCoverageVerified:false,modelEligible:false,executionEligible:false};
}
function status(c){
 if(!c.ok)return 'FAILED';
 if(c.atRequestedLimit||c.rejected>0)return 'PARTIAL_RESPONSE';
 if(c.returnedEvents===0)return 'EMPTY_UNVERIFIED';
 return 'REFERENCE_CAPTURED';
}
function checkCapture(c,p){
 if(!c||c.date!==p.date||c.sport!==p.sport||typeof c.ok!=='boolean'||c.completeCoverageVerified!==false||c.modelEligible!==false||!Array.isArray(c.fixtures)||c.fixtures.length>200||!count(c.externalRequests,1))throw Error('INVALID_CAPTURE');
 if(c.ok&&(!count(c.returnedEvents,200)||!count(c.rejected,200)||c.returnedEvents!==c.fixtures.length+c.rejected||typeof c.atRequestedLimit!=='boolean'||c.atRequestedLimit!==(c.returnedEvents===200)||typeof c.rawResponseSha256!=='string'||! /^[a-f0-9]{64}$/.test(c.rawResponseSha256)))throw Error('INVALID_RECEIPT');
 if(!c.ok&&c.fixtures.length)throw Error('FAILED_CAPTURE_HAS_FIXTURES');
 const ids=new Set();for(const f of c.fixtures){if(f.sport!==p.sport||typeof f.providerEventId!=='string'||! /^\d{1,16}$/.test(f.providerEventId)||ids.has(f.providerEventId)||!Number.isFinite(Date.parse(f.startAt))||easternDay(Date.parse(f.startAt))!==p.date)throw Error('INVALID_FIXTURE');ids.add(f.providerEventId);}
}
export function validateManifest(m){
 if(!m||m.schema!=='EDGEFORCE_2026_REFERENCE_MANIFEST_V1'||m.from!=='2026-01-01'||m.completeCoverageVerified!==false||m.modelEligible!==false||m.executionEligible!==false||!Array.isArray(m.attempts)||m.attempts.length>15000)throw Error('INVALID_MANIFEST');
 const p=planHistoricalBatch({through:m.through});if(p.totalPartitions!==m.totalPartitions)throw Error('INVALID_PARTITION_TOTAL');
 const latest=new Map(),receipts=new Set();
 for(const a of m.attempts){if(!a||!count(a.index,m.totalPartitions-1)||!a.capture)throw Error('INVALID_ATTEMPT');const part=partition(m.through,a.index);checkCapture(a.capture,part);
  if(a.partitionKey!==key(part)||a.status!==status(a.capture)||a.receiptHash!==hash(a.capture)||receipts.has(a.index+':'+a.receiptHash))throw Error('INVALID_OR_DUPLICATE_ATTEMPT');
  receipts.add(a.index+':'+a.receiptHash);latest.set(a.index,a);
 }
 return latest;
}
export function appendBatch(m,b){
 const latest=validateManifest(m);
 if(b?.schema!=='HISTORICAL_FIXTURE_DISCOVERY_BATCH_V1'||b.from!==m.from||b.through!==m.through||!Array.isArray(b.captures)||b.captures.length>8||b.completeCoverageVerified!==false||b.executionEligible!==false)throw Error('INVALID_BATCH');
 const n=copy(m),seen=new Set(n.attempts.map(a=>a.index+':'+a.receiptHash));
 for(const c of b.captures){if(!count(c.index,m.totalPartitions-1))throw Error('INVALID_BATCH_INDEX');const p=partition(m.through,c.index);checkCapture(c,p);const receiptHash=hash(c),id=c.index+':'+receiptHash;if(seen.has(id))continue;seen.add(id);n.attempts.push({index:c.index,partitionKey:key(p),status:status(c),receiptHash,capture:copy(c)});}
 validateManifest(n);return n;
}
export function summarizeManifest(m){
 const latest=validateManifest(m),counts={REFERENCE_CAPTURED:0,EMPTY_UNVERIFIED:0,PARTIAL_RESPONSE:0,FAILED:0};
 const fixtures=new Map(),conflicts=new Set();let fixtureRows=0;
 for(const a of latest.values()){counts[a.status]++;for(const f of a.capture.fixtures){fixtureRows++;const k=f.sport+':'+f.providerEventId;const identity=JSON.stringify([f.providerCompetitionId,f.startAt,f.homeId,f.awayId]);if(fixtures.has(k)&&fixtures.get(k)!==identity)conflicts.add(k);fixtures.set(k,identity);}}
 return {totalPartitions:m.totalPartitions,attemptedPartitions:latest.size,unattemptedPartitions:m.totalPartitions-latest.size,partitionStates:counts,attemptRecords:m.attempts.length,fixtureRows,distinctFixtureReferences:fixtures.size,identityConflictCount:conflicts.size,completeCoverageVerified:false,modelEligible:false,executionEligible:false};
}
export function nextPartitions(m,{limit=8,retry=false}={}){
 const latest=validateManifest(m);if(!count(limit,8)||limit===0)throw Error('INVALID_LIMIT');
 const chosen=[];for(let i=0;i<m.totalPartitions&&chosen.length<limit;i++){const a=latest.get(i);if(!a||(retry&&a.status!=='REFERENCE_CAPTURED'))chosen.push(partition(m.through,i));}return chosen;
}
export async function advanceManifest(m,{limit=8,retry=false,clock=Date.now,fetchImpl=fetch}={}){
 if(m.through>=easternDay(clock()))throw Error('UNCOMPLETED_DATE_SCOPE');
 const selected=nextPartitions(m,{limit,retry});let current=m,requests=0,stopReason=null;
 for(const p of selected){const c=await discoverHistoricalPartition({...p,clock,fetchImpl});requests+=c.externalRequests;current=appendBatch(current,{schema:'HISTORICAL_FIXTURE_DISCOVERY_BATCH_V1',from:m.from,through:m.through,captures:[{index:p.index,...c}],completeCoverageVerified:false,executionEligible:false});if(!c.ok){stopReason=c.reason;break;}}
 return {manifest:current,summary:summarizeManifest(current),externalRequests:requests,stopReason,paidOddsApiRequests:0,databaseWrites:0};
}
