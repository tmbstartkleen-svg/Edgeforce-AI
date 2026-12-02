/** Bounded authenticated pilot-only player directory. */
type Row=Record<string,unknown>;
type DB={prepare(sql:string):{bind(...params:(string|number)[]):{all():Promise<{results:Row[];success?:boolean}>}}};
type Env={CRON_SECRET?:string;INTELLIGENCE_DB?:DB};
const LIMIT=50000;
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const reply=(body:object,status=200)=>Response.json({...body,productionPrimary:false,modelAuthorized:false,forecastAuthorized:false},{status,headers});
function todayEastern(){
 const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 return ['year','month','day'].map(k=>p.find(x=>x.type===k)?.value).join('-');
}
const scope="WITH scoped AS (SELECT p.player_id,p.player_name,p.team,p.position,p.game_id,p.game_date FROM nflverse_games g JOIN nflverse_player_games p ON p.game_id=g.game_id AND p.game_date=g.game_date WHERE g.verification='VERIFIED' AND g.game_date>=? AND g.game_date<? LIMIT 50001)";
const summarySql=scope+" SELECT count(*) AS rows,count(DISTINCT player_id) AS players,count(DISTINCT game_id) AS games,min(game_date) AS oldest,max(game_date) AS newest FROM scoped";
const directorySql=scope+", tally AS (SELECT count(*) AS scanned FROM scoped), ranked AS (SELECT *,row_number() OVER(PARTITION BY player_id ORDER BY game_date DESC,game_id DESC) AS rn,count(*) OVER(PARTITION BY player_id) AS games FROM scoped), chosen AS (SELECT player_id,player_name,team,position,games,game_date FROM ranked WHERE rn=1 AND (lower(player_name) LIKE ? OR lower(team)=? OR player_id=?) ORDER BY player_name,player_id LIMIT 50) SELECT tally.scanned,chosen.* FROM tally LEFT JOIN chosen ON tally.scanned<=50000 ORDER BY chosen.player_name,chosen.player_id";
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export async function d1PilotPlayerDirectory(request:Request,env:Env){
 const secret=env.CRON_SECRET;
 if(typeof secret!=='string'||secret.length<32)return reply({ok:false,reason:'AUTH_NOT_CONFIGURED'},503);
 if(request.headers.get('authorization')!=='Bearer '+secret)return reply({ok:false,reason:'UNAUTHORIZED'},401);
 if(request.method!=='GET')return reply({ok:false,reason:'METHOD_NOT_ALLOWED'},405);
 const q=new URL(request.url).searchParams;
 const mode=q.get('mode')||'summary',term=(q.get('q')||'').trim().toLowerCase();
 if(!['summary','search'].includes(mode)||(mode==='search'&&(!/^[\p{L}\p{M}0-9 .'-]{2,64}$/u.test(term)||term.includes('_')||term.includes('%'))))return reply({ok:false,reason:'INVALID_DIRECTORY_REQUEST'},400);
 if(!env.INTELLIGENCE_DB)return reply({ok:false,reason:'D1_UNAVAILABLE'},503);
 const today=todayEastern(),cutoff=new Date(Date.parse(today)-730*86400000).toISOString().slice(0,10);
 try{
  const db=env.INTELLIGENCE_DB;
  const result=await db.prepare(mode==='summary'?summarySql:directorySql).bind(...(mode==='summary'?[cutoff,today]:[cutoff,today,'%'+term+'%',term,term])).all();
  if(result.success===false||!Array.isArray(result.results)||!result.results.length)throw Error('DIRECTORY_QUERY_FAILED');
  const first=result.results[0];
  const scanned=mode==='summary'?first.rows:first.scanned;
  if(!count(scanned))throw Error('DIRECTORY_COUNT_INVALID');
  if(Number(scanned)>LIMIT)return reply({ok:false,reason:'DIRECTORY_SCAN_LIMIT',rowsAtLeast:scanned},503);
  const base={ok:true,source:'NFLVERSE_VERIFIED_PILOT_ROWS',cutoff,asOf:today,backfillComplete:false,previewCountsIncluded:false,
    attribution:'nflverse; NFL schedule data maintained by Lee Sharpe/nfldata; normalized by EdgeForce',
    license:'https://creativecommons.org/licenses/by/4.0/'};
  if(mode==='summary'){
   if(!count(first.players)||!count(first.games))throw Error('DIRECTORY_COUNT_INVALID');
   return reply({...base,playerGameRows:first.rows,uniquePlayers:first.players,verifiedGamesWithPlayerRows:first.games,oldest:first.oldest,newest:first.newest});
  }
  const players=result.results.filter(x=>x.player_id!==null).map(x=>{
   if(typeof x.player_id!=='string'||!/^\d{2}-\d{7}$/.test(x.player_id)||typeof x.player_name!=='string'||!count(x.games))throw Error('DIRECTORY_ROW_INVALID');
   return {id:x.player_id,name:x.player_name,lastRecordedTeam:x.team,lastRecordedPosition:x.position,recordedGames:x.games,latestGame:x.game_date};
  });
  return reply({...base,players,limit:50,mayHaveMore:players.length===50});
 }catch{return reply({ok:false,reason:'VERIFIED_DIRECTORY_UNAVAILABLE'},503);}
}
