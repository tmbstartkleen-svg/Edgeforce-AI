// Offline-tested SQL contract. No provider fetch, runtime migration or activation.
export const POLICY=Object.freeze({monthly:500,reserve:25,daily:10,lanes:Object.freeze({pregame:300,refresh:100,validation:50,emergency:25})});
export const SCHEMA=[
 "CREATE TABLE IF NOT EXISTS odds_credit_periods (period_id TEXT PRIMARY KEY, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, CHECK(starts_at<ends_at))",
 "CREATE TABLE IF NOT EXISTS odds_credit_reservations (period_id TEXT NOT NULL, slot_id TEXT NOT NULL, lane TEXT NOT NULL CHECK(lane IN ('pregame','refresh','validation','emergency')), cost INTEGER NOT NULL CHECK(cost BETWEEN 1 AND 10), reserved_at TEXT NOT NULL, quota_observed_at TEXT NOT NULL, quota_remaining INTEGER NOT NULL, PRIMARY KEY(period_id,slot_id))",
 "CREATE INDEX IF NOT EXISTS odds_credit_reservation_day ON odds_credit_reservations(period_id,reserved_at)"
];
const iso=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9:_-]{1,100}$/.test(x);
export function reservationStatement({periodId,slotId,lane,cost,now,quotaObservedAt,remaining,used}){
 if(!id(periodId)||!id(slotId)||!Object.hasOwn(POLICY.lanes,lane)||!Number.isSafeInteger(cost)||cost<1||cost>POLICY.daily||
 !iso(now)||!iso(quotaObservedAt)||Date.parse(quotaObservedAt)>Date.parse(now)||Date.parse(now)-Date.parse(quotaObservedAt)>60000||
 !Number.isSafeInteger(remaining)||!Number.isSafeInteger(used)||remaining<0||used<0||remaining+used!==POLICY.monthly)throw Error('INVALID_CREDIT_EVIDENCE');
 // A reservation is permanently charged at its maximum estimate, even if dispatch fails.
 // Never retry a reserved slot. Count all reservations against provider remaining, deliberately conservative
 // when provider usage may already reflect them. No automatic reset or refund.
 const day=now.slice(0,10);
 const sql=`INSERT INTO odds_credit_reservations(period_id,slot_id,lane,cost,reserved_at,quota_observed_at,quota_remaining)
 SELECT ?,?,?,?,?,?,? FROM odds_credit_periods p WHERE p.period_id=? AND p.starts_at<=? AND p.ends_at>?
 AND NOT EXISTS (SELECT 1 FROM odds_credit_reservations WHERE period_id=p.period_id AND slot_id=?)
 AND COALESCE((SELECT SUM(cost) FROM odds_credit_reservations WHERE period_id=p.period_id),0)+?<=?
 AND COALESCE((SELECT SUM(cost) FROM odds_credit_reservations WHERE period_id=p.period_id),0)+?<=?
 AND COALESCE((SELECT SUM(cost) FROM odds_credit_reservations WHERE period_id=p.period_id AND lane=?),0)+?<=?
 AND COALESCE((SELECT SUM(cost) FROM odds_credit_reservations WHERE period_id=p.period_id AND substr(reserved_at,1,10)=?),0)+?<=?`;
 return {sql,params:[periodId,slotId,lane,cost,now,quotaObservedAt,remaining,periodId,now,now,slotId,cost,POLICY.monthly-POLICY.reserve,cost,remaining-POLICY.reserve,lane,cost,POLICY.lanes[lane],day,cost,POLICY.daily]};
}
