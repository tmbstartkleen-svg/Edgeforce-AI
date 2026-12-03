import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {POLICY,SCHEMA,reservationStatement} from '../scripts/lib/odds-credit-ledger.mjs';
const periodId='fixture-cycle',now='2026-12-03T10:00:00.000Z';
const make=()=>{const db=new DatabaseSync(':memory:');for(const sql of SCHEMA)db.exec(sql);db.prepare('INSERT INTO odds_credit_periods VALUES(?,?,?)').run(periodId,'2026-12-01T00:00:00.000Z','2027-01-01T00:00:00.000Z');return db;};
const input={periodId,slotId:'slot1',lane:'pregame',cost:5,now,quotaObservedAt:now,remaining:500,used:0};
const reserve=(db,overrides={})=>{const {sql,params}=reservationStatement({...input,...overrides});return Number(db.prepare(sql).run(...params).changes);};
test('duplicates and daily aggregate cap across lanes',()=>{const db=make();try{
 assert.equal(reserve(db),1);assert.equal(reserve(db),0);
 assert.equal(reserve(db,{slotId:'slot2',lane:'refresh',cost:5}),1);
 assert.equal(reserve(db,{slotId:'slot3',lane:'emergency',cost:1}),0);
 assert.equal(db.prepare('SELECT SUM(cost) AS total FROM odds_credit_reservations').get().total,POLICY.daily);
}finally{db.close();}});
test('unknown periods, reserve and conservative outstanding commitments',()=>{const db=make();try{
 assert.equal(reserve(db,{periodId:'unregistered'}),0);
 assert.equal(reserve(db,{remaining:29,used:471}),0);
 assert.equal(reserve(db,{remaining:30,used:470}),1);
 assert.equal(reserve(db,{slotId:'slot2',cost:1,remaining:30,used:470}),0);
}finally{db.close();}});
test('lane ceilings and expired periods cannot be bypassed by new slots',()=>{const db=make();try{
 for(let i=0;i<5;i++){const t=new Date(Date.parse(now)+i*86400000).toISOString();assert.equal(reserve(db,{slotId:'v'+i,lane:'validation',cost:10,now:t,quotaObservedAt:t}),1);}
 const t='2026-12-10T10:00:00.000Z';
 assert.equal(reserve(db,{slotId:'extra',lane:'validation',cost:1,now:t,quotaObservedAt:t}),0);
 assert.equal(reserve(db,{slotId:'outside',now:'2027-01-01T00:00:00.000Z',quotaObservedAt:'2027-01-01T00:00:00.000Z'}),0);
}finally{db.close();}});
test('invalid quota evidence cannot create a reservation',()=>{for(const bad of [{quotaObservedAt:'2026-12-03T09:58:59.000Z'},{quotaObservedAt:'2026-12-03T10:00:01.000Z'},{remaining:499},{cost:0},{cost:11},{lane:'unknown'},{remaining:NaN}])assert.throws(()=>reservationStatement({...input,...bad}),/INVALID_CREDIT_EVIDENCE/);});
