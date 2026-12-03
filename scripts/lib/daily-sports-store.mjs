// V202: additive, isolated D1 history store. Never deletes source history.
export const SCHEMA=[
 "CREATE TABLE IF NOT EXISTS warehouse_game_evidence (event_id TEXT PRIMARY KEY, league TEXT NOT NULL, source_event_id TEXT NOT NULL, game_date TEXT NOT NULL, source_id TEXT NOT NULL, source_url TEXT NOT NULL, observed_at TEXT NOT NULL, home_score INTEGER, away_score INTEGER, completed INTEGER NOT NULL CHECK(completed IN (0,1)), stats_state TEXT NOT NULL DEFAULT 'PENDING', stats_attempted_at TEXT, player_count INTEGER NOT NULL DEFAULT 0)",
 "CREATE INDEX IF NOT EXISTS warehouse_game_day_idx ON warehouse_game_evidence(league,game_date,event_id)",
 "CREATE INDEX IF NOT EXISTS warehouse_game_pending_idx ON warehouse_game_evidence(league,completed,stats_state,stats_attempted_at,game_date)",
 "CREATE TABLE IF NOT EXISTS warehouse_player_evidence (event_id TEXT NOT NULL, athlete_id TEXT NOT NULL, team_id TEXT NOT NULL, source_id TEXT NOT NULL, source_url TEXT NOT NULL, observed_at TEXT NOT NULL, PRIMARY KEY(event_id,athlete_id))",
 "CREATE INDEX IF NOT EXISTS warehouse_player_athlete_idx ON warehouse_player_evidence(athlete_id,event_id)",
 "CREATE INDEX IF NOT EXISTS warehouse_player_game_date_idx ON player_game_stats(stat_date,athlete_id)",
 "CREATE TABLE IF NOT EXISTS warehouse_day_receipts (run_id TEXT NOT NULL, league TEXT NOT NULL, game_date TEXT NOT NULL, observed_at TEXT NOT NULL, status TEXT NOT NULL, discovered INTEGER NOT NULL, persisted INTEGER NOT NULL, rejected INTEGER NOT NULL, PRIMARY KEY(run_id,league,game_date))",
 "CREATE INDEX IF NOT EXISTS warehouse_day_history_idx ON warehouse_day_receipts(league,game_date,status,observed_at)"
];
const stmt=(sql,...params)=>({sql,params:params.map(x=>x===null?null:String(x))});
const j=JSON.stringify;
export function gameStatements(e,feed){
 const sport=feed.path.split('/')[0];
 const teams=[e.home,e.away].map(t=>({id:t.id,name:t.name}));
 return [
  stmt("INSERT INTO teams(id,sport,league,name,metadata) SELECT json_extract(value,'$.id'),?,?,json_extract(value,'$.name'),'{}' FROM json_each(?) WHERE 1 ON CONFLICT(id) DO UPDATE SET name=excluded.name WHERE teams.name<>excluded.name",sport,e.league,j(teams)),
  stmt("INSERT INTO events(id,provider_event_id,sport,league,home_team_id,away_team_id,start_time,status) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET start_time=excluded.start_time,status=excluded.status WHERE events.provider_event_id=excluded.provider_event_id AND (events.status<>'STATUS_FINAL' OR excluded.status='STATUS_FINAL') AND (events.start_time<>excluded.start_time OR events.status<>excluded.status)",e.eventId,e.eventId,sport,e.league,e.home.id,e.away.id,e.start,e.status),
  stmt("INSERT INTO warehouse_game_evidence(event_id,league,source_event_id,game_date,source_id,source_url,observed_at,home_score,away_score,completed) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET game_date=excluded.game_date,source_url=excluded.source_url,observed_at=excluded.observed_at,home_score=excluded.home_score,away_score=excluded.away_score,completed=excluded.completed,stats_state=CASE WHEN (warehouse_game_evidence.game_date<>excluded.game_date OR warehouse_game_evidence.home_score IS NOT excluded.home_score OR warehouse_game_evidence.away_score IS NOT excluded.away_score) THEN 'PENDING' ELSE warehouse_game_evidence.stats_state END,stats_attempted_at=CASE WHEN (warehouse_game_evidence.game_date<>excluded.game_date OR warehouse_game_evidence.home_score IS NOT excluded.home_score OR warehouse_game_evidence.away_score IS NOT excluded.away_score) THEN NULL ELSE warehouse_game_evidence.stats_attempted_at END,player_count=CASE WHEN (warehouse_game_evidence.game_date<>excluded.game_date OR warehouse_game_evidence.home_score IS NOT excluded.home_score OR warehouse_game_evidence.away_score IS NOT excluded.away_score) THEN 0 ELSE warehouse_game_evidence.player_count END WHERE excluded.observed_at>=warehouse_game_evidence.observed_at AND (warehouse_game_evidence.completed=0 OR excluded.completed=1) AND (warehouse_game_evidence.game_date<>excluded.game_date OR warehouse_game_evidence.completed<>excluded.completed OR warehouse_game_evidence.home_score IS NOT excluded.home_score OR warehouse_game_evidence.away_score IS NOT excluded.away_score)",e.eventId,e.league,e.sourceEventId,e.gameDate,e.source,e.sourceUrl,e.observedAt,e.home.score,e.away.score,e.completed?1:0)
 ];
}
export function playerStatements(event,feed,players,url,observedAt){
 if(!event.completed||!Array.isArray(players)||players.length===0||players.length>500||new Set(players.map(p=>p.athleteId)).size!==players.length)throw Error('INVALID_PLAYER_BATCH');
 if(players.some(p=>!p.athleteId||!p.name||!p.teamId||!p.stats||!Object.keys(p.stats).length||Object.values(p.stats).some(x=>typeof x!=='number'||!Number.isFinite(x))))throw Error('INVALID_PLAYER_STATS');
 const payload=j(players);
 if(Buffer.byteLength(payload)>500_000)throw Error('PLAYER_BATCH_TOO_LARGE');
 const sport=feed.path.split('/')[0];
 return [
  // Do not overwrite a current roster with an old game during historical backfill.
  stmt("INSERT INTO athletes(id,sport,league,full_name,metadata) SELECT json_extract(value,'$.athleteId'),?,?,json_extract(value,'$.name'),'{}' FROM json_each(?) WHERE 1 ON CONFLICT(id) DO NOTHING",sport,event.league,payload),
  stmt("INSERT INTO player_game_stats(athlete_id,event_id,stat_date,stats,source) SELECT json_extract(value,'$.athleteId'),?,?,json_extract(value,'$.stats'),? FROM json_each(?) WHERE 1 ON CONFLICT(athlete_id,event_id) DO UPDATE SET stat_date=excluded.stat_date,stats=excluded.stats WHERE player_game_stats.source=excluded.source AND (player_game_stats.stats<>excluded.stats OR player_game_stats.stat_date<>excluded.stat_date)",event.eventId,event.gameDate,feed.statSource,payload),
  stmt("INSERT INTO warehouse_player_evidence(event_id,athlete_id,team_id,source_id,source_url,observed_at) SELECT ?,json_extract(value,'$.athleteId'),json_extract(value,'$.teamId'),?,?,? FROM json_each(?) WHERE 1 ON CONFLICT(event_id,athlete_id) DO UPDATE SET team_id=excluded.team_id,source_url=excluded.source_url,observed_at=excluded.observed_at WHERE excluded.observed_at>=warehouse_player_evidence.observed_at AND warehouse_player_evidence.source_id=excluded.source_id AND warehouse_player_evidence.team_id<>excluded.team_id",event.eventId,feed.statSource,url,observedAt,payload),
  stmt("UPDATE warehouse_game_evidence SET stats_state='VERIFYING',stats_attempted_at=?,player_count=? WHERE event_id=? AND completed=1 AND (stats_attempted_at IS NULL OR stats_attempted_at<=?)",observedAt,players.length,event.eventId,observedAt)
 ];
}
export function pendingStatement(league,cutoff,limit=20){
 if(!Number.isInteger(limit)||limit<1||limit>40)throw Error('INVALID_PENDING_LIMIT');
 return stmt("SELECT g.event_id AS eventId,g.source_event_id AS sourceEventId,g.game_date AS gameDate,g.league,e.home_team_id AS homeId,e.away_team_id AS awayId,g.home_score AS homeScore,g.away_score AS awayScore FROM warehouse_game_evidence g JOIN events e ON e.id=g.event_id WHERE g.league=? AND g.completed=1 AND g.game_date>=? AND g.stats_state<>'COMPLETE' ORDER BY g.stats_attempted_at IS NOT NULL,g.stats_attempted_at,g.game_date DESC,g.event_id LIMIT ?",league,cutoff,limit);
}
export function readbackStatement(eventId,source){
 return stmt("SELECT p.athlete_id AS athleteId,p.stats,v.team_id AS teamId,p.stat_date AS gameDate FROM player_game_stats p JOIN warehouse_player_evidence v ON v.event_id=p.event_id AND v.athlete_id=p.athlete_id WHERE p.event_id=? AND p.source=? AND v.source_id=p.source ORDER BY p.athlete_id",eventId,source);
}
export function verifiedPlayers(rows,players,gameDate){
 if(!Array.isArray(rows)||rows.length!==players.length)return false;
 const expected=new Map(players.map(p=>[p.athleteId,p]));
 const seen=new Set();
 for(const row of rows){
  const p=expected.get(row.athleteId);
  if(!p||seen.has(row.athleteId)||row.teamId!==p.teamId||row.gameDate!==gameDate)return false;
  seen.add(row.athleteId);
  let actual;try{actual=JSON.parse(row.stats)}catch{return false;}
  if(!actual||Object.keys(actual).length!==Object.keys(p.stats).length||Object.entries(p.stats).some(([k,v])=>actual[k]!==v))return false;
 }
 return true;
}
export function completeStatement(eventId,at,playerCount){
 return stmt("UPDATE warehouse_game_evidence SET stats_state='COMPLETE' WHERE event_id=? AND stats_state='VERIFYING' AND stats_attempted_at=? AND player_count=?",eventId,at,playerCount);
}
export function stateStatement(eventId,state,at){
 if(!['PARTIAL','UNSUPPORTED_BOXSCORE','NO_PLAYER_STATS','FINAL_UNVERIFIED','IDENTITY_UNVERIFIED','SCORE_UNVERIFIED','SCORE_MISMATCH','FAILED','READBACK_MISMATCH'].includes(state))throw Error('INVALID_STATS_STATE');
 return stmt("UPDATE warehouse_game_evidence SET stats_state=?,stats_attempted_at=? WHERE event_id=? AND (stats_attempted_at IS NULL OR stats_attempted_at<=?)",state,at,eventId,at);
}
export function receiptStatement(run,league,day,at,status,discovered,persisted,rejected){
 return stmt("INSERT OR IGNORE INTO warehouse_day_receipts(run_id,league,game_date,observed_at,status,discovered,persisted,rejected) VALUES(?,?,?,?,?,?,?,?)",run,league,day,at,status,discovered,persisted,rejected);
}
