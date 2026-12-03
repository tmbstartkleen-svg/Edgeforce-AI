import { analyzePlayerStatStreak } from './player-streak-research.mjs';

/**
 * Audit the most recent known appearances before filtering unusable metrics.
 * Missing observations occupy their original slot rather than being replaced
 * with older successful games. This is not schedule-completeness certification.
 */
function recentAppearanceAudit({playerId,games,stat,threshold,cutoff}) {
  const byEvent = new Map();
  let undatedOrUnidentified = false;
  for (const game of games) {
    if (game?.playerId !== playerId || game?.completed !== true) continue;
    const id = typeof game.eventId === 'string' ? game.eventId.trim() : '';
    const date = Date.parse(game.date ?? '');
    if (Number.isFinite(date) && date > cutoff) continue;
    if (!id || !Number.isFinite(date)) { undatedOrUnidentified = true; continue; }
    const value = game.stats?.[stat];
    const usable = typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
      typeof game.sourceUrl === 'string' && /^https:\/\//i.test(game.sourceUrl);
    const sourced = typeof game.sourceUrl === 'string' && /^https:\/\//i.test(game.sourceUrl);
    const rawMinutes = game.stats?.minutes;
    const minutes = sourced && typeof rawMinutes === 'number' && Number.isFinite(rawMinutes) && rawMinutes>=0 && rawMinutes<=300 ? rawMinutes:null;
    const observation = {id,date,value:usable?value:null,conflict:false,minutes,minutesConflict:false,sourced};
    const previous = byEvent.get(id);
    if (previous) {
      if (previous.date !== date || previous.value !== observation.value) {
        previous.conflict = true;
        previous.date = Math.max(previous.date,date);
        previous.value = null;
      }
      if (previous.minutes !== observation.minutes || previous.minutesConflict) {
        previous.minutesConflict = true;
        previous.minutes = null;
      }
      previous.sourced = previous.sourced && observation.sourced;
    } else byEvent.set(id,observation);
  }
  const ordered = [...byEvent.values()].sort((a,b)=>b.date-a.date || a.id.localeCompare(b.id));
  const window = size => {
    const rows = ordered.slice(0,size);
    const usable = rows.filter(r=>r.value!==null && !r.conflict);
    const boundaryTie = rows.length===size && ordered.length>size &&
      rows[size-1].date===ordered[size].date;
    const complete = rows.length===size && usable.length===size &&
      !undatedOrUnidentified && !boundaryTie;
    const hits = usable.filter(r=>r.value>=threshold).length;
    return {requested:size,knownAppearances:rows.length,usableAppearances:usable.length,
      missingOrConflicting:rows.length-usable.length,hits,hitRate:complete?hits/size:null,
      complete,ambiguousBoundary:boundaryTie,
      values:rows.map(r=>r.conflict?null:r.value)};
  };
  const last5=window(5),last10=window(10);
  const workload = size => {
    const rows = ordered.slice(0,size);
    const values = rows.map(r=>r.conflict || r.minutesConflict || !r.sourced ? null:r.minutes);
    const usable = values.filter(v=>v!==null);
    const boundaryTie = rows.length===size && ordered.length>size &&
      rows[size-1].date===ordered[size].date;
    const complete = rows.length===size && usable.length===size &&
      !boundaryTie && !undatedOrUnidentified;
    const total = complete ? usable.reduce((a,b)=>a+b,0):null;
    return {requested:size,observedMinutes:usable.length,complete,values,
      totalMinutes:total,averageMinutes:total===null?null:total/size};
  };
  // These are calendar-date gaps between known stored appearances, not rest
  // hours, team schedule gaps, or proof of uninterrupted participation.
  const gapRows=ordered.slice(0,10);
  const gaps=[];
  for (let i=1;i<gapRows.length;i++){
    const newer=gapRows[i-1],older=gapRows[i];
    const dateDay=r=>Math.floor(r.date/86400000);
    const delta=dateDay(newer)-dateDay(older);
    gaps.push(newer.conflict || older.conflict || !newer.sourced || !older.sourced ||
      undatedOrUnidentified || delta<=0 ? null:delta);
  }
  const appearanceContext={
    workload:{last3:workload(3),last5:workload(5),last10:workload(10)},
    calendarDayGapsUtc:gaps,
    observedConsecutiveDatePairs:gaps.filter(g=>g===1).length,
    gapsAreNotVerifiedRest:true,completeTeamScheduleVerified:false,
    currentInjuryStatusVerified:false,currentLineupVerified:false,
    currentMinutesRestrictionVerified:false,modelProbability:null,executableSelection:false,
  };
  return {last5,last10,undatedOrUnidentified,appearanceContext,
    researchFlag:last5.complete && last10.complete && last5.hits===5?
      'FIVE_GAME_HIT_STREAK_REVIEW_ONLY':'NO_VERIFIED_FIVE_GAME_STREAK_FLAG',
    elapsedHoursSinceLatestKnownAppearance:ordered.length?(cutoff-ordered[0].date)/3600000:null,
    elapsedHoursAreNotVerifiedRest:true,completeScheduleCertified:false,
    healthAndRoleVerified:false,modelProbability:null,executableSelection:false};
}

/**
 * A fail-closed evidence gate around game-log streak analysis.
 * Inputs are independently obtained game logs; this module performs no HTTP requests.
 * No inferred athlete matching, forecast probability or live-bet recommendation.
 */
export function reviewPlayerStreakEvidence({
  playerId, games, stat, threshold, asOf, source = 'ESPN',
} = {}) {
  if (typeof playerId !== 'string' || !playerId.trim() ||
      !Array.isArray(games) || typeof asOf !== 'string' ||
      !Number.isFinite(Date.parse(asOf))) {
    throw new TypeError('INVALID_PLAYER_EVIDENCE_INPUT');
  }

  const cutoff = Date.parse(asOf);
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const game of games) {
    const id = typeof game?.eventId === 'string' ? game.eventId.trim() : '';
    let reason = null;
    const date = Date.parse(game?.date ?? '');
    if (!id || !Number.isFinite(date)) reason = 'UNIDENTIFIED_OR_UNDATED';
    else if (game?.playerId !== playerId) reason = 'PLAYER_MISMATCH';
    else if (game?.completed !== true) reason = 'NOT_COMPLETED';
    else if (date > cutoff) reason = 'AFTER_AS_OF';
    else if (typeof game?.sourceUrl !== 'string' || !/^https:\/\//i.test(game.sourceUrl)) reason = 'MISSING_SOURCE';
    else if (seen.has(id)) reason = 'DUPLICATE_EVENT';
    else if (!game?.stats || typeof game.stats[stat] !== 'number' ||
             !Number.isFinite(game.stats[stat]) || game.stats[stat] < 0) reason = 'MISSING_STAT';
    if (reason) {
      rejected.push({ eventId: id || null, reason });
      continue;
    }
    seen.add(id);
    accepted.push(game);
  }

  const result = analyzePlayerStatStreak({ games: accepted, stat, threshold, source, asOf });
  const status = result.last5.complete ? 'OBSERVED_HISTORY_ONLY' : 'INSUFFICIENT_HISTORY';
  return {
    playerId, status, asOf, source,
    acceptedCount: accepted.length, rejectedCount: rejected.length,
    recentAppearanceAudit: recentAppearanceAudit({playerId,games,stat,threshold,cutoff}),
    rejected, ...result,
    // Historical frequency is NOT an independent calibrated model forecast.
    modelProbability: null,
    executableSelection: false,
  };
}
