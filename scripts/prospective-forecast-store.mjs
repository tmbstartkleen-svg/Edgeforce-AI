import fs from 'node:fs';
import path from 'node:path';
import {appendProspectiveStore,inspectProspectiveStore} from '../src/lib/intelligence-core/prospective-forecast-store.mjs';
const [command,dir,file,ledgerHead,receiptHead]=process.argv.slice(2);
let result;
try{
 if(command==='inspect'&&dir&&!file)result=inspectProspectiveStore(path.resolve(dir));
 else if(command==='append'&&dir&&file&&ledgerHead&&receiptHead){
  const stat=fs.statSync(file);if(!stat.isFile()||stat.size>8*1024*1024)throw Error('INVALID_INPUT_FILE');
  result=appendProspectiveStore(path.resolve(dir),JSON.parse(fs.readFileSync(file,'utf8')),{expectedLedgerHead:ledgerHead,expectedReceiptHead:receiptHead});
 }else throw Error('Usage: node scripts/prospective-forecast-store.mjs inspect DIR | append DIR RECORD_JSON LEDGER_HEAD RECEIPT_HEAD');
}catch(e){result={ok:false,reason:e.message};}
if(result.ok&&command==='inspect'){
 const {entries,receipts,...summary}=result;
 process.stdout.write(JSON.stringify(summary,null,2)+'\n');
}else process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(!result.ok)process.exitCode=1;
