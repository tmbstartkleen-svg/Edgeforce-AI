export function selectEspnAthleteCandidate<T>(candidates:T[],scope:{name:string;league:string;team:string}):T|null;
export function projectEspnPlayerHistory(input:{payload:unknown;athlete:{id:string;name:string};sport:string;team:string;observedAt:string}):Array<Record<string,unknown>>;
