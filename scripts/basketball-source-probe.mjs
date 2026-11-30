import {probeBasketballSource} from '../src/lib/intelligence-core/basketball-source-probe.mjs';
const result=await probeBasketballSource();
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if(!result.ok)process.exitCode=1;
