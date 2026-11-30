export function playerPropDirection(m:unknown):number;
export function signedPlayerStatAdjustment(direction:number,raw:number):number;
export function describePlayerWorkload(games:unknown[],stat:string,asOf?:number):{windows:Record<number,{games:number;minutesObserved:number;meanMinutes:number|null;usageObserved:number;meanUsage:number|null;pairedGames:number;totalPairedMinutes:number;statPerMinute:number|null;complete:boolean}>;modelProbability:null;calibrated:false};
export function nbaWorkloadScenario(input:unknown):{status:string;projectedStat:number|null;modelProbability:null;calibrated:false};
