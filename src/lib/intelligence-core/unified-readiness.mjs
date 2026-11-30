/** EdgeForce V286: immutable release-scope blockers for research-only development.
 * This module is an evidence report, not an authorization mechanism.
 * No caller-supplied boolean can promote a model, route orders, or certify production.
 */
import {researchSnapshot as s} from './unified-research-snapshot.mjs';
const blockers=Object.freeze([
 {id:'YEAR_COVERAGE',area:'Data',requirement:'Durable 2026 manifest, full supported fixture coverage and explicit missing partitions',status:'PARTIAL',evidence:'First bounded batch of 59 fixture records; 2,664 partitions planned, not verified complete'},
 {id:'SPORT_ACTION_COVERAGE',area:'Data',requirement:'Validated sport-specific actions and player-stat attribution',status:'PARTIAL',evidence:'Four basketball fixtures; 1,820 action references; no certified player-stat deltas'},
 {id:'MARKET_IDENTITY',area:'MarketFlow',requirement:'Independently verified event, outcome and settlement mapping across venues',status:'PARTIAL',evidence:'One Polymarket historical game; Kalshi and US venue mapping not certified'},
 {id:'LIVE_STREAM',area:'MarketFlow',requirement:'Verified high-frequency streaming, sequence/gap tracking, time synchronization and recovery',status:'MISSING',evidence:'Hourly research snapshots cannot establish sub-minute coverage'},
 {id:'REAL_FILL_EVIDENCE',area:'MarketFlow',requirement:'Historical bid/ask depth, latency and realistic fill/partial-fill evidence',status:'MISSING',evidence:'286 historical price samples are not fills'},
 {id:'UNIFIED_BACKEND',area:'Integration',requirement:'EdgeForce, Gambly and MarketFlow share verified identity, lineage and durable data contracts',status:'PARTIAL',evidence:'UI links existing research panels; backend integration not certified'},
 {id:'INDEPENDENT_COHORTS',area:'Calibration',requirement:'Per sport/market 200 independent training and 100 untouched chronological holdout fixtures minimum',status:'MISSING',evidence:'No certified training or holdout cohort'},
 {id:'MODEL_PERFORMANCE',area:'Calibration',requirement:'Out-of-time calibration and benchmark comparison, including Brier and log loss',status:'MISSING',evidence:'No calibrated Brier score, log loss or real-data fit'},
 {id:'PAPER_RETURNS',area:'Validation',requirement:'Prospective cost-inclusive paper results with all losses, unresolved exposure and realistic fill constraints',status:'MISSING',evidence:'Synthetic accounting and ledger tests only; no verified historical net ROI'},
 {id:'LIVE_DASHBOARD',area:'Operations',requirement:'Durable refresh, source freshness and verified browser usability',status:'PARTIAL',evidence:'Dated reviewed snapshot only; continuous refresh and visual acceptance unverified'},
 {id:'RELEASE_APPROVAL',area:'Operations',requirement:'Exact release verification, security review and explicit owner approval',status:'MISSING',evidence:'Draft branch; not approved for production'}
].map(Object.freeze));
export function buildReadinessReport(){
 return {schema:'EDGEFORCE_V286_READINESS_REPORT_V1',project:'EdgeForce',scope:'2026 historical and synthetic research development',classification:'RESEARCH_ONLY_NOT_OPERATIONAL',asOf:s.asOf,
 readiness:'BLOCKED',productionPromotionEligible:false,executionEligible:false,calibrationEligible:false,realMoneyExecutionEnabled:false,liveStreamingCertified:false,profitabilityEstablished:false,
 evidence:{firstBatchFixtures:s.firstBatchFixtures,plannedPartitions:s.plannedPartitions,basketballFixtures:s.actionGames,gameActions:s.actions,observedMinuteBuckets:s.minuteBuckets,marketReferenceGames:s.marketGames,priceSamples:s.priceSamples,matchedActionPricePairs:s.matchedActionPricePairs,syntheticTrials:s.syntheticTrials,verifiedHistoricalFills:s.historicalVerifiedFills,verifiedTrainingGames:s.verifiedTrainingGames,verifiedHoldoutGames:s.verifiedHoldoutGames,netRoi:null,brier:null,logLoss:null},
 blockers:blockers.map(b=>({...b})),sourceRuns:s.sources.map(x=>({...x})),nextMilestone:'DURABLE_2026_DATA_AND_CROSS_VENUE_STREAM_VALIDATION'};
}
