import fs from 'node:fs';
import path from 'node:path';
import {buildDailyPerformanceReport} from '../src/lib/intelligence-core/daily-performance-research.mjs';
const [dir,date,expectedLedgerHead,expectedReceiptHead,returnFile]=process.argv.slice(2);
let result;
try{
 if(!dir||!date||!expectedLedgerHead||!expectedReceiptHead)throw Error('REQUIRED_ARGUMENTS_MISSING');
 let returnInputs;
 if(returnFile){const s=fs.statSync(returnFile);if(!s.isFile()||s.size>16*1024*1024)throw Error('INVALID_RETURN_FILE');returnInputs=JSON.parse(fs.readFileSync(returnFile,'utf8'));}
 result=buildDailyPerformanceReport(path.resolve(dir),{date,expectedLedgerHead,expectedReceiptHead,returnInputs});
}catch{result={status:'BLOCKED',reason:'INVALID_OR_UNAVAILABLE_INPUT',actualProfit:null,calibrationEligible:false,executionEligible:false};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');if(result.status==='BLOCKED')process.exitCode=1;
