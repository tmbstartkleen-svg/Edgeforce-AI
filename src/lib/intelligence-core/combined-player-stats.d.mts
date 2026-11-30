export const combinationKeys:readonly string[];
export function canonicalCombination(stat:unknown):string|undefined;
export function inferCombination(text:unknown):string|undefined;
export function combinedStatValue(stats:unknown,stat:unknown):number|undefined;
export function playerStatValue(stats:unknown,stat:unknown):number|undefined;
export function addDerivedCombinations(stats:Record<string,unknown>|undefined):Record<string,unknown>;
export function describeCombinedHistory(games:unknown[],stat:string,asOf?:number,window?:number):{status:string;modelProbability:null;calibrated:false;games?:number;pairedGames?:number;missingGames?:number;mean?:number;sampleVariance?:number;sampleStdDev?:number;covariance?:number[][]};
