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
    const observation = {id,date,value:usable?value:null,conflict:false};
    const previous = byEvent.get(id);
    if (previous) {
      if (previous.date !== date || previous.value !== observation.value) {
        previous.conflict = true;
        previous.date = Math.max(previous.date,date);
        previous.value = null;
      }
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
  return {last5,last10,undatedOrUnidentified,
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
