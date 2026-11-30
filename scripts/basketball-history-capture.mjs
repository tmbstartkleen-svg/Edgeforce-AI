import {captureBasketballHistory} from '../src/lib/intelligence-core/basketball-history-capture.mjs';
const result=await captureBasketballHistory();
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(result.status==='BLOCKED')process.exitCode=1;
