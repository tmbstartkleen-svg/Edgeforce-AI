import fs from 'node:fs';
import {runArchivedBasketballResearch} from '../src/lib/intelligence-core/archived-basketball-simulation.mjs';
let result;
try{
 const file=process.argv[2],stat=fs.statSync(file);
 if(!stat.isFile()||stat.size>32*1024*1024)throw Error('INVALID_INPUT');
 result=runArchivedBasketballResearch(JSON.parse(fs.readFileSync(file,'utf8')));
}catch{result={status:'BLOCKED',reason:'INVALID_OR_UNAVAILABLE_INPUT',modelProbability:null,executionEligible:false};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');if(result.status==='BLOCKED')process.exitCode=1;
