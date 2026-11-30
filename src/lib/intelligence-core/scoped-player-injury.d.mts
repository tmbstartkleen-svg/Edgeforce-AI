export type ScopedInjury={providerId:string;athleteId:string;eventId:string;teamId:string;sport:string;name:string;team:string;status:string;observedAt:string;availability:number};
export function normalizeScopedInjuryReports(payload:unknown,providerId:unknown,now?:number):ScopedInjury[];
export function resolveUniquePlayer<T>(rows:T[],scope:{name?:string;sport?:string;team?:string}):T|undefined;
export function injuryForMarket(reports:ScopedInjury[],athlete:unknown,market:unknown,now?:number):ScopedInjury|undefined;
