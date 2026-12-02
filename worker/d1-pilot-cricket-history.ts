/** Authenticated historical cricket player reader; no live or forecast output. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...p:(string|number)[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const SOURCE='Cricsheet IPL and MLC historical T20 records';
const ATTRIBUTION='Data: Cricsheet (https://cricsheet.org/), Open Data Commons Attribution 1.0. Normalized by EdgeForce.';
const BAT=['batting_delivery_events','batter_runs','boundary_fours','boundary_sixes'];
const BOWL=['bowling_delivery_events','legal_deliveries','bowler_wickets'];
const PHASES=['overs_1_6','overs_7_15','overs_16_20'];
const PID=/^cricsheet:[a-f0-9]{8}$/;
const GID=/^cricsheet:[1-9]\d{3,11}$/;
const SHA=/^[a-f0-9]{64}$/;
const flags={productionPrimary:false,modelAuthorized:false,forecastAuthorized:false,liveFeed:false,independentResultVerification:false};
const reply=(b:object,status=200)=>Response.json({...b,...flags},{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const object=(v:unknown):v is Row=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const hash=(v:unknown):v is string=>typeof v==='string'&&SHA.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const label=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=160&&v.trim()===v&&!/[\x00-\x1f]/.test(v);
const keys=(v:unknown,k:string[]):v is Row=>object(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
function parse(v:unknown):Row{if(typeof v!=='string'||v.length>50000)throw Error('INVALID_JSON');const x:unknown=JSON.parse(v);if(!object(x))throw Error('INVALID_JSON');return x}
function canonical(v:unknown):string{
 if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
 if(object(v))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
 return JSON.stringify(v);
}
const digest=async(v:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(v)))),x=>x.toString(16).padStart(2,'0')).join('');
async function query(db:DB,sql:string,params:(string|number)[]=[]){const r=await db.prepare(sql).bind(...params).all();if(r.success===false||!Array.isArray(r.results))throw Error('QUERY_FAILED');return r.results}
const FROM=" FROM cricsheet_player_revisions p JOIN cricsheet_active_matches a ON a.game_id=p.game_id AND a.snapshot_hash=p.snapshot_hash AND a.game_date=p.game_date JOIN cricsheet_match_revisions g ON g.game_id=a.game_id AND g.snapshot_hash=a.snapshot_hash AND g.game_date=a.game_date ";
const WHERE="g.verification='VERIFIED' AND a.game_date>=? AND a.game_date<?";
const SCOPE="WITH scoped AS (SELECT p.game_id,p.player_id,p.name,p.team,p.game_date,g.league"+FROM+" WHERE "+WHERE+" LIMIT 20001)";
const SUMMARY=SCOPE+" SELECT count(*) AS rows,count(DISTINCT player_id) AS players,count(DISTINCT game_id) AS games,min(game_date) AS oldest,max(game_date) AS newest FROM scoped";
const SEARCH=SCOPE+", tally AS (SELECT count(*) AS scanned FROM scoped), ranked AS (SELECT *,row_number() OVER(PARTITION BY player_id ORDER BY game_date DESC,game_id DESC) AS rn,count(*) OVER(PARTITION BY player_id) AS games FROM scoped), chosen AS (SELECT player_id,name,team,game_date,games,league FROM ranked WHERE rn=1 AND (instr(lower(name),?)>0 OR instr(lower(team),?)>0 OR instr(player_id,?)=1) ORDER BY name,player_id LIMIT 50) SELECT tally.scanned,chosen.* FROM tally LEFT JOIN chosen ON tally.scanned<=20000 ORDER BY chosen.name,chosen.player_id";
function stats(v:unknown,role:string):Record<string,number>{
 if(!keys(v,role==='batting'?BAT:BOWL)||!Object.values(v).every(x=>count(x)&&x<=21600))throw Error('METRIC_SCHEMA');
 const x=v as Record<string,number>;
 if(role==='batting'?(x.batting_delivery_events===0||x.boundary_fours+x.boundary_sixes>x.batting_delivery_events||4*x.boundary_fours+6*x.boundary_sixes>x.batter_runs):(x.bowling_delivery_events===0||x.legal_deliveries>x.bowling_delivery_events||x.bowler_wickets>x.bowling_delivery_events))throw Error('METRIC_COUNTS');
 return x;
}
function distribution(values:number[]){
 if(!values.length)return {n:0,mean:null,median:null,p10:null,p90:null,min:null,max:null};
 const s=[...values].sort((a,b)=>a-b),q=(f:number)=>{const i=(s.length-1)*f;return s[Math.floor(i)]+(s[Math.ceil(i)]-s[Math.floor(i)])*(i-Math.floor(i))};
 return {n:s.length,mean:s.reduce((a,b)=>a+b,0)/s.length,median:q(.5),p10:q(.1),p90:q(.9),min:s[0],max:s[s.length-1]};
}
type Params={playerId:string;metric:string;interval:string;window:number;cutoff:string;asOf:string;league:string};
export async function buildCricketHistory(rows:Row[],p:Params){
 if(rows.length>p.window)throw Error('WINDOW_LIMIT');
 const role=BAT.includes(p.metric)?'batting':'bowling';
 const values:number[]=[],phaseValues:Record<string,number[]>=Object.fromEntries(PHASES.map(k=>[k,[]]));
 let roleGames=0;const seen=new Set<string>();
 const games=[];
 for(const r of rows){
  if(typeof r.game_id!=='string'||!GID.test(r.game_id)||seen.has(r.game_id)||r.player_id!==p.playerId||!date(r.game_date)||r.game_date<p.cutoff||r.game_date>=p.asOf||!label(r.name)||!label(r.team)||!hash(r.row_hash)||!hash(r.snapshot_hash)||!['IPL','MLC'].includes(String(r.league))||(p.league!=='all'&&r.league!==p.league))throw Error('PLAYER_LINEAGE');
  seen.add(r.game_id);
  const g=parse(r.game_json),roles=parse(r.roles);
  if(g.game_id!==r.game_id||g.date!==r.game_date||g.league!==r.league||!Array.isArray(g.innings)||g.innings.length!==2||!g.innings.every(object)||!g.innings.some(i=>i.team===r.team)||Object.keys(roles).length===0||Object.keys(roles).some(k=>!['batting','bowling'].includes(k)))throw Error('MATCH_LINEAGE');
  if(await digest({game_id:r.game_id,game_date:r.game_date,player_id:r.player_id,name:r.name,team:r.team,roles})!==r.row_hash)throw Error('PLAYER_CHECKSUM');
  let value:number|null=null;
  for(const [k,v] of Object.entries(roles)){
   if(!keys(v,['totals','phases'])||!object(v.phases)||!Object.keys(v.phases).length||Object.keys(v.phases).some(x=>!PHASES.includes(x)))throw Error('ROLE_SCHEMA');
   const totals=stats(v.totals,k),phases=Object.fromEntries(Object.entries(v.phases).map(([phase,x])=>[phase,stats(x,k)]));
   for(const metric of Object.keys(totals))if(Object.values(phases).reduce((a,x)=>a+x[metric],0)!==totals[metric])throw Error('PHASE_RECONCILIATION');
   if(k!==role)continue;
   roleGames++;
   for(const phase of PHASES)if(phases[phase])phaseValues[phase].push(phases[phase][p.metric]);
   value=p.interval==='full_game'?totals[p.metric]:(phases[p.interval]?.[p.metric]??null);
   if(value!==null)values.push(value);
  }
  games.push({gameId:r.game_id,date:r.game_date,league:r.league,team:r.team,observedRole:Object.hasOwn(roles,role),value});
 }
 return {playerId:p.playerId,metric:p.metric,interval:p.interval,league:p.league,window:p.window,recordedGames:rows.length,roleEligibleGames:roleGames,roleExcludedGames:rows.length-roleGames,observedGames:values.length,missingMetricGames:roleGames-values.length,coverage:roleGames?values.length/roleGames:null,distribution:distribution(values),
 phases:PHASES.map(phase=>({phase,distribution:distribution(phaseValues[phase]),coverage:roleGames?phaseValues[phase].length/roleGames:null})),games,
 sampleStatus:values.length===0?'NO_OBSERVED_SAMPLES':values.length<10?'SMALL_SAMPLE':'DESCRIPTIVE_SAMPLE',
 roleBasis:'OBSERVED_DELIVERY_EVENTS_ONLY',warning:'Each phase has its own observed-participation cohort. Missing phases are not zero; phase means must not be added or treated as cumulative distributions. Delivery events are not official balls faced. No current roster or forecast certification.'};
}
export async function d1PilotCricketHistory(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 const q=new URL(request.url).searchParams,mode=q.get('mode')||'summary',today=new Date().toISOString().slice(0,10),retention=q.get('retention_days')||'730',window=q.get('window')||'20',playerId=q.get('player_id')||'',metric=q.get('metric')||'',interval=q.get('interval')||'full_game',league=q.get('league')||'all',term=(q.get('q')||'').trim().toLowerCase();
 if(!['summary','search','history'].includes(mode)||!['365','730'].includes(retention)||!['all','IPL','MLC'].includes(league)||(mode==='search'&&(term.length<2||term.length>64||/[\x00-\x1f]/.test(term)))||(mode==='history'&&(!PID.test(playerId)||![...BAT,...BOWL].includes(metric)||!['full_game',...PHASES].includes(interval)||!['5','10','20','50'].includes(window))))return reply({ok:false,reason:'INVALID_CRICKET_HISTORY_REQUEST'},400);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 const cutoff=new Date(Date.parse(today)-(Number(retention)-1)*86400000).toISOString().slice(0,10);
 const base={ok:true,source:SOURCE,attribution:ATTRIBUTION,cutoff,asOf:today};
 try{
  const db=env.INTELLIGENCE_DB,tables=new Set((await query(db,"SELECT name FROM sqlite_master WHERE type='table' AND name IN ('cricsheet_player_revisions','cricsheet_match_revisions','cricsheet_active_matches')")).map(x=>x.name));
  if(tables.size!==3)return reply({ok:false,reason:'CRICKET_WAREHOUSE_NOT_INITIALIZED'},503);
  const args=[cutoff,today];
  if(mode==='history'){
   const rows=await query(db,"SELECT p.game_id,p.player_id,p.name,p.team,p.game_date,p.roles,p.row_hash,a.snapshot_hash,g.game_json,g.league"+FROM+" WHERE "+WHERE+" AND p.player_id=? AND (?='all' OR g.league=?) ORDER BY p.game_date DESC,p.game_id DESC LIMIT ?",[...args,playerId,league,league,Number(window)]);
   return reply({...base,...await buildCricketHistory(rows,{playerId,metric,interval,league,window:Number(window),cutoff,asOf:today})});
  }
  const rows=await query(db,mode==='summary'?SUMMARY:SEARCH,mode==='summary'?args:[...args,term,term,term.startsWith('cricsheet:')?term:'cricsheet:'+term]);
  const first=rows[0],scanned=mode==='summary'?first?.rows:first?.scanned;
  if(!count(scanned))throw Error('DIRECTORY_COUNT');
  if(scanned>20000)return reply({ok:false,reason:'CRICKET_DIRECTORY_SCAN_LIMIT',rowsAtLeast:scanned},503);
  if(mode==='summary'){
   if(!count(first.games)||!count(first.players))throw Error('DIRECTORY_COUNT');
   return reply({...base,playerGameRows:scanned,uniquePlayers:first.players,verifiedGamesWithPlayerRows:first.games,oldest:first.oldest,newest:first.newest});
  }
  const players=rows.filter(x=>x.player_id!==null).map(x=>{
   if(typeof x.player_id!=='string'||!PID.test(x.player_id)||!label(x.name)||!label(x.team)||!count(x.games)||!date(x.game_date)||!['IPL','MLC'].includes(String(x.league)))throw Error('DIRECTORY_ROW');
   return {id:x.player_id,name:x.name,lastRecordedTeam:x.team,lastRecordedPosition:x.league,recordedGames:x.games,latestGame:x.game_date};
  });
  return reply({...base,players,limit:50,mayHaveMore:players.length===50});
 }catch{return reply({ok:false,reason:'VERIFIED_CRICKET_HISTORY_UNAVAILABLE'},503)}
}
