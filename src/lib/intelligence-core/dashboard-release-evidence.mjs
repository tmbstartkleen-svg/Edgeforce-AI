/** Dated V292 release review. These are reference observations, not live coverage. */
export const releaseEvidence=Object.freeze({
 asOf:'2026-11-30',scope:'2026-01-01 through 2026-11-29',status:'RESEARCH_ONLY',
 historical:{fixtures:200,attempted:48,total:2664,nonempty:26,emptyUnverified:22,failed:0,partial:0,identityConflicts:0,coverageCertified:false},
 integration:{actionFixtures:4,actionReferences:1820,playerFixtureReferences:85,playerActionReferences:1691,marketFixtures:1,priceReferences:286,matchedPairs:941,personnelApiVerified:false,sharedBackendCertified:false},
 streaming:{status:'NO_ELIGIBLE_PUBLIC_NBA_MARKET',verifiedConnections:0,kalshiAuthenticated:false,continuousCertified:false},
 performance:{training:0,holdout:0,requiredTraining:200,requiredHoldout:100,verifiedPaperRoundTrips:0,brier:null,logLoss:null,netRoi:null},
 productionPromotionEligible:false,executionEligible:false,calibrationEligible:false,
 sources:[
  {label:'V287 manifest',runId:46386552242,artifactId:15360154711,head:'49dd1c7fc8847d4ea0b0f1b421c0bbcac205f030'},
  {label:'V288 unsuccessful stream retry',runId:46387780672,artifactId:15360848779,head:'77d514b2db1148497f538bd1fa3c023370aef40e'},
  {label:'V289 reference integration',runId:46387910424,artifactId:15360204657,head:'382827755b7a6bd26c7f29ea9cd0bd32505c440b'},
  {label:'V290 expanded manifest and calibration gate',runId:46388338152,artifactId:15361806433,head:'39e899c0ec2807b710767c6f12821dbddf9f2099'}
 ]
});
export function releaseCoverage(){
 const h=releaseEvidence.historical;
 return {attempted:h.attempted,unattempted:h.total-h.attempted,attemptedPercent:100*h.attempted/h.total,partitionCountsReconcile:h.nonempty+h.emptyUnverified+h.failed+h.partial===h.attempted,verifiedCompletePercent:null};
}
