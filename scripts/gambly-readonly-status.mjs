import fs from 'node:fs';
import {projectGamblyReadOnlyStatus} from '../src/lib/intelligence-core/gambly-readonly-status.mjs';
const [evaluationPath,exportPath,capturedAt]=process.argv.slice(2);
function read(p){const st=fs.statSync(p);if(!st.isFile()||st.size>16*1024*1024)throw Error('INVALID_INPUT_FILE');return JSON.parse(fs.readFileSync(p,'utf8'));}
let result;
try{result=projectGamblyReadOnlyStatus({evaluation:read(evaluationPath),exportLedger:read(exportPath),capturedAt,asOf:new Date().toISOString()});}
catch{result={status:'BLOCKED',reason:'INPUT_UNAVAILABLE_OR_INVALID',remoteWriterConfigured:false,calibrationEligible:false,executionEligible:false};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');if(result.status==='BLOCKED')process.exitCode=1;
