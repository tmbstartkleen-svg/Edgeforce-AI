import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import postgres from 'postgres';
import {createGamblyReceiptStore,emptyGamblyReceiptHead} from '../src/lib/intelligence-core/gambly-receipt-store.mjs';
const configured=process.env.GAMBLY_TEST_DATABASE_URL;
assert.ok(configured,'Dedicated loopback CI database is required; do not skip integration tests');
const url=new URL(configured);
assert.ok(['postgres:','postgresql:'].includes(url.protocol)&&['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/edgeforce_snapshot_test'&&url.port==='5432'&&!url.search&&!url.hash,'Only the dedicated loopback PostgreSQL fixture is allowed');
const sql=postgres(configured,{max:8,prepare:false,onnotice:()=>{}});
// All interpolated identifiers below are generated from a UUID, never user input.
const suffix=randomUUID().replaceAll('-',''),schema='gambly_ci_'+suffix,reader='gambly_reader_'+suffix,writer='gambly_writer_'+suffix;
const migration=readFileSync(new URL('../migrations/20261130_edgeforce_gambly_export_receipts.sql',import.meta.url),'utf8');
const zero=emptyGamblyReceiptHead,m={n:0,brier:null,log_loss:null,accuracy:null,ece:null};
function input(head=zero,age=10000){
 return {evaluation:{market_ledger:{version:'monte-market-ledger/1',total:0,shown:0,records:[],reported_bets:0,settled:0,prospective:0,calibration:{eligible_forecasts:0,metrics:m,verified_metrics:m},edgeforce_sync:'EXPORT_ONLY_NO_REMOTE_WRITER_CONFIGURED'},nba_baseline:{metrics:{saved:0,graded:0,pending:0,brier:null,log_loss:null}}},exportLedger:{schema:'monte-market-ledger/1',records:[]},capturedAt:new Date(Date.now()-age).toISOString(),expectedHead:head};
}
async function scoped(role,fn){
 return sql.begin(async tx=>{
  await tx.unsafe("select set_config('search_path',$1,true)",[schema]);
  if(role){assert.ok([reader,writer].includes(role));await tx.unsafe('set local role '+role);}
  return fn(tx);
 });
}
const client=role=>({query:(statement,params)=>scoped(role,async tx=>{
 const rows=await tx.unsafe(statement,params);
 return {rows:Array.from(rows),rowCount:rows.count};
})});
const denied=e=>e.code==='42501';
const constrained=e=>e.code==='23514';
test('real PostgreSQL migration, scoped permissions, concurrency and receipt integrity',async t=>{
 let schemaCreated=false,readerCreated=false,writerCreated=false;
 try{
  const [identity]=await sql.unsafe('select current_database() as database');
  assert.equal(identity.database,'edgeforce_snapshot_test');
  await sql.unsafe('create schema '+schema);schemaCreated=true;
  await sql.unsafe('create role '+reader+' nologin nosuperuser nocreatedb nocreaterole noinherit');readerCreated=true;
  await sql.unsafe('create role '+writer+' nologin nosuperuser nocreatedb nocreaterole noinherit');writerCreated=true;
  await scoped(null,async tx=>{
   await tx.unsafe(migration);
   await tx.unsafe(migration);
   await tx.unsafe('revoke all on schema '+schema+' from public');
   await tx.unsafe('revoke all on edgeforce_gambly_export_receipts from public');
   await tx.unsafe('grant usage on schema '+schema+' to '+reader+', '+writer);
   await tx.unsafe('grant select on edgeforce_gambly_export_receipts to '+reader+', '+writer);
   await tx.unsafe('grant insert on edgeforce_gambly_export_receipts to '+writer);
  });
  const writeStore=createGamblyReceiptStore(client(writer)),readStore=createGamblyReceiptStore(client(reader));
  let head=zero;
  await t.test('migration twice, empty read, concurrent appends have one winner',async()=>{
   const initial=await readStore.read();assert.equal(initial.status,'RECEIPT_CHAIN_RESEARCH_ONLY');assert.equal(initial.sequence,0);
   const p=input(),results=await Promise.all(Array.from({length:8},()=>writeStore.append(p)));
   const winners=results.filter(r=>r.status==='METADATA_RECEIPT_APPENDED');
   assert.equal(winners.length,1);head=winners[0].head;
   const state=await readStore.read();assert.equal(state.sequence,1);assert.equal(state.head,head);
   assert.equal(state.latest.total,0);assert.equal(state.calibrationEligible,false);
  });
  await t.test('reader cannot insert, writer cannot modify or truncate existing receipts',async()=>{
   await assert.rejects(()=>scoped(reader,tx=>tx.unsafe("INSERT INTO edgeforce_gambly_export_receipts (sequence,previous_hash,receipt_hash,captured_at,payload) VALUES (2,$1,$2,clock_timestamp(),'{}')",[head,'a'.repeat(64)])),denied);
   for(const statement of ["UPDATE edgeforce_gambly_export_receipts SET payload='{}'","DELETE FROM edgeforce_gambly_export_receipts","TRUNCATE edgeforce_gambly_export_receipts","ALTER TABLE edgeforce_gambly_export_receipts ADD COLUMN forbidden text"]){
    await assert.rejects(()=>scoped(writer,tx=>tx.unsafe(statement)),denied);
   }
   assert.equal((await readStore.read()).head,head);
  });
  await t.test('database rejects invalid sequence, malformed hash, oversized payload and duplicate receipt',async()=>{
   const insert=(seq,prev,hash,payload)=>scoped(writer,tx=>tx.unsafe('INSERT INTO edgeforce_gambly_export_receipts (sequence,previous_hash,receipt_hash,captured_at,payload) VALUES ($1,$2,$3,clock_timestamp(),$4)',[seq,prev,hash,payload]));
   await assert.rejects(()=>insert(1001,head,'a'.repeat(64),'{}'),constrained);
   await assert.rejects(()=>insert(2,'bad','a'.repeat(64),'{}'),constrained);
   await assert.rejects(()=>insert(2,head,'a'.repeat(64),'x'.repeat(8193)),constrained);
   await assert.rejects(()=>insert(2,head,head,'{}'),e=>e.code==='23505');
  });
  await t.test('second append, expected-head protection and privileged tamper detection',async()=>{
   const next=await writeStore.append(input(head,1000));assert.equal(next.status,'METADATA_RECEIPT_APPENDED',next.reason);
   assert.equal((await readStore.read()).sequence,2);
   assert.equal((await writeStore.append(input(head,0))).reason,'EXPECTED_HEAD_MISMATCH');
   await scoped(null,tx=>tx.unsafe("UPDATE edgeforce_gambly_export_receipts SET payload='{}' WHERE sequence=1"));
   assert.equal((await readStore.read()).status,'BLOCKED');
   assert.equal((await writeStore.append(input(next.head,0))).status,'BLOCKED');
  });
 }finally{
  try{
   if(schemaCreated)await sql.unsafe('drop schema '+schema+' cascade');
   if(readerCreated)await sql.unsafe('drop role '+reader);
   if(writerCreated)await sql.unsafe('drop role '+writer);
  }finally{await sql.end({timeout:5});}
 }
});
