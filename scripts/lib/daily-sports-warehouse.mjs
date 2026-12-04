// V202: portable, bounded sports history primitives. No market/betting outputs.
export const PILOT_DB='a0a52a55-0e2e-42c5-b9c0-a2bc906bb32a';
export const HOST='site.api.espn.com';
export const BASE='https://'+HOST+'/apis/site/v2/sports/';
export const FEEDS=Object.freeze([
 ['nba','basketball/nba'],['nfl','football/nfl'],
 ['ncaab','basketball/mens-college-basketball','50'],
 ['ncaaf','football/college-football','80'],['wnba','basketball/wnba'],
 ['mlb','baseball/mlb'],['nhl','hockey/nhl'],['soccer-epl','soccer/eng.1'],
 ['soccer-laliga','soccer/esp.1'],['soccer-bundesliga','soccer/ger.1'],
 ['soccer-serie-a','soccer/ita.1'],['soccer-ligue-1','soccer/fra.1'],
 ['soccer-mls','soccer/usa.1'],['soccer-nwsl','soccer/usa.nwsl'],
 ['soccer-ucl','soccer/uefa.champions'],['soccer-uel','soccer/uefa.europa']
].map(([id,path,group])=>Object.freeze({id,path,group,scoreSource:'espn-scoreboard-'+id,statSource:'espn-boxscore-'+id})));
const DAY=86400000;
const id=v=>typeof v==='string'&&/^[0-9]{1,30}$/.test(v);
const txt=v=>typeof v==='string'&&v.trim()?v.trim().slice(0,200):null;
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const shift=(day,n)=>new Date(Date.parse(day)+n*DAY).toISOString().slice(0,10);
export function easternDay(now=new Date()){
 const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
 const part=k=>p.find(x=>x.type===k)?.value;
 return part('year')+'-'+part('month')+'-'+part('day');
}
export function planDays({today=easternDay(),retentionDays=730,from='',to=''}={}){
 if(!validDate(today)||![365,730].includes(retentionDays))throw Error('INVALID_RETENTION_POLICY');
 if(!from&&!to)return [shift(today,-2),shift(today,-1),today];
 if(!validDate(from)||!validDate(to)||from<shift(today,1-retentionDays)||to>today||from>to||Date.parse(to)-Date.parse(from)>6*DAY)throw Error('INVALID_BACKFILL_RANGE');
 const days=[];for(let d=from;d<=to;d=shift(d,1))days.push(d);return days;
}
export function capacity(fileBytes,accountBytes){
 if(!Number.isSafeInteger(fileBytes)||fileBytes<0||!Number.isSafeInteger(accountBytes)||accountBytes<fileBytes)throw Error('CAPACITY_UNVERIFIED');
 const fraction=Math.max(fileBytes/500_000_000,accountBytes/5_000_000_000);
 return {fileBytes,accountBytes,fraction,status:fraction>=0.8?'STOP':fraction>=0.7?'WARN':'OK'};
}
export async function accountCapacity(fetchPage){
 let total=0,pilot=null,expectedTotal=null,pageSize=null;
 const seen=new Set();
 for(let page=1;page<=20;page++){
  const data=await fetchPage(page),rows=data?.result,info=data?.result_info;
  if(!Array.isArray(rows)||!info||!['page','count','per_page','total_count'].every(k=>Number.isSafeInteger(info[k]))||info.page!==page||info.count!==rows.length||info.per_page<1||info.per_page>100||info.total_count<0)throw Error('CAPACITY_PAGINATION_UNVERIFIED');
  const pages=Math.max(1,Math.ceil(info.total_count/info.per_page));
  if(pages>20||page>pages||rows.length!==Math.min(info.per_page,Math.max(0,info.total_count-(page-1)*info.per_page)))throw Error('CAPACITY_PAGINATION_UNVERIFIED');
  if('total_pages' in info&&info.total_pages!==pages)throw Error('CAPACITY_PAGINATION_UNVERIFIED');
  if(expectedTotal!==null&&(expectedTotal!==info.total_count||pageSize!==info.per_page))throw Error('CAPACITY_PAGINATION_UNVERIFIED');
  expectedTotal=info.total_count;pageSize=info.per_page;
  for(const db of rows){
   if(typeof db?.uuid!=='string'||!db.uuid||seen.has(db.uuid)||!Number.isSafeInteger(db.file_size)||db.file_size<0)throw Error('CAPACITY_LIST_UNVERIFIED');
   seen.add(db.uuid);total+=db.file_size;
   if(!Number.isSafeInteger(total))throw Error('CAPACITY_SIZE_UNVERIFIED');
   if(db.uuid===PILOT_DB)pilot=db.file_size;
  }
  if(page===pages)break;
 }
 if(seen.size!==expectedTotal)throw Error('CAPACITY_PAGINATION_UNVERIFIED');
 if(pilot===null)throw Error('PILOT_DATABASE_NOT_FOUND');
 return {...capacity(pilot,total),databaseCount:seen.size};
}
/** Runtime guard for the existing isolated collector. Planning limits only;
 * shared account-wide read/write quotas and concurrent writers are not certified.
 */
