export function observedProbability(value:unknown):number|undefined;
export function observedIdentity(value:unknown):string|undefined;
export function observedTimestamp(value:unknown):string|undefined;
export function referenceBook(bidValue:unknown,askValue:unknown):{bid:number|undefined;ask:number|undefined};
export function explicitBinaryPrices(outcomesValue:unknown,pricesValue:unknown):{yes:number;no:number}|null;
export function dedupeReferenceContracts<T extends {source:string;id:string;title:string;venueType?:string;sourceEventId?:string;sourceObservedAt?:string;yesProbability:number;noProbability:number;noProbabilityKind?:string;bidProbability?:number;askProbability?:number;modelProbability:number;volume?:number;liquidity?:number}>(rows:T[],now?:number):{contracts:T[];withheldGroups:number};
export function observedTradeTimestamp(value:unknown,now?:number):string|undefined;
export function observedTradeSize(value:unknown):number|undefined;
export function observedKalshiPrice(dollars:unknown,cents:unknown):number|undefined;
