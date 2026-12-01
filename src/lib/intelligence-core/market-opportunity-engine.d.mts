export declare function decimalOdds(american:number):number;
export declare function impliedProbability(american:number):number;
export declare function validatedQuote(quote:Record<string,any>,options?:{now?:number;maxAgeMs?:number}):{ok:boolean;reason?:string;quote?:Record<string,any>};
export declare function scanArbitrage(quotes:Record<string,any>[],options?:{now?:number;maxAgeMs?:number;maxMarkets?:number;bankroll?:number;includeLowHold?:boolean;includeOddsScreen?:boolean}):any;
export declare function screenValueEdges(quotes:Record<string,any>[],forecasts:Record<string,any>[],options?:{now?:number;targetBook?:string;maxAgeMs?:number}):any;
export type ArchivedOddsCell={bookKey:string;bookmaker:string;odds:number|null;observedAt:number;providerId:string|null;upstreamId:string|null;status:'ARCHIVED_PRICE'|'CONFLICT_WITHHELD'|'FUTURE_TIMESTAMP_WITHHELD'};
export type ArchivedOddsRow={key:string;eventId:string;marketKey:string;marketIdentity:string;settlementKey:string;sport:string|null;currency:string;lineKey:string|null;periodKey:string|null;playerId:string|null;statKey:string|null;selection:string;outcomes:string[];cells:ArchivedOddsCell[]};
export type ArchivedOddsScreen={mode:'ARCHIVED_BOOK_COMPARISON';asOfMs:number;rows:ArchivedOddsRow[];groupLimitReached:boolean;inputLimitReached:boolean;exhaustiveCoverage:false;executable:false;externalRequests:0};
