import fs from 'node:fs';
import {probeBasketballSource} from '../src/lib/intelligence-core/basketball-source-probe.mjs';
import {reconcileNbaResearch} from '../src/lib/intelligence-core/nba-research-reconciliation.mjs';
const [file,metaFile]=process.argv.slice(2);
let result;
try{
 for(const [p,max] of [[file,4*1024*1024],[metaFile,65536]]){const s=fs.statSync(p);if(!s.isFile()||s.size>max)throw Error('INVALID_INPUT');}
 const archive=JSON.parse(fs.readFileSync(file,'utf8')),meta=JSON.parse(fs.readFileSync(metaFile,'utf8'));
 if(meta.id!==15355894657||meta.workflow_run?.id!==46376653566||meta.workflow_run?.head_sha!=='00d2fce695c0f6361e3581a6a100ce57515aa09a'||meta.expired!==false||archive.current?.requestedEasternDate!=='20261130')throw Error('ARTIFACT_IDENTITY_MISMATCH');
 const source=await probeBasketballSource({requestedDate:'20261130'});
 result={...reconcileNbaResearch({archive,resultRows:source.rows,publishedAt:meta.created_at}),sourceReason:source.reason,sourceOk:source.ok,artifactId:meta.id,artifactPublishedAt:meta.created_at,databaseWrites:0,paidOddsApiRequests:0};
}catch{result={status:'BLOCKED',reason:'INVALID_OR_UNAVAILABLE_ARTIFACT',scored:0,brier:null,roi:null,executionEligible:false};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');if(result.status==='BLOCKED'||result.rejected>0)process.exitCode=1;
