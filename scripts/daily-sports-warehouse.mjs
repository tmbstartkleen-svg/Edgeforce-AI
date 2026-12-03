// V202: scheduled historical ingestion for the isolated pilot only.
// Node 22+, no new packages or credentials exposed. Preview performs no D1 writes.
import {PILOT_DB,HOST,FEEDS,easternDay,planDays,accountCapacity,collectionCheckpoint,warehouseSourceReadiness,scoreboardUrl,summaryUrl,normalizeEvent,normalizeBoxScore} from './lib/daily-sports-warehouse.mjs';
import {SCHEMA,gameStatements,playerStatements,pendingStatement,readbackStatement,verifiedPlayers,completeStatement,stateStatement,receiptStatement} from './lib/daily-sports-store.mjs';
import {historyWindow,historyReceiptQuery,planHistory,historyBatchSize,approvedRecentCoverage} from './lib/daily-sports-backfill.mjs';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';

const mode=process.env.WAREHOUSE_MODE||'preview';
const account=process.env.CLOUDFLARE_ACCOUNT_ID||'';
const token=process.env.CLOUDFLARE_D1_API_TOKEN||'';
const retentionDays=Number(process.env.WAREHOUSE_RETENTION_DAYS||730);
const backfill=process.env.WAREHOUSE_BACKFILL||'0';
const today=easternDay();
const now=()=>new Date().toISOString();
const run=process.env.GITHUB_RUN_ID&&process.env.GITHUB_RUN_ATTEMPT?process.env.GITHUB_RUN_ID+':'+process.env.GITHUB_RUN_ATTEMPT:randomUUID();
const limits={games:1400,summaries:160,reads:200000,writes:15000};
const report={run,mode,today,retentionDays,db:PILOT_DB,capacity:null,reads:0,writes:0,games:0,players:0,summaries:0,days:[],stats:[],errors:[],backfill:{status:'DISABLED',plans:[],attempted:0},startedAt:now()};
const seen=new Set();
let writeBatchesSinceCheck=0;
report.capacityChecks=0;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const err=e=>String(e?.message||e).slice(0,180);
const query=(sql,...params)=>({sql,params:params.map(String)});
const stop=(reason)=>{throw Error('WAREHOUSE_STOP:'+reason);};
function reserve(estimate=0){
 if(report.reads>=limits.reads||report.writes+estimate>limits.writes)stop('RUN_BUDGET');
}
async function cf(path,body){
 if(!/^[a-f0-9]{32}$/i.test(account)||!token)stop('PILOT_CREDENTIALS_REQUIRED');
 const res=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+path,{
  method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
  ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25000)
 });
 if(!res.ok)stop('D1_HTTP_'+res.status);
 const data=await res.json();if(data.success!==true)stop('D1_API_FAILURE');return data;
}
async function sql(batch,{write=false,estimate=0}={}){
 if(!Array.isArray(batch)||!batch.length||batch.length>20)stop('INVALID_SQL_BATCH');
 if(write&&mode!=='collect')stop('PREVIEW_WRITE_ATTEMPT');
 await checkpoint();
 reserve(estimate);
 const body=batch.length===1?batch[0]:{batch};
 const data=await cf('/d1/database/'+PILOT_DB+'/query',body);
 if(!Array.isArray(data.result)||data.result.length!==batch.length)stop('D1_RECEIPT_MISMATCH');
 for(const r of data.result){
  if(r.success!==true)stop('D1_STATEMENT_FAILED');
  const a=r.meta?.rows_read,b=r.meta?.rows_written;
  if(!Number.isSafeInteger(a)||a<0||!Number.isSafeInteger(b)||b<0)stop('D1_USAGE_UNVERIFIED');
  report.reads+=a;report.writes+=b;
 }
 if(write)writeBatchesSinceCheck++;
 reserve();
 return data.result;
}
async function checkCapacity(){
 const inventory=await accountCapacity(page=>cf('/d1/database?per_page=100&page='+page));
 report.capacity={...inventory,checkedAt:now()};
 report.capacityChecks++;
 writeBatchesSinceCheck=0;
 if(report.capacity.status==='STOP'&&mode==='collect')stop('STORAGE_GUARDRAIL');
}
async function checkpoint(){
 const action=collectionCheckpoint({startedAt:Date.parse(report.startedAt),now:Date.now(),
  checkedAt:Date.parse(report.capacity?.checkedAt??report.startedAt),writeBatchesSinceCheck});
 if(action==='STOP_RUNTIME')stop('RUN_TIME_BUDGET');
 if(action==='RECHECK_CAPACITY')await checkCapacity();
 if(Date.now()-Date.parse(report.startedAt)>=15*60*1000)stop('RUN_TIME_BUDGET');
}
async function upstream(url){
 await checkpoint();
 const parsed=new URL(url);
 if(parsed.protocol!=='https:'||parsed.hostname!==HOST)stop('UNAPPROVED_HOST');
 await pause(120);
 const r=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error',headers:{accept:'application/json'}});
 if(!r.ok)throw Error('UPSTREAM_HTTP_'+r.status);
 const raw=await r.text();
 if(Buffer.byteLength(raw)>8_000_000)throw Error('UPSTREAM_RESPONSE_TOO_LARGE');
 return JSON.parse(raw);
}
function fatal(e){return err(e).startsWith('WAREHOUSE_STOP:');}
async function discover(feed,day,approved){
 const receipt={league:feed.id,day,status:'NOT_APPROVED',discovered:0,persisted:0,rejected:0};
 report.days.push(receipt);
 if(!approved.has(feed.scoreSource))return;
 try{
  const data=await upstream(scoreboardUrl(feed,day));
  if(!Array.isArray(data.events))throw Error('INVALID_SCOREBOARD');
  receipt.discovered=data.events.length;
  receipt.status=data.events.length>=250?'POSSIBLY_TRUNCATED':'OK';
  for(const raw of data.events.slice(0,250)){
   const e=normalizeEvent(raw,feed,day,now());
   if(!e){receipt.rejected++;continue;}
   if(seen.has(e.eventId))continue;
   if(report.games>=limits.games){receipt.status='RUN_GAME_CAP';break;}
   seen.add(e.eventId);report.games++;
   if(mode==='collect'){
    await sql(gameStatements(e,feed),{write:true,estimate:20});
    const [verified]=await sql([query("SELECT g.completed FROM warehouse_game_evidence g JOIN events e ON e.id=g.event_id WHERE g.event_id=? AND g.source_event_id=? AND g.source_id=?",e.eventId,e.sourceEventId,e.source)]);
    if(verified.results?.length!==1)stop('GAME_READBACK_FAILED');
    receipt.persisted++;
   }
  }
  if(receipt.rejected&&receipt.status==='OK')receipt.status='PARTIAL';
 }catch(e){if(fatal(e))throw e;receipt.status='FAILED';receipt.error=err(e);}
 if(mode==='collect')await sql([receiptStatement(run,feed.id,day,now(),receipt.status,receipt.discovered,receipt.persisted,receipt.rejected)],{write:true,estimate:4});
}
async function collectPlayers(feed,approved,cutoff){
 if(!approved.has(feed.statSource)){report.stats.push({league:feed.id,status:'STATS_SOURCE_NOT_APPROVED'});return;}
 if(mode!=='collect'){report.stats.push({league:feed.id,status:'PREVIEW_NO_PLAYER_WRITES'});return;}
 const [result]=await sql([pendingStatement(feed.id,cutoff,10)]);
 for(const row of result.results||[]){
  if(report.summaries>=limits.summaries)break;
  report.summaries++;
  const event={eventId:row.eventId,sourceEventId:row.sourceEventId,gameDate:row.gameDate,league:row.league,home:{id:row.homeId,score:row.homeScore},away:{id:row.awayId,score:row.awayScore},completed:true};
  let status='FAILED',count=0,at=now(),error;
  try{
   const url=summaryUrl(feed,event);
   const box=normalizeBoxScore(await upstream(url),event,feed);
   at=now();status=box.status;
   if(status==='OK'){
    await sql(playerStatements(event,feed,box.players,url,at),{write:true,estimate:box.players.length*12+10});
    const [verified]=await sql([readbackStatement(event.eventId,feed.statSource)]);
    count=Array.isArray(verified.results)?verified.results.length:0;
    if(!verifiedPlayers(verified.results,box.players,event.gameDate))status='READBACK_MISMATCH';
    else{
     const [finalized]=await sql([completeStatement(event.eventId,at,count)],{write:true,estimate:4});
     if(finalized.meta?.changes!==1)stop('PLAYER_COMPLETION_UNVERIFIED');
     status='COMPLETE';report.players+=count;
    }
   }
  }catch(e){if(fatal(e))throw e;status='FAILED';error=err(e);}
  if(status!=='COMPLETE')await sql([stateStatement(event.eventId,status,at)],{write:true,estimate:4});
  report.stats.push({league:feed.id,eventId:event.eventId,status,count,...(error?{error}:{})});
 }
}
async function collectHistory(feeds,approved,days){
 const history=report.backfill;
 if(backfill!=='1'||mode!=='collect'||process.env.WAREHOUSE_FROM||process.env.WAREHOUSE_TO)return;
 if(report.games>=limits.games){history.status='RUN_GAME_CAP';return;}
 await checkCapacity();
 if(report.capacity.status!=='OK'){history.status='CAPACITY_WARNING';return;}
 const maxDays=historyBatchSize({games:report.games,reads:report.reads,writes:report.writes,limits,scoreboardsOk:approvedRecentCoverage(feeds,days,report.days,approved),capacityStatus:report.capacity.status});
 history.maxDaysPerLeague=maxDays;
 if(!maxDays){history.status='RECENT_COLLECTION_OR_BUDGET_GAP';return;}
 const window=historyWindow(today,retentionDays),asOf=now();
 const work=[];
 for(const feed of feeds){
  if(!approved.has(feed.scoreSource))continue;
  const [result]=await sql([historyReceiptQuery(feed.id,window)]);
  const plan=planHistory({today,retentionDays,rows:result.results,asOf,maxDays});
  history.plans.push({league:feed.id,...plan});
  work.push({feed,days:plan.days});
 }
 history.status='NO_ELIGIBLE_PARTITIONS';
 // Round-robin; leave time for cleanup and receipt publication.
 for(let i=0;i<maxDays;i++)for(const {feed,days} of work){
  if(!days[i])continue;
  if(Date.now()-Date.parse(report.startedAt)>=12*60*1000){history.status='HISTORY_TIME_BUDGET';return;}
  if(report.games>=limits.games){history.status='RUN_GAME_CAP';return;}
  await discover(feed,days[i],approved);
  history.attempted++;
  history.status='ATTEMPTED';
 }
}
async function main(){
 if(!['preview','collect'].includes(mode))stop('INVALID_MODE');
 if(!['0','1'].includes(backfill))stop('INVALID_BACKFILL_MODE');
 const days=planDays({today,retentionDays,from:process.env.WAREHOUSE_FROM||'',to:process.env.WAREHOUSE_TO||''});
 const cutoff=new Date(Date.parse(today)-(retentionDays-1)*86400000).toISOString().slice(0,10);
 const requested=process.env.WAREHOUSE_LEAGUE||'all';
 const feeds=requested==='all'?FEEDS:FEEDS.filter(x=>x.id===requested);
 if(!feeds.length)stop('INVALID_LEAGUE');
 await checkCapacity();
 const [registry]=await sql([query("SELECT source_id,upstream_id,source_type FROM intelligence_sources WHERE enabled=1")]);
 const approved=new Set((registry.results||[]).filter(r=>r.upstream_id===HOST).map(r=>r.source_id));
 report.sourceReadiness=warehouseSourceReadiness(feeds,approved);
 console.log(JSON.stringify({warehouseSourceReadiness:report.sourceReadiness}));
 if(mode==='collect')await sql(SCHEMA.map(sql=>({sql})),{write:true,estimate:100});
 // Today first for schedules; yesterday and prior day reconcile late finals.
 for(const day of [...days].reverse())for(const feed of feeds)await discover(feed,day,approved);
 if(mode==='collect')for(const feed of feeds)await collectPlayers(feed,approved,cutoff);
 else for(const feed of feeds)report.stats.push({league:feed.id,status:approved.has(feed.statSource)?'APPROVED_PREVIEW_ONLY':'STATS_SOURCE_NOT_APPROVED'});
 await collectHistory(feeds,approved,days);
 report.result=report.days.some(d=>d.status!=='OK')||report.stats.some(x=>!['COMPLETE','APPROVED_PREVIEW_ONLY'].includes(x.status))?'PARTIAL':'FINISHED';
}
try{await main();}catch(e){report.result='STOPPED';report.errors.push(err(e));process.exitCode=1;}
finally{
 report.finishedAt=now();
 const output=process.env.WAREHOUSE_REPORT||'warehouse-report.json';
 await writeFile(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({run:report.run,result:report.result,capacity:report.capacity,games:report.games,players:report.players,reads:report.reads,writes:report.writes,errors:report.errors}));
}
