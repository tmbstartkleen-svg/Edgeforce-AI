/** Legacy evaluation diagnostics only; never emit chronological forecast records. */
import {observedTimestamp} from './prediction-observation-evidence.mjs';
const PATH=Object.freeze({NBA:'/apis/site/v2/sports/basketball/nba/scoreboard',CFB:'/apis/site/v2/sports/football/college-football/scoreboard'});
const time=x=>observedTimestamp(x)?Date.parse(x):NaN;
const id=x=>typeof x==='string'&&x.trim()===x&&x.length>0;
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const numericScore=x=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0?x:typeof x==='string'&&/^\d{1,4}$/.test(x)?Number(x):null;
function parse(r,now){
 const e=r?.event,home=e?.teams?.home,away=e?.teams?.away;
 if(!r||!Object.hasOwn(PATH,r.sport)||e?.sport!==r.sport||!id(e.id)||e.completed!==true||e.state!=='post'||!id(home?.id)||!id(away?.id)||home.id===away.id||!id(home.abbrev)||!id(away.abbrev)||home.abbrev===away.abbrev||!id(r.team)||!hash(e.raw_sha256))return null;
 let url;try{url=new URL(e.source_url)}catch{return null}
 if(url.origin!=='https://site.api.espn.com'||url.pathname!==PATH[r.sport]||url.username||url.password||url.hash)return null;
 const start=time(e.start_utc),observed=time(e.source_received);
 if(![start,observed].every(Number.isFinite)||!(start<observed&&observed<=now))return null;
 const h=numericScore(home.score),a=numericScore(away.score);
 if(h===null||a===null||h===a||home.winner!==(h>a)||away.winner!==(a>h))return null;
 const selected=r.team===home.abbrev?home:r.team===away.abbrev?away:null;
 if(!selected||r.y!==Number(selected.winner)||typeof r.p!=='number'||!Number.isFinite(r.p)||r.p<0||r.p>1)return null;
 const odds=typeof r.ref_odds==='number'&&Number.isInteger(r.ref_odds)&&Math.abs(r.ref_odds)>=100&&Math.abs(r.ref_odds)<=1000000?r.ref_odds:null;
 const pnl=odds===null?null:r.y?(odds>0?odds/100:100/-odds):-1;
 return {sport:r.sport,eventId:e.id,selectedTeamId:selected.id,p:r.p,y:r.y,odds,pnl,sourceReceived:e.source_received,resultHash:e.raw_sha256};
}
function metrics(rows){
 const n=rows.length,priced=rows.filter(r=>r.pnl!==null),pnl=priced.reduce((s,r)=>s+r.pnl,0);
 return {n,wins:rows.reduce((s,r)=>s+r.y,0),meanProbability:n?rows.reduce((s,r)=>s+r.p,0)/n:null,brier:n?rows.reduce((s,r)=>s+(r.p-r.y)**2,0)/n:null,logLoss:n?rows.reduce((s,r)=>s-Math.log(Math.max(1e-15,r.y?r.p:1-r.p)),0)/n:null,pricedSelections:priced.length,illustrativeUnitPnl:priced.length?pnl:null,illustrativeRoi:priced.length?pnl/priced.length:null};
}
export function auditLegacyDailyEvaluation(archive,{now=Date.now()}={}){
 const rows=archive?.settlement?.records;
 const blocked=reason=>({status:'BLOCKED',reason,certifiedForecasts:0,calibrationEligible:false});
 if(!Number.isFinite(now)||!Array.isArray(rows)||rows.length>10000)return blocked('INVALID_LEGACY_ARCHIVE');
 const byEvent=new Map(),duplicates=new Set();let rejected=0;
 for(const row of rows){
  const r=parse(row,now);
  if(!r){rejected++;continue;}
  const k=JSON.stringify([r.sport,r.eventId]);
  if(byEvent.has(k)){duplicates.add(k);continue;}
  byEvent.set(k,r);
 }
 const accepted=[...byEvent].filter(([k])=>!duplicates.has(k)).map(([,r])=>r);
 return {status:'LEGACY_DIAGNOSTICS_ONLY',inputRows:rows.length,rejectedRows:rejected,duplicateEventGroups:duplicates.size,distinctScoredEvents:accepted.length,all:metrics(accepted),bySport:Object.fromEntries([...new Set(accepted.map(r=>r.sport))].map(s=>[s,metrics(accepted.filter(r=>r.sport===s))])),certifiedForecasts:0,ledgerRecordsCreated:0,sourceAuthenticityCertified:false,originalForecastChronologyVerified:false,actualProfit:null,calibrationEligible:false,executionEligible:false};
}
