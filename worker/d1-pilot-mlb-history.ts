/** Authenticated, historical-only MLB reader. Separate Retrosheet identities. */
type Row=Record<string,unknown>;
type D1={prepare(sql:string):{bind(...p:(number|string)[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:D1};
const SOURCE='Retrosheet 2025 historical snapshots';
const NOTICE='The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711.';
const FLAGS={productionPrimary:false,forecastAuthorized:false,modelAuthorized:false,liveFeed:false,previewCountsIncluded:false,backfillComplete:false};
const json=(body:object,status=200)=>Response.json({...body,...FLAGS},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const PID=/^retrosheet:[a-z-]{5}[0-9]{3}$/;
const GID=/^retrosheet:[A-Z0-9]{3}\d{9}$/;
const SHA=/^[a-f0-9]{64}$/;
const BAT=['b_pa','b_ab','b_d','b_t','b_hr','b_w','b_k','b_rbi','b_h','b_total_bases'];
const PITCH=['p_bfp','p_hr','p_w','p_k','p_hbp','p_h'];
const METRICS=new Set([...BAT,...PITCH]);
const FULL_TABLES=['retrosheet_active_games','retrosheet_game_revisions','retrosheet_player_revisions'];
const INNING_TABLES=['retrosheet_active_innings','retrosheet_inning_revisions','retrosheet_inning_player_revisions'];
const MAX_SCOPE=100000;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const hash=(v:unknown):v is string=>typeof v==='string'&&SHA.test(v);
const validDate=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const shift=(day:string,n:number)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
const todayEastern=()=>{
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 return ['year','month','day'].map(k=>parts.find(p=>p.type===k)?.value).join('-');
};
const object=(x:unknown):x is Row=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function parse(x:unknown):Row{if(typeof x!=='string')throw Error('INVALID_JSON');const v:unknown=JSON.parse(x);if(!object(v))throw Error('INVALID_JSON');return v;}
async function query(db:D1,sql:string,params:(number|string)[]=[]){
 const r=await db.prepare(sql).bind(...params).all();
 if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');
 return r.results;
}
const FROM=" FROM retrosheet_active_games a JOIN retrosheet_game_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date JOIN retrosheet_player_revisions p ON p.game_id=a.game_id AND p.snapshot_hash=a.snapshot_hash AND p.game_date=a.game_date ";
const VERIFIED="g.verification='VERIFIED' AND a.game_date>=? AND a.game_date<?";
const SCOPE="WITH scoped AS (SELECT p.game_id,p.player_id,p.team,p.game_date"+FROM+" WHERE "+VERIFIED+" LIMIT 100001)";
const SUMMARY=SCOPE+" SELECT count(*) AS rows,count(DISTINCT player_id) AS players,count(DISTINCT game_id) AS games,min(game_date) AS oldest,max(game_date) AS newest FROM scoped";
const SEARCH=SCOPE+", tally AS (SELECT count(*) AS scanned FROM scoped), ranked AS (SELECT *,row_number() OVER(PARTITION BY player_id ORDER BY game_date DESC,game_id DESC) AS rn,count(*) OVER(PARTITION BY player_id) AS games FROM scoped), chosen AS (SELECT player_id,team,game_date,games FROM ranked WHERE rn=1 AND (player_id LIKE ? OR lower(team)=?) ORDER BY player_id LIMIT 50) SELECT tally.scanned,chosen.* FROM tally LEFT JOIN chosen ON tally.scanned<=100000 ORDER BY chosen.player_id";
const BASE_COLS="SELECT p.game_id,p.player_id,p.team,p.game_date,p.stats,p.row_hash,a.snapshot_hash,g.game_json";
const TIMED_COLS=",v.metrics AS inning_metrics,v.row_hash AS inning_hash";
const TIMED_JOIN=" LEFT JOIN retrosheet_active_innings i ON i.game_id=a.game_id AND i.parent_snapshot_hash=a.snapshot_hash LEFT JOIN retrosheet_inning_revisions t ON t.game_id=i.game_id AND t.parent_snapshot_hash=i.parent_snapshot_hash AND t.timeline_hash=i.timeline_hash AND t.game_date=a.game_date AND t.version='retrosheet-innings-v1' AND t.verification='VERIFIED' LEFT JOIN retrosheet_inning_player_revisions v ON v.game_id=t.game_id AND v.parent_snapshot_hash=t.parent_snapshot_hash AND v.timeline_hash=t.timeline_hash AND v.player_id=p.player_id AND v.game_date=p.game_date ";
const HISTORY_END=" WHERE "+VERIFIED+" AND p.player_id=? ORDER BY p.game_date DESC,p.game_id DESC LIMIT ?";
function descriptive(v:number[]){
 if(!v.length)return {n:0,mean:null,p10:null,median:null,p90:null,min:null,max:null};
 const s=[...v].sort((a,b)=>a-b);
 const q=(f:number)=>{const i=(s.length-1)*f,lo=Math.floor(i),hi=Math.ceil(i);return s[lo]+(s[hi]-s[lo])*(i-lo)};
 return {n:s.length,mean:s.reduce((a,b)=>a+b,0)/s.length,p10:q(.1),median:q(.5),p90:q(.9),min:s[0],max:s[s.length-1]};
}
type History={playerId:string;metric:string;interval:string;window:number;cutoff:string;asOf:string};
export function buildMlbHistory(rows:Row[],p:History){
 if(rows.length>p.window)throw Error('WINDOW_LIMIT');
 const values:number[]=[],matched:number[][]=[],seen=new Set<string>();
 let roleGames=0,roleExcluded=0,missingMetricGames=0;
 for(const row of rows){
  const gid=row.game_id,date=row.game_date;
  if(typeof gid!=='string'||!GID.test(gid)||seen.has(gid)||row.player_id!==p.playerId||!validDate(date)||date<p.cutoff||date>=p.asOf||!hash(row.row_hash)||!hash(row.snapshot_hash))throw Error('INVALID_HISTORY_IDENTITY');
  seen.add(gid);
  const game=parse(row.game_json),stats=parse(row.stats);
  if(game.game_id!==gid||game.game_date!==date||typeof row.team!=='string'||(row.team!==game.home_team&&row.team!==game.away_team)||game.home_team===game.away_team)throw Error('INVALID_GAME_LINEAGE');
  if(!Object.values(stats).every(count))throw Error('INVALID_STATS');
  const batting=p.metric.startsWith('b_');
  // Batter records with no plate appearance are not treated as batting
  // opportunities. A pitching record has a separately stored p_bfp field.
  if(batting?!(typeof stats.b_pa==='number'&&stats.b_pa>0):!count(stats.p_bfp)){
   roleExcluded++;continue;
  }
  roleGames++;
  const total=stats[p.metric];
  if(total===undefined){missingMetricGames++;continue;}
  if(!count(total))throw Error('INVALID_METRIC');
  let bins:number[]|null=null;
  if(row.inning_metrics!==null&&row.inning_metrics!==undefined){
   if(!hash(row.inning_hash))throw Error('INVALID_INNING_HASH');
   const metrics=parse(row.inning_metrics),item=metrics[p.metric];
   if(item!==undefined){
    if(!object(item)||!Array.isArray(item.bins)||item.bins.length!==10||!item.bins.every(count)||item.total!==total||item.bins.reduce((a,b)=>a+b,0)!==total)throw Error('INNING_TOTAL_MISMATCH');
    bins=item.bins as number[];
    matched.push(bins);
   }
  }
  if(p.interval==='full_game')values.push(total);
  else if(bins)values.push(bins[p.interval==='extra'?9:Number(p.interval.slice(7))-1]);
 }
 const coverage=roleGames?values.length/roleGames:null;
 return {
  playerId:p.playerId,metric:p.metric,interval:p.interval,window:p.window,asOf:p.asOf,cutoff:p.cutoff,
  recordedGames:rows.length,roleEligibleGames:roleGames,roleExcludedGames:roleExcluded,missingFullGameMetricGames:missingMetricGames,
  observedGames:values.length,missingMetricGames:roleGames-values.length,coverage,
  distribution:descriptive(values),
  matchedInningGames:matched.length,inningCoverage:roleGames?matched.length/roleGames:null,
  checkpoints:Array.from({length:9},(_,i)=>({inning:i+1,cumulative:descriptive(matched.map(b=>b.slice(0,i+1).reduce((a,v)=>a+v,0))),increment:descriptive(matched.map(b=>b[i]))})),
  extraInningsIncrement:descriptive(matched.map(b=>b[9])),
  pairedFullGame:descriptive(matched.map(b=>b.reduce((a,v)=>a+v,0))),
  sampleStatus:values.length===0?'NO_OBSERVED_SAMPLES':values.length<10?'SMALL_SAMPLE':'DESCRIPTIVE_SAMPLE',
  roleBasis:battingRole(p.metric),timeBasis:'INNING_OF_RECORDED_PLAY_NOT_PARTICIPATION_DURATION',
  validationBasis:'VERIFIED_ACTIVE_PARENT_AND_TIMELINE_REVISIONS; HASH_SHAPE_AND_SELECTED_METRIC_SUM_CHECKS',
  warning:'Historical observed statistics only. No live feed, complete participation history or calibrated forecast. Inning zeroes do not establish playing time. Extra innings include all matched games.'
 };
}
function battingRole(metric:string){return metric.startsWith('b_')?'RECORDED_BATTING_GAMES_WITH_AT_LEAST_ONE_PA':'RECORDED_PITCHING_ROLE_WITH_BATTERS_FACED_FIELD';}
export async function d1PilotMlbHistory(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return json({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return json({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return json({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 const q=new URL(request.url).searchParams,mode=q.get('mode')||'summary';
 const today=todayEastern(),asOf=q.get('as_of')||today,retention=q.get('retention_days')||'730';
 const term=(q.get('q')||'').trim().toLowerCase().replace(/^retrosheet:/,'');
 const playerId=q.get('player_id')||'',metric=q.get('metric')||'',interval=q.get('interval')||'full_game',window=q.get('window')||'20';
 if(!['summary','search','history'].includes(mode)||!validDate(asOf)||asOf>today||asOf<shift(today,-730)||!['365','730'].includes(retention)||
 (mode==='search'&&!/^[a-z0-9-]{2,8}$/.test(term))||
 (mode==='history'&&(!PID.test(playerId)||!METRICS.has(metric)||!(/^(full_game|extra|inning_[1-9])$/.test(interval))||!['5','10','20','50'].includes(window))))return json({ok:false,reason:'INVALID_MLB_HISTORY_REQUEST'},400);
 if(!env.INTELLIGENCE_DB)return json({ok:false,reason:'D1_UNAVAILABLE'},503);
 const cutoff=shift(asOf,-Number(retention));
 try{
  const db=env.INTELLIGENCE_DB;
  const tables=new Set((await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'retrosheet_%'")).map(x=>x.name));
  if(!FULL_TABLES.every(t=>tables.has(t)))return json({ok:false,reason:'MLB_WAREHOUSE_NOT_INITIALIZED'},503);
  const inningsAvailable=INNING_TABLES.every(t=>tables.has(t));
  const base={ok:true,source:SOURCE,attribution:NOTICE,sourceSeason:2025,cutoff,asOf,inningsAvailable};
  if(mode==='history'){
   const rows=await query(db,BASE_COLS+(inningsAvailable?TIMED_COLS:'')+FROM+(inningsAvailable?TIMED_JOIN:'')+HISTORY_END,[cutoff,asOf,playerId,Number(window)]);
   return json({...base,...buildMlbHistory(rows,{playerId,metric,interval,window:Number(window),cutoff,asOf})});
  }
  const rows=await query(db,mode==='summary'?SUMMARY:SEARCH,mode==='summary'?[cutoff,asOf]:[cutoff,asOf,'retrosheet:'+term+'%',term]);
  const first=rows[0];
  if(!first)throw Error('MISSING_COUNT');
  const scanned=mode==='summary'?first.rows:first.scanned;
  if(!count(scanned))throw Error('INVALID_COUNT');
  if(scanned>MAX_SCOPE)return json({ok:false,reason:'MLB_DIRECTORY_SCAN_LIMIT',rowsAtLeast:scanned},503);
  if(mode==='summary'){
   if(!count(first.players)||!count(first.games))throw Error('INVALID_COUNT');
   return json({...base,playerGameRows:scanned,uniquePlayers:first.players,verifiedGamesWithPlayerRows:first.games,oldest:first.oldest,newest:first.newest});
  }
  const players=rows.filter(x=>x.player_id!==null).map(x=>{
   if(typeof x.player_id!=='string'||!PID.test(x.player_id)||typeof x.team!=='string'||!count(x.games)||!validDate(x.game_date))throw Error('INVALID_DIRECTORY_ROW');
   return {id:x.player_id,name:null,lastRecordedTeam:x.team,recordedGames:x.games,latestGame:x.game_date};
  });
  return json({...base,players,limit:50,mayHaveMore:players.length===50,nameDirectoryAvailable:false});
 }catch{return json({ok:false,reason:'VERIFIED_MLB_HISTORY_UNAVAILABLE'},503);}
}
