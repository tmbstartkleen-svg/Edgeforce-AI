import fs from 'node:fs';
import path from 'node:path';
import {admitProspectiveBatch,reportProspectiveDay} from '../src/lib/intelligence-core/prospective-daily-research.mjs';
const [command,dir,arg,expectedLedgerHead,expectedReceiptHead]=process.argv.slice(2);
let result;
try{
 if(!dir||!arg||!expectedLedgerHead||!expectedReceiptHead)throw Error('Usage: node scripts/prospective-daily-research.mjs admit DIR RECORDS_JSON LEDGER_HEAD RECEIPT_HEAD | report DIR YYYY-MM-DD LEDGER_HEAD RECEIPT_HEAD');
 const heads={expectedLedgerHead,expectedReceiptHead};
 if(command==='admit'){
  const st=fs.statSync(arg);if(!st.isFile()||st.size>16*1024*1024)throw Error('INVALID_BATCH_FILE');
  result=admitProspectiveBatch(path.resolve(dir),JSON.parse(fs.readFileSync(arg,'utf8')),heads);
 }else if(command==='report')result=reportProspectiveDay(path.resolve(dir),arg,heads);
 else throw Error('UNKNOWN_COMMAND');
}catch(e){result={status:'BLOCKED',reason:e.message};}
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(['BLOCKED','BATCH_STOPPED'].includes(result.status))process.exitCode=1;
