export type ReplayScope={venue:string;marketId:string;outcome:'YES'|'NO'};
export type ReplayPolicy={triggerDrop:number;targetGain:number;stopDrop:number;entryCost:number;exitCost:number;maxGapMs:number};
export type ReplayPrint={venue:string;marketId:string;outcome?:string;price:number;timestamp:string};
export type ReplayPoint={timestamp:string;price:number};
export type ReplayScenario={scope:ReplayScope;policy:ReplayPolicy;basis:'DIRECT_OUTCOME_TRADE_PRINTS';executable:false;fillVerified:false;feeVerified:false;excluded:number;observations:number;status:'COMPLETED_REFERENCE_SCENARIO'|'OPEN_UNRESOLVED'|'ENTRY_NOT_OBSERVED'|'NO_SIGNAL';reason:string;signal:(ReplayPoint&{peakTimestamp:string;peakPrice:number})|null;entry:ReplayPoint|null;exit:ReplayPoint|null;scenarioNetPerContract:number|null;scenarioRoi:number|null};
export function replayObservedDipScenario(trades:ReadonlyArray<ReplayPrint>,scope:ReplayScope,policy:ReplayPolicy,now?:number):ReplayScenario;
export type WarehouseReplayWindow={startMs:number;endMs:number;maxRows:number};
export type WarehouseReplayScope={venue:'Kalshi'|'Polymarket';marketId:string};
export type StoredTradeRow={venue:string;marketId:string;tradeId:string;price:number;timestampMs:number;raw:unknown};
export type WarehouseReplayResult={scope:WarehouseReplayScope;startMs:number;endMs:number;executable:false;fillVerified:false;feeVerified:false;rowsRead:number;status:'TRUNCATED_WINDOW'|'REFERENCE_ONLY'|'NO_VALIDATED_ROWS';excluded:number;eligible:number;scenarios:ReplayScenario[];completed:number;unresolved:number;completedOnlyNet:number|null;completedOnlyRoi:number|null};
export function replayStoredTradeWindow(rows:ReadonlyArray<StoredTradeRow>,scope:WarehouseReplayScope,policy:ReplayPolicy,window:WarehouseReplayWindow):WarehouseReplayResult;

export type WarehouseReplayRead={status:'WAREHOUSE_READ';report:WarehouseReplayResult}|{status:'WAREHOUSE_UNAVAILABLE';report:null};
export type BatchReplayItem={scope:WarehouseReplayScope;status:WarehouseReplayResult['status']|'WAREHOUSE_UNAVAILABLE'|'INVALID_WAREHOUSE_REPORT';report:WarehouseReplayResult|null};
export type BatchReplayTotals={requestedMarkets:number;marketsWithValidatedRows:number;marketsWithoutValidatedRows:number;truncatedMarkets:number;unavailableMarkets:number;invalidReports:number;rowsRead:number;validatedRows:number;completed:number;wins:number;losses:number;breakEven:number;unresolved:number;noEntry:number;noSignal:number;insufficientOutcomes:number;completedOnlyCost:number|null;completedOnlyNet:number|null;completedOnlyRoi:number|null;unresolvedEntryCost:number|null};
export type WarehouseReplayBatch={status:'REFERENCE_RESEARCH_ONLY'|'NO_VALIDATED_MARKETS';scope:'EXPLICIT_MARKET_SAMPLE';window:WarehouseReplayWindow;policy:ReplayPolicy;exhaustiveCoverage:false;executable:false;fillVerified:false;feeVerified:false;outOfSampleCertified:false;portfolioReturnCertified:false;totals:BatchReplayTotals;byVenue:Array<BatchReplayTotals&{venue:WarehouseReplayScope['venue']}>;results:BatchReplayItem[]};
export function runWarehouseReplayBatch(scopes:ReadonlyArray<WarehouseReplayScope>,policy:ReplayPolicy,window:WarehouseReplayWindow,load:(scope:WarehouseReplayScope,policy:ReplayPolicy,window:WarehouseReplayWindow)=>Promise<WarehouseReplayRead>,now?:number):Promise<WarehouseReplayBatch>;
