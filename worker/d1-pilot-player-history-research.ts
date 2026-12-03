import {simulatePlayerPropResearch} from '../src/lib/playerPropMonteResearch';
import type {StatGame} from '../src/lib/playerStatQuestions';

type Row=Record<string,unknown>;
type D1={prepare(sql:string):{bind(...params:(string|number)[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={INTELLIGENCE_DB?:D1;CRON_SECRET?:string};
const METRICS=['passing_yards','rushing_yards','receiving_yards','passing_tds','rushing_tds','receiving_tds','receptions'] as const;
const INTERVALS:Record<string,[number,number]>={q1:[0,3],q2:[3,6],q3:[6,9],q4:[9,12],first_half:[0,6],second_half:[6,12],regulation:[0,12],overtime:[12,13]};
for(let q=0;q<4;q++)for(let b=0;b<3;b++)INTERVALS['q'+(q+1)+'_bin'+(b+1)]=[q*3+b,q*3+b+1];
const VERSION='nflverse-clock-v1';
const MIN_SAMPLE=10;
const HEADERS={'Cache-Control':'no-store'};
const FLAGS={productionPrimary:false,isLiveInference:false,modelAuthorized:false,forecastAuthorized:false};
const json=(body:object,status=200)=>Response.json({...body,...FLAGS},{status,headers:HEADERS});
const validDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const shift=(date:string,days:number)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
const record=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);
const parse=(x:unknown):Row=>{
 if(typeof x!=='string')throw Error('INVALID_STORED_JSON');
 const y:unknown=JSON.parse(x);
 if(!record(y))throw Error('INVALID_STORED_JSON');
 return y;
};
function todayEastern(){
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const part=(k:string)=>parts.find(p=>p.type===k)?.value;
 return part('year')+'-'+part('month')+'-'+part('day');
}
export type HistoryRequest={playerId:string;metric:string;interval:string;asOf:string;retention:number;window:number;line:number|null;pattern?:boolean};
export function parseHistoryRequest(url:URL,today=todayEastern()):HistoryRequest|null{
 const playerId=url.searchParams.get('player_id')||'',metric=url.searchParams.get('metric')||'';
 const interval=url.searchParams.get('interval')??'full_game';
 const asOf=url.searchParams.get('as_of')??today;
 const retention=url.searchParams.get('retention_days')??'730',window=url.searchParams.get('window')??'20';
 const pattern=url.searchParams.get('pattern')??'0';
 const lineRaw=url.searchParams.get('line');
 const line=lineRaw===null?null:Number(lineRaw);
 if(!/^\d{2}-\d{7}$/.test(playerId)||!(METRICS as readonly string[]).includes(metric)||
    (interval!=='full_game'&&!Object.hasOwn(INTERVALS,interval))||!validDate(asOf)||asOf>today||asOf<shift(today,-730)||
    !['365','730'].includes(retention)||!['5','10','20','50'].includes(window)||!['0','1'].includes(pattern)||
    (lineRaw!==null&&(!/^-?\d{1,5}(?:\.\d{1,4})?$/.test(lineRaw)||!Number.isFinite(line))))return null;
 return {playerId,metric,interval,asOf,retention:Number(retention),window:Number(window),line,pattern:pattern==='1'};
}
const WEEKLY_SQL="SELECT p.game_id,p.player_id,p.game_date,p.stats,p.row_hash,p.team,p.opponent,g.home_team,g.away_team FROM nflverse_player_games p JOIN nflverse_games g ON g.game_id=p.game_id AND g.game_date=p.game_date WHERE p.player_id=? AND p.game_date>=? AND p.game_date<? AND g.verification='VERIFIED' ORDER BY p.game_date DESC,p.game_id DESC LIMIT ?";
const TIMED_SQL="SELECT p.game_id,p.player_id,p.game_date,p.stats,p.row_hash,p.team,p.opponent,g.home_team,g.away_team,v.metrics AS timed_metrics,v.row_hash AS timed_hash FROM nflverse_player_games p JOIN nflverse_games g ON g.game_id=p.game_id AND g.game_date=p.game_date LEFT JOIN nflverse_timeline_games t ON t.game_id=g.game_id AND t.game_date=g.game_date AND t.weekly_snapshot_hash=g.snapshot_hash AND t.verification='VERIFIED' AND t.version=? LEFT JOIN nflverse_player_timeline v ON v.game_id=t.game_id AND v.player_id=p.player_id AND v.game_date=p.game_date WHERE p.player_id=? AND p.game_date>=? AND p.game_date<? AND g.verification='VERIFIED' ORDER BY p.game_date DESC,p.game_id DESC LIMIT ?";
const digestShape=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function readObservation(row:Row,p:HistoryRequest):{total:number|null;bins:number[]|null;value:number|null}{
 const stats=parse(row.stats);
 if(!Object.values(stats).every(v=>typeof v==='number'&&Number.isFinite(v)))throw Error('INVALID_WEEKLY_STATS');
 const total=stats[p.metric];
 if(total===undefined)return {total:null,bins:null,value:null};
 if(typeof total!=='number'||!Number.isSafeInteger(total))throw Error('INVALID_WEEKLY_METRIC');
 let bins:number[]|null=null;
 if((p.interval!=='full_game'||p.pattern)&&row.timed_metrics!==undefined&&row.timed_metrics!==null){
  if(!digestShape(row.timed_hash))throw Error('INVALID_TIMELINE_LINEAGE');
  const metrics=parse(row.timed_metrics);
  if(Object.hasOwn(metrics,p.metric)){
   const item=metrics[p.metric];
   if(!record(item)||!Array.isArray(item.bins)||item.bins.length!==13||!item.bins.every(x=>typeof x==='number'&&Number.isSafeInteger(x))||item.total!==total||item.bins.reduce((s,x)=>s+x,0)!==total)throw Error('INVALID_TIMELINE_RECONCILIATION');
   bins=item.bins as number[];
  }
 }
 if(p.interval==='full_game')return {total,bins,value:total};
 if(!bins)return {total,bins,value:null};
 const [start,end]=INTERVALS[p.interval];
 return {total,bins,value:bins.slice(start,end).reduce((s,x)=>s+x,0)};
}
function descriptive(values:number[]){
 if(!values.length)return {n:0,mean:null,p10:null,p25:null,median:null,p75:null,p90:null,min:null,max:null};
 const sorted=[...values].sort((a,b)=>a-b);
 const quantile=(q:number)=>{const index=(sorted.length-1)*q,lo=Math.floor(index),hi=Math.ceil(index);return sorted[lo]+(sorted[hi]-sorted[lo])*(index-lo)};
 return {n:sorted.length,mean:sorted.reduce((a,b)=>a+b,0)/sorted.length,p10:quantile(.1),p25:quantile(.25),median:quantile(.5),p75:quantile(.75),p90:quantile(.9),min:sorted[0],max:sorted[sorted.length-1]};
}
function performancePattern(samples:{date:string;bins:number[]}[],eligible:number,weeklyObserved:number){
 const n=samples.length,coverage=eligible?n/eligible:null;
 return {
  status:n===0?'NO_VERIFIED_TIMELINE_SAMPLES':n<MIN_SAMPLE?'SMALL_SAMPLE':coverage!==null&&coverage<.8?'INCOMPLETE_TIMELINE_COVERAGE':'DESCRIPTIVE_SAMPLE',
  eligibleRecordedGames:eligible,weeklyMetricGames:weeklyObserved,matchedTimelineGames:n,missingTimelineGames:eligible-n,coverage,
  oldestMatchedDate:samples.at(-1)?.date??null,newestMatchedDate:samples[0]?.date??null,
  timeBasis:'ELAPSED_REGULATION_GAME_CLOCK_NOT_PLAYER_MINUTES',
  cohort:'SAME_VERIFIED_METRIC_TIMELINE_GAMES_AT_EVERY_CHECKPOINT',
  checkpoints:Array.from({length:12},(_,i)=>({
   elapsedMinutes:(i+1)*5,quarter:Math.floor(i/3)+1,
   cumulative:descriptive(samples.map(s=>s.bins.slice(0,i+1).reduce((a,b)=>a+b,0))),
   intervalIncrement:descriptive(samples.map(s=>s.bins[i]))
  })),
  regulationTotal:descriptive(samples.map(s=>s.bins.slice(0,12).reduce((a,b)=>a+b,0))),
  overtimeIncrement:descriptive(samples.map(s=>s.bins[12])),
  pairedFullGame:descriptive(samples.map(s=>s.bins.reduce((a,b)=>a+b,0))),
  overtimeBasis:'ALL_MATCHED_GAMES_NOT_CONDITIONAL_ON_OVERTIME_PARTICIPATION',
  warning:'Observed historical game-clock distribution only. Negative yardage can reduce cumulative totals. No estimate of future outcomes, active playing time or current role.'
 };
}
export function buildHistoryResearch(rows:Row[],p:HistoryRequest){
 if(rows.length>p.window)throw Error('WINDOW_LIMIT');
 const cutoff=shift(p.asOf,-p.retention);
 const seen=new Set<string>();
 const ordered=[...rows].sort((a,b)=>String(b.game_date).localeCompare(String(a.game_date))||String(b.game_id).localeCompare(String(a.game_id)));
 const logs:StatGame[]=[];const values:number[]=[];const recordedValues:Array<{gameId:string;date:string;value:number|null}>=[];const samples:{date:string;bins:number[]}[]=[];let weeklyObserved=0;
 for(const r of ordered){
  if(typeof r.game_id!=='string'||!/^\d{4}_\d{2}_[A-Z0-9]{2,4}_[A-Z0-9]{2,4}$/.test(r.game_id)||seen.has(r.game_id)||r.player_id!==p.playerId||!validDate(r.game_date)||r.game_date<cutoff||r.game_date>=p.asOf||!digestShape(r.row_hash))throw Error('INVALID_HISTORY_IDENTITY');
  if(typeof r.team!=='string'||typeof r.opponent!=='string'||r.team===r.opponent||
   !((r.team===r.home_team&&r.opponent===r.away_team)||(r.team===r.away_team&&r.opponent===r.home_team)))throw Error('INVALID_HISTORY_TEAM');
  seen.add(r.game_id);
  const observed=readObservation(r,p),value=observed.value;
  if(observed.total!==null)weeklyObserved++;
  if(p.pattern&&observed.bins!==null)samples.push({date:r.game_date,bins:observed.bins});
  if(value!==null)values.push(value);
  recordedValues.push({gameId:r.game_id,date:r.game_date,value});
  logs.push({stat_date:r.game_date,opponent:r.opponent,home_away:r.team===r.home_team?'home':'away',stats:value===null?{}:{[p.metric]:value}});
 }
 const n=values.length,eligible=rows.length;
 const mean=n?values.reduce((s,v)=>s+v,0)/n:null;
 const coverage=eligible?n/eligible:null;
 const threshold=p.line;
 const exact=threshold===null||n===0?null:{above:values.filter(v=>v>threshold).length,below:values.filter(v=>v<threshold).length,equal:values.filter(v=>v===threshold).length};
 const recentWindow=(requested:number)=>{
  const records=recordedValues.slice(0,requested),observed=records.filter(r=>r.value!==null);
  const boundaryAmbiguous=records.length===requested&&(recordedValues[requested]?.date===records[requested-1]?.date||recordedValues.length===p.window&&p.window===requested);
  const complete=records.length===requested&&observed.length===requested&&!boundaryAmbiguous;
  return {requested,knownRecordedGames:records.length,observedGames:observed.length,complete,boundaryAmbiguous,
   records,mean:complete?observed.reduce((sum,r)=>sum+r.value!,0)/requested:null,
   aboveThreshold:complete&&threshold!==null?observed.filter(r=>r.value!>threshold).length:null,
   belowThreshold:complete&&threshold!==null?observed.filter(r=>r.value!<threshold).length:null,
   equalThreshold:complete&&threshold!==null?observed.filter(r=>r.value===threshold).length:null};
 };
 const reasons:string[]=[];
 if(n<MIN_SAMPLE)reasons.push('INSUFFICIENT_RECORDED_SAMPLES');
 if(coverage===null||coverage<.8)reasons.push('INCOMPLETE_METRIC_COVERAGE');
 if(threshold===null)reasons.push('NO_RESEARCH_THRESHOLD_REQUESTED');
 const simulation=reasons.length||threshold===null?null:simulatePlayerPropResearch(logs,p.metric,threshold,{window:p.window,runs:10000,seed:['v209',p.playerId,p.metric,p.interval,p.asOf,p.window,threshold].join('|')});
 return {
  status:simulation?.status==='ok'?'research_only':'descriptive_only',
  playerId:p.playerId,metric:p.metric,interval:p.interval,asOf:p.asOf,retentionDays:p.retention,window:p.window,
  eligibleRecordedGames:eligible,observedGames:n,missingMetricGames:eligible-n,coverage,mean,
  sampleMinimum:n?Math.min(...values):null,sampleMaximum:n?Math.max(...values):null,
  latestRecordedDate:ordered[0]?.game_date??null,threshold,exactHistoricalCounts:exact,
  recentRecordedWindows:{last5:recentWindow(5),last10:recentWindow(10),basis:'RECORDED_GAMES_NOT_VERIFIED_COMPLETE_SCHEDULE'},
  performancePattern:p.pattern?performancePattern(samples,eligible,weeklyObserved):null,
  simulation:simulation?.status==='ok'?simulation:null,reasons,
  source:'nflverse/nflfastR (verified pilot snapshots)',
  attribution:'nflverse; NFL schedule data maintained by Lee Sharpe/nfldata; normalized by EdgeForce',
  license:'https://creativecommons.org/licenses/by/4.0/',
  timeBasis:'PLAY_START_GAME_CLOCK_NOT_INDIVIDUAL_PLAYING_TIME',
  sampleBasis:'RECORDED_PLAYER_GAMES_NOT_COMPLETE_TEAM_SCHEDULE',
  snapshotBasis:'LATEST_VERIFIED_SNAPSHOTS_NOT_POINT_IN_TIME_BACKTEST',
  validationBasis:'VERIFIED_PARENT_STATUS_AND_HASH_SHAPE; METRIC_TOTAL_RECONCILIATION; NO_INDEPENDENT_HASH_RECOMPUTATION',
  warning:'Descriptive history and empirical resampling only. Incomplete backfill, injuries, roster changes, matchup and participation are not modeled. Not a calibrated forecast.',
  ...FLAGS
 };
}
export async function d1PilotPlayerHistoryResearch(request:Request,env:Env):Promise<Response>{
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return json({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return json({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return Response.json({ok:false,reason:'METHOD_NOT_ALLOWED',...FLAGS},{status:405,headers:{...HEADERS,Allow:'GET'}});
 const p=parseHistoryRequest(new URL(request.url));
 if(!p)return json({ok:false,reason:'INVALID_HISTORY_REQUEST'},400);
 const db=env.INTELLIGENCE_DB;
 if(!db)return json({ok:false,reason:'D1_UNAVAILABLE'},503);
 try{
  const inventory=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'nflverse_%'").bind().all();
  if(inventory.success===false||!Array.isArray(inventory.results))throw Error('WAREHOUSE_INVENTORY_FAILED');
  const tables=new Set(inventory.results.map(r=>r.name));
  if(!tables.has('nflverse_games')||!tables.has('nflverse_player_games'))return json({ok:false,reason:'WAREHOUSE_NOT_INITIALIZED'},503);
  const timelineTablesAvailable=tables.has('nflverse_timeline_games')&&tables.has('nflverse_player_timeline');
  const timed=(p.interval!=='full_game'||p.pattern===true)&&timelineTablesAvailable;
  const params=[p.playerId,shift(p.asOf,-p.retention),p.asOf,p.window];
  const result=await db.prepare(timed?TIMED_SQL:WEEKLY_SQL).bind(...(timed?[VERSION,...params]:params)).all();
  if(result.success===false||!Array.isArray(result.results))throw Error('HISTORY_QUERY_FAILED');
  return json({ok:true,timelineTablesAvailable,...buildHistoryResearch(result.results,p)});
 }catch{return json({ok:false,reason:'VERIFIED_HISTORY_READ_FAILED'},503);}
}
