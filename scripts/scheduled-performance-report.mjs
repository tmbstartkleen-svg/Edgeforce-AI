import fs from 'node:fs';
import {runScheduledPerformanceReport} from '../src/lib/intelligence-core/scheduled-performance-report.mjs';
let result;
try{
 if(process.env.EDGEFORCE_LOCAL_DAILY_REPORT_ENABLED!=='true')result=runScheduledPerformanceReport();
 else{
  const [storeDir,reportDir,expectedLedgerHead,expectedReceiptHead,returnFile]=process.argv.slice(2);
  let returnInputs;
  if(returnFile){
   const fd=fs.openSync(returnFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
   try{const s=fs.fstatSync(fd);if(!s.isFile()||s.size>16*1024*1024||(s.mode&0o077)!==0)throw Error('INVALID_PRIVATE_INPUT');returnInputs=JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
  }
  result=runScheduledPerformanceReport({enabled:true,storeDir,reportDir,expectedLedgerHead,expectedReceiptHead,returnInputs});
 }
}catch{result={status:'BLOCKED',reason:'INVALID_OR_UNAVAILABLE_REPORT_INPUT',backgroundDelivery:false,executionEligible:false};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.status==='BLOCKED')process.exitCode=1;
