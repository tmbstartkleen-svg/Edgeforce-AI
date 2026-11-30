export function finiteStat(value:unknown):number|undefined;
export function rawHistoryEvidence(raw:unknown,eventId:unknown):{completed:boolean;observedAt:string|undefined};
export function selectHistoricalGames<T>(rows:T[],asOf?:number):T[];
export function summarizeRecentWindows(rows:unknown[],stat:string,asOf?:number):Record<number,{games:number;observed:number;complete:boolean;mean:number|null}>;
