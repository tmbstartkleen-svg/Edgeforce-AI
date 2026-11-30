import test from 'node:test';import assert from 'node:assert/strict';
import {createGamblyReceiptStore as create,emptyGamblyReceiptHead as zero} from '../src/lib/intelligence-core/gambly-receipt-store.mjs';
const m={n:0,brier:null,log_loss:null,accuracy:null,ece:null};
const input=()=>({evaluation:{market_ledger:{version:'monte-market-ledger/1',total:0,shown:0,records:[],reported_bets:0,settled:0,prospective:0,calibration:{eligible_forecasts:0,metrics:m,verified_metrics:m},edgeforce_sync:'EXPORT_ONLY_NO_REMOTE_WRITER_CONFIGURED'},nba_baseline:{metrics:{saved:0,graded:0,pending:0,brier:null,log_loss:null}}},exportLedger:{schema:'monte-market-ledger/1',records:[]},capturedAt:new Date(Date.now()-1000).toISOString(),expectedHead:zero});
function mock(){
 const rows=[],queries=[];
 const client={async query(sql,args){
  queries.push({sql,args});
  if(sql.startsWith('SELECT'))return {rows:structuredClone(rows),rowCount:rows.length};
  const [sequence,previous_hash,receipt_hash,captured_at,payload]=args;
  if(rows.some(r=>r.sequence===sequence))return {rows:[],rowCount:0};
  rows.push({sequence,previous_hash,receipt_hash,captured_at,payload});
  return {rows:[{receipt_hash}],rowCount:1};
 }};
 return {rows,queries,client,store:create(client)};
}
test('append metadata only and re-read verified chain',async()=>{
 const x=mock(),p=input(),r=await x.store.append(p);
 assert.equal(r.status,'METADATA_RECEIPT_APPENDED');assert.equal(r.remoteForecastWrites,0);
 assert.equal(x.rows.length,1);assert.equal((await x.store.read()).head,r.head);
 assert.ok(!x.rows[0].payload.includes('"records"'));
 assert.equal((await x.store.append({...p,expectedHead:r.head})).reason,'NONINCREASING_CAPTURE');
 assert.equal((await x.store.append(p)).reason,'EXPECTED_HEAD_MISMATCH');
});
test('concurrent appenders share sequence and at most one succeeds in mock',async()=>{
 const x=mock(),p=input(),r=await Promise.all([x.store.append(p),x.store.append(p)]);
 assert.equal(r.filter(y=>y.status==='METADATA_RECEIPT_APPENDED').length,1);assert.equal(x.rows.length,1);
});
test('tampered payload blocks read and subsequent append',async()=>{
 const x=mock();await x.store.append(input());x.rows[0].payload=x.rows[0].payload.replace('"total":0','"total":1');
 assert.equal((await x.store.read()).status,'BLOCKED');assert.equal((await x.store.append(input())).status,'BLOCKED');
});
test('invalid capture or export blocked before SQL write',async()=>{
 const x=mock(),p=input();p.exportLedger.records=[{}];
 assert.equal((await x.store.append(p)).status,'BLOCKED');assert.equal(x.queries.length,0);
});
test('uncertain insert outcome requires reinspection',async()=>{
 const x=mock(),store=create({query:async(s,a)=>{if(s.startsWith('INSERT')){await x.client.query(s,a);throw Error('lost response');}return x.client.query(s,a);}});
 const r=await store.append(input());assert.equal(r.reinspectionRequired,true);assert.equal((await store.read()).sequence,1);
});
