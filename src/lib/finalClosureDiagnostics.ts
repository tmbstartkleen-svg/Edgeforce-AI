import {verifyClosureEvidenceChain} from './finalClosureChain';
type ClosureLike={
 closed?:boolean;
 commitSha?:string;
 executionCertified?:boolean;
 promotionVerified?:boolean;
 postPromotionVerified?:boolean;
 platformConverged?:boolean;
 rollbackClear?:boolean;
 blockers?:unknown;
 evidence?:unknown;
 workflowRunId?:string|null;
 createdAt?:string;
};

const obj=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,any>:{};
const list=(value:unknown)=>Array.isArray(value)?value.map(String):[];

export async function buildFinalClosureDiagnostics(input:ClosureLike|null|undefined){
 if(!input){
  return {
   available:false,
   status:'UNAVAILABLE' as const,
   operatorReady:false,
   commitSha:null,
   certificateChain:{valid:false,count:0,head:null,verified:0,error:'final production closure evidence is unavailable'},
   commitBinding:{certified:false,expected:null,observed:null,match:false},
   workflowBinding:{certified:false,expected:null,observed:null,match:false},
   settlement:{certified:false,mode:null,noop:false,matchedLegs:0,identityCertified:false,identityCoverage:0,identityStrength:'UNVERIFIED',mappedIdentityShare:0,fallbackEvidenceCertified:null},
   warehouse:{certified:false,authenticated:false,unauthorizedRejected:false,shellServed:false,source:null,playerGameRows:0,uniquePlayers:0,verifiedGamesWithPlayerRows:0,backfillComplete:false,modelAuthorized:false,forecastAuthorized:false,productionPrimary:false},
   topology:{platformConverged:false,standbyCommitDrift:false,standbyCommitSha:null},
   blockers:['final production closure evidence is unavailable'],
   anomalies:['NO_CLOSURE_EVIDENCE']
  };
 }
 const evidence=obj(input.evidence);
 const certificateChain=await verifyClosureEvidenceChain(evidence);
 const blockers=list(input.blockers);
 const expectedCommit=String(input.commitSha||'')||null;
 const observedCommit=String(evidence.settlementCommitSha||'')||null;
 const commitBound=Boolean(expectedCommit&&observedCommit&&expectedCommit===observedCommit);
 const expected=String(evidence.settlementExpectedWorkflowRunId||input.workflowRunId||'')||null;
 const observed=String(evidence.settlementWorkflowRunId||'')||null;
 const workflowBound=Boolean(evidence.settlementWorkflowBound&&expected&&observed&&expected===observed);
 const identityCoverage=Number(evidence.settlementIdentityCoverage||0);
 const mappedShare=Number(evidence.settlementMappedIdentityShare||0);
 const matchedLegs=Math.max(0,Number(evidence.settlementMatchedLegs||0));
 const warehouse=obj(evidence.warehouseResearch);
 const warehouseCertified=evidence.warehouseResearchCertified===true;
 const anomalies:string[]=[];
 if(!certificateChain.valid)anomalies.push('CLOSURE_CERTIFICATE_CHAIN_INVALID');
 if(!commitBound)anomalies.push('SETTLEMENT_COMMIT_NOT_BOUND');
 if(!workflowBound)anomalies.push('SETTLEMENT_WORKFLOW_NOT_BOUND');
 if(evidence.settlementCertified!==true)anomalies.push('SETTLEMENT_NOT_CERTIFIED');
 if(evidence.settlementIdentityCertified!==true)anomalies.push('SETTLEMENT_IDENTITY_NOT_CERTIFIED');
 if(identityCoverage!==1)anomalies.push('SETTLEMENT_IDENTITY_COVERAGE_INCOMPLETE');
 if(String(evidence.settlementMode||'').includes('score-fallback')&&evidence.settlementFallbackEvidenceCertified!==true){
  anomalies.push('SETTLEMENT_FALLBACK_NOT_CERTIFIED');
 }
 if(!warehouseCertified)anomalies.push('WAREHOUSE_RESEARCH_NOT_CERTIFIED');
 if(warehouseCertified&&(
  warehouse.authenticated!==true||
  warehouse.unauthorizedRejected!==true||
  warehouse.shellServed!==true||
  Number(warehouse.playerGameRows||0)<=0||
  Number(warehouse.uniquePlayers||0)<=0||
  Number(warehouse.verifiedGamesWithPlayerRows||0)<=0||
  warehouse.productionPrimary!==false||
  warehouse.modelAuthorized!==false||
  warehouse.forecastAuthorized!==false
 ))anomalies.push('WAREHOUSE_RESEARCH_EVIDENCE_INVALID');
 if(input.rollbackClear===false)anomalies.push('ROLLBACK_NOT_CLEAR');
 if(input.platformConverged===false)anomalies.push('PLATFORM_NOT_CONVERGED');

 const operatorReady=Boolean(
  input.closed
  &&input.executionCertified
  &&input.promotionVerified
  &&input.postPromotionVerified
  &&input.platformConverged
  &&input.rollbackClear
  &&certificateChain.valid
  &&commitBound
  &&workflowBound
  &&evidence.settlementCertified===true
  &&evidence.settlementIdentityCertified===true
  &&identityCoverage===1
  &&warehouseCertified
  &&blockers.length===0
  &&anomalies.length===0
 );

 return {
  available:true,
  status:operatorReady?'CLOSED' as const:'PENDING' as const,
  operatorReady,
  commitSha:String(input.commitSha||'')||null,
  certificateChain,
  commitBinding:{
   certified:commitBound,
   expected:expectedCommit,
   observed:observedCommit,
   match:Boolean(expectedCommit&&observedCommit&&expectedCommit===observedCommit)
  },
  workflowBinding:{
   certified:workflowBound,
   expected,
   observed,
   match:Boolean(expected&&observed&&expected===observed)
  },
  settlement:{
   certified:evidence.settlementCertified===true,
   mode:evidence.settlementMode||null,
   noop:Boolean(evidence.settlementNoop),
   matchedLegs,
   identityCertified:evidence.settlementIdentityCertified===true,
   identityCoverage:Number.isFinite(identityCoverage)?identityCoverage:0,
   identityStrength:String(evidence.settlementIdentityStrength||'UNVERIFIED'),
   mappedIdentityShare:Number.isFinite(mappedShare)?mappedShare:0,
   identityMatches:evidence.settlementIdentityMatches||null,
   fallbackEvidenceCertified:evidence.settlementFallbackEvidenceCertified??null,
   runStartedAt:evidence.settlementRunStartedAt||null
  },
  warehouse:{
   certified:warehouseCertified,
   authenticated:warehouse.authenticated===true,
   unauthorizedRejected:warehouse.unauthorizedRejected===true,
   shellServed:warehouse.shellServed===true,
   deploymentCommit:warehouse.deploymentCommit||null,
   workflowRunId:warehouse.workflowRunId||null,
   source:warehouse.source||null,
   playerGameRows:Math.max(0,Number(warehouse.playerGameRows||0)),
   uniquePlayers:Math.max(0,Number(warehouse.uniquePlayers||0)),
   verifiedGamesWithPlayerRows:Math.max(0,Number(warehouse.verifiedGamesWithPlayerRows||0)),
   backfillComplete:Boolean(warehouse.backfillComplete),
   productionPrimary:Boolean(warehouse.productionPrimary),
   modelAuthorized:Boolean(warehouse.modelAuthorized),
   forecastAuthorized:Boolean(warehouse.forecastAuthorized),
   previewCountsIncluded:Boolean(warehouse.previewCountsIncluded)
  },
  topology:{
   platformConverged:Boolean(input.platformConverged),
   standbyCommitDrift:Boolean(evidence.standbyCommitDrift),
   standbyCommitSha:evidence.standbyCommitSha||null,
   standbyDeploymentId:evidence.standbyDeploymentId||null
  },
  blockers,
  anomalies,
  createdAt:input.createdAt||null
 };
}
