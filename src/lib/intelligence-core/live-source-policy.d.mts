export function demoFallbackAllowed(env?:Record<string,string|undefined>):boolean;
export function sourceAvailability(input?:{source?:string;marketCount?:number;referenceCount?:number;pulseUsable?:boolean}):{normalizedMarketsAvailable:boolean;observationsAvailable:boolean;observationOnly:boolean;sourceStatus:string;calibrationCertified:false;executionEligible:false};
