import {reviewPlayerTimeline} from './player-timeline-evidence.mjs';
import {reconcileHistoricalPlayerGame} from './player-history-reconciliation.mjs';
import {observedTimestamp} from './prediction-observation-evidence.mjs';

const ms=x=>observedTimestamp(x)?Date.parse(x):null;
const id=x=>typeof x==='string'&&x.length>0&&x.length<=160&&x.trim()===x&&!/[\u0000-\u001f\u007f]/.test(x);
const fields=['profileId','sourceId','upstreamId','sport','identityNamespace','vendorPlayerId','league','sourceEventId'];
const same=(a,b,keys=fields)=>keys.every(k=>a?.[k]===b?.[k]);
const participationKinds=new Set(['PARTICIPATION_SNAPSHOT','PARTICIPATION_ENTER','PARTICIPATION_EXIT']);
const int=(v,lo,hi)=>Number.isSafeInteger(v)&&v>=lo&&v<=hi;
const overlap=(a,b,c,d)=>Math.max(0,Math.min(b,d)-Math.max(a,c));

/** Research-only reconstruction. NBA is the first format with explicit clock
 * rules. No assumption that absent substitutions imply bench or playing time.
 * The supplied reviews and reported totals are reference assertions, not
 * independently verified participation or complete-game evidence. */
