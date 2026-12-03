/** Operator-only data, public static shell. Credentials remain in the current tab. */
const css=String.raw`
:root{color-scheme:dark;font:14px system-ui,sans-serif;background:#0b111b;color:#e6edf5}
*{box-sizing:border-box}body{margin:0}main{max-width:1200px;margin:auto;padding:24px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
h1{font-size:27px;margin:8px 0}h2{font-size:17px;margin:0 0 14px}p{line-height:1.6}
.eyebrow{font-size:12px;color:#93a4bc;letter-spacing:.12em;text-transform:uppercase}.muted{color:#a5b4c6}
.panel{background:#111c2a;border:1px solid #2a394b;border-radius:10px;padding:18px;margin:16px 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px}
.stat{background:#0c1521;padding:14px;border:1px solid #2a394b;border-radius:8px}.stat strong{font-size:26px;display:block;margin-top:8px}
.controls{display:flex;gap:10px;flex-wrap:wrap;align-items:end}.controls label{display:grid;gap:6px;flex:1;min-width:135px}
input,select,button{font:inherit;color:inherit;background:#0c1521;border:1px solid #526478;border-radius:6px;padding:10px}
button{background:#165e54;border-color:#268c78;cursor:pointer;font-weight:600}button:disabled{opacity:.45;cursor:not-allowed}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #55d7bc;outline-offset:2px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;border-bottom:1px solid #2a394b;padding:10px;white-space:nowrap}th{font-size:12px;color:#a5b4c6}
.scroll{overflow-x:auto;max-height:430px}a{color:#7bd9cf}#message{min-height:22px;color:#f0c987}
#pattern-summary,#calibration-status,#prospective-status,#soccer-status,#health-status{white-space:pre-wrap}#profile-title{margin-top:12px}#research{white-space:pre-wrap;line-height:1.6}.hide,.controls label.hide{display:none}.chip{color:#e9c98c;border:1px solid #755f38;padding:6px 10px;border-radius:6px;font-size:12px}
`;
const js=String.raw`
'use strict';
const $=id=>document.getElementById(id);
const root='/api/operations/d1-pilot/';
let token='',selected=null,sequence=0,controller=null,prospectiveController=null,prospectiveSequence=0,soccerController=null,soccerSequence=0,soccerEvidence=null,healthController=null,healthSequence=0;
const sport=()=>$('sport').value;
const directory=()=>sport()==='cricket'?'cricket-history':sport()==='mlb'?'mlb-history':'player-directory';
for(let q=1;q<=4;q++)for(let b=1;b<=3;b++){const o=document.createElement('option');o.value='q'+q+'_bin'+b;o.textContent='Q'+q+' · '+(15-(b-1)*5)+'–'+(15-b*5)+' min remaining';$('interval').append(o)}
const nflMetrics=Array.from($('metric').options).map(o=>[o.value,o.textContent]);
const nflIntervals=Array.from($('interval').options).map(o=>[o.value,o.textContent]);
const mlbMetrics=[['b_h','Hits'],['b_hr','Home runs'],['b_total_bases','Total bases'],['b_pa','Plate appearances'],['b_ab','At bats'],['b_rbi','RBI'],['b_k','Batter strikeouts'],['b_w','Batter walks'],['b_d','Doubles'],['b_t','Triples'],['p_k','Pitcher strikeouts'],['p_h','Hits allowed'],['p_hr','Home runs allowed'],['p_bfp','Batters faced'],['p_w','Pitcher walks allowed'],['p_hbp','Hit batters']];
function options(id,items){$(id).replaceChildren();for(const [value,label] of items){const o=document.createElement('option');o.value=value;o.textContent=label;$(id).append(o)}}
const cricketMetrics=[['batter_runs','Batting runs'],['boundary_fours','Boundary fours'],['boundary_sixes','Boundary sixes'],['batting_delivery_events','Batting delivery events'],['bowler_wickets','Bowler wickets'],['legal_deliveries','Legal bowling deliveries'],['bowling_delivery_events','Bowling delivery events']];
const cricketIntervals=[['full_game','Full match'],['overs_1_6','Overs 1–6'],['overs_7_15','Overs 7–15'],['overs_16_20','Overs 16–20']];
function configureSport(){
 const mlb=sport()==='mlb',cricket=sport()==='cricket';
 options('metric',cricket?cricketMetrics:mlb?mlbMetrics:nflMetrics);
 options('interval',cricket?cricketIntervals:mlb?[['full_game','Full game'],...Array.from({length:9},(_,i)=>['inning_'+(i+1),'Inning '+(i+1)]),['extra','Extra innings']]:nflIntervals);
 $('threshold').disabled=mlb||cricket;
 $('threshold-label').classList.toggle('hide',mlb||cricket);
 $('cricket-league').disabled=!cricket;$('cricket-league-label').classList.toggle('hide',!cricket);
 $('search').value='';
 $('search').placeholder=cricket?'Cricsheet name, team or ID':mlb?'Retrosheet player ID or team code':'Search NFL players';
 text('search-label',cricket?'Search latest recorded cricket name, team or ID':mlb?'Search Retrosheet ID prefix or last recorded team code':'Search recorded player name, team code or source ID');
 text('game-label',cricket?'Cricket matches':mlb?'MLB games':'NFL games');
 text('coverage-note',cricket?'Stored verified IPL and MLC records only. Historical backfill is incomplete; no current roster or live feed.':mlb?'Stored verified Retrosheet history through the 2025 season only. Name directory and current rosters are not available.':'Only stored verified NFL rows are counted. Historical backfill is incomplete.');
}
function text(id,v){$(id).textContent=v===null||v===undefined?'Unavailable':String(v)}
function clearData(){clearHealth();clearSoccer();clearProspective();clearCalibration();selected=null;$('rows').replaceChildren();$('profile').classList.add('hide');for(const k of ['games','players','records','range'])text(k,'—');text('profile-title','Select a recorded player');text('research','');clearPattern();$('run').disabled=true}
const soccerLeagues=[['EPL','Premier League'],['BUNDESLIGA','Bundesliga'],['LALIGA','La Liga'],['SERIE_A','Serie A'],['LIGUE_1','Ligue 1']];
const soccerTargets=[['full_time','Full time'],['half_time','First half'],['second_half','Second half'],['halftime_conditional_full_time','Final result given halftime score']];
function clearHealth(){
 if(healthController)healthController.abort();healthSequence++;
 $('health-refresh').disabled=true;$('health-rows').replaceChildren();
 text('health-status','Connect to load operational evidence.');
}
async function loadHealth(){
 if(!token)return;
 if(healthController)healthController.abort();
 healthController=new AbortController();
 const scope={id:++healthSequence,signal:healthController.signal},current=()=>scope.id===healthSequence&&!scope.signal.aborted;
 $('health-refresh').disabled=true;$('health-rows').replaceChildren();text('health-status','Reading latest operations receipt…');
 try{
  const d=await get('source-health',scope);if(!current())return;
  const r=d.receipt;
  if(!r){text('health-status',d.status.replace(/_/g,' ').toLowerCase()+'. '+d.warning);return}
  const names={nfl_full:'NFL full game',nfl_clock:'NFL clock',mlb_full:'MLB full game',mlb_innings:'MLB innings',soccer:'Soccer',cricket:'Cricket',prospective_nfl:'NFL prospective',capacity:'Capacity audit'};
  const display=v=>v===null||v===undefined?'—':String(v);
  for(const [key,label] of Object.entries(names)){
   const w=r.workflows[key],l=r.lanes[key],tr=document.createElement('tr');
   const age=w.lastSuccessAgeHours===null?'—':w.lastSuccessAgeHours.toFixed(1)+' h'+(w.successStale?' · stale':'');
   for(const v of [label,w.status.replace(/_/g,' ').toLowerCase()+(w.latest?.evidenceKind==='NFL_RELEASE_TIMELINE_CATCHUP'?' · release catch-up':''),display(w.latest?.runId),age,display(l?.games),display(l?.declaredRows),display(l?.newestGame),l?.gameAgeDays===null||l?.gameAgeDays===undefined?'—':l.gameAgeDays+' d',l?.status?.replace(/_/g,' ').toLowerCase()??'Not applicable']){
    const td=document.createElement('td');td.textContent=String(v);tr.append(td)
   }
   $('health-rows').append(tr);
  }
  text('health-status',[r.result.replace(/_/g,' ').toLowerCase()+' · completed '+r.finishedAt+(d.receiptStale?' · stale receipt (older than 36 hours)':''),
    'Receipt '+r.receiptSha.slice(0,12)+'… · run '+r.runId,
    d.warning].join('\n'));
 }catch(e){if(current())text('health-status','Operations evidence unavailable: '+(e instanceof Error?e.message:'Request failed'))}
 finally{if(current())$('health-refresh').disabled=!token}
}
$('health-refresh').addEventListener('click',()=>{if(token)loadHealth()});
function clearSoccer(){
 if(soccerController)soccerController.abort();
 soccerSequence++;soccerEvidence=null;
 $('soccer-refresh').disabled=true;$('soccer-league').disabled=true;
 $('soccer-coverage').replaceChildren();$('soccer-results').replaceChildren();
 for(const id of ['soccer-stored','soccer-halves','soccer-source','soccer-source-date'])text(id,'—');
 text('soccer-status','Connect to load historical soccer evidence.');
}
function soccerRow(id,values){
 const tr=document.createElement('tr');
 for(const v of values){const td=document.createElement('td');td.textContent=String(v??'—');tr.append(td)}
 $(id).append(tr);
}
function renderSoccer(){
 if(!soccerEvidence)return;
 const d=soccerEvidence,r=d.receipt,s=d.stored;
 const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(4):'—';
 const n=v=>typeof v==='number'?v.toLocaleString():'—';
 const pct=v=>typeof v==='number'?(100*v).toFixed(1)+'%':'—';
 $('soccer-coverage').replaceChildren();$('soccer-results').replaceChildren();
 text('soccer-stored',n(s.storedMatches));text('soccer-halves',n(s.storedHalftime));
 text('soccer-source',n(r?.sourceMatches));text('soccer-source-date',r?.latestSourceGame??'—');
 for(const [code,label] of soccerLeagues){
  const x=s.leagues?.[code],y=r?.sourceByLeague?.[code];
  soccerRow('soccer-coverage',[label,n(x?.matches),n(x?.halftime),x?.newest,n(y?.matches),n(y?.halftime)]);
 }
 if(r){
  const league=$('soccer-league').value;
  for(const [key,label] of soccerTargets){
   const t=r.targets[key],m=league==='all'?t.overall:t.byLeague[league];
   soccerRow('soccer-results',[label,key==='halftime_conditional_full_time'?'At observed halftime':'Pregame replay',n(m.evaluated),pct(m.coverage),
     f(m.models.team_goals.multiclassBrier),f(m.models.league_goals.multiclassBrier),f(m.models.league_frequency.multiclassBrier),
     f(m.models.team_goals.logLoss),f(m.models.team_goals.classwiseEce),m.status.replace(/_/g,' ').toLowerCase()]);
  }
 }
 const notes=['Warehouse: '+s.status.replace(/_/g,' ').toLowerCase()+' · UTC dates '+s.cutoff+' to before '+s.before,
  'Calibration: '+d.status.replace(/_/g,' ').toLowerCase()];
 if(r)notes.push('Replay completed '+r.finishedAt+' · source dates '+r.cutoff+' to before '+r.before+' · newest source '+r.latestSourceGame+' ('+d.sourceAgeDays+' days old).',
    'Receipt '+r.receiptSha.slice(0,12)+'… · run '+r.runId);
 notes.push(d.warning);
 text('soccer-status',notes.join('\n'));
 $('soccer-league').disabled=!r;
}
async function loadSoccer(){
 if(!token)return;
 if(soccerController)soccerController.abort();
 soccerController=new AbortController();
 const scope={id:++soccerSequence,signal:soccerController.signal};
 const current=()=>scope.id===soccerSequence&&!scope.signal.aborted;
 soccerEvidence=null;$('soccer-refresh').disabled=true;$('soccer-league').disabled=true;
 $('soccer-coverage').replaceChildren();$('soccer-results').replaceChildren();
 for(const id of ['soccer-stored','soccer-halves','soccer-source','soccer-source-date'])text(id,'—');
 text('soccer-status','Reading stored soccer coverage and calibration evidence…');
 try{
  const d=await get('soccer-intelligence',scope);
  if(!current())return;
  soccerEvidence=d;renderSoccer();
 }catch(e){if(current())text('soccer-status','Soccer evidence unavailable: '+(e instanceof Error?e.message:'Request failed'))}
 finally{if(current())$('soccer-refresh').disabled=!token}
}
$('soccer-refresh').addEventListener('click',()=>{if(token)loadSoccer()});
$('soccer-league').addEventListener('change',renderSoccer);
function clearProspective(){
 if(prospectiveController)prospectiveController.abort();
 prospectiveSequence++;
 $('prospective-refresh').disabled=true;
 for(const id of ['prospective-locked','prospective-evaluated','prospective-awaiting','prospective-revisions'])text(id,'—');
 $('prospective-rows').replaceChildren();
 text('prospective-status','Connect to load stored prospective evidence.');
}
async function loadProspective(){
 if(!token)return;
 if(prospectiveController)prospectiveController.abort();
 prospectiveController=new AbortController();
 const scope={id:++prospectiveSequence,signal:prospectiveController.signal};
 const current=()=>scope.id===prospectiveSequence&&!scope.signal.aborted;
 $('prospective-refresh').disabled=true;
 $('prospective-rows').replaceChildren();
 for(const id of ['prospective-locked','prospective-evaluated','prospective-awaiting','prospective-revisions'])text(id,'—');
 text('prospective-status','Reading latest completed collection receipt…');
 try{
  const d=await get('prospective-calibration',scope);
  if(!current())return;
  const r=d.receipt;
  if(!r){text('prospective-status',d.status.replace(/_/g,' ').toLowerCase()+'. '+d.warning);return}
  const a=r.accuracy;
  text('prospective-locked',r.lockedTotal.toLocaleString());
  text('prospective-evaluated',a.evaluatedGames.toLocaleString());
  text('prospective-awaiting',(r.unscored.AWAITING_RESULT??0).toLocaleString());
  text('prospective-revisions',r.outcomeRevisions.toLocaleString());
  const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(4):'—';
  const cohorts=[['Elo research (source reported)',a,a.model],['Historical baseline (source reported)',a,a.baseline]];
  if(r.reconciliation){const x=r.reconciliation.accuracy;cohorts.push(['Elo research (scoreboard matched)',x,x.model],['Historical baseline (scoreboard matched)',x,x.baseline])}
  for(const [label,c,m] of cohorts){
   const tr=document.createElement('tr');
   for(const v of [label,c.evaluatedGames.toLocaleString(),f(m.multiclass_brier),f(m.log_loss)]){const td=document.createElement('td');td.textContent=String(v);tr.append(td)}
   $('prospective-rows').append(tr);
  }
  const excluded=Object.entries(r.unscored).map(([k,v])=>k.replace(/_/g,' ').toLowerCase()+': '+v).join(' · ');
  text('prospective-status',[
   'Completed: '+r.finishedAt+' · source fetched '+r.sourceFetchedAt,
   (d.collectionEvidenceStale?'Stale collection evidence (older than 36 hours). ':'')+'Historical training through '+r.historyThrough+' · '+r.historyGames+' games',
   a.status.replace(/_/g,' ').toLowerCase()+' · 100-game descriptive review threshold',
   'Unscored: '+(excluded||'None')+' · outcomes: '+Object.entries(a.outcomes).map(([k,v])=>k+': '+v).join(' / '),
   'Minimum scheduled lead: '+r.minimumLockLeadMinutes+' minutes. Receipt: '+r.receiptSha.slice(0,12)+'… · run '+r.runId,
   r.reconciliation?'Scoreboard cross-check: '+r.reconciliation.matched+' of '+r.reconciliation.eligible+' source-evaluated games · '+r.reconciliation.status.replace(/_/g,' ').toLowerCase()+' · '+Object.entries(r.reconciliation.counts).map(([k,v])=>k.replace(/_/g,' ').toLowerCase()+': '+v).join(' / '):'Scoreboard cross-check not recorded in this older receipt.',
   d.warning
  ].join('\n'));
 }catch(e){if(current())text('prospective-status','Prospective evidence unavailable: '+(e instanceof Error?e.message:'Request failed'))}
 finally{if(current())$('prospective-refresh').disabled=!token}
}
$('prospective-refresh').addEventListener('click',()=>{if(token)loadProspective()});
let calibrationController=null,calibrationSequence=0,calibrationEvidence=null;
function clearCalibration(){
 if(calibrationController)calibrationController.abort();calibrationSequence++;calibrationEvidence=null;
 $('calibration-rows').replaceChildren();text('calibration-status','Connect to load stored calibration evidence.');
 $('calibration-refresh').disabled=true;$('calibration-cricket-cohort').disabled=true;
}
function renderCalibration(){
 if(!calibrationEvidence)return;
 const d=calibrationEvidence;
 $('calibration-rows').replaceChildren();
 const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(4):'—';
 const notes=[];
 const selected=$('calibration-cricket-cohort').value;
 for(const [sport,report] of Object.entries(d.reports)){
  const r=report.receipt;
  if(!r){notes.push(sport.toUpperCase()+': '+report.status.replace(/_/g,' ').toLowerCase());continue}
  notes.push(sport.toUpperCase()+': evaluated '+r.finished_at+' · '+r.source_games.toLocaleString()+' source games · '+r.cutoff+' to before '+r.before+' · '+r.result.replace(/_/g,' ').toLowerCase()+(sport==='cricket'?' · newest source '+r.latest_source_game+' · '+r.attribution:''));
  for(const [metric,overall] of Object.entries(r.metrics)){
   const m=sport==='cricket'&&selected!=='all'?overall.by_league[selected]:overall;
   const tr=document.createElement('tr');
   const base=sport==='nfl'?m.models.neutral:m.models.population;
   const target=sport==='cricket'?metric.replace(/_/g,' ')+' > '+overall.threshold:metric.replace(/_/g,' ');
   const skill=typeof base.brier==='number'&&base.brier>0&&typeof m.models.population_shrunk?.brier==='number'?((1-m.models.population_shrunk.brier/base.brier)*100).toFixed(1)+'%':'—';
   const values=[sport.toUpperCase(),sport==='cricket'?(selected==='all'?'IPL + MLC':selected):'Overall',target,m.evaluations.toLocaleString(),m.games.toLocaleString(),m.coverage===null?'—':(100*m.coverage).toFixed(1)+'%',f(m.models.personal.brier),f(m.models.smoothed.brier),f(base.brier),f(m.models.population_shrunk?.brier),skill,f(m.models.personal.ece),m.status.replace(/_/g,' ').toLowerCase()];
   for(const v of values){const td=document.createElement('td');td.textContent=String(v);tr.append(td)}
   $('calibration-rows').append(tr);
  }
 }
 $('calibration-cricket-cohort').disabled=!d.reports.cricket?.receipt;
 text('calibration-status',notes.join('\n')+'\n'+d.warning);
}
async function loadCalibration(){
 if(!token)return;
 if(calibrationController)calibrationController.abort();
 calibrationController=new AbortController();
 const scope={id:++calibrationSequence,signal:calibrationController.signal},current=()=>scope.id===calibrationSequence&&!scope.signal.aborted;
 calibrationEvidence=null;$('calibration-cricket-cohort').disabled=true;$('calibration-refresh').disabled=true;
 $('calibration-rows').replaceChildren();text('calibration-status','Reading stored calibration receipts…');
 try{
  const d=await get('calibration',scope);if(!current())return;
  calibrationEvidence=d;renderCalibration();
 }catch(e){if(current())text('calibration-status','Calibration evidence unavailable: '+(e instanceof Error?e.message:'Request failed'))}
 finally{if(current())$('calibration-refresh').disabled=!token}
}
$('calibration-refresh').addEventListener('click',()=>{if(token)loadCalibration()});
$('calibration-cricket-cohort').addEventListener('change',renderCalibration);
function clearPattern(){text('pattern-summary','');$('pattern-rows').replaceChildren();$('pattern-panel').classList.add('hide')}
function showPattern(p){
 clearPattern();
 text('checkpoint-label','Elapsed clock');
 text('pattern-explanation','Cumulative values at each five-minute game-clock checkpoint, using the same reconciled sample at every interval. These are observed distributions, not forecast ranges.');
 if(!p||!Array.isArray(p.checkpoints))return;
 $('pattern-panel').classList.remove('hide');
 const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(2):'—';
 text('pattern-summary',p.matchedTimelineGames+' matched timelines / '+p.eligibleRecordedGames+' recorded games · '+p.status.replace(/_/g,' ').toLowerCase()+'\n'+
   'Matched sample dates: '+(p.oldestMatchedDate??'Unavailable')+' to '+(p.newestMatchedDate??'Unavailable')+'\n'+
   'Regulation mean: '+f(p.regulationTotal.mean)+' · Overtime increment mean: '+f(p.overtimeIncrement.mean)+' · Paired full-game mean: '+f(p.pairedFullGame.mean)+'\n'+p.warning);
 for(const point of p.checkpoints){
  const tr=document.createElement('tr'),s=point.cumulative;
  for(const v of [point.elapsedMinutes+' min',s.n,f(point.intervalIncrement.mean),f(s.mean),f(s.p10),f(s.median),f(s.p90)]){
   const td=document.createElement('td');td.textContent=String(v);tr.append(td)
  }
  $('pattern-rows').append(tr)
 }
}
function showMlbPattern(d){
 clearPattern();
 $('pattern-panel').classList.remove('hide');
 text('checkpoint-label','Inning');
 text('pattern-explanation','Cumulative inning statistics from the same verified game cohort. Extra innings are reported separately. Zero increments do not establish participation.');
 const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(2):'—';
 text('pattern-summary',d.matchedInningGames+' matched inning timelines / '+d.roleEligibleGames+' role-eligible recorded games. '+(d.inningsAvailable?'':'Inning warehouse not yet initialized. ')+'Paired full-game mean: '+f(d.pairedFullGame.mean)+' · Extra innings increment mean: '+f(d.extraInningsIncrement.mean));
 for(const point of d.checkpoints){
  const tr=document.createElement('tr'),s=point.cumulative;
  for(const v of [point.inning,s.n,f(point.increment.mean),f(s.mean),f(s.p10),f(s.median),f(s.p90)]){const td=document.createElement('td');td.textContent=String(v);tr.append(td)}
  $('pattern-rows').append(tr)
 }
}
function start(){if(controller)controller.abort();controller=new AbortController();return {id:++sequence,signal:controller.signal}}
function active(x){return x.id===sequence&&!x.signal.aborted}
async function get(path,scope){
 if(!token)throw Error('Enter your existing pilot operator token.');
 const response=await fetch(root+path,{headers:{Authorization:'Bearer '+token},cache:'no-store',signal:scope.signal,redirect:'error'});
 const data=await response.json();
 if(!response.ok||data.ok!==true)throw Error(data.reason||'History unavailable');
 if(data.forecastAuthorized!==false||data.productionPrimary!==false)throw Error('Unexpected data provenance');
 return data;
}
function error(e,s){if(active(s))text('message',e instanceof Error?e.message:'Request failed')}
async function loadSummary(){
 const scope=start();$('search-button').disabled=true;clearData();
 if(token.length<32){token='';text('message','Enter a valid pilot operator token.');return}
 text('message','Reading verified stored records…');
 try{const d=await get(directory()+'?mode=summary',scope);if(!active(scope))return;
 text('games',d.verifiedGamesWithPlayerRows.toLocaleString());text('players',d.uniquePlayers.toLocaleString());text('records',d.playerGameRows.toLocaleString());text('range',d.oldest&&d.newest?d.oldest+' to '+d.newest:'No recorded games');
 $('search-button').disabled=false;$('calibration-refresh').disabled=false;loadCalibration();loadProspective();loadSoccer();loadHealth();text('message',sport()==='cricket'?'Connected to verified historical cricket records.':sport()==='mlb'?'Connected to verified historical MLB records. Incomplete backfill; no current-season feed.':'Connected to verified NFL history. Backfill is incomplete.');
 }catch(e){error(e,scope);if(active(scope)&&['UNAUTHORIZED','AUTH_NOT_CONFIGURED'].includes(e.message))token=''}
}
$('connect').addEventListener('submit',async e=>{
 e.preventDefault();token=$('token').value.trim();$('token').value='';await loadSummary()
});
$('sport').addEventListener('change',()=>{start();configureSport();clearData();$('search-button').disabled=true;if(token)loadSummary();else text('message','Connect to load actual records.')});
$('disconnect').addEventListener('click',()=>{start();token='';$('token').value='';$('search').value='';$('search-button').disabled=true;clearData();text('message','Disconnected. Token cleared from this tab.')});
$('lookup').addEventListener('submit',async e=>{
 e.preventDefault();const scope=start();const q=$('search').value.trim();selected=null;$('rows').replaceChildren();$('profile').classList.add('hide');clearPattern();$('run').disabled=true;
 text('message','Searching verified player directory…');
 try{const d=await get(directory()+'?mode=search&q='+encodeURIComponent(q),scope);if(!active(scope))return;
 for(const p of d.players){const tr=document.createElement('tr');const cell=document.createElement('td');const b=document.createElement('button');b.type='button';b.textContent=p.name||p.id;b.addEventListener('click',()=>{start();selected=p;clearPattern();$('profile').classList.remove('hide');text('profile-title',p.name||p.id);text('profile-meta',[p.lastRecordedTeam,p.lastRecordedPosition,p.recordedGames+' recorded games','Last recorded '+p.latestGame].filter(Boolean).join(' · '));text('research','Choose a statistic and run the historical review.');$('run').disabled=false;text('message','Player selected. Last recorded team is not a verified current roster.');});cell.append(b);tr.append(cell);
 for(const v of [p.lastRecordedTeam,p.lastRecordedPosition,p.recordedGames,p.latestGame]){const td=document.createElement('td');td.textContent=v??'Unavailable';tr.append(td)}$('rows').append(tr)}
 text('message',d.players.length?d.players.length+' matching recorded players'+(d.mayHaveMore?' (refine search for more).':'.'):'No matching stored players.');
 }catch(e){error(e,scope)}
});
$('profile').addEventListener('submit',async e=>{
 e.preventDefault();if(!selected)return;const scope=start();clearPattern();text('research','Loading recorded history…');
 const q=new URLSearchParams({player_id:selected.id,metric:$('metric').value,interval:$('interval').value,window:$('window').value,retention_days:$('retention').value,pattern:'1'});
 if(sport()==='nfl'&&$('threshold').value.trim())q.set('line',$('threshold').value.trim());
 if(sport()!=='nfl')q.set('mode','history');
 if(sport()==='cricket')q.set('league',$('cricket-league').value);
 try{const d=await get((sport()==='cricket'?'cricket-history':sport()==='mlb'?'mlb-history':'player-history-research')+'?'+q,scope);if(!active(scope))return;
 const f=v=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(2):'Unavailable';
 const pct=v=>typeof v==='number'&&Number.isFinite(v)?(100*v).toFixed(1)+'%':'Unavailable';
 if(sport()==='cricket'){
 const s=d.distribution;
 text('research',['Observed samples: '+d.observedGames+' / '+d.roleEligibleGames+' role-eligible matches · Coverage: '+pct(d.coverage),'Recorded matches: '+d.recordedGames+' · Missing role: '+d.roleExcludedGames+' · Missing selected phase: '+d.missingMetricGames,'Mean: '+f(s.mean)+' · Median: '+f(s.median)+' · Observed range: '+f(s.min)+' to '+f(s.max),d.warning,d.attribution].join('\n'));
 $('pattern-panel').classList.remove('hide');
 text('checkpoint-label','Observed phase');
 text('pattern-explanation','Separate observed phase cohorts, not cumulative statistics. Missing phases are excluded.');
 text('pattern-summary',d.sampleStatus.replace(/_/g,' ').toLowerCase()+' · '+d.roleEligibleGames+' observed-role matches. Each phase uses its own sample count.');
 for(const point of d.phases){const s=point.distribution;const tr=document.createElement('tr');
 for(const v of [point.phase.replace(/_/g,' '),s.n,'—',f(s.mean),f(s.p10),f(s.median),f(s.p90)]){const td=document.createElement('td');td.textContent=String(v);tr.append(td)}
 $('pattern-rows').append(tr)}
 text('message','Historical cricket review complete. No live forecast authorized.');return;
 }
 if(sport()==='mlb'){
 const s=d.distribution;
 text('research',['Recorded metric samples: '+d.observedGames+' / '+d.roleEligibleGames+' role-eligible games · Coverage: '+pct(d.coverage),'Recorded games: '+d.recordedGames+' · Excluded non-role games: '+d.roleExcludedGames,'Mean: '+f(s.mean)+' · Median: '+f(s.median)+' · Observed range: '+f(s.min)+' to '+f(s.max),d.roleBasis.replace(/_/g,' ').toLowerCase(),d.warning,d.source].join('\n'));
 showMlbPattern(d);text('message','Historical MLB review complete. No live forecast authorized.');return;
 }
 const counts=d.exactHistoricalCounts;
 const sim=d.simulation;
 const recent=d.recentRecordedWindows;
 const recentLine=(label,w)=>!w?label+': unavailable':label+': '+w.observedGames+'/'+w.requested+' recorded metric samples'+(w.complete?' · mean '+f(w.mean)+(w.aboveThreshold===null?'':' · '+w.aboveThreshold+' above / '+w.belowThreshold+' below / '+w.equalThreshold+' equal'):' · summary withheld; missing rows or unverified boundary')+' · values '+w.records.map(r=>r.date+': '+(r.value??'missing')).join(', ');

 text('research',[
  'Recorded metric samples: '+d.observedGames+' / '+d.eligibleRecordedGames+' · Coverage: '+pct(d.coverage),
  'Mean: '+f(d.mean)+' · Observed range: '+f(d.sampleMinimum)+' to '+f(d.sampleMaximum),
  'Latest recorded date: '+(d.latestRecordedDate??'Unavailable'),
  recentLine('Last 5 recorded games',recent?.last5),recentLine('Last 10 recorded games',recent?.last10),
  'Choose a 20- or 50-game window for recent-window boundary review. Stored games are not a certified complete schedule.',
  counts?'Historical threshold counts: '+counts.above+' above / '+counts.below+' below / '+counts.equal+' equal':'No threshold comparison requested.',
  sim?'Empirical resampling: '+pct(sim.simulatedOverRate)+' above among non-ties; '+sim.runs+' trials. Research only.':'Resampling unavailable: '+(d.reasons||[]).join(', '),
  d.warning,'Time basis: game clock, not individual playing time. Source: '+d.source
 ].join('\n'));
 showPattern(d.performancePattern);
 text('message','Historical review complete. No live forecast authorized.');
 }catch(e){error(e,scope);if(active(scope))text('research','Unavailable. No fallback statistics are substituted.')}
});
for(const id of ['metric','interval','window','retention','threshold','cricket-league'])$(id).addEventListener('change',()=>{if(!selected)return;start();clearPattern();text('research','Review history to apply the updated selection.')});
configureSport();
`;
const html=String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EdgeForce | Player Intelligence</title><link rel="stylesheet" href="/player-intelligence/style.css"></head><body><main>
<header><div><div class="eyebrow">EdgeForce / Historical intelligence</div><h1>Player Intelligence</h1><div class="muted">Verified NFL, MLB &amp; cricket warehouse · Operator research</div></div><span class="chip">No live forecast authorization</span></header>
<section class="panel"><h2>Connect to stored history</h2><p class="muted">Use your existing pilot operator token. It stays in this tab's memory and is sent only to this same-origin, authenticated read endpoint. No token is stored in browser storage.</p><form id="connect" class="controls"><label>Sport<select id="sport"><option value="nfl">NFL</option><option value="mlb">MLB historical</option><option value="cricket">Cricket historical</option></select></label><label>Operator token<input id="token" type="password" autocomplete="off" required minlength="32"></label><button type="submit">Connect</button><button id="disconnect" type="button">Disconnect</button></form><p id="message" role="status" aria-live="polite">Connect to load actual records.</p></section>
<section class="panel"><h2>Verified stored coverage</h2><div class="grid"><div class="stat"><span id="game-label">NFL games</span><strong id="games">—</strong></div><div class="stat">Players<strong id="players">—</strong></div><div class="stat">Player-game records<strong id="records">—</strong></div><div class="stat">Recorded dates<p id="range">—</p></div></div><p id="coverage-note" class="muted">Only stored verified NFL rows are counted. Historical backfill is incomplete.</p></section>
<section class="panel"><header><h2>Historical source health</h2><button id="health-refresh" type="button" disabled>Refresh operations evidence</button></header><p class="muted">Last observed collection jobs and stored historical coverage. These are distinct from live feed freshness.</p><p id="health-status" role="status" aria-live="polite">Connect to load operational evidence.</p><div class="scroll"><table><thead><tr><th>Lane</th><th>Collection status</th><th>Latest run</th><th>Last success age at audit</th><th>Stored games</th><th>Declared player rows</th><th>Newest stored game</th><th>Game age at audit</th><th>Coverage status</th></tr></thead><tbody id="health-rows"></tbody></table></div></section><section class="panel"><header><h2>Prospective NFL accuracy</h2><button id="prospective-refresh" type="button" disabled>Refresh prospective evidence</button></header><p class="muted">Previously locked research estimates compared against later source-reported outcomes. No individual estimates, picks or market prices shown.</p><div class="grid"><div class="stat">Locked estimates<strong id="prospective-locked">—</strong></div><div class="stat">Evaluated games<strong id="prospective-evaluated">—</strong></div><div class="stat">Awaiting result<strong id="prospective-awaiting">—</strong></div><div class="stat">Outcome revisions<strong id="prospective-revisions">—</strong></div></div><p id="prospective-status" role="status" aria-live="polite">Connect to load stored prospective evidence.</p><div class="scroll"><table><thead><tr><th>Research method</th><th>Games evaluated</th><th>Three-class Brier (0–2)</th><th>Log loss</th></tr></thead><tbody id="prospective-rows"></tbody></table></div></section><section class="panel"><header><h2>Soccer historical intelligence</h2><button id="soccer-refresh" type="button" disabled>Refresh soccer evidence</button></header><p class="muted">Stored historical match results are separate from source replay coverage. No live scores or individual player data.</p><div class="grid"><div class="stat">Stored matches<strong id="soccer-stored">—</strong></div><div class="stat">Stored halftime records<strong id="soccer-halves">—</strong></div><div class="stat">Replay source matches<strong id="soccer-source">—</strong></div><div class="stat">Newest replay source date<p id="soccer-source-date">—</p></div></div><p id="soccer-status" role="status" aria-live="polite">Connect to load historical soccer evidence.</p><div class="scroll"><table><thead><tr><th>League</th><th>Stored matches</th><th>Stored halftime</th><th>Newest stored date</th><th>Replay source matches</th><th>Replay source halftime</th></tr></thead><tbody id="soccer-coverage"></tbody></table></div><h2>Historical outcome calibration</h2><div class="controls"><label>Evaluation cohort<select id="soccer-league" disabled><option value="all">All five leagues</option><option value="EPL">Premier League</option><option value="BUNDESLIGA">Bundesliga</option><option value="LALIGA">La Liga</option><option value="SERIE_A">Serie A</option><option value="LIGUE_1">Ligue 1</option></select></label></div><p class="muted">Three-class Brier (0–2), lower is better within a target. Halftime-conditioned replay is not a pregame result.</p><div class="scroll"><table><thead><tr><th>Target</th><th>Timing</th><th>Evaluations</th><th>Observed coverage</th><th>Team goals Brier</th><th>League goals Brier</th><th>League frequency Brier</th><th>Team log loss</th><th>Team classwise ECE</th><th>Research status</th></tr></thead><tbody id="soccer-results"></tbody></table></div><p class="muted">Source: <a href="https://github.com/openfootball/football.json" rel="noreferrer">Openfootball</a> · <a href="https://creativecommons.org/publicdomain/zero/1.0/" rel="noreferrer">CC0</a>.</p></section><section class="panel"><header><h2>Historical calibration evidence</h2><button id="calibration-refresh" type="button" disabled>Refresh evidence</button></header><p class="muted">Binary Brier (0–1), lower is better. NFL uses a neutral baseline; MLB and cricket use strictly prior population baselines. Cricket thresholds are fixed statistical benchmarks conditioned on observed roles and phases, not market lines. Positive blended skill means lower Brier than the matched population baseline. Compare only within a target and cohort.</p><div class="controls"><label>Cricket calibration cohort<select id="calibration-cricket-cohort" disabled><option value="all">IPL + MLC</option><option value="IPL">IPL</option><option value="MLC">MLC</option></select></label></div><p id="calibration-status" role="status" aria-live="polite">Connect to load stored calibration evidence.</p><div class="scroll"><table><thead><tr><th>Sport</th><th>Cohort</th><th>Target</th><th>Evaluations</th><th>Games</th><th>Observed coverage</th><th>Personal Brier</th><th>Smoothed Brier</th><th>Baseline Brier</th><th>Population-shrunk Brier</th><th>Blended Brier skill</th><th>Personal ECE</th><th>Research status</th></tr></thead><tbody id="calibration-rows"></tbody></table></div></section><section class="panel"><h2>Player directory</h2><form class="controls" id="lookup"><label><span id="search-label">Search recorded player name, team code or source ID</span><input id="search" minlength="2" maxlength="64" required placeholder="Search NFL players"></label><button id="search-button" type="submit" disabled>Search</button></form><div class="scroll"><table><thead><tr><th>Player</th><th>Last recorded team</th><th>Position</th><th>Recorded games</th><th>Latest game</th></tr></thead><tbody id="rows"></tbody></table></div></section>
<form class="panel hide" id="profile"><h2 id="profile-title">Select a recorded player</h2><p id="profile-meta" class="muted"></p><div class="controls"><label id="cricket-league-label" class="hide">Cricket competition<select id="cricket-league" disabled><option value="all">IPL and MLC</option><option value="IPL">IPL</option><option value="MLC">MLC</option></select></label><label>Statistic<select id="metric"><option value="passing_yards">Passing yards</option><option value="rushing_yards">Rushing yards</option><option value="receiving_yards">Receiving yards</option><option value="receptions">Receptions</option><option value="passing_tds">Passing touchdowns</option><option value="rushing_tds">Rushing touchdowns</option><option value="receiving_tds">Receiving touchdowns</option></select></label>
<label>Game interval<select id="interval"><option value="full_game">Full game</option><option value="q1">First quarter</option><option value="q2">Second quarter</option><option value="q3">Third quarter</option><option value="q4">Fourth quarter</option><option value="first_half">First half</option><option value="second_half">Second half</option><option value="regulation">Regulation</option><option value="overtime">Overtime</option></select></label>
<label>Recent games<select id="window"><option>5</option><option>10</option><option selected>20</option><option>50</option></select></label><label>Lookback days<select id="retention"><option>365</option><option selected>730</option></select></label><label id="threshold-label">Optional research threshold<input id="threshold" type="number" step="0.0001"></label><button id="run" type="submit" disabled>Review history</button></div><p id="research" role="status" aria-live="polite"></p><section id="pattern-panel" class="hide"><h2>Historical performance checkpoints</h2><p id="pattern-explanation" class="muted"></p><p id="pattern-summary" role="status" aria-live="polite"></p><div class="scroll"><table><thead><tr><th id="checkpoint-label">Elapsed clock</th><th>Games</th><th>Interval mean</th><th>Cumulative mean</th><th>10th percentile</th><th>Median</th><th>90th percentile</th></tr></thead><tbody id="pattern-rows"></tbody></table></div></section></form>
<footer class="muted">NFL data: nflverse / nflfastR; schedule data maintained by Lee Sharpe / nfldata. Normalized by EdgeForce. <a href="https://creativecommons.org/licenses/by/4.0/" rel="noreferrer">CC BY 4.0</a>. This is descriptive historical research, not a current roster, injury report, or calibrated predictive model.<p>MLB: The information used here was obtained free of charge from and is copyrighted by Retrosheet. Interested parties may contact Retrosheet at 20 Sunset Rd., Newark, DE 19711. <a href="https://www.retrosheet.org/" rel="noreferrer">Retrosheet</a>.</p></footer></main><script src="/player-intelligence/app.js" defer></script></body></html>`;
export function playerIntelligenceAsset(request:Request):Response{
 const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"};
 if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
 const path=new URL(request.url).pathname;
 if(path==='/player-intelligence/style.css')return new Response(css,{headers:{...headers,'Content-Type':'text/css; charset=utf-8'}});
 if(path==='/player-intelligence/app.js')return new Response(js,{headers:{...headers,'Content-Type':'text/javascript; charset=utf-8'}});
 if(path==='/player-intelligence')return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
 return new Response(null,{status:404,headers});
}
