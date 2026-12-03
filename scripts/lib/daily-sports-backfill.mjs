// Receipt-backed, bounded historical scoreboard discovery. No source activation.
const DAY=86400000;
const validDay=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const shift=(d,n)=>new Date(Date.parse(d)+n*DAY).toISOString().slice(0,10);
export function historyWindow(today,retentionDays){
 if(!validDay(today)||![365,730].includes(retentionDays))throw Error('INVALID_HISTORY_WINDOW');
 return {from:shift(today,1-retentionDays),to:shift(today,-3)};
}
export function historyReceiptQuery(league,window){
 if(typeof league!=='string'||!/^[a-z0-9-]{1,40}$/.test(league)||!validDay(window.from)||!validDay(window.to)||window.from>window.to||Date.parse(window.to)-Date.parse(window.from)>729*DAY)throw Error('INVALID_HISTORY_QUERY');
 return {sql:"SELECT game_date AS day,MAX(CASE WHEN status='OK' THEN 1 ELSE 0 END) AS ok,MAX(observed_at) AS lastAttempt FROM warehouse_day_receipts WHERE league=? AND game_date>=? AND game_date<=? GROUP BY game_date ORDER BY game_date DESC LIMIT 730",params:[league,window.from,window.to]};
}
// Only increase the number of planned partitions when the recent pass leaves
// ample room under every existing run budget. Actual limits still apply.
export function historyBatchSize({games,reads,writes,limits,scoreboardsOk,capacityStatus}){
 if(!limits||![games,reads,writes].every(x=>Number.isSafeInteger(x)&&x>=0)||!['games','reads','writes'].every(k=>Number.isSafeInteger(limits[k])&&limits[k]>0)||typeof scoreboardsOk!=='boolean')throw Error('INVALID_HISTORY_BUDGET');
 if(capacityStatus!=='OK'||!scoreboardsOk)return 0;
 if(games>=limits.games||reads>=limits.reads||writes>=limits.writes)return 0;
 return games<=limits.games/4&&reads<=limits.reads/4&&writes<=limits.writes/4?4:2;
}
export function planHistory({today,retentionDays,rows,asOf,maxDays=2}){
 const window=historyWindow(today,retentionDays),now=Date.parse(asOf);
 if(typeof asOf!=='string'||!Number.isFinite(now)||!Array.isArray(rows)||rows.length>retentionDays-3||!Number.isInteger(maxDays)||maxDays<1||maxDays>4)throw Error('INVALID_HISTORY_RECEIPTS');
 const receipts=new Map();
 for(const row of rows){
  const last=Date.parse(row?.lastAttempt);
  if(!validDay(row?.day)||row.day<window.from||row.day>window.to||receipts.has(row.day)||![0,1].includes(row.ok)||typeof row.lastAttempt!=='string'||!Number.isFinite(last)||last>now+300000)throw Error('INVALID_HISTORY_RECEIPT');
  receipts.set(row.day,{ok:row.ok,last});
 }
 const newDays=[],retryDays=[];let ok=0;
 for(let d=window.to;d>=window.from;d=shift(d,-1)){
  const prior=receipts.get(d);
  if(!prior)newDays.push(d);
  else if(prior.ok)ok++;
  else if(now-prior.last>=DAY)retryDays.push({day:d,last:prior.last});
 }
 retryDays.sort((a,b)=>a.last-b.last||b.day.localeCompare(a.day));
 // At most one retry when unseen partitions remain, so neither lane starves.
 const retryLimit=newDays.length?Math.min(1,maxDays-1):maxDays;
 const retry=retryDays.slice(0,retryLimit).map(x=>x.day);
 const days=[...retry,...newDays.slice(0,maxDays-retry.length)];
 return {window,days,checkedOk:ok,unattempted:newDays.length,retryEligible:retryDays.length,attemptedWithoutOk:receipts.size-ok};
}

/** Every approved league/day must have exactly one successful recent receipt.
 * Unapproved feeds never qualify for historical collection and cannot veto it.
 */
export function approvedRecentCoverage(feeds, days, receipts, approved){
 if(!Array.isArray(feeds)||!Array.isArray(days)||!Array.isArray(receipts)||!(approved instanceof Set)||!days.length||days.some(d=>!validDay(d))||new Set(days).size!==days.length)return false;
 const eligible=feeds.filter(f=>approved.has(f.scoreSource)).map(f=>f.id);
 if(!eligible.length||new Set(eligible).size!==eligible.length)return false;
 const expected=new Set(eligible.flatMap(league=>days.map(day=>league+'|'+day)));
 const eligibleSet=new Set(eligible),seen=new Set();
 for(const receipt of receipts){
  if(!eligibleSet.has(receipt.league))continue;
  const key=receipt.league+'|'+receipt.day;
  if(!expected.has(key)||seen.has(key)||receipt.status!=='OK')return false;
  seen.add(key);
 }
 return seen.size===expected.size;
}