export function derivePlayerRotationGame(input){
 const {scope,approvedSources,identityReviews,rows,asOfMs,coverage,participationReview}=input;
 const reconciliation=reconcileHistoricalPlayerGame(input);
 const base={mode:'PLAYER_ROTATION_REFERENCE',scope:reconciliation.scope,asOf:reconciliation.asOf,
  gameFormat:'NBA_REGULATION_AND_OVERTIME',completeGameCertified:false,participationCertified:false,
  sourceAuthenticityCertified:false,originalLiveReceiptCertified:false,modelCalibrationCertified:false,executable:false};
 const blocked=reason=>({...base,status:'BLOCKED',reason,completedAt:null,coverageRef:null,participationRef:null,
  totalPlayingMs:null,totalBenchMs:null,periods:[],metricDefinitions:[],withheldMetricKeys:[]});
 if(scope.sport!=='basketball'||scope.league!=='NBA')return blocked('SPORT_FORMAT_NOT_IMPLEMENTED');
 if(!['REFERENCE_TOTALS_MATCHED','PARTIAL_REFERENCE_MATCH','NO_RECONCILED_METRICS'].includes(reconciliation.status))
  return blocked('GAME_COVERAGE_NOT_RECONCILED');
 const r=participationReview,recorded=ms(r?.recordedAt),reviewed=ms(r?.reviewedAt);
 if(!r||r.version!==1||r.reviewed!==true||!same(r,scope)||!id(r.evidenceRef)||!id(r.reviewerRef)||
  r.coverageRef!==coverage.evidenceRef||recorded===null||reviewed===null||reviewed<ms(coverage.recordedAt)||
  reviewed>recorded||recorded>asOfMs||!Array.isArray(r.periods)||r.periods.length!==coverage.phases.length)
  return blocked('PARTICIPATION_REVIEW_REQUIRED');
 const phases=[...coverage.phases].sort((a,b)=>a.ordinal-b.ordinal);
 if(phases.length<4||phases.length>20||phases.some((p,i)=>p.type!=='QUARTER'||p.ordinal!==i+1||
  p.clockBasis!=='PERIOD_ELAPSED_MS'||p.durationMs!==(i<4?720000:300000)))
  return blocked('NBA_PERIOD_FORMAT_MISMATCH');
 const expected=new Map(),allExpected=new Set();
 for(const p of r.periods){
  if(!p||!int(p.ordinal,1,phases.length)||expected.has(p.ordinal)||!Array.isArray(p.observationIds)||
   p.observationIds.length<1||p.observationIds.length>5000||!p.observationIds.every(id))
   return blocked('INVALID_PARTICIPATION_COVERAGE');
  for(const key of p.observationIds){
   if(allExpected.has(key))return blocked('DUPLICATE_PARTICIPATION_ID');
   allExpected.add(key);
   if(allExpected.size>5000)return blocked('INVALID_PARTICIPATION_COVERAGE');
  }
  expected.set(p.ordinal,new Set(p.observationIds));
 }
 const timeline=reviewPlayerTimeline({scope,approvedSources,identityReviews,rows,asOfMs});
 if(timeline.status!=='REFERENCE_OBSERVATIONS_ONLY'||timeline.withheldChains||Object.keys(timeline.rejections).length)
  return blocked('TIMELINE_CONFLICT');
 if(timeline.observations.some(o=>ms(o.receivedAt)>recorded))return blocked('PARTICIPATION_REVIEW_PREDATES_RECEIPT');
 const definitions=reconciliation.metrics.filter(m=>m.status==='MATCHED_REFERENCE').map(m=>({
  key:m.key,unit:m.unit,precision:m.precision,absenceMeansZero:m.absenceMeansZero,definitionEvidenceRef:m.definitionEvidenceRef}));
 const withheldMetricKeys=reconciliation.metrics.filter(m=>m.status!=='MATCHED_REFERENCE').map(m=>m.key);
 // Explicit playing time totals, in integer milliseconds, no box-score rounding.
 function playingTotal(kind,ordinal){
  const metrics=timeline.observations.filter(o=>o.kind===kind&&(kind==='GAME_TOTAL'||o.phase.ordinal===ordinal))
   .flatMap(o=>o.stats.filter(m=>m.key==='playing_time_ms'));
  return metrics.length===1&&metrics[0].unit==='ms'&&metrics[0].semantics===kind&&int(metrics[0].value,0,86400000)?metrics[0].value:null;
 }
 const periods=[];let totalPlayingMs=0,totalBenchMs=0;
 for(const p of phases){
  const tape=timeline.observations.filter(o=>o.phase?.type==='QUARTER'&&o.phase.ordinal===p.ordinal&&
   (participationKinds.has(o.kind)||o.kind==='ACTION')).sort((a,b)=>a.sequence-b.sequence);
  const actual=tape.filter(o=>participationKinds.has(o.kind));
  if(actual.length!==expected.get(p.ordinal).size||actual.some(o=>!expected.get(p.ordinal).has(o.sourceObservationId)))
   return blocked('PARTICIPATION_COVERAGE_MISMATCH');
  if(tape.some((o,i)=>i>0&&(o.sequence===tape[i-1].sequence||o.phase.elapsedMs<tape[i-1].phase.elapsedMs)))
   return blocked('AMBIGUOUS_PARTICIPATION_ACTION_ORDER');
  const initial=tape[0];
  const stateMetric=initial?.stats.find(m=>m.key==='participating');
  if(initial?.kind!=='PARTICIPATION_SNAPSHOT'||initial.phase.elapsedMs!==0||
   stateMetric?.unit!=='boolean'||stateMetric.semantics!=='GAUGE'||![0,1].includes(stateMetric.value))
   return blocked('EXPLICIT_PERIOD_START_STATE_REQUIRED');
  let active=stateMetric.value===1,start=0;
  const initialActive=active,stints=[],actions=[];
  for(const o of tape.slice(1)){
   if(o.kind==='ACTION'){actions.push({observation:o,participating:active});continue}
   if(o.kind==='PARTICIPATION_SNAPSHOT')return blocked('UNSUPPORTED_INTERMEDIATE_PARTICIPATION_SNAPSHOT');
   const entering=o.kind==='PARTICIPATION_ENTER';
   if(entering===active)return blocked('INCONSISTENT_PARTICIPATION_TRANSITION');
   const asserted=o.stats.find(m=>m.key==='participating');
   if(asserted&&(asserted.unit!=='boolean'||asserted.semantics!=='GAUGE'||asserted.value!==Number(entering)))
    return blocked('CONFLICTING_PARTICIPATION_STATE');
   const end=o.phase.elapsedMs;
   if(end>start)stints.push({startMs:start,endMs:end,participating:active});
   start=end;active=entering;
  }
  if(start<p.durationMs)stints.push({startMs:start,endMs:p.durationMs,participating:active});
  const playingMs=stints.filter(s=>s.participating).reduce((s,x)=>s+x.endMs-x.startMs,0);
  const reported=playingTotal('PERIOD_TOTAL',p.ordinal);
  if(reported===null||reported!==playingMs)return blocked('PERIOD_PLAYING_TIME_MISMATCH');
  totalPlayingMs+=playingMs;totalBenchMs+=p.durationMs-playingMs;
  const windows=[];
  for(const widthMs of [60000,180000]){
   for(let from=0;from<p.durationMs;from+=widthMs){
    const to=Math.min(from+widthMs,p.durationMs);
    const windowActions=actions.filter(a=>a.observation.phase.elapsedMs>=from&&
     (a.observation.phase.elapsedMs<to||(to===p.durationMs&&a.observation.phase.elapsedMs===to)));
    const played=stints.filter(s=>s.participating).reduce((n,s)=>n+overlap(s.startMs,s.endMs,from,to),0);
    const remaining=stints.filter(s=>s.participating).reduce((n,s)=>n+overlap(s.startMs,s.endMs,from,p.durationMs),0);
    const metrics=definitions.map(d=>{
     const factor=10**d.precision;
     let total=0,on=0,off=0;
     for(const a of windowActions){
      const m=a.observation.stats.find(x=>x.key===d.key);
      if(!m)continue; // Reconciliation has already checked the sparse-zero definition.
      const n=Math.round(m.value*factor);
      total+=n;if(a.participating)on+=n;else off+=n;
      if(![total,on,off].every(Number.isSafeInteger))return null;
     }
     return {key:d.key,unit:d.unit,total:total/factor,duringParticipation:on/factor,outsideParticipation:off/factor};
    });
    if(metrics.some(m=>m===null))return blocked('UNSAFE_WINDOW_ACCUMULATION');
    windows.push({widthMs,startMs:from,endMs:to,playingMs:played,benchMs:to-from-played,
     remainingPeriodPlayingMs:remaining,metrics});
   }
  }
  periods.push({ordinal:p.ordinal,durationMs:p.durationMs,initialParticipating:initialActive,
   playingMs,benchMs:p.durationMs-playingMs,stints,windows});
 }
 if(playingTotal('GAME_TOTAL',1)!==totalPlayingMs)return blocked('GAME_PLAYING_TIME_MISMATCH');
 // Remaining regulation/OT time includes only the actually observed later periods.
 let later=0;
 for(const p of [...periods].reverse()){
  for(const w of p.windows)w.remainingGamePlayingMs=w.remainingPeriodPlayingMs+later;
  later+=p.playingMs;
 }
 // Build retrospective targets separately for each window resolution. Never sum
 // overlapping one- and three-minute windows or treat future totals as inputs.
 for(const width of [60000,180000]){
  const running=new Map(definitions.map(d=>[d.key,0]));
  const final=new Map(reconciliation.metrics.filter(m=>m.status==='MATCHED_REFERENCE').map(m=>[m.key,m.reconstructed]));
  for(const period of periods)for(const w of period.windows.filter(w=>w.widthMs===width)){
   for(const m of w.metrics){
    const d=definitions.find(x=>x.key===m.key),factor=10**d.precision;
    const before=running.get(m.key),increment=Math.round(m.total*factor),end=Math.round(final.get(m.key)*factor);
    if(![before,increment,end,before+increment,end-before].every(Number.isSafeInteger))return blocked('UNSAFE_REMAINING_STAT_TARGET');
    m.statBeforeWindow=before/factor;
    m.retrospectiveRemainingGameTotal=(end-before)/factor;
    running.set(m.key,before+increment);
   }
  }
  if(definitions.some(d=>running.get(d.key)!==Math.round(final.get(d.key)*10**d.precision)))return blocked('WINDOW_TOTAL_MISMATCH');
 }
 return {...base,status:'REFERENCE_ROTATION_RECONCILED',reason:null,completedAt:coverage.completedAt,
  coverageRef:coverage.evidenceRef,participationRef:r.evidenceRef,totalPlayingMs,totalBenchMs,periods,
  metricDefinitions:definitions,withheldMetricKeys};
}

