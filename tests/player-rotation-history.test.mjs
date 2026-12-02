import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareHistoricalPlayerImport} from '../src/lib/intelligence-core/player-history-reconciliation.mjs';
import {derivePlayerRotationGame,summarizePlayerRotationHistory} from '../src/lib/intelligence-core/player-rotation-history.mjs';
const now=Date.parse('2026-12-01T21:00:00Z'),at=n=>new Date(now+n).toISOString();
const player={sourceId:'reviewed-feed',upstreamId:'upstream',sport:'basketball',identityNamespace:'nba',vendorPlayerId:'p-1',profileId:'canonical-1',league:'NBA'};
const metric=(key,value,semantics='DELTA',unit='count')=>({key,value,semantics,unit});
const minutes=n=>n*60000;
function fixture(eventId='game-a',{overtime=false,rest=6,modify=payloads=>payloads}={}){
 const scope={...player,sourceEventId:eventId},{profileId,...source}=scope;
 const approvedSources=[{sourceId:scope.sourceId,upstreamId:scope.upstreamId,enabled:true,sourceType:'PLAY_BY_PLAY'}];
 const identityReviews=[{...player,revision:0,status:'REVIEWED',reviewerRef:'reviewer',evidenceRef:'identity',reviewedAt:at(-100000),recordedAt:at(-90000)}];
 const common={scope,approvedSources,identityReviews};
 const phases=[],periods=[],payloads=[];let totalPlaying=0,totalPoints=0,totalAssists=0;
 const add=(sourceObservationId,kind,phase,sequence,stats)=>payloads.push({version:1,...source,sourceObservationId,sourceRevision:0,
  sourcePublishedAt:at(-8000),sourceEvidenceRef:'raw-'+sourceObservationId,kind,phase,sequence,stats});
 for(let i=1;i<=(overtime?5:4);i++){
  const durationMs=minutes(i<=4?12:5),exit=minutes(i<=4?rest:3);
  const phase=elapsedMs=>({type:'QUARTER',ordinal:i,clockBasis:'PERIOD_ELAPSED_MS',elapsedMs,durationMs});
  const prefix='q'+i+'-';
  const actionIds=[prefix+'score',prefix+'bench-tech'];
  const observationIds=[prefix+'start',prefix+'exit'];
  phases.push({...phase(0),actionIds});periods.push({ordinal:i,observationIds});
  add(prefix+'start','PARTICIPATION_SNAPSHOT',phase(0),0,[metric('participating',1,'GAUGE','boolean')]);
  add(prefix+'score','ACTION',phase(minutes(1)),1,[metric('points',2),metric('assists',1)]);
  add(prefix+'exit','PARTICIPATION_EXIT',phase(exit),2,[]);
  add(prefix+'bench-tech','ACTION',phase(durationMs),3,[metric('points',0),metric('assists',0),metric('technical_fouls',1)]);
  add(prefix+'total','PERIOD_TOTAL',phase(durationMs),4,[metric('points',2,'PERIOD_TOTAL'),metric('assists',1,'PERIOD_TOTAL'),
   metric('technical_fouls',1,'PERIOD_TOTAL'),metric('playing_time_ms',exit,'PERIOD_TOTAL','ms')]);
  totalPlaying+=exit;totalPoints+=2;totalAssists++;
 }
 add('game-total','GAME_TOTAL',{type:'GAME',ordinal:1,clockBasis:'SEQUENCE_ONLY',elapsedMs:null,durationMs:null},999,
  [metric('points',totalPoints,'GAME_TOTAL'),metric('assists',totalAssists,'GAME_TOTAL'),
   metric('technical_fouls',phases.length,'GAME_TOTAL'),metric('playing_time_ms',totalPlaying,'GAME_TOTAL','ms')]);
 const coverage={...scope,version:1,reviewed:true,evidenceRef:'coverage-'+eventId,reviewerRef:'reviewer',
  completedAt:at(-10000),reviewedAt:at(-4000),recordedAt:at(-3000),phases,
  metrics:['points','assists','technical_fouls'].map(key=>({key,unit:'count',precision:0,absenceMeansZero:true,definitionEvidenceRef:key+'-v1'}))};
 const participationReview={...scope,version:1,reviewed:true,coverageRef:coverage.evidenceRef,evidenceRef:'rotation-'+eventId,
  reviewerRef:'reviewer',reviewedAt:at(-2000),recordedAt:at(-1000),periods};
 const prepared=prepareHistoricalPlayerImport({...common,importedAtMs:now-5000,payloads:modify(payloads).map(p=>JSON.stringify(p))});
 assert.equal(prepared.status,'PREPARED_OFFLINE_BATCH',prepared.reason);
 return {...common,coverage,participationReview,rows:prepared.rows,asOfMs:now};
}
const edit=(id,fn)=>ps=>ps.map(p=>p.sourceObservationId===id?fn(p):p);
test('rotation reconstructs explicit playing and bench stints and separates production at boundaries',()=>{
 const r=derivePlayerRotationGame(fixture());
 assert.equal(r.status,'REFERENCE_ROTATION_RECONCILED',r.reason);
 assert.equal(r.totalPlayingMs,minutes(24));assert.equal(r.totalBenchMs,minutes(24));
 const p=r.periods[0];assert.deepEqual(p.stints,[{startMs:0,endMs:minutes(6),participating:true},{startMs:minutes(6),endMs:minutes(12),participating:false}]);
 const windows=p.windows.filter(w=>w.widthMs===minutes(1));
 assert.equal(windows.length,12);assert.equal(windows[0].metrics.find(m=>m.key==='points').total,0);
 assert.equal(windows[1].metrics.find(m=>m.key==='points').duringParticipation,2);
 assert.equal(windows[1].metrics.find(m=>m.key==='points').statBeforeWindow,0);
 assert.equal(windows[1].metrics.find(m=>m.key==='points').retrospectiveRemainingGameTotal,8);
 assert.equal(windows[2].metrics.find(m=>m.key==='points').statBeforeWindow,2);
 assert.equal(windows[2].metrics.find(m=>m.key==='points').retrospectiveRemainingGameTotal,6);
 assert.equal(windows[6].playingMs,0);assert.equal(windows[6].benchMs,minutes(1));
 assert.equal(windows[11].metrics.find(m=>m.key==='technical_fouls').outsideParticipation,1);
 assert.equal(windows[0].remainingGamePlayingMs,minutes(24));assert.equal(windows[6].remainingGamePlayingMs,minutes(18));
 assert.equal(p.windows.filter(w=>w.widthMs===minutes(3)).length,4);
 assert.equal(r.participationCertified,false);assert.equal(r.executable,false);
});
test('overtime follows explicit five-minute periods and does not invent later periods',()=>{
 const r=derivePlayerRotationGame(fixture('ot',{overtime:true}));
 assert.equal(r.status,'REFERENCE_ROTATION_RECONCILED',r.reason);
 assert.equal(r.totalPlayingMs,minutes(27));assert.equal(r.periods.length,5);
 assert.equal(r.periods[4].durationMs,minutes(5));
 const w=r.periods[4].windows.filter(w=>w.widthMs===minutes(3));
 assert.deepEqual(w.map(x=>[x.startMs,x.endMs]),[[0,minutes(3)],[minutes(3),minutes(5)]]);
 assert.equal(w[1].remainingGamePlayingMs,0);
});
test('missing transitions, contradictory states, ambiguous order and incorrect minutes block reconstruction',()=>{
 const missing=fixture('missing',{modify:ps=>ps.filter(p=>p.sourceObservationId!=='q1-exit')});
 assert.equal(derivePlayerRotationGame(missing).reason,'PARTICIPATION_COVERAGE_MISMATCH');
 const inconsistent=fixture('inconsistent',{modify:edit('q1-exit',p=>({...p,kind:'PARTICIPATION_ENTER'}))});
 assert.equal(derivePlayerRotationGame(inconsistent).reason,'INCONSISTENT_PARTICIPATION_TRANSITION');
 const ambiguous=fixture('ambiguous',{modify:edit('q1-exit',p=>({...p,sequence:1}))});
 assert.equal(derivePlayerRotationGame(ambiguous).reason,'AMBIGUOUS_PARTICIPATION_ACTION_ORDER');
 const incorrect=fixture('incorrect',{modify:edit('q1-total',p=>({...p,stats:p.stats.map(m=>m.key==='playing_time_ms'?{...m,value:minutes(7)}:m)}))});
 assert.equal(derivePlayerRotationGame(incorrect).reason,'PERIOD_PLAYING_TIME_MISMATCH');
 const gameMismatch=fixture('incorrect-game',{modify:edit('game-total',p=>({...p,stats:p.stats.map(m=>m.key==='playing_time_ms'?{...m,value:minutes(25)}:m)}))});
 assert.equal(derivePlayerRotationGame(gameMismatch).reason,'GAME_PLAYING_TIME_MISMATCH');
});
test('history distributions retain per-window sample counts, observed zeros and overtime coverage',()=>{
 const a=fixture('a',{rest:6}),b=fixture('b',{rest:8,overtime:true}),bad=fixture('bad',{modify:ps=>ps.filter(p=>p.sourceObservationId!=='q1-exit')});
 const r=summarizePlayerRotationHistory({scope:player,asOfMs:now,games:[a,b,bad]});
 assert.equal(r.status,'REFERENCE_DISTRIBUTIONS_ONLY');
 assert.equal(r.acceptedGames,2);assert.equal(r.excludedGames.length,1);
 assert.equal(r.playingTimeMs.mean,minutes(29.5));
 const w=r.windows.find(w=>w.ordinal===1&&w.widthMs===minutes(1)&&w.startMs===minutes(6));
 assert.equal(w.gameCount,2);assert.equal(w.gamesWithParticipation,1);assert.equal(w.playingTimeMs.mean,minutes(.5));
 assert.equal(w.metrics.find(m=>m.definition.key==='points').total.mean,0);
 assert.equal(r.windows.find(w=>w.ordinal===5).gameCount,1);
 assert.equal(r.modelCalibrationCertified,false);
 const duplicate=summarizePlayerRotationHistory({scope:player,asOfMs:now,games:[a,a]});
 assert.equal(duplicate.reason,'DUPLICATE_OR_MIXED_PLAYER_FIXTURE');
});
