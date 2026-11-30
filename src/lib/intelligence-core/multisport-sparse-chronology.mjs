/** Sparse retrospective event chronology only. Does not imply a complete game, contemporaneous availability, or market execution. */
const limits={nfl:{periods:4,seconds:900},ncaaf:{periods:4,seconds:900},nhl:{periods:3,seconds:1200}};
const flags={coverageCertified:false,calibrationEligible:false,executionEligible:false,asOfFeaturesEligible:false,marketAlignmentEligible:false,liveAvailabilityVerified:false};
const id=x=>typeof x==='string'&&/^\d{1,20}$/.test(x);
const epoch=x=>typeof x==='string'&&/(Z|[+-]\d{2}:\d{2})$/.test(x)&&Number.isFinite(Date.parse(x))?Date.parse(x):null;
const clock=x=>{const m=typeof x==='string'&&/^(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(x);return m?60*Number(m[1])+Number(m[2])+(m[3]?Number('0.'+m[3]):0):null;};
const score=x=>Number.isSafeInteger(x)&&x>=0&&x<=999;
const fields=['period','teamId','clockDisplay','clockValue','providerWallClock','homeScore','awayScore','typeId','scoringPlay'];
const fail=reason=>({ok:false,reason,actions:[],observedBuckets:[],...flags});
export function inspectMultisportChronology(game){
 const f=game?.fixture,l=Object.hasOwn(limits,f?.sport)?limits[f.sport]:null,start=epoch(f?.startAt),received=epoch(game?.receivedAt);
 if(!l||!id(f.providerEventId)||!id(f.homeId)||!id(f.awayId)||f.homeId===f.awayId||f.providerReportsCompleted!==true||f.providerStatus!=='STATUS_FINAL'||game.identityVerified!==true||start===null||received===null||received<=start||!Array.isArray(game.candidates)||game.candidates.length>2500)return fail('IDENTITY_OR_SOURCE_INVALID');
 if(!/^[a-f0-9]{64}$/.test(game.rawResponseSha256??'')||!score(game.finalScore?.home)||!score(game.finalScore?.away))return fail('SOURCE_RECEIPT_OR_FINAL_INVALID');
 const groups=new Map();let missingId=0,duplicateCopies=0,conflicts=0,unusable=0,ambiguousTimestamps=0;
 for(const c of game.candidates){
  if(!c||['coverageCertified','calibrationEligible','asOfFeaturesEligible','executionEligible','liveAvailabilityVerified'].some(k=>c[k]!==false)||c.availableNotBefore!==null||c.playerStatDeltas!==null)return fail('UNSAFE_SOURCE_FLAGS');
  if(!id(c.playId)){missingId++;continue;}
  const a=groups.get(c.playId)??[];a.push(c);groups.set(c.playId,a);
 }
 const proposed=[];
 for(const [playId,copies] of groups){
  duplicateCopies+=copies.length-1;
  if(fields.some(k=>new Set(copies.filter(c=>c[k]!==null&&c[k]!==undefined).map(c=>JSON.stringify(c[k]))).size>1)){conflicts++;continue;}
  // Choose a complete individual source row. Never coalesce or impute values across copies.
  const valid=copies.filter(c=>{const t=epoch(c.providerWallClock),seconds=clock(c.clockDisplay);return c.providerWallClockField==='wallclock'&&t!==null&&t>=start-900000&&t<=Math.min(start+28800000,received)&&Number.isSafeInteger(c.period)&&c.period>=1&&c.period<=l.periods&&seconds!==null&&seconds>=0&&seconds<=l.seconds&&score(c.homeScore)&&score(c.awayScore)&&(c.teamId===null||[f.homeId,f.awayId].includes(c.teamId))&&c.teamMatchesFixture!==false;});
  if(!valid.length){unusable++;continue;}
  const c=valid[0];
  proposed.push({eventId:f.providerEventId,sport:f.sport,playId,period:c.period,displayClockSeconds:clock(c.clockDisplay),providerWallClock:c.providerWallClock,wallClockMs:epoch(c.providerWallClock),homeScore:c.homeScore,awayScore:c.awayScore,teamId:c.teamId,sourcePath:c.sourcePath,sourceIndex:c.sourceIndex,sourceSha256:game.rawResponseSha256,availableNotBefore:null,playerStatDeltas:null,classification:'RETROSPECTIVE_SPARSE_ACTION_REFERENCE',...flags});
 }
 const frequency=new Map();
 for(const c of proposed)frequency.set(c.wallClockMs,(frequency.get(c.wallClockMs)??0)+1);
 const actions=proposed.filter(c=>{if(frequency.get(c.wallClockMs)!==1){ambiguousTimestamps++;return false;}return true;}).sort((a,b)=>a.wallClockMs-b.wallClockMs);
 const diagnostics={sourceCandidates:game.candidates.length,distinctPlayIds:groups.size,missingId,duplicateCopies,conflicts,unusable,ambiguousTimestamps,candidateStates:actions.length,accepted:0};
 const rejected=reason=>({...fail(reason),diagnostics});
 if(actions.length<2)return rejected('INSUFFICIENT_DISTINCT_CLOCK_STATES');
 const directions=new Map();
 for(let i=1;i<actions.length;i++){
  const a=actions[i-1],b=actions[i];
  if(b.period<a.period)return rejected('PERIOD_REVERSAL');
  if(b.homeScore<a.homeScore||b.awayScore<a.awayScore)return rejected('SCORE_REVERSAL');
  if(b.period===a.period){
   const delta=Math.sign(b.displayClockSeconds-a.displayClockSeconds);
   if(delta){const prior=directions.get(b.period);if(prior!==undefined&&prior!==delta)return rejected('CLOCK_DIRECTION_REVERSAL');directions.set(b.period,delta);}
  }
 }
 if(actions.some(a=>a.homeScore>game.finalScore.home||a.awayScore>game.finalScore.away))return rejected('EXCEEDS_FINAL_SCORE');
 diagnostics.accepted=actions.length;
 // Clock direction is descriptive only. A display-clock bucket is not a minute-close observation.
 const buckets=new Map();
 for(const a of actions){const minute=Math.floor(a.displayClockSeconds/60),key=a.period+':'+minute;
  const b=buckets.get(key)??{period:a.period,displayClockMinute:minute,firstPlayId:a.playId,lastPlayId:a.playId,observations:0,classification:'OBSERVED_DISPLAY_CLOCK_BUCKET_NOT_MINUTE_CLOSE',...flags};
  b.lastPlayId=a.playId;b.observations++;buckets.set(key,b);
 }
 const first=actions[0],last=actions.at(-1);
 return {ok:true,reason:'SPARSE_CHRONOLOGY_ONLY',actions,observedBuckets:[...buckets.values()],diagnostics,observedClockDirections:Object.fromEntries(directions),firstObservedScoreZero:first.homeScore===0&&first.awayScore===0,lastObservedScoreMatchesFinal:last.homeScore===game.finalScore.home&&last.awayScore===game.finalScore.away,completeScoreReconstructionVerified:false,...flags};
}