function describe(values){
 if(!values.length)return null;
 const sorted=[...values].sort((a,b)=>a-b),mean=values.reduce((n,v)=>n+v,0)/values.length;
 const quantile=p=>sorted[Math.floor((sorted.length-1)*p)];
 return {sampleSize:values.length,mean,stdDev:Math.sqrt(values.reduce((n,v)=>n+(v-mean)**2,0)/values.length),
  min:sorted[0],p10:quantile(.1),median:quantile(.5),p90:quantile(.9),max:sorted.at(-1)};
}

/** Fixed source/player history. Every candidate game is revalidated from receipts.
 * Descriptive empirical distributions, not conditional predictions. No combining
 * of different source IDs or metric definitions, no imputing missing quarters. */
export function summarizePlayerRotationHistory({scope,asOfMs,games}={}){
 const playerFields=fields.filter(k=>k!=='sourceEventId');
 if(!scope||!playerFields.every(k=>id(scope[k]))||!int(asOfMs,1,8640000000000000)||!Array.isArray(games))
  throw Error('INVALID_ROTATION_HISTORY');
 const base={mode:'PLAYER_ROTATION_HISTORY_REFERENCE',scope:Object.fromEntries(playerFields.map(k=>[k,scope[k]])),
  asOf:new Date(asOfMs).toISOString(),requestedGames:games.length,modelCalibrationCertified:false,
  originalLiveReceiptCertified:false,executable:false};
 const empty=(status,reason)=>({...base,status,reason,acceptedGames:0,excludedGames:[],playingTimeMs:null,windows:[]});
 if(games.length>30||games.some(g=>!Array.isArray(g?.rows))||games.reduce((n,g)=>n+g.rows.length,0)>30000)
  return empty('BLOCKED','HISTORY_INPUT_LIMIT');
 let bytes=0;
 for(const g of games)for(const r of g.rows){
  if(typeof r?.payloadJson==='string')bytes+=Buffer.byteLength(r.payloadJson,'utf8');
  if(bytes>32*1024*1024)return empty('BLOCKED','HISTORY_BYTE_LIMIT');
 }
 const ids=new Set();
 for(const g of games){
  if(!same(scope,g.scope,playerFields)||!id(g.scope.sourceEventId)||ids.has(g.scope.sourceEventId))
   return empty('BLOCKED','DUPLICATE_OR_MIXED_PLAYER_FIXTURE');
  ids.add(g.scope.sourceEventId);
 }
 const accepted=[],excludedGames=[];
 for(const g of games){
  let report;
  try{report=derivePlayerRotationGame({...g,asOfMs})}catch{report={status:'BLOCKED',reason:'INVALID_GAME_INPUT'}}
  if(report.status!=='REFERENCE_ROTATION_RECONCILED')excludedGames.push({sourceEventId:g.scope.sourceEventId,reason:report.reason});
  else accepted.push(report);
 }
 const bins=new Map();
 for(const g of accepted)for(const p of g.periods)for(const w of p.windows){
  const key=JSON.stringify([p.ordinal,p.durationMs,w.widthMs,w.startMs,w.endMs]);
  const b=bins.get(key)||{ordinal:p.ordinal,durationMs:p.durationMs,widthMs:w.widthMs,startMs:w.startMs,endMs:w.endMs,
   playing:[],remaining:[],remainingGame:[],active:0,metrics:new Map()};
  b.playing.push(w.playingMs);b.remaining.push(w.remainingPeriodPlayingMs);b.remainingGame.push(w.remainingGamePlayingMs);
  if(w.playingMs>0)b.active++;
  for(const metric of w.metrics){
   const d=g.metricDefinitions.find(x=>x.key===metric.key);
   const mk=JSON.stringify([d.key,d.unit,d.precision,d.absenceMeansZero,d.definitionEvidenceRef]);
   const m=b.metrics.get(mk)||{definition:d,totals:[],on:[],off:[],before:[],remaining:[],exposureMs:0};
   m.totals.push(metric.total);m.on.push(metric.duringParticipation);m.off.push(metric.outsideParticipation);
   m.before.push(metric.statBeforeWindow);m.remaining.push(metric.retrospectiveRemainingGameTotal);
   m.exposureMs+=w.playingMs;b.metrics.set(mk,m);
  }
  bins.set(key,b);
 }
 const windows=[...bins.values()].map(b=>({ordinal:b.ordinal,durationMs:b.durationMs,widthMs:b.widthMs,startMs:b.startMs,endMs:b.endMs,
  gameCount:b.playing.length,gamesWithParticipation:b.active,playingTimeMs:describe(b.playing),
  remainingPeriodPlayingMs:describe(b.remaining),remainingGamePlayingMs:describe(b.remainingGame),
  metrics:[...b.metrics.values()].map(m=>({definition:m.definition,total:describe(m.totals),
   duringParticipation:describe(m.on),outsideParticipation:describe(m.off),
   statBeforeWindow:describe(m.before),retrospectiveRemainingGameTotal:describe(m.remaining),
   observedDuringParticipationPerMinute:m.exposureMs>0?m.on.reduce((n,v)=>n+v,0)*60000/m.exposureMs:null})).sort((a,b)=>JSON.stringify(a.definition).localeCompare(JSON.stringify(b.definition)))
 })).sort((a,b)=>a.ordinal-b.ordinal||a.widthMs-b.widthMs||a.startMs-b.startMs);
 return {...base,status:accepted.length?'REFERENCE_DISTRIBUTIONS_ONLY':'NO_ACCEPTED_GAMES',reason:null,
  acceptedGames:accepted.length,excludedGames,playingTimeMs:describe(accepted.map(g=>g.totalPlayingMs)),windows};
}