export function collectionCheckpoint({startedAt,now,checkedAt,writeBatchesSinceCheck}){
 if(![startedAt,now,checkedAt].every(Number.isSafeInteger)||startedAt<0||checkedAt<startedAt||
    now<checkedAt||!Number.isSafeInteger(writeBatchesSinceCheck)||writeBatchesSinceCheck<0)
  throw Error('INVALID_COLLECTION_CHECKPOINT');
 if(now-startedAt>=15*60*1000)return 'STOP_RUNTIME';
 if(now-checkedAt>=5*60*1000||writeBatchesSinceCheck>=50)return 'RECHECK_CAPACITY';
 return 'CONTINUE';
}
/** Registry status is separate from successful collection and source rights. */
export function warehouseSourceReadiness(feeds,approved){
 if(!Array.isArray(feeds)||!(approved instanceof Set))throw Error('INVALID_SOURCE_READINESS');
 const leagues=feeds.map(f=>({league:f.id,scoreSource:f.scoreSource,statSource:f.statSource,
  scoreboardRegistered:approved.has(f.scoreSource),playerStatsRegistered:approved.has(f.statSource)}));
 const missingPlayerSources=leagues.filter(f=>!f.playerStatsRegistered).map(f=>f.statSource);
 return {leagues,approvedScoreboards:leagues.filter(f=>f.scoreboardRegistered).length,
  approvedPlayerSources:leagues.length-missingPlayerSources.length,missingPlayerSources,
  playerCollectionStatus:missingPlayerSources.length===leagues.length?'NO_APPROVED_PLAYER_SOURCES':
   missingPlayerSources.length?'PARTIAL_PLAYER_SOURCE_APPROVAL':'PLAYER_SOURCES_REGISTERED',
  sourceRightsIndependentlyVerified:false};
}
export function scoreboardUrl(feed,day){
 if(!validDate(day))throw Error('INVALID_DATE');
 const u=new URL(BASE+feed.path+'/scoreboard');
 u.searchParams.set('dates',day.replaceAll('-',''));u.searchParams.set('limit','250');
 if(feed.group)u.searchParams.set('groups',feed.group);
 return u.toString();
}
export function summaryUrl(feed,event){
 if(!id(event.sourceEventId))throw Error('INVALID_EVENT_ID');
 return BASE+feed.path+'/summary?event='+event.sourceEventId;
}
function score(v){
 if(typeof v==='string'&&/^\d{1,4}$/.test(v))return Number(v);
 return Number.isInteger(v)&&v>=0&&v<=9999?v:null;
}
// ESPN soccer full time is a distinct terminal state. Do not infer regulation
// results for extra-time, shootout, abandoned or other unknown status names.
function finalName(type,feed){
 return type?.name==='STATUS_FINAL'||(feed.path.startsWith('soccer/')&&type?.name==='STATUS_FULL_TIME');
}
function verifiedFinal(type,feed){
 return type?.completed===true&&finalName(type,feed)&&(type.name!=='STATUS_FULL_TIME'||type.state==='post');
}
export function normalizeEvent(raw,feed,day,now){
 if(!id(raw?.id)||typeof raw.date!=='string'||!Number.isFinite(Date.parse(raw.date)))return null;
 const teams=raw.competitions?.[0]?.competitors;
 if(!Array.isArray(teams)||teams.length!==2)return null;
 const h=teams.find(t=>t.homeAway==='home'),a=teams.find(t=>t.homeAway==='away');
 if(!h||!a||!id(h.team?.id)||!id(a.team?.id)||h.team.id===a.team.id||!txt(h.team.displayName)||!txt(a.team.displayName))return null;
 const t=raw.status?.type??raw.competitions?.[0]?.status?.type;
 if(!t||typeof t.name!=='string')return null;
 const completed=verifiedFinal(t,feed)&&score(h.score)!==null&&score(a.score)!==null;
 const start=new Date(raw.date).toISOString();
 const team=x=>({id:'espn:'+feed.id+':team:'+x.team.id,name:txt(x.team.displayName),score:completed||t.state==='in'?score(x.score):null});
 return {eventId:'espn:'+feed.id+':event:'+raw.id,sourceEventId:raw.id,league:feed.id,
  gameDate:easternDay(new Date(start)),start,status:completed?'STATUS_FINAL':finalName(t,feed)?'FINAL_UNVERIFIED':t.name,
  completed,home:team(h),away:team(a),source:feed.scoreSource,sourceUrl:scoreboardUrl(feed,day),observedAt:now};
}
const key=v=>String(v??'').toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,80);
const aliases={pts:'points',reb:'rebounds',ast:'assists',stl:'steals',blk:'blocks',to:'turnovers',min:'minutes',pf:'personal_fouls'};
function numeric(v,label){
 if(typeof v==='number'&&Number.isFinite(v))return v;
 if(typeof v!=='string')return null;
 if(/^[+-]?\d+(?:\.\d+)?$/.test(v.trim())&&Number.isFinite(Number(v)))return Number(v);
 if(/^(min|toi)$/.test(label)&&/^\d{1,3}:[0-5]\d$/.test(v)){
  const [m,s]=v.split(':').map(Number);return m+s/60;
 }
 return null;
}
export function normalizePlayerBoxRows(raw,event,feed){
 if(!Array.isArray(raw?.boxscore?.players))return {status:'UNSUPPORTED_BOXSCORE',players:[]};
 const players=new Map();let invalid=0,conflictingStats=0,missingPlayerStats=0;
 const assignStat=(p,k,v)=>{
  if(Object.hasOwn(p.stats,k)&&p.stats[k]!==v){conflictingStats++;invalid++;return;}
  p.stats[k]=v;
 };
 for(const team of raw.boxscore.players){
  if(!id(team?.team?.id)||!Array.isArray(team.statistics)){invalid++;continue;}
  const teamId='espn:'+feed.id+':team:'+team.team.id;
  if(teamId!==event.home.id&&teamId!==event.away.id){invalid++;continue;}
  for(const group of team.statistics){
   const labels=Array.isArray(group.labels)?group.labels:Array.isArray(group.names)?group.names:[];
   if(!labels.length||!Array.isArray(group.athletes)){invalid++;continue;}
   const category=key(group.name??group.type??'stats')||'stats';
   for(const row of group.athletes){
    if(row?.didNotPlay===true||row?.active===false)continue;
    const a=row?.athlete;
    if(!id(a?.id)||!txt(a.displayName)||!Array.isArray(row.stats)||row.stats.length!==labels.length){invalid++;continue;}
    const athleteId='espn:'+feed.path.split('/')[0]+':athlete:'+a.id;
    const p=players.get(athleteId)??{athleteId,name:txt(a.displayName),teamId,position:txt(a.position?.abbreviation),stats:{}};
    if(p.teamId!==teamId){invalid++;continue;}
    for(let i=0;i<labels.length;i++){
     const label=key(labels[i]);if(!label)continue;
     const n=numeric(row.stats[i],label);
     if(n!==null){
      assignStat(p,category+'_'+label,n);
      if(feed.path.startsWith('basketball/')&&Object.hasOwn(aliases,label))assignStat(p,aliases[label],n);
     }else if(/^(fg|3pt|ft)$/.test(label)&&/^\d+-\d+$/.test(String(row.stats[i]))){
      const [made,attempted]=row.stats[i].split('-').map(Number);
      if(Number.isSafeInteger(made)&&Number.isSafeInteger(attempted)&&made<=attempted){assignStat(p,label+'_made',made);assignStat(p,label+'_attempted',attempted);}else invalid++;
     }
    }
    players.set(athleteId,p);
   }
  }
 }
 const rows=[...players.values()].filter(p=>Object.keys(p.stats).length);
 missingPlayerStats=players.size-rows.length;
 invalid+=missingPlayerStats;
 // A one-sided or unusable team payload is not a complete game box score.
 const represented=new Set(rows.map(p=>p.teamId));
 const missingTeams=[event.home.id,event.away.id].filter(teamId=>!represented.has(teamId));
 const status=invalid||(rows.length&&missingTeams.length)?'PARTIAL':rows.length?'OK':'NO_PLAYER_STATS';
 return {status,players:rows,invalid,missingTeams,conflictingStats,missingPlayerStats};
}
export function normalizeBoxScore(raw,event,feed){
 const h=raw?.header,final=h?.competitions?.[0]?.status?.type;
 if(!event.completed||String(h?.id??h?.competitions?.[0]?.id??'')!==event.sourceEventId)return {status:'IDENTITY_UNVERIFIED',players:[]};
 if(!verifiedFinal(final,feed))return {status:'FINAL_UNVERIFIED',players:[]};
 const result=normalizePlayerBoxRows(raw,event,feed);
 const {status,players:rows}=result;
 if(status!=='OK'||!feed.path.startsWith('basketball/'))return result;
 // Fail closed if normalized player points do not reconcile with the persisted final.
 const sides=[event.home,event.away];
 if(sides.some(t=>!Number.isSafeInteger(t.score)||t.score<=0)||rows.some(p=>!Number.isSafeInteger(p.stats.points)||p.stats.points<0))return {...result,status:'SCORE_UNVERIFIED'};
 if(sides.some(t=>rows.filter(p=>p.teamId===t.id).reduce((total,p)=>total+p.stats.points,0)!==t.score))return {...result,status:'SCORE_MISMATCH'};
 return result;
}
