export type AppearanceWindow = {
 requested:number; knownAppearances:number; usableAppearances:number;
 missingOrConflicting:number; hits:number; hitRate:number|null;
 complete:boolean; ambiguousBoundary:boolean; values:(number|null)[];
};
export type WorkloadWindow = {
 requested:number; observedMinutes:number; complete:boolean;
 values:(number|null)[]; totalMinutes:number|null; averageMinutes:number|null;
};
export type RecentAppearanceAudit = {
 last5:AppearanceWindow; last10:AppearanceWindow; undatedOrUnidentified:boolean;
 researchFlag:'FIVE_GAME_HIT_STREAK_REVIEW_ONLY'|'NO_VERIFIED_FIVE_GAME_STREAK_FLAG';
 completeScheduleCertified:false; healthAndRoleVerified:false;
 appearanceContext:{
  workload:{last3:WorkloadWindow;last5:WorkloadWindow;last10:WorkloadWindow};
  calendarDayGapsUtc:(number|null)[]; observedConsecutiveDatePairs:number;
  gapsAreNotVerifiedRest:true;
 };
};
export type PlayerStreakInput = {
  playerId:string; games:Array<{
    eventId:string; playerId:string; date:string; completed:boolean;
    stats:Record<string,unknown>; sourceUrl?:string; source?:string;
  }>;
  stat:string; threshold:number; asOf:string; source?:string;
};
export type PlayerStreakReview = {
  playerId:string; status:'OBSERVED_HISTORY_ONLY'|'INSUFFICIENT_HISTORY';
  modelProbability:null; executableSelection:false;
  last5:{requested:number;observed:number;hits:number;hitRate:number|null;complete:boolean;values:number[]};
  last10:{requested:number;observed:number;hits:number;hitRate:number|null;complete:boolean;values:number[]};
  recentAppearanceAudit:RecentAppearanceAudit;
  verifiedGames:number; consecutive:number; rejectedCount:number;
  [key:string]:unknown;
};
export function reviewPlayerStreakEvidence(input:PlayerStreakInput):PlayerStreakReview;
