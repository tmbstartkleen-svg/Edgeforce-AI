export declare function livePaperContractKey(row:Record<string,unknown>):string|null;
export declare function livePaperQuoteCost(row:Record<string,unknown>):{cost:number;allIn:number}|null;

export declare function screenLivePaperDips(
 quotes:Record<string,unknown>[],
 forecasts:Record<string,unknown>[],
 options?:{now?:number;quoteAgeMs?:number;lookbackMs?:number;stateAgeMs?:number;minDrop?:number;minRoi?:number}
):{
 mode:'LIVE_DIP_PAPER_SCREEN';ordersPlaced:0;externalRequests:0;
 opportunities:Array<{signalKey:string;sport:string;currency:string;identity:string;selection:string;best:PaperDipOffer;alternatives:PaperDipOffer[]}>;
};
type PaperDipOffer={
 venue:string;venueType:string;upstreamId:string;observedAt:number;previousObservedAt:number;availableSize:number;
 dropPercentagePoints:number;breakEvenProbability:number;modelProbability:number;expectedRoiToSettlement:number;
 stateObservedAt:number;pregameRevision:string;
};
